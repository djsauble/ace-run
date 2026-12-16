/**
 * Every tree, shrub, and snag of a hole as instanced meshes, per species a few grown variants.
 *
 * Each re-bin, when the camera moves, sorts the trees three ways:
 *   - In view: into four display levels by distance, as multiples of the tier's full-detail range.
 *     Past each boundary a band cross-fades the two levels with a screen dither, so nothing pops.
 *   - Shadows: every tree whose shadow can reach the view goes into the cascades its shadow can
 *     fall in, drawn there with geometry as coarse as that cascade's texels allow. A far tree never
 *     costs a near cascade anything, and the reverse.
 *   - Other cameras (the water mirror) see a coarse level of just the trees whose reflection can
 *     land on water in view.
 */
import {
  BufferAttribute,
  BufferGeometry,
  type Camera,
  Color,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  type PerspectiveCamera,
  Sphere,
  Vector3,
} from 'three';
import type { SpeciesId, TreeInstance, WindState } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { leafMips, mipTexture } from './foliage';
import type { EzModule } from './skeleton';
import { acquireSet, trySet, type SetRef } from './textures';
import { fitTree, type TreeFit } from './treeFit';
import { LOD_SPECS, type LodGeometry } from './treeGeometry';
import { createBarkMaterial, createLeafMaterial, createWindUniforms, type TreeMaterialPair, type WindUniforms } from './treeMaterials';
import { SPECIES_LOOK } from './treeSpecies';
import { castsInto, createCascades, fitCascades, lodScaleFor, MAX_CASCADES, NO_WATER, pickLod, waterMap, type LodPick, type Streak, type TreeWorld } from './treeLod';
import { needsEz, treeVariant, variantCount } from './treeVariants';
import { jobEnd, jobStart } from '../jobs';
import { pace } from '../pace';

export type { TreeWorld } from './treeLod';

export interface TreeSystemStats {
  trees: number;
  /** Trees in view. */
  visible: number;
  /** Trees in view by display level (a tree in a cross-fade counts at the level that covers more of it). */
  perLod: number[];
  meshes: number;
  visibleMeshes: number;
  /** Shadow casters per cascade. */
  cascades: number[];
}

export interface TreeSystem {
  readonly object: Group;
  readonly wind: WindUniforms;
  update(dt: number, camera: PerspectiveCamera, wind: WindState): void;
  /** Re-bin now, whether or not the camera moved. */
  rebin(camera: PerspectiveCamera): void;
  stats(): TreeSystemStats;
  dispose(): void;
}

const DISPLAY = LOD_SPECS.length;
/** Index of the near-shadow geometry in a group's level list, after the display levels. */
const SHADOW_LEVEL = DISPLAY;
/** Display level a water mirror draws its trees at: only trees whose reflection lands on water reach it. */
const MIRROR_LEVEL = 2;
/**
 * How much farther than it is a scenery tree (TreeSystemOptions.sceneryFrom) counts when picking its
 * level. Pushing scenery further, to the coarsest level, costs more, not less: that level's grown
 * cards cover more of the screen.
 */
const SCENERY_LOD_SCALE = 3;
/**
 * Scenery is drawn out to 1.25 × the tier's full-detail range (m) from a camera on the ground,
 * kept within these bounds, and this much farther per meter the camera stands higher.
 */
const SCENERY_REACH_MIN_M = 60;
const SCENERY_REACH_MAX_M = 70;
const SCENERY_REACH_PER_M = 8;
/** Share of scenery dropped at the ground reach, thinning from this distance (m) out. */
const SCENERY_THIN = 0.5;
const SCENERY_THIN_FROM_M = 30;
/** How far scenery crowns are tinted toward the hole's own mean crown color (0 none, 1 all the way). */
const SCENERY_TINT = 0.6;
/**
 * Each display level draws this much later than the one nearer the camera (renderOrder; three sorts
 * opaque meshes by material before depth). Far trees, the wood past the bounds above all, stand
 * behind the near ones and the ground, so most of their fragments are rejected before shading.
 */
const LEVEL_ORDER_STEP = 0.1;

let ezPromise: Promise<EzModule> | null = null;

export function loadEzTree(): Promise<EzModule> {
  ezPromise ??= import('@dgreenheck/ez-tree');
  return ezPromise;
}

