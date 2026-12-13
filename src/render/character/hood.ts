/**
 * A hoodie's hood worn up: a roomy shell around the head (and any beanie), open in front to frame the
 * face, running down the neck into the shoulders. Meshed from a distance field in canonical head space
 * like the hair, and skinned from the head at the crown to the upper spine at the shoulders.
 */
import type { Rig, V3 } from './rig';
import { decimate } from './decimate';
import { FieldPrim, polygonize, Shape, smax, smin, type MeshOut } from './sdf';

function ell(x: number, y: number, z: number, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): number {
  const ax = (x - cx) / rx, ay = (y - cy) / ry, az = (z - cz) / rz;
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const k1 = Math.sqrt((ax / rx) ** 2 + (ay / ry) ** 2 + (az / rz) ** 2) || 1;
  return (k0 * (k0 - 1)) / k1;
}

/** Vertical round cone between two heights, radius and center z blended linearly. */
function column(x: number, y: number, z: number, y0: number, z0: number, r0: number, y1: number, z1: number, r1: number): number {
  const t = Math.max(0, Math.min(1, (y - y0) / (y1 - y0)));
  const r = r0 + (r1 - r0) * t, zc = z0 + (z1 - z0) * t;
  const side = Math.hypot(x, z - zc) - r;
  return Math.max(side, Math.min(y0, y1) - y, y - Math.max(y0, y1));
}

/** The hollow inside the hood: head, beanie, and neck. Negative inside. */
export function hoodInner(x: number, y: number, z: number): number {
  return smin(ell(x, y, z, 0, 0.026, 0.012, 0.106, 0.122, 0.118), column(x, y, z, -0.27, 0.02, 0.071, -0.03, 0.012, 0.066), 0.03);
}

/** Inside the face opening (negative), in front of the ears. */
export function hoodOpening(x: number, y: number, z: number): number {
  return Math.max((Math.hypot(x / 0.082, (y + 0.02) / 0.106) - 1) * 0.082, z + 0.01);
}

export function hoodField(x: number, y: number, z: number): number {
  // Loose over the crown and the back of the head, where the hood's peak hangs.
  let outer = ell(x, y, z, 0, 0.024, 0.02, 0.12, 0.144, 0.142);
  // The drape behind the neck, wide and flat against the upper back, and bunched at the throat.
  outer = smin(outer, ell(x, y, z, 0, -0.17, 0.045, 0.13, 0.085, 0.074), 0.05);
  outer = smin(outer, ell(x, y, z, 0, -0.178, 0.004, 0.09, 0.05, 0.076), 0.035);
  let d = Math.max(outer, -hoodInner(x, y, z));
  d = smax(d, -hoodOpening(x, y, z), 0.018);
  // Ends inside the shoulders.
  return Math.max(d, -0.245 - y);
}

export interface HoodBuild {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** 0 = rides the head, 1 = rides the upper back. */
  bodyFollow: Float32Array;
  /** Ambient light, darker inside the hood. */
  ao: Float32Array;
}

const CACHE = new Map<string, MeshOut>();

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function buildHood(rig: Rig, budget = 6000): HoodBuild {
  const hs = rig.headScale, ho = rig.headOrigin;
  const key = `${hs.toFixed(5)}|${ho.map((v) => v.toFixed(5)).join(',')}`;
  let mesh = CACHE.get(key);
  if (!mesh) {
    const C = (x: number, y: number, z: number): V3 => [ho[0] + x * hs, ho[1] + y * hs, ho[2] + z * hs];
    const p = new FieldPrim(C(0, -0.06, 0.02), 0.3 * hs, (x, y, z) => hoodField((x - ho[0]) / hs, (y - ho[1]) / hs, (z - ho[2]) / hs) * hs);
    p.k = 0;
    const raw = polygonize({ min: C(-0.16, -0.27, -0.14), max: C(0.16, 0.18, 0.19), h: 0.0045 * hs, shape: new Shape([p]), lipschitz: 2.5, project: 2 });
    mesh = decimate(raw.positions, raw.normals, raw.indices, budget);
    CACHE.set(key, mesh);
  }
  const n = mesh.positions.length / 3;
  const follow = new Float32Array(n);
  const ao = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const qx = (mesh.positions[v * 3] - ho[0]) / hs, qy = (mesh.positions[v * 3 + 1] - ho[1]) / hs, qz = (mesh.positions[v * 3 + 2] - ho[2]) / hs;
    follow[v] = smooth(-0.07, -0.2, qy);
    // The lining facing the head sits in shadow.
    ao[v] = 0.45 + 0.55 * smooth(0.0, 0.008, hoodInner(qx, qy, qz));
  }
  return { positions: mesh.positions.slice(), normals: mesh.normals.slice(), indices: mesh.indices.slice(), bodyFollow: follow, ao };
}
