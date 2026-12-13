/**
 * Dual-quaternion skinning. Linear blending collapses joints that bend or twist far (a shoulder
 * reaching across the chest, a forearm that pronates); blending rigid transforms as unit dual
 * quaternions keeps their volume. Bone transforms are rigid, so a bone is a rotation q and a
 * translation t; the dual part is d = 0.5 * (t, 0) * q.
 */
import * as THREE from 'three';
import { BONE_NAMES } from '../character/rig';

/** Write bone i's dual quaternion (rotation q, translation t) into flat vec4 arrays. */
export function writeDq(q: THREE.Quaternion, t: THREE.Vector3, real: Float32Array, dual: Float32Array, i: number): void {
  const o = i * 4;
  real[o] = q.x; real[o + 1] = q.y; real[o + 2] = q.z; real[o + 3] = q.w;
  dual[o] = 0.5 * (q.w * t.x + t.y * q.z - t.z * q.y);
  dual[o + 1] = 0.5 * (q.w * t.y + t.z * q.x - t.x * q.z);
  dual[o + 2] = 0.5 * (q.w * t.z + t.x * q.y - t.y * q.x);
  dual[o + 3] = -0.5 * (t.x * q.x + t.y * q.y + t.z * q.z);
}

/**
 * Blend up to four bones' dual quaternions and apply to points and normals in place (CPU).
 * `bones` and `weights` hold four entries per vertex; `pos`/`nrm` hold three.
 */
export function skinDq(
  real: Float32Array, dual: Float32Array,
  bones: ArrayLike<number>, weights: ArrayLike<number>,
  pos: Float32Array, nrm: Float32Array | null, count: number,
): void {
  for (let v = 0; v < count; v++) {
    let rx = 0, ry = 0, rz = 0, rw = 0, dx = 0, dy = 0, dz = 0, dw = 0;
    const b0 = bones[v * 4] * 4;
    for (let k = 0; k < 4; k++) {
      const w = weights[v * 4 + k];
      if (w === 0) continue;
      const b = bones[v * 4 + k] * 4;
      // Keep every blended rotation on the same hemisphere as the first.
      const s = real[b] * real[b0] + real[b + 1] * real[b0 + 1] + real[b + 2] * real[b0 + 2] + real[b + 3] * real[b0 + 3] < 0 ? -w : w;
      rx += real[b] * s; ry += real[b + 1] * s; rz += real[b + 2] * s; rw += real[b + 3] * s;
      dx += dual[b] * s; dy += dual[b + 1] * s; dz += dual[b + 2] * s; dw += dual[b + 3] * s;
    }
    const len = Math.hypot(rx, ry, rz, rw) || 1;
    rx /= len; ry /= len; rz /= len; rw /= len;
    dx /= len; dy /= len; dz /= len; dw /= len;
    const o = v * 3;
    const px = pos[o], py = pos[o + 1], pz = pos[o + 2];
    // Rotate: p + 2 r x (r x p + w p)
    let cx = ry * pz - rz * py + rw * px, cy = rz * px - rx * pz + rw * py, cz = rx * py - ry * px + rw * pz;
    let ox = px + 2 * (ry * cz - rz * cy), oy = py + 2 * (rz * cx - rx * cz), oz = pz + 2 * (rx * cy - ry * cx);
    // Translate: 2 (w d - dw r + r x d)
    ox += 2 * (rw * dx - dw * rx + (ry * dz - rz * dy));
    oy += 2 * (rw * dy - dw * ry + (rz * dx - rx * dz));
    oz += 2 * (rw * dz - dw * rz + (rx * dy - ry * dx));
    pos[o] = ox; pos[o + 1] = oy; pos[o + 2] = oz;
    if (nrm) {
      const nx = nrm[o], ny = nrm[o + 1], nz = nrm[o + 2];
      cx = ry * nz - rz * ny + rw * nx; cy = rz * nx - rx * nz + rw * ny; cz = rx * ny - ry * nx + rw * nz;
      nrm[o] = nx + 2 * (ry * cz - rz * cy);
      nrm[o + 1] = ny + 2 * (rz * cx - rx * cz);
      nrm[o + 2] = nz + 2 * (rx * cy - ry * cx);
    }
  }
}