interface GeoAttrs {
  attributes: Record<string, BufferAttribute>;
  index: BufferAttribute;
}

/** Instances for one pair of meshes (bark and leaves) drawn together. */
interface Batch {
  matrix: InstancedBufferAttribute;
  fitA: InstancedBufferAttribute;
  fitB: InstancedBufferAttribute;
  color: InstancedBufferAttribute | null;
  fade: InstancedBufferAttribute;
  count: number;
  /**
   * The tree in each slot as last written, so a re-bin rewrites and uploads only the slots that
   * changed (from `lo` to `hi`), and the fades that moved (`fadeLo` to `fadeHi`).
   */
  ids: Int32Array;
  lo: number;
  hi: number;
  fadeLo: number;
  fadeHi: number;
  min: Vector3;
  max: Vector3;
  wood: InstancedMesh | null;
  leaves: InstancedMesh | null;
}

interface TreeGroup {
  species: SpeciesId;
  variant: number;
  /** GPU-side attributes per level: display levels, then the near-shadow level. Shared by every mesh of the group. */
  levels: { wood: GeoAttrs | null; leaves: GeoAttrs | null }[];
  view: Batch[];
  cascade: Batch[];
  /** Geometry level each cascade's meshes draw now. */
  cascadeLevel: number[];
  mirror: Batch;
}

export interface TreeSystemOptions {
  /** Debug: draw every tree in view at this display level, with no cross-fade. */
  forceLod?: number;
  /**
   * Trees from this index on are scenery past the bounds (farForest.ts): drawn in view only, with
   * no shadow and no reflection, since they stand far off in the fog and are many.
   */
  sceneryFrom?: number;
}

/** Trees fitted between pace() checks while a tree system builds. */
const TREES_PER_PIECE = 600;

