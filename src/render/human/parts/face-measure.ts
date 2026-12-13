/**
 * The head as the face, headwear, and eyewear parts see it: landmarks on this golfer's own skull and
 * face, and radial maps of its surface for fitting things around it. Measured from ctx.body.pos (bind
 * space) once per context; face.ts reshapes the head first and calls refreshHeadShape so every part
 * after it measures the fitted head.
 *
 * Landmark vertices are base-mesh indices (the MakeHuman topology is the same for every golfer),
 * picked by geometry on the default head and checked on all twelve golfers.
 */
import * as THREE from 'three';
import { fitProxyPositions } from './fit';
import type { PartContext } from './types';

/** Base-mesh vertices on the right ear: outer rim, top of the helix, lobe, front (tragus side), back. */
const EAR_R = { outer: 5439, top: 5413, bottom: 5451, front: 5447, back: 5419 };
/** Midline vertices: nose bridge at the eye line, nose tip, the lips' meeting line (upper and lower), chin front, and the chin's underside. */
const MID = { bridge: 136, bridgeHigh: 220, noseTip: 5054, lipUpper: 474, lipLower: 523, chinFront: 724, menton: 747 };

export interface EarMarks {
  outer: THREE.Vector3;
  top: THREE.Vector3;
  bottom: THREE.Vector3;
  front: THREE.Vector3;
  back: THREE.Vector3;
}

export interface HeadShape {
  /** Eyeball centers (from the fitted eye meshes) and their midpoint, bind space. */
  eyeL: THREE.Vector3;
  eyeR: THREE.Vector3;
  eye: THREE.Vector3;
  /** Head size: eye line to crown over 0.112 m (the default MakeHuman man). */
  k: number;
  crownY: number;
  /** Front of the forehead and back of the skull (z), near the eye line's height band. */
  foreZ: number;
  backZ: number;
  /** Right ear landmarks; mirror x for the left. */
  ear: EarMarks;
  /** Per skinned morph vertex: 1 on either ear. */
  isEar: Uint8Array;
  /** Body vertices that ride the head (head-bone weight over a half). */
  headVerts: Int32Array;
  /** Midline landmarks on the face's surface. */
  bridge: THREE.Vector3;
  bridgeHigh: THREE.Vector3;
  noseTip: THREE.Vector3;
  mouth: THREE.Vector3;
  chinFront: THREE.Vector3;
  menton: THREE.Vector3;
  /** A point well inside the skull that the whole head is star-shaped around. */
  center: THREE.Vector3;
  /** Distance from `center` to the head's outer surface along a unit direction: face and ears included. */
  radius(dir: THREE.Vector3): number;
  /** As radius, but the skull alone: no ears, so a hat band reads the skull above and around them. */
  skullRadius(dir: THREE.Vector3): number;
  /** Horizontal distance from the vertical axis through `center` to the skull (no ears) at height y, azimuth th (0 = front, +PI/2 = golfer's right). */
  ringRadius(y: number, th: number, withEars?: boolean): number;
}

/* ───────────────────────────── Radial maps ───────────────────────────── */

const NA = 96, NE = 48;

