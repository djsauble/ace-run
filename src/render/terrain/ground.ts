/**
 * The ground: one mesh on the 1 m grid, and a coarse skirt from its edge out to about 850 m so the
 * world never ends in a cliff. Both share one splat material.
 */
import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  Mesh,
  MeshStandardMaterial,
  RGBAFormat,
  UnsignedByteType,
  Vector3,
  Vector4,
  type DataArrayTexture,
  type IUniform,
} from 'three';
import type { HoleWorld, ThemeId, Vec2 } from '../../core/types';
import { SLOT_COUNT, SLOTS, THEME_GROUND, SETS, skirtRings, type SetId, type ThemeGround } from './layers';
import {
  GROUND_AO,
  GROUND_DEBUG,
  GROUND_FOG,
  GROUND_FRAGMENT_MAIN,
  GROUND_FRAGMENT_PARS,
  GROUND_NORMAL,
  GROUND_ROUGHNESS,
  GROUND_SPECULAR,
  GROUND_VERTEX,
  GROUND_VERTEX_PARS,
} from './groundShader';
import type { MarshField } from './marsh';
import type { SplatData } from './splat';

const CORNER_STEPS = 12;

export interface SeaInfo {
  level: number;
  polygon: Vec2[];
  /** A thinned outline for far distance tests. */
  coarse?: Vec2[];
}

/** Height for skirt vertices: the world's function, kept under the sea where the generator stopped carving. */
export function skirtHeight(world: HoleWorld, sea: SeaInfo | null, x: number, z: number): number {
  const h = world.heightAt(x, z);
  if (!sea) return h;
  const b = world.bounds;
  const beyond = Math.max(b.minX - 110 - x, x - b.maxX - 110, b.minZ - 110 - z, z - b.maxZ - 110);
  if (beyond <= 0) return h;
  const k = Math.min(1, beyond / 30);
  // A beach slope across the coastline: under the sea inside, above it outside, so no hollow
  // past the carving dips below the sea plane and no coast forms a wall.
  const d = signedDistance(x, z, sea.coarse ?? sea.polygon);
  const t = Math.min(1, Math.max(0, (d + 30) / 60));
  const shore = sea.level - 3 + 3.6 * t * t * (3 - 2 * t);
  const target = d > 30 ? Math.max(h, sea.level + 0.6) : d < -30 ? Math.min(h, sea.level - 3) : shore;
  return h + (target - h) * k;
}

/** Distance to a polygon's outline, negative inside. */
function signedDistance(x: number, z: number, poly: Vec2[]): number {
  let best = Infinity;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const L2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / L2));
    const dx = a.x + ex * t - x;
    const dz = a.z + ez * t - z;
    best = Math.min(best, dx * dx + dz * dz);
  }
  const d = Math.sqrt(best);
  return inside ? -d : d;
}

