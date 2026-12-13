/**
 * Trouser legs below the ankle. The body ends in a foot, which no trouser follows, so the leg shell
 * is cut above the ankle and its hem ring is extended straight down the shin's line: lower at the
 * heel, higher where it lands on the instep, with a soft fold (the break) in front where the cloth
 * meets the shoe. The extension keeps the shin's weights, with a little of the foot's at the heel so
 * the hem rides a lifted heel instead of letting it through.
 */
import { addVertex, blendWeights, boundaryLoops, type Surf } from './clothes-mesh';
import { C, K, type ClothBody, type LimbDrape } from './clothes-shell';
import type { Cyl } from './clothes-drape';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface LegExtension {
  /** Hem height at the heel and on the instep, meters. */
  heelY: number;
  instepY: number;
  /** Least hem radius around the shin's line. */
  hemR: number;
  /** How far the break folds out in front, meters. */
  breakOut: number;
  footBone: [number, number];
  rings: number;
}

export function extendLegs(s: Surf, b: ClothBody, legs: LimbDrape, cutS: number, e: LegExtension): void {
  const loops = boundaryLoops(s);
  const c: Cyl = { s: 0, r: 0, th: 0, ux: 0, uy: 0, uz: 0 };
  const bb = [0, 0, 0, 0], ww = [0, 0, 0, 0];
  for (const loop of loops) {
    const y0 = s.pos[loop[0] * 3 + 1];
    if (y0 > b.crotchY || !loop.every((i) => Math.abs(s.ch[i * K + C.e1]) < 0.004)) continue;
    const si = s.pos[loop[0] * 3] >= 0 ? 0 : 1;
    const d = b.legDir[si];
    const P = loop.map((i) => {
      legs.cyl(si, s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2], c);
      // Broad weights around the leg, so the hem curves from heel to instep without a notch.
      const front = (0.5 + 0.5 * Math.cos(c.th)) ** 2;
      const back = (0.5 - 0.5 * Math.cos(c.th)) ** 2;
      const yHem = e.heelY + (e.instepY - e.heelY) * front;
      const len = (s.pos[i * 3 + 1] - yHem) / -d[1];
      return { i, r: c.r, u: [c.ux, c.uy, c.uz], front, back, len };
    });
    const meanR = P.reduce((a, p) => a + p.r, 0) / P.length;
    const hemR = Math.max(e.hemR, meanR);
    const meanLen = P.reduce((a, p) => a + p.len, 0) / P.length;
    // Every vertex of the leg now lies that much farther from its hem.
    for (let v = 0; v < s.pos.length / 3; v++) {
      if (s.pos[v * 3 + 1] < b.crotchY && (s.pos[v * 3] >= 0 ? 0 : 1) === si && s.ch[v * K + C.leg] > 0.3) s.ch[v * K + C.e1] += meanLen;
    }
    let prev = loop;
    for (let k = 1; k <= e.rings; k++) {
      const t = k / e.rings;
      const ring: number[] = [];
      for (const p of P) {
        const i = p.i;
        const out = (hemR - p.r) * smooth(0, 1, t) + e.breakOut * p.front * p.front * Math.sin(Math.PI * Math.max(0, Math.min(1, (t - 0.3) / 0.7)));
        // Toward the heel the hem settles back a little, over the shoe's heel counter.
        const backShift = 0.006 * p.back * t * t;
        const pos = [
          s.pos[i * 3] + d[0] * p.len * t + p.u[0] * (out + backShift),
          s.pos[i * 3 + 1] + d[1] * p.len * t + p.u[1] * (out + backShift),
          s.pos[i * 3 + 2] + d[2] * p.len * t + p.u[2] * (out + backShift),
        ];
        const ch = s.ch.slice(i * K, i * K + K);
        ch[C.e1] = p.len * (1 - t);
        const fFoot = 0.3 * p.back * t * t;
        blendWeights([{ b: s.bones, w: s.wts, o: i * 4, f: 1 - fFoot }, { b: [e.footBone[si], 0, 0, 0], w: [1, 0, 0, 0], o: 0, f: fFoot }], bb, ww);
        ring.push(addVertex(s, pos, [p.u[0], p.u[1], p.u[2]], bb, ww, ch));
      }
      const m = loop.length;
      for (let j = 0; j < m; j++) {
        const a = prev[j], b2 = prev[(j + 1) % m], cc = ring[(j + 1) % m], dd = ring[j];
        s.index.push(b2, a, dd, b2, dd, cc);
      }
      prev = ring;
    }
  }
}
