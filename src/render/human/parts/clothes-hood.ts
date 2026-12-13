/**
 * A hoodie's hood worn up, built for this golfer's skull. A dome sits over the head at a clearance
 * that leaves room for a beanie (or just the hair), fuller at the back where the hood's peak hangs.
 * Below the ears its sides hang straight, then come in to the hoodie's own neckline, where the hood
 * is sewn on. The face opening is cut from the brow down to the neck and rolled thick, as a hood's
 * drawcord channel is. It rides the head, easing onto the upper back toward the neckline.
 */
import { PANEL } from './clothes-material';
import { addVertex, blendWeights, boundaryLoops, clip, computeNormals, emptySurf, surfCount, type Surf } from './clothes-mesh';
import { C, K, rims, type ClothBody } from './clothes-shell';
import { appendSurf, sampleLoop } from './clothes-trim';
import type { PartContext } from './types';

type V3 = [number, number, number];

/** Share of the clearance the hood gives up toward its face opening. */
const FRONT_SNUG = 0.55;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface HoodOptions {
  /** Clearance over the skull: room for a beanie, or for hair. */
  clearance: number;
  /** Bind-space height below which the front comes in snug: a beanie's lower edge, or the brow. */
  snugTop: number;
}

export function buildHoodUp(ctx: PartContext, b: ClothBody, shell: Surf, neckLoop: number[], o: HoodOptions): Surf {
  const f = ctx.head.frame;
  const s = f.scale;
  const eye: V3 = [(f.eyeL.x + f.eyeR.x) / 2, (f.eyeL.y + f.eyeR.y) / 2, (f.eyeL.z + f.eyeR.z) / 2];
  const cy = eye[1] + 0.012 * s;
  const cz = (f.backZ + f.foreheadZ) / 2;
  const rx0 = f.halfWidth + 0.012 * s;
  const ry0 = f.crownY - cy;
  const rz0 = (f.backZ - f.foreheadZ) / 2;
  const center: V3 = [0, cy, cz + 0.006 * s];

  // The neckline the hood is sewn to, by azimuth about the neck.
  const NL = 96;
  const { pts } = sampleLoop(shell, neckLoop, NL);
  const nAz = pts.map((q) => Math.atan2(q.p[0], -(q.p[2] - b.neck[2])));
  const neckAt = (phi: number) => {
    let best = 0, bd = Infinity;
    for (let k = 0; k < NL; k++) {
      const d = Math.abs(Math.atan2(Math.sin(nAz[k] - phi), Math.cos(nAz[k] - phi)));
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    return pts[best];
  };

  // Dense enough that the face opening, cut across this grid, follows its curve rather than the
  // triangles: at 56 x 14 its top over a beanie came out as a peak and a kinked, jagged line.
  const nPhi = 96, nDome = 26, nCurt = 14;
  const rows = nDome + nCurt;
  const out = emptySurf(K);
  const headB = ctx.head.index;
  const bb = [0, 0, 0, 0], ww = [0, 0, 0, 0];
  const grid: number[][] = [];
  const yJaw = f.chinY + 0.02 * s;
  for (let i = 0; i <= nPhi; i++) {
    const phi = (i / nPhi) * Math.PI * 2;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    // Fuller at the back, where the peak of the hood hangs loose. Snug at the front below the
    // beanie (or the brow): the drawcord pulls the opening in against the temples and cheeks, so no
    // dark gap shows between the hood's edge and the head there.
    const back = Math.max(0, -cp);
    const rx = rx0 + o.clearance;
    const rzp = rz0 + o.clearance + 0.016 * s * back;
    const ryp = ry0 + o.clearance + 0.006 * s * back;
    const snug = FRONT_SNUG * o.clearance * smooth(0, 0.75, cp);
    const n = neckAt(phi);
    const col: number[] = [];
    const eq: V3 = [center[0] + rx * sp, center[1], center[2] - rzp * cp];
    const nb: V3 = [n.p[0] + n.n[0] * 0.003 - n.o[0] * 0.006, n.p[1] + n.n[1] * 0.003 - n.o[1] * 0.006, n.p[2] + n.n[2] * 0.003 - n.o[2] * 0.006];
    const rhoE = Math.hypot(eq[0], eq[2] - b.neck[2]);
    const rhoN = Math.hypot(nb[0], nb[2] - b.neck[2]);
    for (let r = 0; r <= rows; r++) {
      let p: V3;
      if (r <= nDome) {
        const beta = (Math.PI / 2) * (1 - r / nDome);
        // Every column meets at the crown; the cut drops the zero-area triangles there, leaving a fan.
        const cb = r === 0 ? 0 : Math.cos(beta), sb = Math.sin(beta);
        // The back's extra height fades out toward the crown, so every column reaches one apex.
        p = [center[0] + rx * cb * sp, center[1] + (ryp - (ryp - ry0 - o.clearance) * (1 - cb)) * sb, center[2] - rzp * cb * cp];
      } else {
        const t = (r - nDome) / nCurt;
        // The sides hang from the widest point, then come in to the neckline.
        const rho = rhoE + (rhoN - rhoE) * t * t * (1.6 - 0.6 * t);
        const y = eq[1] + (nb[1] - eq[1]) * t;
        const az = Math.atan2(eq[0] + (nb[0] - eq[0]) * t, -((eq[2] + (nb[2] - eq[2]) * t) - b.neck[2]));
        p = [rho * Math.sin(az), y, b.neck[2] - rho * Math.cos(az)];
      }
      if (snug > 0) {
        const k = snug * smooth(o.snugTop + 0.012 * s, o.snugTop - 0.01 * s, p[1]) * smooth(nb[1] + 0.01 * s, yJaw, p[1]);
        const dx = p[0] - center[0], dz = p[2] - center[2], rh = Math.hypot(dx, dz);
        if (rh > 1e-6 && k > 0) {
          p[0] = center[0] + (dx / rh) * (rh - k);
          p[2] = center[2] + (dz / rh) * (rh - k);
        }
      }
      // Rides the head above the jaw; below, eases onto the neckline it is sewn to.
      const toBody = 0.85 * smooth(yJaw, nb[1] + 0.02 * s, p[1]) ** 0.7;
      blendWeights([{ b: [headB, 0, 0, 0], w: [1, 0, 0, 0], o: 0, f: 1 - toBody }, { b: n.bones, w: n.wts, o: 0, f: toBody }], bb, ww);
      const ch = new Array(K).fill(0.5);
      ch[C.panel] = PANEL.trim;
      ch[C.u] = phi * 0.12;
      ch[C.v] = p[1];
      ch[C.loose] = 0.02 * back;
      col.push(addVertex(out, p, [sp, 0, -cp], bb, ww, ch));
    }
    grid.push(col);
  }
  for (let i = 0; i < nPhi; i++) {
    for (let r = 0; r < rows; r++) {
      const a = grid[i][r], bq = grid[i + 1][r], c = grid[i + 1][r + 1], d = grid[i][r + 1];
      // Columns run toward +x from the front and rows downward: this winding faces out.
      out.index.push(a, bq, c, a, c, d);
    }
  }
  // Weld the seam column back onto the first.
  const first = grid[0], last = grid[nPhi];
  for (let t = 0; t < out.index.length; t++) {
    const k = last.indexOf(out.index[t]);
    if (k >= 0) out.index[t] = first[k];
  }

  // The face opening: from the brow down to the neck, in front of the ears.
  const yTop = eye[1] + 0.058 * s, yChin = f.chinY;
  const zOpen = eye[2] + 0.062 * s;
  const wFace = 0.075 * s, wNeck = 0.03 * s;
  const n = surfCount(out);
  const keep = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const x = out.pos[v * 3], y = out.pos[v * 3 + 1], z = out.pos[v * 3 + 2];
    let w = wNeck + (wFace - wNeck) * smooth(b.neck[1], yChin + 0.03 * s, y);
    // A drawn hood's edge runs nearly level across the brow and rounds into the sides, not to a point.
    if (y > eye[1]) w *= Math.pow(Math.max(0, 1 - Math.abs((y - eye[1]) / (yTop - eye[1])) ** 3.5), 1 / 3.5);
    keep[v] = Math.max(Math.abs(x) - w, z - zOpen);
  }
  const cut = clip(out, keep);
  computeNormals(cut);
  for (let v = 0; v < surfCount(cut); v++) cut.ch[v * K + C.e0] = 0.5;
  const loops = boundaryLoops(cut).filter((l) => l.some((i) => cut.pos[i * 3 + 1] > yChin));
  const edge = rims(cut, loops, 0.009 * s);
  for (let v = 0; v < surfCount(edge); v++) edge.ch[v * K + C.e0] = 0;
  return appendSurf(cut, edge);
}
