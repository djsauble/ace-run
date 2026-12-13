/**
 * The mhclo fitter: places a MakeHuman proxy mesh (eyes, brows, lashes, and from proxies.bin hair
 * and shoes) on the morphed body. Each proxy vertex is a weighted sum of three morph vertices plus an
 * offset, and the offset scales per axis with the distance between two reference vertices, so a
 * proxy follows the golfer's shape and size. Reads the data format only; no MakeHuman code.
 */
import * as THREE from 'three';
import type { ProxyData } from '../asset';
import { weightsFromRefs, type SkinnedArrays } from './skinned';
import type { PartContext } from './types';

/** Fitted positions, three per proxy vertex (not per render vertex), in the space of `pos`. */
export function fitProxyPositions(p: ProxyData, pos: Float32Array): Float32Array {
  const n = p.ref.length / 3;
  const sc = (ax: 'x' | 'y' | 'z', c: number) => {
    const s = p.scale[ax];
    if (!s) return 1;
    return Math.abs(pos[s[0] * 3 + c] - pos[s[1] * 3 + c]) / s[2];
  };
  const sx = sc('x', 0), sy = sc('y', 1), sz = sc('z', 2);
  const vp = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      let x = 0;
      for (let k = 0; k < 3; k++) x += p.w[i * 3 + k] * pos[p.ref[i * 3 + k] * 3 + c];
      vp[i * 3 + c] = x + p.off[i * 3 + c] * (c === 0 ? sx : c === 1 ? sy : sz);
    }
  }
  return vp;
}

/** A rigid (unskinned) fitted geometry in the space of `pos`, with UVs and smooth normals. */
export function proxyGeometry(p: ProxyData, pos: Float32Array): THREE.BufferGeometry {
  const vp = fitProxyPositions(p, pos);
  const R = p.rIdx.length;
  const P = new Float32Array(R * 3);
  for (let r = 0; r < R; r++) for (let c = 0; c < 3; c++) P[r * 3 + c] = vp[p.rIdx[r] * 3 + c];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(p.uv, 2));
  g.setIndex(new THREE.BufferAttribute(p.index, 1));
  g.computeVertexNormals();
  return g;
}

/**
 * A proxy fitted to this golfer in bind space, with weights inherited from its reference vertices,
 * ready for skinnedGeometry and createSkinnedMesh. Normals are left to skinnedGeometry (smooth over
 * the proxy's own triangles), which suits hair and shoes; pass your own for hard edges.
 */
export function fitProxy(ctx: PartContext, p: ProxyData): SkinnedArrays {
  const vp = fitProxyPositions(p, ctx.body.pos);
  const w = weightsFromRefs(ctx, p.ref, p.w, 3);
  const R = p.rIdx.length;
  const P = new Float32Array(R * 3), B = new Uint16Array(R * 4), W = new Float32Array(R * 4);
  for (let r = 0; r < R; r++) {
    const v = p.rIdx[r];
    for (let c = 0; c < 3; c++) P[r * 3 + c] = vp[v * 3 + c];
    for (let k = 0; k < 4; k++) {
      B[r * 4 + k] = w.bones[v * 4 + k];
      W[r * 4 + k] = w.weights[v * 4 + k];
    }
  }
  return { position: P, uv: p.uv, index: p.index, bones: B, weights: W };
}
