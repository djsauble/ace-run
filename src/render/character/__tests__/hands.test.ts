import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { throwTiming } from '../../../core/constants';
import type { ShotType } from '../../../core/types';
import { GOLFERS } from '../../../data/golfers';
import { blendFromShortReach, reachBackTop, solveMotion } from '../motion';
import { createSolved, emptySpec, PoseSolver } from '../pose';
import { bi } from '../rig';
import { throwMotion } from '../throws';
import { bodyBands, bothRigs, type BodyBand } from './bodies';

const SHOTS: ShotType[] = ['drive', 'approach', 'roller'];
const BACKSWINGS = [1, 0.85, 0.5, 0.2];
const CLEAR = 0.06;
/** Least gap between the off hand and the drawn hips and waist: closer, and it reads as a hand on the hip. */
const HIP_CLEAR = 0.03;
const DISC_R = 0.106, DISC_HALF = 0.01;

/** Closest distance between segments ab and cd. */
function segSeg(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): number {
  let best = Infinity;
  // Sampling one segment against the exact closest point on the other is plenty at these lengths.
  for (let i = 0; i <= 12; i++) {
    _p.copy(a).lerp(b, i / 12);
    best = Math.min(best, pointSeg(_p, c, d));
  }
  for (let i = 0; i <= 12; i++) {
    _p.copy(c).lerp(d, i / 12);
    best = Math.min(best, pointSeg(_p, a, b));
  }
  return best;
}
function pointSeg(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  _ab.copy(b).sub(a);
  const t = Math.max(0, Math.min(1, _ap.copy(p).sub(a).dot(_ab) / Math.max(1e-9, _ab.lengthSq())));
  return _ap.copy(a).addScaledVector(_ab, t).distanceTo(p);
}
/** Distance from a point to a flat disc (center c, unit normal n). */
function pointDisc(p: THREE.Vector3, c: THREE.Vector3, n: THREE.Vector3): number {
  _ap.copy(p).sub(c);
  const h = _ap.dot(n);
  _ap.addScaledVector(n, -h);
  return Math.hypot(Math.max(0, _ap.length() - DISC_R), Math.max(0, Math.abs(h) - DISC_HALF));
}
/** Roughly how far a point (in the band's frame) lies outside an ellipsoid band, along the ray from its centre. */
function outsideBand(p: THREE.Vector3, band: BodyBand): number {
  const [cx, cy, cz] = band.center, [ax, ay, az] = band.axes;
  const x = p.x - cx, y = p.y - cy, z = p.z - cz;
  const q = Math.hypot(x / ax, y / ay, z / az);
  return Math.hypot(x, y, z) * (1 - 1 / Math.max(q, 1e-9));
}
const _p = new THREE.Vector3(), _ab = new THREE.Vector3(), _ap = new THREE.Vector3(), _bq = new THREE.Quaternion();

/**
 * Through every backhand, the off hand keeps clear of the throwing arm, the disc, the torso, and the
 * thighs: a hand drawn through the other forearm, covering the disc, or resting in the lap reads as a
 * mistake from any camera. Limbs are capsules around the solved bones, sized to the golfer, on both
 * the first renderer's rig and the game's bound body; a short backswing blends into the forward
 * swing as the view does, so those paths are checked too. The hips and waist are measured from each
 * golfer's bound body and dressed (bodies.ts), and the hand's spread thumb and little finger count:
 * on a wide-hipped build a hand that clears a height-sized capsule can still sit on the hip.
 */