/** Spherical grid of the farthest surface point per direction, filled where the mesh left gaps. */
class RadialMap {
  r = new Float32Array(NA * NE);
  constructor(private c: THREE.Vector3) {}
  /** Azimuth 0 at -Z (front), increasing toward +X; elevation -PI/2..PI/2. */
  static bin(dx: number, dy: number, dz: number): [number, number] {
    const th = Math.atan2(dx, -dz);
    const el = Math.atan2(dy, Math.hypot(dx, dz));
    let a = ((th / (Math.PI * 2)) * NA + NA) % NA;
    let e = ((el + Math.PI / 2) / Math.PI) * (NE - 1);
    a = Math.max(0, Math.min(NA - 1e-6, a));
    e = Math.max(0, Math.min(NE - 1, e));
    return [a, e];
  }
  splat(x: number, y: number, z: number): void {
    const dx = x - this.c.x, dy = y - this.c.y, dz = z - this.c.z;
    const [a, e] = RadialMap.bin(dx, dy, dz);
    const i = Math.round(e) * NA + (Math.round(a) % NA);
    const d = Math.hypot(dx, dy, dz);
    if (d > this.r[i]) this.r[i] = d;
  }
  /** Fill empty bins from their neighbors, then soften single-bin dropouts. */
  fill(): void {
    const r = this.r;
    for (let pass = 0; pass < 12; pass++) {
      let empty = 0;
      const next = r.slice();
      for (let e = 0; e < NE; e++) {
        for (let a = 0; a < NA; a++) {
          const i = e * NA + a;
          if (r[i] > 0) continue;
          let s = 0, n = 0;
          for (const [da, de] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const ee = e + de;
            if (ee < 0 || ee >= NE) continue;
            const v = r[ee * NA + ((a + da + NA) % NA)];
            if (v > 0) { s += v; n++; }
          }
          if (n) next[i] = s / n;
          else empty++;
        }
      }
      r.set(next);
      if (!empty) break;
    }
    // A bin between two filled ones that came out low is a gap between vertices, not a dent.
    const next = r.slice();
    for (let e = 0; e < NE; e++) {
      for (let a = 0; a < NA; a++) {
        const i = e * NA + a;
        const l = r[e * NA + ((a + NA - 1) % NA)], rr = r[e * NA + ((a + 1) % NA)];
        const u = e + 1 < NE ? r[(e + 1) * NA + a] : r[i], d = e > 0 ? r[(e - 1) * NA + a] : r[i];
        const m = Math.max(Math.min(l, rr), Math.min(u, d));
        if (m > r[i]) next[i] = m;
      }
    }
    r.set(next);
  }
  at(dir: THREE.Vector3): number {
    const [a, e] = RadialMap.bin(dir.x, dir.y, dir.z);
    const a0 = Math.floor(a), e0 = Math.floor(e);
    const fa = a - a0, fe = e - e0;
    const a1 = (a0 + 1) % NA, e1 = Math.min(NE - 1, e0 + 1);
    const r = this.r;
    return (r[e0 * NA + a0] * (1 - fa) + r[e0 * NA + a1] * fa) * (1 - fe) + (r[e1 * NA + a0] * (1 - fa) + r[e1 * NA + a1] * fa) * fe;
  }
}

/* ───────────────────────────── Measuring ───────────────────────────── */

const CACHE = new WeakMap<PartContext, HeadShape>();

/** The measured head of this context's golfer (cached). */
export function headShape(ctx: PartContext): HeadShape {
  let h = CACHE.get(ctx);
  if (!h) {
    h = measure(ctx);
    CACHE.set(ctx, h);
  }
  return h;
}

/** Forget the measurement after the head's vertices moved (face.ts, after fitting the face). */
export function refreshHeadShape(ctx: PartContext): HeadShape {
  CACHE.delete(ctx);
  return headShape(ctx);
}