/**
 * The skinning rest. The rig binds with the arms hanging down, but a throw carries the arm up to
 * 176 degrees from there, and blending the shoulder across such an angle crumples or balloons it.
 * So skinning runs in two stages: every vertex is first carried from the bind to a rest pose in the
 * middle of the throwing range (each arm swung forward about its shoulder joint, the shoulder
 * helper halfway), then from that rest to the pose. Each stage blends bones that are at most about
 * 140 degrees apart, and the shoulder's blend follows the path through the rest, in front of the
 * body, instead of the shortest arc from arms-down, which runs through the chest.
 *
 * The rest stage needs four transforms, two per arm: one for every arm bone below the shoulder
 * (upper arm, twists, forearm, hand, fingers) and one for the shoulder helper. Every other bone,
 * the clavicle included, rests where it binds.
 */
export const REST_SLOTS = 4;

/** Rest slot per rig bone: 0 right arm, 1 right shoulder helper, 2 left arm, 3 left helper, -1 none. */
export function restSlot(name: string): number {
  const m = /^(.*)_([RL])$/.exec(name);
  if (!m) return -1;
  const [, base, S] = m;
  const off = S === 'R' ? 0 : 2;
  if (base === 'clavicle') return -1;
  if (base === 'shoulderHelper') return off + 1;
  if (/^(upperarm|elbowHelper|forearm|hand|thumb|index|middle|ring|pinky)/.test(base)) return off;
  return -1;
}

/** GLSL for restSlot over BONE_NAMES: runs of consecutive bone indices with the same slot. */
function restSlotGlsl(): string {
  const runs: [number, number, number][] = [];
  BONE_NAMES.forEach((n, i) => {
    const s = restSlot(n);
    if (s < 0) return;
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1 && last[2] === s) last[1] = i;
    else runs.push([i, i, s]);
  });
  return runs.map(([a, b, s]) => (a === b ? `  if (b == ${a}) return ${s};` : `  if (b >= ${a} && b <= ${b}) return ${s};`)).join('\n');
}

/**
 * GPU side: per-bone dual quaternions as uniform arrays, four bones per vertex from attributes, in
 * two stages (bind to rest, then rest to pose; see REST_SLOTS). uDqReal/uDqDual take a vertex from
 * the rest to the pose. Dual quaternions keep volume under twist but bulge a joint's outside under
 * a deep bend; linear blending collapses instead. `uLbsMix` blends the two results (a per-vertex
 * scale in aWeights' companion attribute aLbs lets the mix vary by region).
 */
