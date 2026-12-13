/**
 * Meshes that deform exactly like the body. The body is not a THREE.SkinnedMesh: its vertex shader
 * blends per-bone dual quaternions (dq.ts) that view.ts writes once per pose, with a per-vertex share
 * of linear blending at the shoulder girdle (aLbs) and the humerus-rigid shoulder rotations of
 * view.ts. A part mesh that carries the same attributes (aBones, aWeights, aLbs) and whose material
 * is patched with skinMaterial reads the same uniforms, so it follows the body vertex for vertex.
 *
 *   const arrays = shellFromBody(ctx, tris, (v) => 0.004);     // or fitProxy(ctx, proxy) from fit.ts
 *   const mesh = createSkinnedMesh(ctx, skinnedGeometry(ctx, arrays), new THREE.MeshStandardMaterial());
 *   return { objects: [mesh], dispose() { mesh.geometry.dispose(); mesh.material.dispose(); } };
 *
 * Geometry is in bind space. Weights index rig bones (BONE_NAMES order); four per vertex.
 */
import * as THREE from 'three';
import { bi } from '../../character/rig';
import { dqPatchVertex } from '../dq';
import type { PartContext } from './types';

/** Bones whose weight lets linear blending into the dual-quaternion result (the shoulder girdle). */
export const GIRDLE_BONES: ReadonlySet<number> = new Set(['clavicle', 'shoulderHelper', 'upperarm'].flatMap((n) => [bi(`${n}_R`), bi(`${n}_L`)]));

/** The body's per-vertex linear-blend share from four bone/weight pairs starting at `o`. */
export function lbsShare(bones: ArrayLike<number>, weights: ArrayLike<number>, o: number): number {
  let g = 0;
  for (let k = 0; k < 4; k++) if (GIRDLE_BONES.has(bones[o + k])) g += weights[o + k];
  return Math.min(1, g * 2);
}

/** Plain arrays for a skinned mesh in bind space. */
export interface SkinnedArrays {
  position: Float32Array;
  /** Computed from the triangles when omitted. */
  normal?: Float32Array;
  uv?: Float32Array;
  index: Uint16Array | Uint32Array;
  /** Four rig bone indices and four weights per vertex. */
  bones: ArrayLike<number>;
  weights: ArrayLike<number>;
}

/** A BufferGeometry with the body's skinning attributes and the body's generous bounds. */
export function skinnedGeometry(ctx: PartContext, a: SkinnedArrays): THREE.BufferGeometry {
  const n = a.position.length / 3;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  if (a.uv) g.setAttribute('uv', new THREE.BufferAttribute(a.uv, 2));
  g.setIndex(new THREE.BufferAttribute(a.index, 1));
  if (a.normal) g.setAttribute('normal', new THREE.BufferAttribute(a.normal, 3));
  else g.computeVertexNormals();
  const bones = new Float32Array(n * 4), weights = new Float32Array(n * 4), lbs = new Float32Array(n);
  for (let i = 0; i < n * 4; i++) {
    bones[i] = a.bones[i];
    weights[i] = a.weights[i];
  }
  for (let v = 0; v < n; v++) lbs[v] = lbsShare(bones, weights, v * 4);
  g.setAttribute('aBones', new THREE.BufferAttribute(bones, 4));
  g.setAttribute('aWeights', new THREE.BufferAttribute(weights, 4));
  g.setAttribute('aLbs', new THREE.BufferAttribute(lbs, 1));
  const H = ctx.rig.H;
  // Poses reach far past the bind pose, as the body's bounds allow for.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, H * 0.5, 0), H * 2.2);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-H * 1.5, -0.2, -H * 2.2), new THREE.Vector3(H * 1.5, H * 1.6, H * 1.5));
  return g;
}

/**
 * Patch a built-in material (Standard, Physical, Basic, Lambert, Depth, ...) to skin like the body.
 * Keeps any onBeforeCompile already set, which runs first; it must leave the `#include <common>`,
 * `<beginnormal_vertex>`, and `<begin_vertex>` chunks in place.
 */
