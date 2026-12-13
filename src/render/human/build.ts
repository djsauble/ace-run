/**
 * Builds one golfer's body from the shared asset: shape targets from the appearance, the re-posed
 * bind mesh with rig weights, smooth normals, landmarks, the head frame, and the eyes, brows, and
 * lashes fitted to the morphed head. Everything worn on the body is a part (parts/), built by view.ts
 * from what this returns.
 */
import * as THREE from 'three';
import type { GolferDef } from '../../core/types';
import { bi, type Rig } from '../character/rig';
import type { HumanAsset } from './asset';
import { bindBody, type BoundBody } from './bind';
import type { HeadFrame } from './head';
import { proxyGeometry } from './parts/fit';
import { lbsShare } from './parts/skinned';
import { morph, shapeParams, targetWeights, type ShapeParams } from './shape';

/** Per skinned morph vertex (body, then kept helpers): bind-space data parts build from. */
export interface SkinnedVertices {
  count: number;
  /** Positions of every morph vertex, joint points included. */
  pos: Float32Array;
  normal: Float32Array;
  bones: Uint16Array;
  weights: Float32Array;
  arm: Float32Array;
  leg: Float32Array;
  head: Float32Array;
}

export interface HumanBuild {
  rig: Rig;
  params: ShapeParams;
  body: THREE.BufferGeometry;
  /** The body index before any part hides triangles under it. */
  bodyIndex: Uint16Array;
  skinned: SkinnedVertices;
  head: HeadFrame;
  /** Head-rigid parts in bind space (eyes, brows, lashes). */
  eyes: THREE.BufferGeometry;
  brows: THREE.BufferGeometry;
  lashes: THREE.BufferGeometry;
  /** Body, eyes, brows, and lashes; parts add their own (HumanView.triangles). */
  triangles: number;
  /** Time to build, ms. */
  ms: number;
  marks: BoundBody['marks'];
}

/** Accumulate smooth normals over triangles of morph vertices (seams welded). */
function addNormals(pos: Float32Array, nrm: Float32Array, idx: ArrayLike<number>, rIdx: ArrayLike<number>): void {
  for (let i = 0; i < idx.length; i += 3) {
    const a = rIdx[idx[i]], b = rIdx[idx[i + 1]], c = rIdx[idx[i + 2]];
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const e1x = pos[b * 3] - ax, e1y = pos[b * 3 + 1] - ay, e1z = pos[b * 3 + 2] - az;
    const e2x = pos[c * 3] - ax, e2y = pos[c * 3 + 1] - ay, e2z = pos[c * 3 + 2] - az;
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    for (const v of [a, b, c]) {
      nrm[v * 3] += nx; nrm[v * 3 + 1] += ny; nrm[v * 3 + 2] += nz;
    }
  }
}

export function buildHuman(asset: HumanAsset, def: GolferDef): HumanBuild {
  const t0 = performance.now();
  const app = def.appearance;
  const params = shapeParams(app, def.id);
  const morphed = morph(asset, targetWeights(params));
  const bound = bindBody(asset, morphed, app);
  const { rig, pos } = bound;
  const nSk = bound.nSkinned;

  // Smooth normals over the welded body (UV seams do not split shading), and over each helper.
  const nrm = new Float32Array(nSk * 3);
  const idx = asset.index, rIdx = asset.rIdx;
  addNormals(pos, nrm, idx, rIdx);
  for (const h of Object.values(asset.helpers)) addNormals(pos, nrm, h.index, h.rIdx);
  for (let v = 0; v < nSk; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    nrm[v * 3] /= l; nrm[v * 3 + 1] /= l; nrm[v * 3 + 2] /= l;
  }

  const headB = bi('head');
  const headW = new Float32Array(nSk);
  for (let v = 0; v < nSk; v++) {
    for (let k = 0; k < 4; k++) if (bound.bones[v * 4 + k] === headB) headW[v] += bound.weights[v * 4 + k];
  }
  const R = rIdx.length;
  const P = new Float32Array(R * 3), N = new Float32Array(R * 3);
  const bones = new Float32Array(R * 4), weights = new Float32Array(R * 4);
  const region = new Float32Array(R * 3);
  const lbs = new Float32Array(R);
  for (let r = 0; r < R; r++) {
    const v = rIdx[r];
    for (let k = 0; k < 3; k++) {
      P[r * 3 + k] = pos[v * 3 + k];
      N[r * 3 + k] = nrm[v * 3 + k];
    }
    for (let k = 0; k < 4; k++) {
      bones[r * 4 + k] = bound.bones[v * 4 + k];
      weights[r * 4 + k] = bound.weights[v * 4 + k];
    }
    // Where linear blending may mix into the dual-quaternion result: the shoulder girdle.
    lbs[r] = lbsShare(bones, weights, r * 4);
    region[r * 3] = bound.armness[v];
    region[r * 3 + 1] = bound.legness[v];
    region[r * 3 + 2] = headW[v];
  }
  const body = new THREE.BufferGeometry();
  body.setAttribute('position', new THREE.BufferAttribute(P, 3));
  body.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  body.setAttribute('uv', new THREE.BufferAttribute(asset.uv, 2));
  body.setAttribute('aBones', new THREE.BufferAttribute(bones, 4));
  body.setAttribute('aWeights', new THREE.BufferAttribute(weights, 4));
  body.setAttribute('aRegion', new THREE.BufferAttribute(region, 3));
  body.setAttribute('aLbs', new THREE.BufferAttribute(lbs, 1));
  body.setIndex(new THREE.BufferAttribute(idx, 1));
  const H = rig.H;
  // Poses reach well past the bind pose; never cull a golfer that is on screen.
  body.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, H * 0.5, 0), H * 2.2);
  body.boundingBox = new THREE.Box3(new THREE.Vector3(-H * 1.5, -0.2, -H * 2.2), new THREE.Vector3(H * 1.5, H * 1.6, H * 1.5));

  const eyes = proxyGeometry(asset.proxies.eyes, pos);
  const brows = proxyGeometry(asset.proxies.brows, pos);
  const lashes = proxyGeometry(asset.proxies.lashes, pos);
  const tri = (g: THREE.BufferGeometry) => g.index!.count / 3;
  return {
    rig, params, body, eyes, brows, lashes,
    bodyIndex: idx,
    skinned: { count: nSk, pos, normal: nrm, bones: bound.bones, weights: bound.weights, arm: bound.armness, leg: bound.legness, head: headW },
    head: bound.head,
    triangles: tri(body) + tri(eyes) + tri(brows) + tri(lashes),
    ms: performance.now() - t0,
    marks: bound.marks,
  };
}