export async function createTreeSystem(ace: AceRenderer, trees: TreeInstance[], world?: TreeWorld, opts: TreeSystemOptions = {}): Promise<TreeSystem> {
  const root = new Group();
  root.name = 'ace-trees';
  const wind = createWindUniforms();
  const species = [...new Set(trees.map((t) => t.species))];
  const disposers: (() => void)[] = [];
  const refs: SetRef[] = [];

  try {
    const wantsEz = species.some((s) => needsEz(s) || (SPECIES_LOOK[s].leaf?.source.startsWith('ez:') ?? false));
    const ez = wantsEz ? await ace.assets.track('Tree models', () => loadEzTree()) : null;

    // Grow and mesh every variant once, then reuse the arrays for every view.
    await ace.assets.track('Growing trees', async (report) => {
      let done = 0;
      const total = species.reduce((n, s) => n + variantCount(s), 0);
      for (const s of species) {
        for (let v = 0; v < variantCount(s); v++) {
          treeVariant(ez, s, v);
          report(++done / total);
          // Let the progress bar draw between trees.
          await new Promise<void>((r) => window.setTimeout(r, 0));
        }
      }
    });

    const anisotropy = Math.min(4, ace.quality().anisotropy);
    const materials = new Map<SpeciesId, { bark: TreeMaterialPair; leaf: TreeMaterialPair | null }>();
    await Promise.all(species.map(async (s) => {
      const look = SPECIES_LOOK[s];
      const ref = acquireSet(ace, `props/bark/${look.bark.set}`);
      refs.push(ref);
      const [set, mips] = await Promise.all([trySet(ref), look.leaf ? leafMips(ez, look.leaf) : Promise.resolve(null)]);
      const bark = createBarkMaterial({ map: set?.albedo ?? null, normalMap: set?.normal ?? null, roughnessMap: set?.roughness ?? null, tint: look.bark.tint, gain: look.bark.gain ?? 1, fade: true, paint: look.bark.paint, moss: look.bark.moss }, wind);
      disposers.push(() => bark.dispose());
      let leaf: TreeMaterialPair | null = null;
      if (mips && look.leaf) {
        const tex = mipTexture(mips, anisotropy);
        leaf = createLeafMaterial({ map: tex, translucency: look.leaf.translucency, fade: true }, wind);
        disposers.push(() => {
          leaf!.dispose();
          tex.dispose();
        });
      }
      materials.set(s, { bark, leaf });
    }));

    await pace();
    let buildJob = jobStart();
    // Group instances by species and variant.
    const groups: TreeGroup[] = [];
    const groupOf = new Int32Array(trees.length);
    const slotKey = new Map<string, number>();
    const members: number[] = [];
    trees.forEach((t, i) => {
      const v = Math.abs(t.variant) % variantCount(t.species);
      const key = `${t.species}:${v}`;
      let g = slotKey.get(key);
      if (g === undefined) {
        g = groups.length;
        slotKey.set(key, g);
        groups.push({ species: t.species, variant: v, levels: [], view: [], cascade: [], cascadeLevel: [], mirror: null as unknown as Batch });
        members.push(0);
      }
      groupOf[i] = g;
      members[g]++;
    });

    // Per-tree constants.
    const N = trees.length;
    const sceneryFrom = Math.min(N, opts.sceneryFrom ?? N);
    // Trees a re-bin looks at: all, or (a debug A/B) none of the scenery.
    let binned = N;
    // The hole's mean ground height, under its own trees, for how far a camera sees scenery.
    let groundY = 0;
    for (let i = 0; i < sceneryFrom; i++) groundY += trees[i].y / sceneryFrom;
    const fitA = new Float32Array(N * 4);
    const fitB = new Float32Array(N * 4);
    const mats = new Float32Array(N * 16);
    const colors = new Float32Array(N * 3);
    const center = new Float32Array(N * 3);
    const radius = new Float32Array(N);
    const crown = new Float32Array(N);
    const canopyBottom = new Float32Array(N);
    const height = new Float32Array(N);
    const lodScale = new Float32Array(N);
    // A fixed draw per tree, so thinning drops the same trees from frame to frame.
    const keep = new Float32Array(N);
    for (let i = sceneryFrom; i < N; i++) keep[i] = hash(i * 1.618 + 0.37);
    const m4 = new Matrix4();
    const c = new Color();
    const fit: TreeFit = { kC: 1, cA: 1, cB: 0, tA: 1, kT: 1, kB: 1, kL: 1, H: 1 };
    for (let i = 0; i < trees.length; i++) {
      // A wooded hole with its wood past the bounds has thousands.
      if (i > 0 && i % TREES_PER_PIECE === 0) {
        jobEnd('build: trees', buildJob);
        await pace();
        buildJob = jobStart();
      }
      const t = trees[i];
      const g = groups[groupOf[i]];
      const v = treeVariant(ez, t.species, g.variant);
      fitTree(v.metrics, t, fit);
      fitA.set([fit.kC, fit.cA, fit.cB, fit.tA], i * 4);
      fitB.set([fit.kT, fit.kB, fit.kL, fit.H], i * 4);
      m4.makeRotationY(t.rotation);
      m4.setPosition(t.x, t.y, t.z);
      m4.toArray(mats, i * 16);
      const j = SPECIES_LOOK[t.species].colorJitter;
      const h = hash(t.id * 7.13 + t.x * 0.37 + t.z * 0.91);
      const h2 = hash(t.id * 3.7 + t.z * 0.53);
      c.setRGB(1 + (h - 0.5) * j, 1 + (h2 - 0.5) * j * 0.8, 1 - (h - 0.5) * j * 0.6);
      colors.set([c.r, c.g, c.b], i * 3);
      center.set([t.x, t.y + t.height * 0.5, t.z], i * 3);
      radius[i] = Math.max(t.canopyRadius, t.trunkRadius, t.height * 0.5) * 1.15;
      crown[i] = Math.max(t.canopyRadius, t.trunkRadius) * 1.15;
      canopyBottom[i] = Math.min(t.canopyBottom, t.height);
      height[i] = t.height;
      // Scenery stands in the fog past the bounds: it leaves full detail sooner.
      lodScale[i] = lodScaleFor(t) * (i < sceneryFrom ? 1 : SCENERY_LOD_SCALE);
    }
    // Scenery is one species; tint it part way toward the hole's own mean crown color, so the wood
    // past the bounds does not read from above as a band of another tone.
    if (sceneryFrom < N) {
      const mean = [0, 0, 0];
      let wsum = 0;
      for (let i = 0; i < sceneryFrom; i++) {
        const leaf = SPECIES_LOOK[trees[i].species].leaf;
        if (!leaf) continue;
        const w = trees[i].canopyRadius * trees[i].canopyRadius;
        c.set(leaf.color);
        mean[0] += c.r * w; mean[1] += c.g * w; mean[2] += c.b * w;
        wsum += w;
      }
      for (let i = sceneryFrom; i < N && wsum > 0; i++) {
        const leaf = SPECIES_LOOK[trees[i].species].leaf;
        if (!leaf) continue;
        c.set(leaf.color);
        for (let k = 0; k < 3; k++) {
          const own = k === 0 ? c.r : k === 1 ? c.g : c.b;
          colors[i * 3 + k] *= Math.min(1.4, Math.max(0.75, 1 + SCENERY_TINT * (mean[k] / wsum / Math.max(1e-4, own) - 1)));
        }
      }
    }

    /* ── Meshes ── */
    let mainCamera: Camera | null = null;
    const shadow = ace.sun.shadow as unknown as { getCamera?(i: number): Camera; splitLambda?: number; fade?: number };
    const cascadeOf = (cam: Camera): number => {
      if (typeof shadow.getCamera !== 'function') return -1;
      for (let i = 0; i < MAX_CASCADES; i++) if (shadow.getCamera(i) === cam) return i;
      return -1;
    };
    const geometries: BufferGeometry[] = [];
    const viewMeshes: InstancedMesh[] = [];
    const allMeshes: InstancedMesh[] = [];

    const geometryFor = (attrs: GeoAttrs, b: Batch): BufferGeometry => {
      const geo = new BufferGeometry();
      for (const [name, attr] of Object.entries(attrs.attributes)) geo.setAttribute(name, attr);
      geo.setAttribute('iFitA', b.fitA);
      geo.setAttribute('iFitB', b.fitB);
      geo.setAttribute('iFade', b.fade);
      geo.setIndex(attrs.index);
      geometries.push(geo);
      return geo;
    };
    const makeBatch = (cap: number, withColor: boolean): Batch => {
      const dyn = (n: number) => new InstancedBufferAttribute(new Float32Array(cap * n), n).setUsage(35048 /* DynamicDrawUsage */);
      return {
        matrix: dyn(16), fitA: dyn(4), fitB: dyn(4), color: withColor ? dyn(3) : null, fade: dyn(1), count: 0,
        ids: new Int32Array(cap).fill(-1), lo: Infinity, hi: -1, fadeLo: Infinity, fadeHi: -1,
        min: new Vector3(), max: new Vector3(), wood: null, leaves: null,
      };
    };
    type Role = { kind: 'view' } | { kind: 'cascade'; index: number } | { kind: 'mirror' };
    const makeMesh = (g: TreeGroup, b: Batch, level: number, kind: 'bark' | 'leaves', role: Role, name: string): InstancedMesh | null => {
      const attrs = attrsAt(g, level, kind);
      if (!attrs) return null;
      const mat = materials.get(g.species)!;
      const pair = kind === 'bark' ? mat.bark : mat.leaf!;
      const m = new InstancedMesh(geometryFor(attrs, b), pair.material, b.matrix.count);
      m.instanceMatrix = b.matrix;
      if (kind === 'leaves' && b.color) m.instanceColor = b.color;
      m.customDepthMaterial = pair.depth;
      m.name = name;
      m.count = 0;
      m.visible = false;
      m.boundingSphere = new Sphere();
      if (role.kind === 'cascade') {
        const index = role.index;
        m.castShadow = true;
        m.receiveShadow = false;
        // Shadow only, and only in its own cascade.
        m.onBeforeShadow = (_r, _o, _c, shadowCamera) => {
          const k = cascadeOf(shadowCamera);
          m.count = k < 0 || k === index ? b.count : 0;
        };
        m.onBeforeRender = () => {
          m.count = 0;
        };
      } else {
        m.castShadow = false;
        m.receiveShadow = true;
        const forMain = role.kind === 'view';
        m.onBeforeRender = (_r, _s, camera) => {
          m.count = (camera === mainCamera) === forMain ? b.count : 0;
        };
        if (forMain) {
          viewMeshes.push(m);
          m.renderOrder = LEVEL_ORDER_STEP * level;
        }
      }
      allMeshes.push(m);
      root.add(m);
      return m;
    };

    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const cap = members[gi];
      const v = treeVariant(ez, g.species, g.variant);
      const hasLeaves = !!materials.get(g.species)!.leaf;
      const level = (lod: LodGeometry) => ({ wood: lod.wood ? woodAttributes(lod.wood) : null, leaves: lod.leaves && hasLeaves ? leafAttributes(lod.leaves) : null });
      g.levels = [...v.lods.map(level), level(v.shadow)];
      const tag = `ace-tree-${g.species}-${g.variant}`;
      for (let l = 0; l < DISPLAY; l++) {
        const b = makeBatch(cap, hasLeaves);
        b.wood = makeMesh(g, b, l, 'bark', { kind: 'view' }, `${tag}-lod${l}-bark`);
        b.leaves = makeMesh(g, b, l, 'leaves', { kind: 'view' }, `${tag}-lod${l}-leaves`);
        g.view.push(b);
      }
      for (let k = 0; k < MAX_CASCADES; k++) {
        const b = makeBatch(cap, false);
        b.wood = makeMesh(g, b, SHADOW_LEVEL, 'bark', { kind: 'cascade', index: k }, `${tag}-cascade${k}-bark`);
        b.leaves = makeMesh(g, b, SHADOW_LEVEL, 'leaves', { kind: 'cascade', index: k }, `${tag}-cascade${k}-leaves`);
        g.cascade.push(b);
        g.cascadeLevel.push(SHADOW_LEVEL);
      }
      const mb = makeBatch(cap, hasLeaves);
      mb.wood = makeMesh(g, mb, MIRROR_LEVEL, 'bark', { kind: 'mirror' }, `${tag}-mirror-bark`);
      mb.leaves = makeMesh(g, mb, MIRROR_LEVEL, 'leaves', { kind: 'mirror' }, `${tag}-mirror-leaves`);
      g.mirror = mb;
    }
    // Cascade meshes swap geometry when a tier change moves their texels across a threshold.
    const swapGeometry = new Map<string, BufferGeometry>();
    const setCascadeLevel = (g: TreeGroup, k: number, level: number) => {
      if (g.cascadeLevel[k] === level) return;
      g.cascadeLevel[k] = level;
      const b = g.cascade[k];
      for (const [m, kind] of [[b.wood, 'bark'], [b.leaves, 'leaves']] as const) {
        if (!m) continue;
        const attrs = attrsAt(g, level, kind);
        if (!attrs) continue;
        const key = `${g.species}:${g.variant}:${k}:${kind}:${level}`;
        let geo = swapGeometry.get(key);
        if (!geo) swapGeometry.set(key, (geo = geometryFor(attrs, b)));
        m.geometry = geo;
      }
    };
    disposers.push(() => {
      for (const geo of geometries) geo.dispose();
      for (const m of allMeshes) m.dispose();
    });

    const water = world ? waterMap(world) : NO_WATER;

    /* ── Binning ── */
    const frustum = new Frustum();
    const projView = new Matrix4();
    const sphere = new Sphere();
    const lastPos = new Vector3(Infinity, 0, 0);
    const lastDir = new Vector3();
    const camDir = new Vector3();
    const shadowDir = new Vector3();
    const cascades = createCascades();
    const pick: LodPick = { level: 0, fade: 0 };
    const streak: Streak = { ax: 0, az: 0, ex: 0, ez: 0, by: 0, za: 0, ze: 0, ext: 0 };
    let visibleCount = 0;
    const perLod = new Array<number>(DISPLAY).fill(0);
    const cascadeCount = new Array<number>(MAX_CASCADES).fill(0);
    let lastFullDetail = -1;
    let lastCascades = -1;
    let lastFov = 0;
    let lastAspect = 0;
    let elapsed = 0;
    // The sun only moves when the environment changes; asking each re-bin would allocate.
    const sunDir = ace.sunDirection();
    const offEnv = ace.onEnvironmentChange(() => {
      const d = ace.sunDirection();
      sunDir.x = d.x;
      sunDir.y = d.y;
      sunDir.z = d.z;
      lastPos.set(Infinity, 0, 0);
    });
    disposers.push(offEnv);

    const push = (b: Batch, i: number, fade: number) => {
      const k = b.count++;
      // A slot that already holds this tree holds its matrix, fit, and color too.
      if (b.ids[k] !== i) {
        b.ids[k] = i;
        if (k < b.lo) b.lo = k;
        if (k > b.hi) b.hi = k;
        const ma = b.matrix.array as Float32Array;
        for (let j = 0; j < 16; j++) ma[k * 16 + j] = mats[i * 16 + j];
        const fa = b.fitA.array as Float32Array;
        const fb = b.fitB.array as Float32Array;
        for (let j = 0; j < 4; j++) {
          fa[k * 4 + j] = fitA[i * 4 + j];
          fb[k * 4 + j] = fitB[i * 4 + j];
        }
        if (b.color) {
          const ca = b.color.array as Float32Array;
          ca[k * 3] = colors[i * 3];
          ca[k * 3 + 1] = colors[i * 3 + 1];
          ca[k * 3 + 2] = colors[i * 3 + 2];
        }
      }
      const fd = b.fade.array as Float32Array;
      if (fd[k] !== fade) {
        fd[k] = fade;
        if (k < b.fadeLo) b.fadeLo = k;
        if (k > b.fadeHi) b.fadeHi = k;
      }
      const r = radius[i];
      const x = center[i * 3];
      const y = center[i * 3 + 1];
      const z = center[i * 3 + 2];
      if (x - r < b.min.x) b.min.x = x - r;
      if (y - r < b.min.y) b.min.y = y - r;
      if (z - r < b.min.z) b.min.z = z - r;
      if (x + r > b.max.x) b.max.x = x + r;
      if (y + r > b.max.y) b.max.y = y + r;
      if (z + r > b.max.z) b.max.z = z + r;
    };
    const reset = (b: Batch) => {
      b.count = 0;
      b.lo = b.fadeLo = Infinity;
      b.hi = b.fadeHi = -1;
      b.min.set(Infinity, Infinity, Infinity);
      b.max.set(-Infinity, -Infinity, -Infinity);
    };
    const upload = (attr: InstancedBufferAttribute | null, lo: number, hi: number) => {
      if (!attr) return;
      const start = lo * attr.itemSize;
      const end = (hi + 1) * attr.itemSize;
      // A range still waiting for a draw (a re-bin on a frame that drew nothing of this batch) is
      // widened, not replaced: three uploads pending ranges only when the attribute is next drawn.
      const r = attr.updateRanges[0];
      if (r) {
        const e = Math.max(r.start + r.count, end);
        r.start = Math.min(r.start, start);
        r.count = e - r.start;
      } else attr.addUpdateRange(start, end - start);
      attr.needsUpdate = true;
    };
    const finish = (b: Batch, fade: boolean) => {
      const n = b.count;
      // Only the slots this re-bin changed go to the GPU; the rest are as they were.
      const hi = Math.min(b.hi, n - 1);
      if (b.lo <= hi) {
        upload(b.matrix, b.lo, hi);
        upload(b.fitA, b.lo, hi);
        upload(b.fitB, b.lo, hi);
        upload(b.color, b.lo, hi);
      }
      const fhi = Math.min(b.fadeHi, n - 1);
      if (fade && b.fadeLo <= fhi) upload(b.fade, b.fadeLo, fhi);
      for (const m of [b.wood, b.leaves]) {
        if (!m) continue;
        m.count = n;
        m.visible = n > 0;
        if (n > 0) {
          const bs = m.boundingSphere!;
          bs.center.addVectors(b.min, b.max).multiplyScalar(0.5);
          bs.radius = b.max.distanceTo(b.min) * 0.5;
        }
      }
    };

    const rebin = (camera: PerspectiveCamera) => {
      mainCamera = camera;
      camera.updateMatrixWorld();
      projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projView);
      const q = ace.quality();
      const r0 = q.treeFullDetailM;
      const shadowDist = q.shadows.distance;
      fitCascades({
        near: camera.near, far: camera.far, fov: camera.fov, aspect: camera.aspect,
        cascades: q.shadows.cascades, distance: shadowDist, mapSize: q.shadows.mapSize,
        lambda: shadow.splitLambda ?? 0.7, fade: shadow.fade ?? 0.12,
      }, SHADOW_LEVEL, cascades);
      const nc = cascades.count;
      for (let k = 0; k < nc; k++) for (const g of groups) setCascadeLevel(g, k, cascades.level[k]);
      lastFullDetail = r0;
      lastCascades = nc;
      lastFov = camera.fov;
      lastAspect = camera.aspect;
      const sun = sunDir;
      // Shadows fall away from the sun; their length grows as the sun drops (8 heights at about 7°).
      shadowDir.set(-sun.x, 0, -sun.z);
      const horiz = shadowDir.length();
      if (horiz > 1e-4) shadowDir.divideScalar(horiz);
      const reach = Math.min(8, horiz / Math.max(0.12, sun.y));
      const cp = camera.position;
      water.prepare(cp);
      camera.getWorldDirection(camDir);
      const fx = camDir.x;
      const fy = camDir.y;
      const fz = camDir.z;
      for (const g of groups) {
        for (const b of g.view) reset(b);
        for (const b of g.cascade) reset(b);
        reset(g.mirror);
      }
      visibleCount = 0;
      perLod.fill(0);
      cascadeCount.fill(0);
      // From near the ground, scenery past this is behind the wood and the fog; from above it shows.
      // Cheaper tiers (shorter full detail) see less of it from the ground.
      const groundReach = Math.min(SCENERY_REACH_MAX_M, Math.max(SCENERY_REACH_MIN_M, 1.25 * r0));
      const lift = Math.max(0, cp.y - groundY);
      const sceneryReach = groundReach + SCENERY_REACH_PER_M * lift;
      // Tiers that reach past the shortest reach thin the far scenery out from the ground, down to
      // SCENERY_THIN of it at the reach; a camera above the wood sees all of it.
      const thin = SCENERY_THIN * Math.min(1, (groundReach - SCENERY_REACH_MIN_M) / (SCENERY_REACH_MAX_M - SCENERY_REACH_MIN_M)) * Math.max(0, 1 - lift / 15);
      for (let i = 0; i < binned; i++) {
        const cx = center[i * 3];
        const cy = center[i * 3 + 1];
        const cz = center[i * 3 + 2];
        const rad = radius[i];
        const dx = cx - cp.x;
        const dy = cy - cp.y;
        const dz = cz - cp.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) - rad * 0.5;
        if (i >= sceneryFrom && (dist > sceneryReach || keep[i] < thin * Math.min(1, Math.max(0, (dist - SCENERY_THIN_FROM_M) / (groundReach - SCENERY_THIN_FROM_M))))) continue;
        const h = height[i];
        const len = h * reach;
        sphere.center.set(cx, cy, cz);
        sphere.radius = rad;
        const seen = frustum.intersectsSphere(sphere);
        // Past this, neither the tree nor its shadow reaches a cascade.
        const castable = i < sceneryFrom && dist - len <= shadowDist + rad;
        // The mirror camera sees what the view would see of the tree's image below the water.
        const mirrorLevel = water.level();
        let mirrored = false;
        if (mirrorLevel !== null && i < sceneryFrom) {
          sphere.center.set(cx, 2 * mirrorLevel - cy, cz);
          sphere.radius = rad;
          mirrored = frustum.intersectsSphere(sphere) && water.reflects(cp, cx, cy - h * 0.5, cz, h, crown[i]);
        }
        if (!seen && !castable && !mirrored) continue;
        const g = groups[groupOf[i]];
        if (seen) {
          visibleCount++;
          pickLod(dist * lodScale[i], r0, DISPLAY, pick);
          let l = pick.level;
          let f = pick.fade;
          if (opts.forceLod !== undefined) {
            l = Math.max(0, Math.min(DISPLAY - 1, opts.forceLod));
            f = 0;
          }
          perLod[f > 0.5 ? l + 1 : l]++;
          // At either end of the band one copy draws whole and the other not at all.
          if (f < 0.98) push(g.view[l], i, f > 0.02 ? f : 0);
          if (f > 0.02) push(g.view[l + 1], i, f < 0.98 ? -f : 0);
        }
        if (mirrored) push(g.mirror, i, 0);
        if (!castable) continue;
        // The tree's shadow on the ground, from under the crown's bottom out to the tip.
        const z = dx * fx + dy * fy + dz * fz;
        const by = cy - 0.5 * h;
        const s0 = canopyBottom[i] * reach;
        streak.ax = cx + shadowDir.x * s0;
        streak.az = cz + shadowDir.z * s0;
        streak.ex = cx + shadowDir.x * len;
        streak.ez = cz + shadowDir.z * len;
        streak.by = by;
        streak.za = (streak.ax - cp.x) * fx + (by - cp.y) * fy + (streak.az - cp.z) * fz;
        streak.ze = (streak.ex - cp.x) * fx + (by - cp.y) * fy + (streak.ez - cp.z) * fz;
        streak.ext = crown[i] + 0.5 * h * Math.abs(fy);
        for (let k = 0; k < nc; k++) {
          if (h < cascades.minHeight[k] || !castsInto(frustum, sphere, seen, z, streak, cascades.lo[k], cascades.hi[k])) continue;
          push(g.cascade[k], i, 0);
          cascadeCount[k]++;
        }
      }
      for (const g of groups) {
        for (const b of g.view) finish(b, true);
        for (const b of g.cascade) finish(b, false);
        finish(g.mirror, false);
      }
      lastPos.copy(cp);
      lastDir.copy(camDir);
    };

    const stats = (): TreeSystemStats => {
      let vis = 0;
      for (const m of viewMeshes) if (m.visible) vis++;
      return { trees: N, visible: visibleCount, perLod: [...perLod], meshes: viewMeshes.length, visibleMeshes: vis, cascades: cascadeCount.slice(0, Math.max(0, lastCascades)) };
    };
    jobEnd('build: trees', buildJob);
    // For debug scenes that only reach the scene graph.
    root.userData.aceStats = stats;
    root.userData.aceRebin = rebin;
    root.userData.aceScenery = (on: boolean) => { binned = on ? N : sceneryFrom; };
    root.userData.aceCamera = () => mainCamera;

    let disposed = false;
    return {
      object: root,
      wind,
      update(dt, camera, w) {
        if (disposed) return;
        elapsed += dt;
        wind.uAceTime.value = elapsed;
        const dir = wind.uAceWind.value;
        const hx = Math.sin(w.heading);
        const hz = -Math.cos(w.heading);
        dir.set(hx, hz, Math.min(2.5, w.speed / 10), Math.min(1, Math.max(0, w.gust)));
        mainCamera = camera;
        camera.getWorldDirection(camDir);
        const q = ace.quality();
        const moved = camera.position.distanceToSquared(lastPos) > 0.25 || camDir.dot(lastDir) < 0.9995
          || lastFullDetail !== q.treeFullDetailM || lastCascades !== q.shadows.cascades || lastFov !== camera.fov || lastAspect !== camera.aspect;
        if (moved) {
          const j = jobStart();
          rebin(camera);
          jobEnd('instance update', j);
        }
      },
      rebin,
      stats,
      dispose() {
        if (disposed) return;
        disposed = true;
        root.removeFromParent();
        for (const d of disposers.splice(0)) d();
        for (const r of refs.splice(0)) r.release();
      },
    };
  } catch (err) {
    for (const d of disposers.splice(0)) d();
    for (const r of refs.splice(0)) r.release();
    throw err;
  }
}