function measure(ctx: PartContext): HeadShape {
  const { pos, head, nBody, nSkinned, index, rIdx } = ctx.body;
  const P = (v: number) => new THREE.Vector3(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);

  // Eyeball centers from the fitted eye mesh, so a reshaped face moves them too.
  const ep = fitProxyPositions(ctx.asset.proxies.eyes, pos);
  const sum = [new THREE.Vector3(), new THREE.Vector3()], cnt = [0, 0];
  for (let i = 0; i < ep.length / 3; i++) {
    const s = ep[i * 3] < 0 ? 0 : 1;
    sum[s].x += ep[i * 3]; sum[s].y += ep[i * 3 + 1]; sum[s].z += ep[i * 3 + 2];
    cnt[s]++;
  }
  const eyeL = cnt[0] ? sum[0].divideScalar(cnt[0]) : ctx.marks.eyeL.clone();
  const eyeR = cnt[1] ? sum[1].divideScalar(cnt[1]) : ctx.marks.eyeR.clone();
  const eye = eyeL.clone().add(eyeR).multiplyScalar(0.5);

  const hv: number[] = [];
  let crownY = -Infinity;
  for (let v = 0; v < nBody; v++) {
    if (head[v] <= 0.5) continue;
    hv.push(v);
    crownY = Math.max(crownY, pos[v * 3 + 1]);
  }
  const k = (crownY - eye.y) / 0.112;
  let foreZ = Infinity, backZ = -Infinity;
  for (const v of hv) {
    const y = pos[v * 3 + 1] - eye.y, z = pos[v * 3 + 2];
    if (y > 0.02 * k && y < 0.05 * k && Math.abs(pos[v * 3] - eye.x) < 0.02 * k) foreZ = Math.min(foreZ, z);
    if (y > 0) backZ = Math.max(backZ, z);
  }

  const earR = {
    outer: P(EAR_R.outer), top: P(EAR_R.top), bottom: P(EAR_R.bottom), front: P(EAR_R.front), back: P(EAR_R.back),
  };
  // Ears: everything standing out from the skull side inside the ear's box, on either side.
  const isEar = new Uint8Array(nSkinned);
  const exMin = earR.outer.x - eye.x - 0.014 * k;
  const yLo = earR.bottom.y - 0.006 * k, yHi = earR.top.y + 0.006 * k;
  const zLo = earR.front.z - 0.012 * k, zHi = earR.back.z + 0.012 * k;
  for (const v of hv) {
    const ax = Math.abs(pos[v * 3] - eye.x), y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (ax > exMin && y > yLo && y < yHi && z > zLo && z < zHi) isEar[v] = 1;
  }

  const center = new THREE.Vector3(eye.x, eye.y + 0.015 * k, (foreZ + backZ) / 2);
  const all = new RadialMap(center), skull = new RadialMap(center);
  // Vertices and triangle centers, so the sparse back of the skull leaves no holes.
  const add = (x: number, y: number, z: number, ear: boolean) => {
    all.splat(x, y, z);
    if (!ear) skull.splat(x, y, z);
  };
  for (const v of hv) add(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], !!isEar[v]);
  for (let t = 0; t < index.length / 3; t++) {
    const a = rIdx[index[t * 3]], b = rIdx[index[t * 3 + 1]], c = rIdx[index[t * 3 + 2]];
    if (head[a] <= 0.5 || head[b] <= 0.5 || head[c] <= 0.5 || a >= nBody || b >= nBody || c >= nBody) continue;
    const ear = !!(isEar[a] || isEar[b] || isEar[c]);
    for (const [wa, wb, wc] of [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]]) {
      add(
        pos[a * 3] * wa + pos[b * 3] * wb + pos[c * 3] * wc,
        pos[a * 3 + 1] * wa + pos[b * 3 + 1] * wb + pos[c * 3 + 1] * wc,
        pos[a * 3 + 2] * wa + pos[b * 3 + 2] * wb + pos[c * 3 + 2] * wc,
        ear,
      );
    }
  }
  all.fill();
  skull.fill();

  const dir = new THREE.Vector3();
  const ringRadius = (y: number, th: number, withEars = false) => {
    const map = withEars ? all : skull;
    const sx = Math.sin(th), sz = -Math.cos(th);
    // Walk out along the horizontal ray until it leaves the head.
    let lo = 0.0, hi = 0.25;
    for (let i = 0; i < 28; i++) {
      const r = (lo + hi) / 2;
      dir.set(sx * r, y - center.y, sz * r);
      const d = dir.length();
      dir.divideScalar(d || 1);
      if (d < map.at(dir)) lo = r;
      else hi = r;
    }
    return (lo + hi) / 2;
  };

  return {
    eyeL, eyeR, eye, k, crownY, foreZ, backZ,
    ear: earR, isEar,
    headVerts: Int32Array.from(hv),
    bridge: P(MID.bridge),
    bridgeHigh: P(MID.bridgeHigh),
    noseTip: P(MID.noseTip),
    mouth: P(MID.lipUpper).add(P(MID.lipLower)).multiplyScalar(0.5),
    chinFront: P(MID.chinFront),
    menton: P(MID.menton),
    center,
    radius: (d) => all.at(d),
    skullRadius: (d) => skull.at(d),
    ringRadius,
  };
}