export function dqVertexPars(boneCount: number): string {
  return /* glsl */ `
uniform vec4 uDqReal[${boneCount}];
uniform vec4 uDqDual[${boneCount}];
uniform vec4 uDqRestReal[${REST_SLOTS}];
uniform vec4 uDqRestDual[${REST_SLOTS}];
uniform float uLbsMix;
attribute vec4 aBones;
attribute vec4 aWeights;
attribute float aLbs;
vec4 hDqR;
vec4 hDqD;
bool hDqReady = false;
int hRestSlot(int b) {
${restSlotGlsl()}
  return -1;
}
vec4 hRestReal(int b) {
  int s = hRestSlot(b);
  return s < 0 ? vec4(0.0, 0.0, 0.0, 1.0) : uDqRestReal[s];
}
vec4 hRestDual(int b) {
  int s = hRestSlot(b);
  return s < 0 ? vec4(0.0) : uDqRestDual[s];
}
vec4 hQMul(vec4 a, vec4 b) {
  return vec4(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}
void hDqBlend() {
  if (hDqReady) return;
  hDqReady = true;
  vec4 r0 = uDqReal[int(aBones.x)];
  vec4 s0 = hRestReal(int(aBones.x));
  vec4 br = vec4(0.0);
  vec4 bd = vec4(0.0);
  vec4 sr = vec4(0.0);
  vec4 sd = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    float w = aWeights[k];
    int b = int(aBones[k]);
    vec4 r = uDqReal[b];
    float s = dot(r, r0) < 0.0 ? -w : w;
    br += s * r;
    bd += s * uDqDual[b];
    vec4 q = hRestReal(b);
    float t = dot(q, s0) < 0.0 ? -w : w;
    sr += t * q;
    sd += t * hRestDual(b);
  }
  float l = length(br);
  br /= l;
  bd /= l;
  float m = length(sr);
  sr /= m;
  sd /= m;
  // Rest stage first, then the pose: (br, bd) * (sr, sd).
  hDqR = hQMul(br, sr);
  hDqD = hQMul(br, sd) + hQMul(bd, sr);
}
vec3 hRot(vec4 q, vec3 v) {
  return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}
vec3 hTrans(vec4 q, vec4 d) {
  return 2.0 * (q.w * d.xyz - d.w * q.xyz + cross(q.xyz, d.xyz));
}
float hLbsAmount() {
  return clamp(uLbsMix * aLbs, 0.0, 1.0);
}
vec3 hDqDir(vec3 n) {
  vec3 dq = hRot(hDqR, n);
  float m = hLbsAmount();
  if (m <= 0.0) return dq;
  vec3 lb = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    int b = int(aBones[k]);
    lb += aWeights[k] * hRot(uDqReal[b], hRot(hRestReal(b), n));
  }
  return normalize(mix(dq, lb, m));
}
vec3 hDqPoint(vec3 p) {
  vec3 dq = hRot(hDqR, p) + hTrans(hDqR, hDqD);
  float m = hLbsAmount();
  if (m <= 0.0) return dq;
  // Linear blending of each bone's whole bind-to-pose transform.
  vec3 lb = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    int b = int(aBones[k]);
    vec4 qr = hRestReal(b);
    vec3 q = hRot(qr, p) + hTrans(qr, hRestDual(b));
    lb += aWeights[k] * (hRot(uDqReal[b], q) + hTrans(uDqReal[b], uDqDual[b]));
  }
  return mix(dq, lb, m);
}
`;
}

/** Patch a built-in material's vertex shader to skin with the uniforms above. */
export function dqPatchVertex(shader: { vertexShader: string }, boneCount: number): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${dqVertexPars(boneCount)}`)
    .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\nhDqBlend();\nobjectNormal = hDqDir(objectNormal);\n#ifdef USE_TANGENT\nobjectTangent = hDqDir(objectTangent);\n#endif`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\nhDqBlend();\ntransformed = hDqPoint(transformed);`);
}

export interface DqUniforms {
  uDqReal: { value: Float32Array };
  uDqDual: { value: Float32Array };
  /** Bind to rest, per REST_SLOTS slot; identity leaves the bind as the rest. */
  uDqRestReal: { value: Float32Array };
  uDqRestDual: { value: Float32Array };
  uLbsMix: { value: number };
}

export function createDqUniforms(boneCount: number): DqUniforms {
  const real = new Float32Array(boneCount * 4);
  for (let i = 0; i < boneCount; i++) real[i * 4 + 3] = 1;
  const rest = new Float32Array(REST_SLOTS * 4);
  for (let i = 0; i < REST_SLOTS; i++) rest[i * 4 + 3] = 1;
  return {
    uDqReal: { value: real },
    uDqDual: { value: new Float32Array(boneCount * 4) },
    uDqRestReal: { value: rest },
    uDqRestDual: { value: new Float32Array(REST_SLOTS * 4) },
    uLbsMix: { value: 0 },
  };
}

/** A shadow-pass material that skins like the visible one. */
export function createDqDepthMaterial(u: DqUniforms, boneCount: number): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    dqPatchVertex(shader, boneCount);
  };
  m.customProgramCacheKey = () => `human-depth-dq-${boneCount}`;
  return m;
}
