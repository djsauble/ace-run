/**
 * Where the outcome camera holds on a resting disc. The wanted bearing looks over the disc at the
 * basket; in woods that spot is often inside a crown, and the camera module then pulls in along the
 * sight line and the ground clamp lifts it, leaving a close, steep view of grass. Turn around the
 * disc to the nearest clear bearing instead.
 */
import { angleDiff, headingToDir } from '../../core/math';
import type { HoleWorld, Vec3 } from '../../core/types';
import { CAM } from '../../render/camera/config';
import { floorAt, insideTree, trunkSightFraction } from '../../render/camera/constrain';
import type { Vector3 } from 'three';

const STEP_DEG = 20;
/** A turn this far from the wanted bearing costs as much as a blocked view (deg). */
const TURN_COST_DEG = 400;

const pos = { x: 0, y: 0, z: 0 };
const dir = { x: 0, y: 0, z: 0 };

/** Cost of holding from bearing `h`: 0 when the spot is clear, the ground stays below it, and no trunk hides the disc. */
export function holdCost(world: HoleWorld, target: Vec3, h: number, distance: number, height: number): number {
  headingToDir(h, dir);
  pos.x = target.x - dir.x * distance;
  pos.z = target.z - dir.z * distance;
  pos.y = target.y + height;
  let cost = 0;
  if (insideTree(world, pos.x, pos.y, pos.z)) cost += 1;
  // Ground rising behind the disc pushes the camera up into a steep look down.
  const lift = floorAt(world, pos.x, pos.z) + CAM.limits.groundClearance - pos.y;
  if (lift > 0) cost += Math.min(1, lift / height);
  if (trunkSightFraction(world, pos as unknown as Vector3, target as unknown as Vector3) < 1) cost += 1;
  return cost;
}

/**
 * The bearing nearest `wanted` that gives a clear hold. Ties go to the side the camera is on now
 * (`from`), so the blend there is the short way round. Returns `wanted` when nothing is clear.
 */
export function clearHoldHeading(
  world: HoleWorld, target: Vec3, wanted: number, from: number, distance: number, height: number,
): number {
  const preferSign = angleDiff(from, wanted) >= 0 ? 1 : -1;
  let best = wanted;
  let bestScore = Infinity;
  for (let k = 0; k * STEP_DEG <= 180; k++) {
    for (const sign of k === 0 ? [0] : [preferSign, -preferSign]) {
      const off = sign * k * STEP_DEG;
      const h = wanted + (off * Math.PI) / 180;
      const score = holdCost(world, target, h, distance, height) + Math.abs(off) / TURN_COST_DEG;
      if (score < bestScore - 1e-9) {
        bestScore = score;
        best = h;
      }
    }
    // Nothing nearer can beat a clear bearing already found.
    if (bestScore < (k + 1) * STEP_DEG / TURN_COST_DEG) break;
  }
  return best;
}
