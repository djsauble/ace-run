import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { ShotType, ThrowStyle } from '../../../core/types';
import { GOLFERS } from '../../../data/golfers';
import { swingTuning } from '../../../tuning/swing';
import { solveMotion } from '../motion';
import { createSolved, emptySpec, PoseSolver } from '../pose';
import { bi } from '../rig';
import { throwMotion } from '../throws';
import { bothRigs } from './bodies';

const STYLES: ThrowStyle[] = ['backhand', 'forehand', 'tomahawk', 'thumber'];
const SHOTS: ShotType[] = ['drive', 'approach', 'roller', 'putt'];
const JOINTS = ['forearm_R', 'hand_R', 'forearm_L', 'hand_L'].map(bi);
/** Most an elbow or wrist may move in one 60 Hz frame of the backswing (m, for a 1.8 m golfer). */
const MAX_STEP = 0.08;
/** Samples per frame: a flip that starts and ends inside one frame still shows. */
const SUB = 4;

/**
 * The backswing follows the power meter, frame by frame, at the meter's climb rate. An elbow pole that
 * swings through the line from shoulder to wrist, or a wrist folded onto its shoulder, makes the arm
 * flip between two solutions within a frame or two, which reads as a jump on screen.
 */
describe('throw continuity', () => {
  for (const [kind, rigOf] of bothRigs()) {
    it(`moves no elbow or wrist more than 8 cm a frame through any backswing (${kind} rig)`, () => {
      let worst = 0, at = '';
      const prev = JOINTS.map(() => [] as THREE.Vector3[]);
      for (const def of GOLFERS) {
        const rig = rigOf(def);
        const s = rig.H / 1.8;
        const solver = new PoseSolver(rig);
        const spec = emptySpec(), sol = createSolved();
        for (const style of STYLES) {
          for (const shot of SHOTS) {
            const m = throwMotion(style, shot);
            const climbS = shot === 'putt' ? swingTuning.climbPuttS : swingTuning.climbS;
            const du = 1 / (60 * climbS * SUB);
            const n = Math.ceil(1 / du);
            for (const ring of prev) ring.length = 0;
            for (let i = 0; i <= n; i++) {
              const u = Math.min(1, i * du);
              solveMotion(m, u, s, solver, spec, sol);
              for (let j = 0; j < JOINTS.length; j++) {
                const ring = prev[j];
                const p = sol.pos[JOINTS[j]].clone();
                if (ring.length === SUB) {
                  const d = p.distanceTo(ring[0]) / s;
                  if (d > worst) { worst = d; at = `${def.id} ${style} ${shot} joint ${j} u=${u.toFixed(3)}`; }
                  ring.shift();
                }
                ring.push(p);
              }
            }
          }
        }
      }
      if (process.env.CONTINUITY_REPORT) console.log(kind, (worst * 100).toFixed(1), at);
      expect(worst, at).toBeLessThanOrEqual(MAX_STEP);
    }, 300_000);
  }
});