describe('off hand clearance', () => {
  for (const [kind, rigOf] of bothRigs()) {
    it(`keeps the off hand 6 cm from the throwing forearm, hand, and disc, 3 cm off the dressed hips, and off the body (${kind} rig)`, () => {
      const worst = { arm: [Infinity, ''], disc: [Infinity, ''], torso: [Infinity, ''], thigh: [Infinity, ''], hip: [Infinity, ''] } as Record<string, [number, string]>;
      for (const def of GOLFERS) {
        const rig = rigOf(def);
        const bands = bodyBands(def).map((b) => ({ band: b, bone: bi(b.bone) }));
        const tips = ['middle3_L', 'thumb3_L', 'pinky3_L'].map(bi), reach = [1.35, 1.25, 1.25];
        const s = rig.H / 1.8;
        const solver = new PoseSolver(rig);
        const spec = emptySpec(), specB = emptySpec(), sol = createSolved(), solB = createSolved();
        // Surface radii (m) for a 1.8 m golfer: hand half-thickness, forearm, torso half-depth, upper thigh.
        const rHand = 0.022 * s, rFore = 0.04 * s, rTorso = 0.11 * s, rThigh = 0.08 * s;
        const dP = new THREE.Vector3(), dQ = new THREE.Quaternion(), dN = new THREE.Vector3(), tip = new THREE.Vector3(), ftip = new THREE.Vector3();
        for (const shot of SHOTS) {
          const m = throwMotion('backhand', shot);
          const release = 1 + throwTiming('backhand', shot).releaseT;
          for (const back of BACKSWINGS) {
            for (let i = 0; i <= 100; i++) {
              const u = (2 * i) / 100;
              if (back < 1 && u <= back) continue;
              solveMotion(m, u, s, solver, spec, sol);
              if (u > 1 && back < 0.97) {
                solveMotion(m, back, s, solver, specB, solB);
                const x = Math.min(1, (u - 1) / 0.32);
                blendFromShortReach(specB, spec, x * x * (3 - 2 * x), spec, reachBackTop(m, s, solver));
                solver.solve(spec, sol);
              }
              // Mirroring for left-handers moves both hands together, so distances hold for both.
              const P = sol.pos;
              const offWrist = P[bi('hand_L')], offTip = tip.copy(P[bi('middle3_L')]).sub(offWrist).multiplyScalar(1.35).add(offWrist);
              const arm = Math.min(
                segSeg(offWrist, offTip, P[bi('forearm_R')], P[bi('hand_R')]) - rFore,
                segSeg(offWrist, offTip, P[bi('hand_R')], P[bi('middle3_R')]) - rHand,
              ) - rHand;
              let disc = Infinity;
              if (u < release) {
                solver.discFromHand(m.socket, sol, dP, dQ);
                dN.set(0, 1, 0).applyQuaternion(dQ);
                for (let k = 0; k <= 8; k++) disc = Math.min(disc, pointDisc(_p.copy(offWrist).lerp(offTip, k / 8), dP, dN) - rHand);
              }
              const torso = segSeg(offWrist, offTip, P[bi('pelvis')], P[bi('spine3')]) - rTorso - rHand;
              const thigh = Math.min(
                segSeg(offWrist, offTip, P[bi('thigh_L')], P[bi('shin_L')]),
                segSeg(offWrist, offTip, P[bi('thigh_R')], P[bi('shin_R')]),
              ) - rThigh - rHand;
              let hip = Infinity;
              for (const { band, bone } of bands) {
                _bq.copy(sol.rot[bone]).invert();
                for (let f = 0; f < tips.length; f++) {
                  ftip.copy(P[tips[f]]).sub(offWrist).multiplyScalar(reach[f]).add(offWrist);
                  for (let k = 0; k <= 8; k++) {
                    _p.copy(offWrist).lerp(ftip, k / 8).sub(P[bone]).applyQuaternion(_bq);
                    // A finger is about half as thick as the palm.
                    hip = Math.min(hip, outsideBand(_p, band) - 0.55 * rHand);
                  }
                }
              }
              const at = `${def.id} ${shot} back ${back} u=${u.toFixed(2)}`;
              if (arm < worst.arm[0]) worst.arm = [arm, at];
              if (disc < worst.disc[0]) worst.disc = [disc, at];
              if (torso < worst.torso[0]) worst.torso = [torso, at];
              if (thigh < worst.thigh[0]) worst.thigh = [thigh, at];
              if (hip < worst.hip[0]) worst.hip = [hip, at];
            }
          }
        }
      }
      if (process.env.HANDS_REPORT) console.log(kind, JSON.stringify(worst));
      expect(worst.arm[0], `throwing arm, ${worst.arm[1]}`).toBeGreaterThanOrEqual(CLEAR);
      expect(worst.disc[0], `disc, ${worst.disc[1]}`).toBeGreaterThanOrEqual(CLEAR);
      expect(worst.torso[0], `torso, ${worst.torso[1]}`).toBeGreaterThanOrEqual(0);
      expect(worst.thigh[0], `thigh, ${worst.thigh[1]}`).toBeGreaterThanOrEqual(0);
      expect(worst.hip[0], `hips and waist, ${worst.hip[1]}`).toBeGreaterThanOrEqual(HIP_CLEAR);
    }, 180_000);
  }
});
