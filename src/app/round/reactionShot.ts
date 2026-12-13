/**
 * The reaction beat after a make: the camera stays on the chains for a moment, then cuts to the
 * golfer from the front, three-quarter, head to toe with room for raised arms, while their reaction
 * plays. The side is the throwing hand's, where the bigger gestures happen, unless that puts the
 * basket in front of them or the camera in a tree.
 */
import { angleDiff, headingToDir } from '../../core/math';
import type { CameraShot, HoleWorld, Vec3 } from '../../core/types';
import { CAM } from '../../render/camera/config';
import { holdCost } from './holdView';

/** Seconds of game time; bots divide by the round's time scale. */
export const REACTION_PACE = {
  /** On the chains before the cut to the golfer. */
  chainsS: 0.9,
  chainsFastS: 0.4,
  chainsBotS: 0.55,
  /** How long an automatic outcome stays on the golfer before moving on. */
  holdFastS: 1.2,
  holdBotS: 1.3,
};

const DEG = Math.PI / 180;
/** Off the golfer's facing toward the throwing side, in order of preference. */
const SIDES_DEG = [38, 50, 26, 64];

const dir = { x: 0, y: 0, z: 0 };

/**
 * A hold on a golfer standing at `feet` (ground point), facing `facing` (heading), `heightM` tall.
 * `throwSide` is 1 for a right-hander, -1 for a left-hander. Writes into `out` and returns it.
 */
export function reactionHold(
  world: HoleWorld | null, feet: Vec3, facing: number, heightM: number, throwSide: 1 | -1, basket: Vec3,
  out: Extract<CameraShot, { kind: 'hold' }>,
): Extract<CameraShot, { kind: 'hold' }> {
  out.target.x = feet.x;
  out.target.y = feet.y + heightM * 0.6;
  out.target.z = feet.z;
  // Head to toe with raised arms (about 1.35 heights) fits the hold's vertical field with a margin.
  const half = (CAM.hold.fov * DEG) / 2;
  out.distance = (heightM * 1.5) / (2 * Math.tan(half)) + 0.25;
  out.height = heightM * 0.08;
  let best = facing + Math.PI + throwSide * SIDES_DEG[0] * DEG;
  let bestCost = Infinity;
  for (const s of [throwSide, -throwSide]) {
    SIDES_DEG.forEach((deg, i) => {
      // The camera stands off the golfer's front toward side s (headings grow toward the golfer's right) and looks back.
      const h = facing + Math.PI + s * deg * DEG;
      let cost = i * 0.05 + (s === throwSide ? 0 : 0.12);
      cost += basketCost(out.target, h, out.distance, basket, half);
      if (world) cost += holdCost(world, out.target, h, out.distance, out.height);
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        best = h;
      }
    });
  }
  out.heading = best;
  return out;
}

/**
 * 1 when the basket stands in front of the golfer from this camera, a little when it is merely in
 * the frame (it can share the shot), 0 when it is behind the camera or out of view.
 */
function basketCost(target: Vec3, h: number, distance: number, basket: Vec3, halfFov: number): number {
  headingToDir(h, dir);
  const cx = target.x - dir.x * distance, cz = target.z - dir.z * distance;
  const bx = basket.x - cx, bz = basket.z - cz;
  const along = bx * dir.x + bz * dir.z;
  if (along <= 0.3) return 0;
  const off = Math.abs(angleDiff(Math.atan2(bx, -bz), Math.atan2(dir.x, -dir.z)));
  if (off < 12 * DEG && along < distance) return 1;
  // The frame is landscape: about 1.6 times the vertical half field across.
  return off < halfFov * 1.6 ? 0.15 : 0;
}
