/**
 * The reaction beat after a make: the camera holds on the chains from the side for a moment, then cuts
 * to the golfer from the front, three-quarter, head to toe with room for raised arms, while their reaction
 * plays. The side is the throwing hand's, where the bigger gestures happen, unless that puts the
 * basket in front of them or the camera in a tree. The golfer stands a third of the way across,
 * facing into the frame, clear of the callouts in the middle.
 */
import { angleDiff, dirToHeading, headingToDir } from '../../core/math';
import type { CameraShot, HoleWorld, Vec3 } from '../../core/types';
import { CAM } from '../../render/camera/config';
import { THIRD_DEG, clearHoldHeading, holdCost } from './holdView';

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
 * A low sun ahead of the camera leaves the golfer a silhouette against the sky. Only a sun within
 * about 45° of straight ahead counts, and it counts less the higher it stands (its ground component):
 * with light from further round, the key still wraps onto their front. At most about 0.3, under the
 * basket in front and a tree in the way (1 each), so it only settles which clean side to take.
 * Without the dead band, any weight that turned a backlit left-hander round also moved right-handers
 * off their side when the sun was merely to one side of them.
 */
const SUN = { weight: 1, freeCos: Math.cos(45 * DEG) };

function sunCost(h: number, sun: Vec3 | null | undefined): number {
  if (!sun) return 0;
  headingToDir(h, dir);
  const ground = Math.hypot(sun.x, sun.z);
  return SUN.weight * Math.max(0, dir.x * sun.x + dir.z * sun.z - SUN.freeCos * ground);
}

/**
 * A hold on a golfer standing at `feet` (ground point), facing `facing` (heading), `heightM` tall.
 * `throwSide` is 1 for a right-hander, -1 for a left-hander. `sun` is the unit vector toward the sun
 * (GameRenderer.sunDirection), or null to ignore the light. Writes into `out` and returns it.
 */
export function reactionHold(
  world: HoleWorld | null, feet: Vec3, facing: number, heightM: number, throwSide: 1 | -1, basket: Vec3,
  out: Extract<CameraShot, { kind: 'hold' }>, sun: Vec3 | null = null,
): Extract<CameraShot, { kind: 'hold' }> {
  // Head to toe with raised arms (about 1.35 heights) fits the hold's vertical field with a margin.
  const half = (CAM.hold.fov * DEG) / 2;
  out.distance = (heightM * 1.5) / (2 * Math.tan(half)) + 0.25;
  // A hold looks CAM.hold.subjectBelowDeg above its target (render/camera/shots.ts holdPose), made for
  // a disc on the grass. Pick the target and height so that look lands on the golfer's middle from
  // a camera at about chest height.
  const middle = heightM * 0.6, eye = heightM * 0.68;
  const pitch = Math.atan2(middle - eye, out.distance);
  out.height = out.distance * Math.tan(CAM.hold.subjectBelowDeg * DEG - pitch);
  const cx = feet.x, cz = feet.z, ty = feet.y + eye - out.height;
  let best = facing + Math.PI + throwSide * SIDES_DEG[0] * DEG;
  let bestCost = Infinity;
  for (const s of [throwSide, -throwSide]) {
    SIDES_DEG.forEach((deg, i) => {
      // The camera stands off the golfer's front toward side s (headings grow toward the golfer's right) and looks back.
      const h = facing + Math.PI + s * deg * DEG;
      frame(cx, ty, cz, h, facing, out.distance, aim);
      let cost = i * 0.05 + (s === throwSide ? 0 : 0.12);
      cost += basketCost(feet, aim, h, out.distance, basket, half);
      if (world) cost += holdCost(world, aim, h, out.distance, out.height);
      cost += sunCost(h, sun);
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        best = h;
      }
    });
  }
  out.heading = best;
  frame(cx, ty, cz, best, facing, out.distance, out.target);
  return out;
}

const aim = { x: 0, y: 0, z: 0 };

/** The chains shot: how far from the basket (m), how high over its aim point, and how far round from the putt's line (deg). */
const CHAINS = { distance: 3.2, height: 0.75, aimY: 0.45, offLineDeg: 105 };

/**
 * The beat on the chains before the cut to the golfer: a hold on the basket from beside the putt's
 * line, on the throwing side and a little past the basket, the whole basket a third of the way
 * across, clear of the callouts in the middle. Along the line the golfer stands between the camera and the chains (or,
 * after a short putt, inside any orbit round them), so the beat showed the back of a head.
 */
export function chainsHold(
  world: HoleWorld | null, basket: Vec3, golfer: Vec3, throwSide: 1 | -1,
  out: Extract<CameraShot, { kind: 'hold' }>,
): Extract<CameraShot, { kind: 'hold' }> {
  const line = dirToHeading(basket.x - golfer.x, basket.z - golfer.z);
  out.target.x = basket.x;
  out.target.y = basket.y + CHAINS.aimY;
  out.target.z = basket.z;
  out.distance = CHAINS.distance;
  out.height = CHAINS.height;
  // Headings grow toward the right: looking along line - 105° stands the camera off to the right of the
  // basket and a little beyond it, for a right-hander.
  const wanted = line - throwSide * CHAINS.offLineDeg * DEG;
  const h = world ? clearHoldHeading(world, out.target, wanted, wanted, out.distance, out.height) : wanted;
  // Look a little right of the basket, so it stands a third of the way across, clear of the callouts.
  const off = out.distance * Math.tan(THIRD_DEG * DEG);
  out.target.x += Math.cos(h) * off;
  out.target.z += Math.sin(h) * off;
  out.heading = h;
  return out;
}

/**
 * The hold's target for a heading: beside the golfer, so they stand a third of the way across,
 * facing into the frame; the callouts run down the middle of the screen.
 */
function frame(x: number, y: number, z: number, h: number, facing: number, distance: number, out: Vec3): Vec3 {
  const rx = Math.cos(h), rz = Math.sin(h);
  const facingRight = Math.sin(facing) * rx - Math.cos(facing) * rz >= 0 ? 1 : -1;
  const off = distance * Math.tan(THIRD_DEG * DEG) * facingRight;
  out.x = x + rx * off;
  out.y = y;
  out.z = z + rz * off;
  return out;
}

/**
 * 1 when the basket stands in front of the golfer from this camera, a little when it is merely in
 * the frame (it can share the shot), 0 when it is behind the camera or out of view.
 */
function basketCost(golfer: Vec3, target: Vec3, h: number, distance: number, basket: Vec3, halfFov: number): number {
  headingToDir(h, dir);
  const cx = target.x - dir.x * distance, cz = target.z - dir.z * distance;
  const bx = basket.x - cx, bz = basket.z - cz;
  const along = bx * dir.x + bz * dir.z;
  if (along <= 0.3) return 0;
  const toBasket = Math.atan2(bx, -bz);
  const toGolfer = Math.atan2(golfer.x - cx, -(golfer.z - cz));
  const golferDist = Math.hypot(golfer.x - cx, golfer.z - cz);
  if (Math.abs(angleDiff(toBasket, toGolfer)) < 12 * DEG && Math.hypot(bx, bz) < golferDist) return 1;
  // The frame is landscape: about 1.6 times the vertical half field across.
  return Math.abs(angleDiff(toBasket, Math.atan2(dir.x, -dir.z))) < halfFov * 1.6 ? 0.15 : 0;
}