/** Grid mesh: a vertex per node, normals from the heights, the diagonal from (c+1, r) to (c, r+1). */
export function buildGridGeometry(world: HoleWorld): BufferGeometry {
  const g = world.grid;
  const { cols, rows, cell } = g;
  const N = cols * rows;
  const pos = new Float32Array(N * 3);
  const nrm = new Float32Array(N * 3);
  const H = g.heights;
  const hAt = (c: number, r: number) => {
    if (c >= 0 && c < cols && r >= 0 && r < rows) return H[r * cols + c];
    return world.heightAt(g.originX + c * cell, g.originZ + r * cell);
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      pos[i * 3] = g.originX + c * cell;
      pos[i * 3 + 1] = H[i];
      pos[i * 3 + 2] = g.originZ + r * cell;
      const dx = (hAt(c + 1, r) - hAt(c - 1, r)) / (2 * cell);
      const dz = (hAt(c, r + 1) - hAt(c, r - 1)) / (2 * cell);
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      nrm[i * 3] = -dx * inv;
      nrm[i * 3 + 1] = inv;
      nrm[i * 3 + 2] = -dz * inv;
    }
  }
  const quads = (cols - 1) * (rows - 1);
  const idx = new Uint32Array(quads * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const cc = a + cols;
      const d = cc + 1;
      idx[k++] = a; idx[k++] = cc; idx[k++] = b;
      idx[k++] = b; idx[k++] = cc; idx[k++] = d;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(nrm, 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

/**
 * The skirt: rings around the bounds rectangle, each perimeter sample pushed out along its edge
 * normal (corners fan out). Ring 0 is the grid's own edge, so the seam shares vertices exactly.
 */
export function buildSkirtGeometry(world: HoleWorld, grid: BufferGeometry, sea: SeaInfo | null): BufferGeometry {
  const g = world.grid;
  const { cols, rows, cell } = g;
  const gridNrm = grid.getAttribute('normal') as BufferAttribute;
  type Sample = { c: number; r: number; dx: number; dz: number };
  const samples: Sample[] = [];
  const fan = (c: number, r: number, a0: number, a1: number) => {
    for (let s = 0; s <= CORNER_STEPS; s++) {
      const a = a0 + ((a1 - a0) * s) / CORNER_STEPS;
      samples.push({ c, r, dx: Math.sin(a), dz: -Math.cos(a) });
    }
  };
  // Walk the edge with the outside on the left: z = min edge going +x, x = max edge going +z, ...
  for (let c = 0; c < cols - 1; c++) samples.push({ c, r: 0, dx: 0, dz: -1 });
  fan(cols - 1, 0, 0, Math.PI / 2);
  for (let r = 1; r < rows - 1; r++) samples.push({ c: cols - 1, r, dx: 1, dz: 0 });
  fan(cols - 1, rows - 1, Math.PI / 2, Math.PI);
  for (let c = cols - 2; c > 0; c--) samples.push({ c, r: rows - 1, dx: 0, dz: 1 });
  fan(0, rows - 1, Math.PI, (3 * Math.PI) / 2);
  for (let r = rows - 2; r > 0; r--) samples.push({ c: 0, r, dx: -1, dz: 0 });
  fan(0, 0, (3 * Math.PI) / 2, 2 * Math.PI);

  // Rings in meters past the bounds. The fog curtain is opaque well before the last one.
  const SKIRT_RINGS = skirtRings(world.theme);
  const P = samples.length;
  const R = SKIRT_RINGS.length;
  const pos = new Float32Array(P * R * 3);
  const nrm = new Float32Array(P * R * 3);
  for (let k = 0; k < R; k++) {
    const d = SKIRT_RINGS[k];
    for (let j = 0; j < P; j++) {
      const s = samples[j];
      const x = g.originX + s.c * cell + s.dx * d;
      const z = g.originZ + s.r * cell + s.dz * d;
      const o = (k * P + j) * 3;
      pos[o] = x;
      pos[o + 2] = z;
      pos[o + 1] = k === 0 ? g.heights[s.r * cols + s.c] : skirtHeight(world, sea, x, z);
    }
  }
  // Normals from the mesh itself: along the ring crossed with outward.
  const at = (k: number, j: number, out: Vector3) => {
    const o = (k * P + ((j + P) % P)) * 3;
    return out.set(pos[o], pos[o + 1], pos[o + 2]);
  };
  const a = new Vector3();
  const b = new Vector3();
  const t = new Vector3();
  const r = new Vector3();
  for (let k = 0; k < R; k++) {
    for (let j = 0; j < P; j++) {
      const o = (k * P + j) * 3;
      if (k === 0) {
        const s = samples[j];
        const gi = s.r * cols + s.c;
        nrm[o] = gridNrm.getX(gi);
        nrm[o + 1] = gridNrm.getY(gi);
        nrm[o + 2] = gridNrm.getZ(gi);
        continue;
      }
      t.subVectors(at(k, j + 1, a), at(k, j - 1, b));
      r.subVectors(at(Math.min(R - 1, k + 1), j, a), at(k - 1, j, b));
      t.cross(r).normalize();
      if (!(t.y > 0)) t.set(0, 1, 0);
      nrm[o] = t.x;
      nrm[o + 1] = t.y;
      nrm[o + 2] = t.z;
    }
  }
  const idx = new Uint32Array(P * (R - 1) * 6);
  let n = 0;
  for (let k = 0; k < R - 1; k++) {
    for (let j = 0; j < P; j++) {
      const j1 = (j + 1) % P;
      const a = k * P + j;
      const b = k * P + j1;
      const c = (k + 1) * P + j;
      const d = (k + 1) * P + j1;
      idx[n++] = a; idx[n++] = b; idx[n++] = c;
      idx[n++] = b; idx[n++] = d; idx[n++] = c;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(nrm, 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

export interface GroundMaterialInputs {
  world: HoleWorld;
  splat: SplatData;
  /** A marsh hazard's ground, if the hole has one. */
  marsh?: MarshField | null;
  albedo: DataArrayTexture;
  detail: DataArrayTexture;
  noise: DataTexture;
  slotLayer: number[];
  rockSideLayer: number;
  /** Array layer of the path slot (paving, and the ground under brick, railings, and posts). */
  pathLayer: number;
  sea: SeaInfo | null;
}

/** Each theme's shader branch (groundShader.ts); the forest is the base. */
const THEME_DEFINE: Record<ThemeId, string | null> = { forest: null, links: 'ACE_LINKS', desert: 'ACE_DESERT', urban: 'ACE_URBAN', highlands: 'ACE_HIGHLANDS' };
/** How strongly fallen needles and leaves read on the ground. A park is swept; a moor has none. */
const LITTER: Record<ThemeId, number> = { forest: 0.85, links: 0, desert: 0.35, urban: 0, highlands: 0 };

export interface GroundMaterial {
  material: MeshStandardMaterial;
  /** Live uniforms; the grass and water share the grid, tee, green, and look entries. */
  uniforms: Record<string, IUniform>;
  setDetail(level: 'low' | 'full'): void;
  /** 0 off, 1 albedo, 2 roughness, 3 normals, 4 slots. */
  setDebug(view: number): void;
  /** The material and the textures it made. */
  dispose(): void;
}

export function createGroundMaterial(inp: GroundMaterialInputs): GroundMaterial {
  const { world, splat } = inp;
  const look = THEME_GROUND[world.theme];
  const g = world.grid;
  const teeVec = (t: HoleWorld['tees']['pro']) => new Vector4(t.x, t.z, Math.sin(t.heading), -Math.cos(t.heading));
  // A hole with paving or walls draws one slot more: the path, last.
  const paving = splat.paving;
  const slotLooks = paving ? [...SLOTS.map((s) => look.slots[s]), look.path] : SLOTS.map((s) => look.slots[s]);
  const slotTint = slotLooks.map((sl) => {
    const mean = SETS[sl.set as SetId].mean;
    return new Vector3(sl.color[0] / mean[0], sl.color[1] / mean[1], sl.color[2] / mean[2]);
  });
  const marshTex = inp.marsh ? marshTexture(inp.marsh) : null;
  const uniforms: Record<string, IUniform> = {
    tGroundAlbedo: { value: inp.albedo },
    tGroundDetail: { value: inp.detail },
    tGroundNoise: { value: inp.noise },
    tSplatA: { value: splat.splatA },
    tSplatB: { value: splat.splatB },
    tSplatC: { value: splat.splatC },
    uGrid: { value: { x: g.originX, y: g.originZ, z: 1 / (g.cols * g.cell), w: 1 / (g.rows * g.cell) } },
    uGridCell: { value: { x: g.cell, y: 0.5 * g.cell } },
    uBounds: { value: { x: world.bounds.minX, y: world.bounds.minZ, z: world.bounds.maxX, w: world.bounds.maxZ } },
    uSlotLayer: { value: paving ? [...inp.slotLayer, inp.pathLayer] : inp.slotLayer.slice() },
    uSlotScale: { value: slotLooks.map((sl) => 1 / SETS[sl.set as SetId].tile) },
    uSlotTint: { value: slotTint },
    uSlotRough: { value: slotLooks.map((sl) => sl.rough) },
    uSlotBump: { value: slotLooks.map((sl) => sl.bump) },
    uTee: { value: [teeVec(world.tees.pro), teeVec(world.tees.am)] },
    uTeeHalf: { value: { x: world.tees.pro.width / 2, y: world.tees.pro.length / 2 } },
    uGreen: { value: { x: world.basket.x, y: world.basket.z, z: world.greenRadius, w: 1 } },
    uLook: { value: { x: LITTER[world.theme], y: inp.sea?.level ?? -1e4, z: inp.sea ? 1 : 0, w: 0 } },
    uSlotTurf: { value: paving ? [...SLOTS.map((s) => look.turf[s]), 0] : SLOTS.map((s) => look.turf[s]) },
    uHueLush: { value: new Vector3(...look.hue.lush) },
    uHueDry: { value: new Vector3(...look.hue.dry) },
    uRockSide: { value: inp.rockSideLayer },
    // Wind over the ground (dir x, dir z, strength 0..1, time), for wind-combed tall grass.
    uWindG: { value: new Vector4(1, 0, 0.3, 0) },
    uFogScale: { value: look.fogScale },
    uGrassOn: { value: 1 },
    uShoreTint: { value: new Vector3(...look.shore.tint) },
    uShore: { value: look.shore.amount },
    tMarsh: { value: marshTex },
    uMarshSward: { value: new Vector3(...look.marsh.sward) },
    uMarshRust: { value: new Vector3(...look.marsh.rust) },
    uMarshPool: { value: new Vector3(...look.marsh.pool) },
    uMarshRef: { value: marshRef(look) },
    tWall: { value: splat.wall },
  };
  if (uniforms.uSlotLayer.value.length !== SLOT_COUNT + (paving ? 1 : 0)) throw new Error('slot table mismatch');

  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  material.name = 'ace-ground';
  let detail: 'low' | 'full' = 'full';
  const themeDefine: Record<string, string> = {};
  const td = THEME_DEFINE[world.theme];
  if (td) themeDefine[td] = '';
  // Only a hole with a marsh pays for the marsh's texture read; only one with paving or walls for
  // the path slot, and only one with walls for the wall texture.
  if (marshTex) themeDefine.ACE_MARSH = '';
  if (paving) themeDefine.ACE_PAVING = '';
  if (splat.wall) themeDefine.ACE_WALLS = '';
  const applyDefines = () => {
    material.defines = detail === 'full' ? { ACE_ANTITILE: '', ACE_TRIPLANAR: '', ...themeDefine } : { ACE_TRIPLANAR: '', ...themeDefine };
    material.needsUpdate = true;
  };
  applyDefines();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GROUND_VERTEX_PARS}`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${GROUND_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', GROUND_FRAGMENT_MAIN)
      .replace('#include <roughnessmap_fragment>', GROUND_ROUGHNESS)
      .replace('#include <lights_physical_fragment>', GROUND_SPECULAR)
      .replace('#include <normal_fragment_maps>', GROUND_NORMAL)
      .replace('#include <aomap_fragment>', GROUND_AO)
      .replace('#include <opaque_fragment>', GROUND_DEBUG);
    if (look.fogScale !== 1) shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>', GROUND_FOG);
  };
  material.customProgramCacheKey = () => `ace-ground-${world.theme}-${detail}${marshTex ? '-marsh' : ''}${paving ? '-paving' : ''}${splat.wall ? '-walls' : ''}`;
  return {
    material,
    uniforms,
    setDetail(level) {
      if (level === detail) return;
      detail = level;
      applyDefines();
    },
    setDebug(view) {
      (uniforms.uLook.value as { w: number }).w = view;
    },
    dispose() {
      material.dispose();
      marshTex?.dispose();
    },
  };
}

/** Mean luminance of the rough and the ground off it, the turf a marsh grows over. */
function marshRef(look: ThemeGround): number {
  const lum = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return (lum(look.slots.rough.color) + lum(look.slots.off.color)) / 2;
}

/** The marsh field as a two-channel texture on the grid's nodes: R how much marsh, G standing water. */
function marshTexture(f: MarshField): DataTexture {
  const data = new Uint8Array(f.cols * f.rows * 4);
  for (let i = 0; i < f.cols * f.rows; i++) {
    data[i * 4] = Math.round(f.weight[i] * 255);
    data[i * 4 + 1] = Math.round(f.pool[i] * 255);
    data[i * 4 + 2] = Math.round(f.grain[i * 2] * 255);
    data[i * 4 + 3] = Math.round(f.grain[i * 2 + 1] * 255);
  }
  const t = new DataTexture(data, f.cols, f.rows, RGBAFormat, UnsignedByteType);
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  t.name = 'ace-marsh';
  return t;
}

/** `built` is the same geometry made elsewhere (the preview worker; see groundData.ts). */
export function makeGroundMeshes(
  world: HoleWorld, material: MeshStandardMaterial, sea: SeaInfo | null, built?: { grid: BufferGeometry; skirt: BufferGeometry },
): { grid: Mesh; skirt: Mesh } {
  const gridGeo = built?.grid ?? buildGridGeometry(world);
  const skirtGeo = built?.skirt ?? buildSkirtGeometry(world, gridGeo, sea);
  const grid = new Mesh(gridGeo, material);
  grid.name = 'ace-ground';
  grid.receiveShadow = true;
  grid.castShadow = true;
  const skirt = new Mesh(skirtGeo, material);
  skirt.name = 'ace-ground-skirt';
  skirt.receiveShadow = true;
  // Far terrain would be drawn once per cascade for shadows nobody sees.
  skirt.castShadow = false;
  return { grid, skirt };
}
