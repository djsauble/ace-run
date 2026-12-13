/**
 * The hanging part of a long beard: a tapered wedge under the chin, furred with the same shells as
 * the face (facialHair.ts), so cheek, chin, and the length below read as one beard. Shells grown from
 * the skin alone cannot hang several centimeters without coming apart into layers.
 *
 * The wedge is a closed tube from an ellipse tucked under the jaw down to a rounded point, leaning
 * a little forward as beards do. Its UVs are written as face coordinates (facialHair-masks.ts:
 * centimeters, d down and a across), so the shell shader's strands run down it exactly as on the
 * chin above.
 */
import * as THREE from 'three';
import { FACE_UV, faceCoords } from './facialHair-masks';
import type { PartContext } from './types';

export interface HangArrays {
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  index: Uint32Array;
  bones: Uint16Array;
  weights: Float32Array;
  /** Per vertex: layer height 0..1 (or -1 for the opaque core) and mask. */
  fh: Float32Array;
}

/** The skin point nearest face coordinates (d, a), bind space. */
export function facePoint(ctx: PartContext, d: number, a: number): THREE.Vector3 {
  const { rIdx, uv, pos } = ctx.body;
  let best = 0, bd = Infinity;
  for (let r = 0; r < rIdx.length; r++) {
    if (uv[r * 2] < 0.6) continue;
    const [dd, aa] = faceCoords(uv[r * 2], uv[r * 2 + 1]);
    const e = (dd - d) ** 2 + (aa - a) ** 2;
    if (e < bd) { bd = e; best = rIdx[r]; }
  }
  return new THREE.Vector3(pos[best * 3], pos[best * 3 + 1], pos[best * 3 + 2]);
}

/**
 * The wedge's core and `layers` fur shells over it, `fur` meters deep. Length below the chin grows
 * with L (about 4 to 11 cm on an average head).
 */
export function hangingBeard(ctx: PartContext, L: number, layers: number, fur: number): HangArrays {
  const k = ctx.marks.H / 1.75;
  const chin = facePoint(ctx, 9.6, 0);
  const jawL = facePoint(ctx, 9.4, -7.5), jawR = facePoint(ctx, 9.4, 7.5);
  const throat = facePoint(ctx, 12.5, 0);
  const len = (0.05 + 0.08 * L) * k;
  const halfW = (Math.abs(jawR.x - jawL.x) / 2) * 0.95;
  // The top ellipse is tucked inside the jaw, from just behind the chin's front to the throat, so
  // the hanging part grows out of the beard above it with no edge.
  const halfD = Math.abs(throat.z - chin.z) * 0.5;
  const top = new THREE.Vector3((jawL.x + jawR.x) / 2, chin.y + 0.02 * k, chin.z * 0.35 + throat.z * 0.65);
  const RINGS = 16, SEG = 24;
  const ring = (t: number, out: THREE.Vector3[], grow: number) => {
    // Down and a little forward; full across the jaw, narrowing to a rounded end.
    const c = top.clone().add(new THREE.Vector3(0, -len * t, -0.014 * k * Math.sin(t * Math.PI * 0.6)));
    const round = Math.sqrt(Math.max(0, 1 - Math.pow(t, 2.6)));
    const wx = halfW * (0.45 + 0.55 * Math.pow(1 - t, 0.6)) * round + grow, wz = halfD * (0.6 + 0.4 * (1 - t)) * round + grow;
    for (let j = 0; j < SEG; j++) {
      const th = (j / SEG) * Math.PI * 2;
      out[j] = new THREE.Vector3(c.x + Math.sin(th) * wx, c.y, c.z - Math.cos(th) * wz);
    }
    return c;
  };
  const head = ctx.boneIndex('head');
  const pos: number[] = [], uvs: number[] = [], fh: number[] = [], idx: number[] = [];
  const pts: THREE.Vector3[] = [];
  for (let layer = -1; layer < layers; layer++) {
    const h = layer < 0 ? -1 : (layer + 0.5) / layers;
    const grow = layer < 0 ? 0 : fur * h;
    const base = pos.length / 3;
    for (let i = 0; i <= RINGS; i++) {
      const t = i / RINGS;
      ring(t, pts, grow);
      for (let j = 0; j <= SEG; j++) {
        const p = pts[j % SEG];
        pos.push(p.x, p.y - grow * 0.6 * t, p.z);
        // Face coordinates: down the beard from the chin's d, across by arc length.
        const d = 9.6 + (len * t) / (0.01 * k);
        const a = ((j / SEG) - 0.5) * 2 * Math.PI * (halfW / (0.01 * k)) * 0.5;
        uvs.push(FACE_UV.eyeU + d * FACE_UV.cm, FACE_UV.eyeV + a * FACE_UV.cm);
        // Thin out toward the point, so the tip ends in loose strands.
        fh.push(h, 1 - 0.55 * Math.pow(t, 3));
      }
    }
    for (let i = 0; i < RINGS; i++) {
      for (let j = 0; j < SEG; j++) {
        const a = base + i * (SEG + 1) + j, b = a + 1, c = a + SEG + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
  }
  const n = pos.length / 3;
  const bones = new Uint16Array(n * 4), weights = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) { bones[v * 4] = head; weights[v * 4] = 1; }
  // Normals from the surface itself (each layer its own vertices).
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const normal = (g.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
  g.dispose();
  return { position: Float32Array.from(pos), normal: Float32Array.from(normal), uv: Float32Array.from(uvs), index: Uint32Array.from(idx), bones, weights, fh: Float32Array.from(fh) };
}