/** A level's attributes, or the nearest finer level's when it has none of this kind. */
function attrsAt(g: TreeGroup, level: number, kind: 'bark' | 'leaves'): GeoAttrs | null {
  const pick = (l: number) => (kind === 'bark' ? g.levels[l]?.wood : g.levels[l]?.leaves) ?? null;
  const own = pick(level);
  if (own) return own;
  for (let l = Math.min(level, DISPLAY - 1); l >= 0; l--) {
    const a = pick(l);
    if (a) return a;
  }
  return null;
}

function woodAttributes(w: NonNullable<LodGeometry['wood']>): GeoAttrs {
  return {
    attributes: {
      position: new BufferAttribute(w.position, 3),
      normal: new BufferAttribute(w.normal, 3),
      uv: new BufferAttribute(w.uv, 2),
      aCenter: new BufferAttribute(w.center, 3),
      aWood: new BufferAttribute(w.wood, 2),
    },
    index: new BufferAttribute(w.index, 1),
  };
}

function leafAttributes(l: NonNullable<LodGeometry['leaves']>): GeoAttrs {
  const rgb = new Float32Array(l.shade.length * 3);
  for (let i = 0; i < l.shade.length; i++) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = l.shade[i];
  return {
    attributes: {
      position: new BufferAttribute(l.position, 3),
      normal: new BufferAttribute(l.normal, 3),
      uv: new BufferAttribute(l.uv, 2),
      aCenter: new BufferAttribute(l.center, 3),
      color: new BufferAttribute(rgb, 3),
    },
    index: new BufferAttribute(l.index, 1),
  };
}

function hash(x: number): number {
  const s = Math.sin(x * 12.9898) * 43758.5453;
  return s - Math.floor(s);
}
