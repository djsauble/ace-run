/**
 * Getting a built hole ready to draw before it is shown, so its first frames do not stall: every
 * program it needs is compiled in parallel (KHR_parallel_shader_compile) for the main pass and the
 * sun's shadow maps, its textures are uploaded, and its buffers go up in small draws into a tiny
 * target, all a slice at a time (pace.ts). Programs compiled during a round are kept until it ends,
 * so a later hole, a deer that walks on, or a disc thrown for the first time finds its program
 * already made instead of compiling it mid-frame.
 */
import {
  BackSide, DoubleSide, FrontSide, MeshDepthMaterial, WebGLRenderTarget, type BufferGeometry, type Camera, type InstancedMesh, type Material,
  type Mesh, type Object3D, type PixelFormat, type Scene, type Side, type Texture, type WebGLRenderer,
} from 'three';
import { jobEnd, jobStart, JOBS_ON } from './jobs';
import { nextFrame, pace, paceDue } from './pace';

/** Most meshes drawn in one warm-up draw; the count grows to this while draws stay cheap. */
const MAX_WARM_BATCH = 16;

interface ProgramLike {
  usedTimes: number;
  cacheKey: string;
  destroy(): void;
  isReady(): boolean;
  getUniforms(): unknown;
}

export interface Preparer {
  /** Compile `root`'s programs (main pass and shadow casters) and upload its textures and buffers. */
  prepare(root: Object3D): Promise<void>;
  /** Keep every program made so far until releasePrograms. */
  keepPrograms(): void;
  /** Let kept programs go; any no material uses any more is deleted. */
  releasePrograms(): void;
}

/** The shadow pass's side for a material's side (WebGLShadowMap, PCF). */
const SHADOW_SIDE: Record<number, Side> = { [FrontSide]: BackSide, [BackSide]: FrontSide, [DoubleSide]: DoubleSide };

type DepthSource = Material & {
  map?: Texture | null;
  alphaMap?: Texture | null;
  alphaTest: number;
  alphaToCoverage: boolean;
  displacementMap?: Texture | null;
  displacementScale?: number;
  displacementBias?: number;
  shadowSide: Side | null;
  wireframe?: boolean;
};

/** Anything a draw compiles a program for. */
type Drawable = Object3D & { material: Material | Material[] | null; geometry: BufferGeometry; isMesh?: boolean };

const isDrawable = (o: Object3D): o is Drawable => {
  const x = o as { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean; material?: unknown };
  return !!x.material && !!(x.isMesh || x.isLine || x.isPoints || x.isSprite);
};

/**
 * What a program depends on besides its material and the scene (WebGLPrograms.getParameters): two
 * drawables with the same material and key get the same program, so one compile serves both.
 * Skinned and batched meshes always compile.
 */
function drawKey(o: Drawable, m: Material): string | null {
  const x = o as unknown as { isSkinnedMesh?: boolean; isBatchedMesh?: boolean; isInstancedMesh?: boolean; isPoints?: boolean; instanceColor?: unknown; morphTexture?: unknown };
  if (x.isSkinnedMesh || x.isBatchedMesh) return null;
  const g = o.geometry;
  let k = `${m.id}|${x.isInstancedMesh ? 1 + (x.instanceColor ? 2 : 0) + (x.morphTexture ? 4 : 0) : 0}|${x.isPoints ? 1 : 0}|`;
  for (const a in g.attributes) k += `${a}${(g.attributes[a] as { itemSize: number }).itemSize},`;
  k += '|';
  for (const a in g.morphAttributes) k += `${a},`;
  return k;
}

