import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { ShotType, ThrowStyle } from '../../../core/types';
import { GOLFERS } from '../../../data/golfers';
import { solveMotion } from '../motion';
import { createSolved, emptySpec, PoseSolver } from '../pose';
import { bi, buildRig } from '../rig';
import { throwMotion } from '../throws';

const STYLES: ThrowStyle[] = ['backhand', 'forehand', 'tomahawk', 'thumber'];
const SHOTS: ShotType[] = ['drive', 'approach', 'roller', 'putt'];

/**
 * How far an upper arm points through the chest: across the midline while behind the chest's front
 * plane, or nearly straight across. No shoulder reaches there, and skinning one that is asked to
 * balloons its deltoid into a ball.
 */
function throughChest(dir: THREE.Vector3, side: 1 | -1): number {
  const across = -dir.x * side;
  return Math.max(0, across) * Math.max(0, dir.z + 0.15) + Math.max(0, across - 0.75);
}

describe('throw reach', () => {
  it('keeps the off arm in front of the chest through every throw', () => {
    for (const id of ['dane', 'june', 'kofi']) {
      const def = GOLFERS.find((g) => g.id === id)!;
      const rig = buildRig(def.appearance);
      const solver = new PoseSolver(rig);
      const spec = emptySpec(), sol = createSolved();
      const D = new THREE.Vector3(-rig.armDirR[0], rig.armDirR[1], rig.armDirR[2]);
      const chestInv = new THREE.Quaternion(), dir = new THREE.Vector3();
      for (const style of STYLES) {
        for (const shot of SHOTS) {
          const m = throwMotion(style, shot);
          let worst = 0, at = 0;
          for (let i = 0; i <= 60; i++) {
            const u = m.start + ((m.end - m.start) * i) / 60;
            solveMotion(m, u, rig.H / 1.8, solver, spec, sol);
            chestInv.copy(sol.rot[bi('spine3')]).invert();
            dir.copy(D).applyQuaternion(sol.rot[bi('upperarmFull_L')]).applyQuaternion(chestInv);
            const v = throughChest(dir, -1);
            if (v > worst) { worst = v; at = u; }
          }
          // The backhand's off arm swings widest; it stays clear. Others keep a small allowance.
          expect(worst, `${id} ${style} ${shot} at u=${at.toFixed(2)}`).toBeLessThan(style === 'backhand' ? 0.05 : 0.2);
        }
      }
    }
  });
});