export function skinMaterial<M extends THREE.Material>(ctx: PartContext, mat: M): M {
  const prev = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);
  const { dq, boneCount } = ctx.skin;
  mat.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    Object.assign(shader.uniforms, dq);
    dqPatchVertex(shader, boneCount);
  };
  mat.customProgramCacheKey = () => `${prevKey()}|human-dq-${boneCount}`;
  return mat;
}

/** A shadow-depth material that skins like the body and, given a map, cuts out by its alpha. */
export function createSkinnedDepthMaterial(ctx: PartContext, opts: { alphaMap?: THREE.Texture; map?: THREE.Texture; alphaTest?: number } = {}): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: opts.map ?? null, alphaMap: opts.alphaMap ?? null, alphaTest: opts.alphaTest ?? 0 });
  return skinMaterial(ctx, m);
}

/**
 * A mesh that deforms with the body: material patched, the body's shadow depth material unless
 * `depthMaterial` is given, never frustum culled (bounds cannot follow the pose).
 */
export function createSkinnedMesh(ctx: PartContext, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], opts: { name?: string; depthMaterial?: THREE.Material; castShadow?: boolean } = {}): THREE.Mesh {
  for (const m of Array.isArray(material) ? material : [material]) skinMaterial(ctx, m);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = opts.name ?? 'part';
  mesh.castShadow = opts.castShadow ?? true;
  mesh.receiveShadow = true;
  mesh.customDepthMaterial = opts.depthMaterial ?? ctx.skin.depthMaterial;
  mesh.frustumCulled = false;
  return mesh;
}

/* ───────────────────────────── Weights ───────────────────────────── */

/** Keep the four largest of an accumulated bone -> weight map, normalized. */
function top4(acc: Map<number, number>, outB: Uint16Array, outW: Float32Array, o: number): void {
  const list = [...acc.entries()].filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]).slice(0, 4);
  let sum = 0;
  for (const [, w] of list) sum += w;
  for (let k = 0; k < 4; k++) {
    outB[o + k] = k < list.length ? list[k][0] : 0;
    outW[o + k] = k < list.length && sum > 0 ? list[k][1] / sum : 0;
  }
  if (sum <= 0) {
    outB[o] = bi('head');
    outW[o] = 1;
  }
}

/**
 * Weights blended from body (or helper) morph vertices: vertex i takes sum_k w[i*per+k] times the
 * weights of morph vertex ref[i*per+k]. This is how fitted meshes and shells inherit the body's.
 */
export function weightsFromRefs(ctx: PartContext, ref: ArrayLike<number>, w: ArrayLike<number>, per = 3): { bones: Uint16Array; weights: Float32Array } {
  const n = ref.length / per;
  const { bones: bb, weights: bw, nSkinned } = ctx.body;
  const outB = new Uint16Array(n * 4), outW = new Float32Array(n * 4);
  const acc = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    acc.clear();
    for (let k = 0; k < per; k++) {
      const v = ref[i * per + k], f = Math.max(0, w[i * per + k]);
      if (f === 0 || v >= nSkinned) continue;
      for (let j = 0; j < 4; j++) {
        const b = bb[v * 4 + j], x = bw[v * 4 + j] * f;
        if (x > 0) acc.set(b, (acc.get(b) ?? 0) + x);
      }
    }
    top4(acc, outB, outW, i * 4);
  }
  return { bones: outB, weights: outW };
}

/**
 * Weights for free-standing points (a hood, a beard shell built in head space): each point takes the
 * weights of its nearest body vertices, inverse-distance blended. `candidates` limits the search
 * (a vertex mask from ctx.verticesByBones, say); by default every body vertex.
 */