export function createPreparer(three: WebGLRenderer, scene: Scene, camera: Camera, target: () => WebGLRenderTarget): Preparer {
  const kept = new Set<ProgramLike>();
  const programs = (): ProgramLike[] => (three.info.programs ?? []) as unknown as ProgramLike[];

  const keepPrograms = () => {
    for (const p of programs()) {
      if (kept.has(p)) continue;
      kept.add(p);
      p.usedTimes++;
    }
  };

  const releasePrograms = () => {
    const list = programs();
    for (const p of kept) {
      if (--p.usedTimes > 0) continue;
      // As WebGLPrograms.releaseProgram does for a program nothing uses.
      const i = list.indexOf(p);
      if (i >= 0) {
        list[i] = list[list.length - 1];
        list.pop();
      }
      p.destroy();
    }
    kept.clear();
  };

  /**
   * The material the shadow pass would draw a caster with, set up as it would set it. A custom depth
   * material is the caster's own; otherwise a stand-in that compiles to the same program as the
   * shadow pass's own depth material (MeshDepthMaterial, cloned when the material cuts out).
   */
  const depthFor = (m: DepthSource, custom: Material | undefined, made: Material[]): Material => {
    let d = custom as (MeshDepthMaterial & DepthSource) | undefined;
    if (!d) {
      d = new MeshDepthMaterial() as MeshDepthMaterial & DepthSource;
      made.push(d);
    }
    d.visible = m.visible;
    d.wireframe = m.wireframe ?? false;
    d.side = m.shadowSide !== null ? m.shadowSide : SHADOW_SIDE[m.side];
    d.alphaMap = m.alphaMap ?? null;
    d.alphaTest = m.alphaToCoverage === true ? 0.5 : m.alphaTest;
    d.map = m.map ?? null;
    d.clipShadows = m.clipShadows;
    d.clippingPlanes = m.clippingPlanes;
    d.clipIntersection = m.clipIntersection;
    d.displacementMap = m.displacementMap ?? null;
    d.displacementScale = m.displacementScale ?? 1;
    d.displacementBias = m.displacementBias ?? 0;
    return d;
  };

  /**
   * Compile the programs of `some` (drawables under `root`) with the scene's own render target bound,
   * so they match the pass that draws them: every other drawable under root goes without a material
   * for the call. `depth` compiles them as the shadow pass draws them instead. All synchronous: no
   * frame sees a swapped material.
   */
  const compileSome = (root: Object3D, some: Drawable[], depth: boolean, materials: Set<Material>, made: Material[]): void => {
    const only = new Set<Object3D>(some);
    const stash: [Drawable, Material | Material[] | null][] = [];
    root.traverse((o) => {
      if (!isDrawable(o)) return;
      stash.push([o, o.material]);
      if (!only.has(o)) o.material = null;
      else if (depth) {
        const m = o.material!;
        const custom = (o as Mesh).customDepthMaterial;
        o.material = Array.isArray(m) ? m.map((x) => depthFor(x as DepthSource, custom, made)) : depthFor(m as DepthSource, custom, made);
      }
    });
    // The shadow pass draws with an empty scene: no fog.
    const fog = scene.fog;
    if (depth) scene.fog = null;
    const prev = three.getRenderTarget();
    three.setRenderTarget(target());
    try {
      for (const m of three.compile(root, camera, scene) as Set<Material>) materials.add(m);
    } finally {
      three.setRenderTarget(prev);
      scene.fog = fog;
      for (const [o, m] of stash) o.material = m;
    }
  };

  /** Compile root's programs a slice at a time, then wait until the driver has them all. */
  const compileAll = async (root: Object3D): Promise<void> => {
    const main: Drawable[] = [];
    const casters: Drawable[] = [];
    const seen = new Set<string>();
    const seenDepth = new Set<string>();
    root.traverse((o) => {
      if (!isDrawable(o)) return;
      const ms = Array.isArray(o.material) ? o.material : [o.material!];
      let fresh = false;
      let freshDepth = false;
      for (const m of ms) {
        const k = drawKey(o, m);
        if (k === null || !seen.has(k)) fresh = true;
        if (k !== null) seen.add(k);
        if (o.isMesh && o.castShadow) {
          const custom = (o as Mesh).customDepthMaterial;
          // A stand-in's program follows the source material's side, maps, and cut-out.
          const dk = k === null ? null : `${custom ? `c${custom.id}` : 'd'}|${k}`;
          if (dk === null || !seenDepth.has(dk)) freshDepth = true;
          if (dk !== null) seenDepth.add(dk);
        }
      }
      if (fresh) main.push(o);
      if (freshDepth) casters.push(o);
    });
    const materials = new Set<Material>();
    const made: Material[] = [];
    for (const [list, depth] of [[main, false], [casters, true]] as const) {
      for (let i = 0; i < list.length;) {
        await pace();
        const j = jobStart();
        // One at a time while each makes a program; the budget check comes after each.
        do {
          compileSome(root, [list[i++]], depth, materials, made);
        } while (i < list.length && !paceDue());
        jobEnd('prepare: compile', j);
      }
    }
    // As compileAsync waits: each program asked once a frame until the driver says it is linked.
    const ready: ProgramLike[] = [];
    for (const m of materials) {
      const p = (three.properties.get(m) as { currentProgram?: ProgramLike }).currentProgram;
      if (p && !ready.includes(p)) ready.push(p);
    }
    const waiting = new Set(ready);
    while (waiting.size) {
      for (const p of waiting) if (p.isReady()) waiting.delete(p);
      if (waiting.size) await nextFrame();
    }
    keepPrograms();
    for (const m of made) m.dispose();
    // A program's first use reads its logs and its uniforms' locations, calls that wait for the GPU
    // process to finish everything sent before them. Here a few a frame, so no draw waits on them.
    for (let i = 0; i < ready.length;) {
      await pace();
      const j = jobStart();
      do {
        ready[i++].getUniforms();
      } while (i < ready.length && !paceDue());
      jobEnd('prepare: first use', j);
    }
  };

  const texturesOf = (root: Object3D): Texture[] => {
    const seen = new Set<Texture>();
    const add = (v: unknown) => {
      if (v && typeof v === 'object' && (v as Texture).isTexture) seen.add(v as Texture);
      else if (Array.isArray(v)) for (const x of v) add(x);
    };
    const mats = new Set<Material>();
    root.traverse((o) => {
      const m = (o as Mesh).material;
      if (Array.isArray(m)) for (const x of m) mats.add(x);
      else if (m) mats.add(m);
      const cd = (o as Mesh).customDepthMaterial;
      if (cd) mats.add(cd);
    });
    for (const m of mats) {
      for (const k of Object.keys(m)) add((m as unknown as Record<string, unknown>)[k]);
      const u = (m as unknown as { uniforms?: Record<string, { value: unknown }> }).uniforms;
      if (u) for (const k of Object.keys(u)) add(u[k]?.value);
      // The uniforms a compile made, with any a material adds in onBeforeCompile.
      const pu = (three.properties.get(m) as { uniforms?: Record<string, { value: unknown }> }).uniforms;
      if (pu) for (const k of Object.keys(pu)) add(pu[k]?.value);
    }
    return [...seen];
  };

  const noop = () => {};
  let warmTarget: WebGLRenderTarget | null = null;

  /**
   * Upload the buffers of `meshes` (vertices, indices, instance data) as a draw would, into a tiny
   * target like the scene's, a few meshes a draw until this frame's share is spent. Each mesh drawn
   * shows, uncullable, drawing one triangle of one instance, with its own draw hooks (which would set
   * counts or render a mirror) held off; everything else under root and the rest of the scene but
   * its lights stay hidden, so the programs used are the ones compiled for the real frame. Returns
   * the index of the first mesh not drawn.
   */
  const warmSlice = (root: Object3D, meshes: Mesh[], from: number, batch: { n: number }): number => {
    // Drawn the way the scene pass draws (format, depth, samples), so whatever the driver builds
    // per target for a program is built for the real one.
    const real = target();
    if (!warmTarget || warmTarget.samples !== real.samples || warmTarget.texture.type !== real.texture.type || warmTarget.texture.format !== real.texture.format) {
      warmTarget?.dispose();
      warmTarget = new WebGLRenderTarget(4, 4, {
        type: real.texture.type, format: real.texture.format as PixelFormat, samples: real.samples, depthBuffer: real.depthBuffer, stencilBuffer: real.stencilBuffer,
      });
    }
    const restore: (() => void)[] = [];
    const set = <T extends object, K extends keyof T>(o: T, k: K, v: T[K]) => {
      const old = o[k];
      if (old === v) return;
      o[k] = v;
      restore.push(() => {
        o[k] = old;
      });
    };
    if (root !== scene) {
      for (const c of scene.children) {
        if (c === root || !c.visible) continue;
        let lit = false;
        c.traverse((o) => {
          if ((o as { isLight?: boolean }).isLight) lit = true;
        });
        if (!lit) set(c, 'visible', false);
      }
    }
    const added = root !== scene && !root.parent;
    if (added) scene.add(root);
    root.traverse((o) => {
      if (isDrawable(o) && o.visible) set(o, 'visible', false);
    });
    // Matrices do not matter to a draw that only uploads, and updating the whole scene's for each
    // draw would cost more than the draws.
    set(scene, 'matrixWorldAutoUpdate', false);
    set(three.shadowMap, 'needsUpdate', false);
    const prev = three.getRenderTarget();
    let i = from;
    try {
      three.setRenderTarget(warmTarget);
      while (i < meshes.length) {
        const t0 = performance.now();
        const end = Math.min(meshes.length, i + batch.n);
        for (let k = i; k < end; k++) {
          const m = meshes[k];
          for (let o: Object3D | null = m.parent; o && o !== scene; o = o.parent) set(o, 'visible', true);
          m.visible = true;
          set(m, 'frustumCulled', false);
          set(m, 'onBeforeRender', noop);
          set(m, 'onAfterRender', noop);
          // One triangle of one instance: enough that the driver builds what it needs to draw this
          // program into a target like the scene's, too little to cost anything on the GPU.
          if ((m as InstancedMesh).isInstancedMesh) {
            const im = m as InstancedMesh;
            set(im, 'count', Math.min(1, im.instanceMatrix.count));
          }
          set(m.geometry.drawRange, 'count', 3);
        }
        three.render(scene, camera);
        const ms = performance.now() - t0;
        if (JOBS_ON && ms > 10) {
          const detail = meshes.slice(i, end).map((m) => `${m.name}:${m.geometry.attributes.position?.count ?? 0}v:${m.geometry.index?.count ?? 0}i`);
          performance.measure('prepare: slow upload', { start: t0, end: performance.now(), detail });
        }
        for (let k = i; k < end; k++) meshes[k].visible = false;
        i = end;
        // More meshes a draw while draws are cheap, fewer when one was not.
        batch.n = ms < 1 ? Math.min(MAX_WARM_BATCH, batch.n * 2) : ms > 2 ? Math.max(1, batch.n >> 1) : batch.n;
        if (paceDue()) break;
      }
    } finally {
      three.setRenderTarget(prev);
      for (let k = restore.length - 1; k >= 0; k--) restore[k]();
      if (added) scene.remove(root);
    }
    return i;
  };

  return {
    async prepare(root) {
      await compileAll(root);

      // Textures, a few a frame, each image decoded off the main thread first: uploading a JPEG
      // that is not decoded yet decodes it on the spot.
      const list = texturesOf(root);
      await Promise.all(list.map((t) => {
        const img = t.image as HTMLImageElement | null;
        return typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement ? img.decode().catch(() => undefined) : null;
      }));
      for (let i = 0; i < list.length;) {
        await pace();
        const j = jobStart();
        do {
          const t = list[i++];
          const u0 = JOBS_ON ? performance.now() : 0;
          three.initTexture(t);
          if (JOBS_ON && performance.now() - u0 > 10) {
            const img = t.image as { width?: number; height?: number; depth?: number } | null;
            performance.measure('prepare: slow upload', { start: u0, end: performance.now(), detail: [`${t.name || t.constructor.name} ${img?.width}x${img?.height}x${img?.depth ?? 1} mips:${t.generateMipmaps}`] });
          }
        } while (i < list.length && !paceDue());
        jobEnd('prepare: texture upload', j);
      }

      // Buffers, a few meshes a draw.
      const meshes: Mesh[] = [];
      root.traverse((o) => {
        if ((o as Mesh).isMesh) meshes.push(o as Mesh);
      });
      const batch = { n: 1 };
      for (let i = 0; i < meshes.length;) {
        await pace();
        const j = jobStart();
        i = warmSlice(root, meshes, i, batch);
        jobEnd('prepare: buffer upload', j);
      }
    },
    keepPrograms,
    releasePrograms,
  };
}