export function nearestBodyWeights(ctx: PartContext, positions: Float32Array, candidates?: Uint8Array, k = 4): { bones: Uint16Array; weights: Float32Array } {
  const { pos, nBody } = ctx.body;
  const list: number[] = [];
  for (let v = 0; v < nBody; v++) if (!candidates || candidates[v]) list.push(v);
  // Grid hash over candidates, so a few thousand points stay cheap.
  const cell = 0.03;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (const v of list) {
    const kk = key(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    let c = grid.get(kk);
    if (!c) grid.set(kk, (c = []));
    c.push(v);
  }
  const n = positions.length / 3;
  const ref = new Uint32Array(n * k), w = new Float32Array(n * k);
  const best: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    best.length = 0;
    for (let r = 1; best.length < k && r < 64; r *= 2) {
      best.length = 0;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= r; c++) {
        const vs = grid.get(`${cx + a},${cy + b},${cz + c}`);
        if (!vs) continue;
        for (const v of vs) best.push([v, Math.hypot(pos[v * 3] - x, pos[v * 3 + 1] - y, pos[v * 3 + 2] - z)]);
      }
      if (r * cell > 2) break;
    }
    best.sort((p, q) => p[1] - q[1]);
    for (let j = 0; j < k; j++) {
      const e = best[Math.min(j, best.length - 1)];
      ref[i * k + j] = e ? e[0] : 0;
      w[i * k + j] = e ? 1 / Math.max(e[1], 1e-4) : 0;
    }
  }
  return weightsFromRefs(ctx, ref, w, k);
}

/* ───────────────────────────── Shells ───────────────────────────── */

/**
 * A shell grown from the body: the chosen body triangles, each vertex pushed out along its normal by
 * `offset(v)` meters (v a morph vertex; return 0 to lie on the skin). UVs (MakeHuman space) and
 * weights are inherited, so the shell needs no rigging. Open edges are left open.
 */
export function shellFromBody(ctx: PartContext, tris: Uint8Array, offset: (v: number) => number): SkinnedArrays {
  const { index, rIdx, uv, pos, normal, bones, weights } = ctx.body;
  const remap = new Map<number, number>();
  const out: number[] = [];
  for (let t = 0; t < ctx.body.triangles; t++) {
    if (!tris[t]) continue;
    for (let k = 0; k < 3; k++) {
      const r = index[t * 3 + k];
      let m = remap.get(r);
      if (m === undefined) remap.set(r, (m = remap.size));
      out.push(m);
    }
  }
  const n = remap.size;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), U = new Float32Array(n * 2);
  const B = new Uint16Array(n * 4), W = new Float32Array(n * 4);
  for (const [r, m] of remap) {
    const v = rIdx[r];
    const d = offset(v);
    for (let c = 0; c < 3; c++) {
      N[m * 3 + c] = normal[v * 3 + c];
      P[m * 3 + c] = pos[v * 3 + c] + normal[v * 3 + c] * d;
    }
    U[m * 2] = uv[r * 2];
    U[m * 2 + 1] = uv[r * 2 + 1];
    for (let k = 0; k < 4; k++) {
      B[m * 4 + k] = bones[v * 4 + k];
      W[m * 4 + k] = weights[v * 4 + k];
    }
  }
  return { position: P, normal: N, uv: U, index: n > 65535 ? Uint32Array.from(out) : Uint16Array.from(out), bones: B, weights: W };
}

/* ───────────────────────────── Head space ───────────────────────────── */

/**
 * A group whose children are in the first renderer's canonical head space (accessories.ts, hats.ts):
 * meters for an average head, origin at mid-eye level in the skull, -Z forward. Return it as
 * `{ bone: 'head', object: group }` in `rigid`. Uniform scale by default, as the first renderer does;
 * `perAxis` stretches to this skull's measured width, height, and depth instead.
 */
export function canonicalHeadGroup(ctx: PartContext, perAxis = false): THREE.Group {
  const f = ctx.head.frame;
  const g = new THREE.Group();
  g.name = 'headSpace';
  g.position.copy(f.origin);
  if (perAxis) g.scale.copy(f.scale3);
  else g.scale.setScalar(f.scale);
  return g;
}
