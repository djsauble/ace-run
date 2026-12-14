/**
 * Where the outcome camera holds on a resting disc. The wanted bearing looks over the disc at the
 * basket; in woods that spot is often inside a crown, and the camera module then pulls in along the
 * sight line and the ground clamp lifts it, leaving a close, steep view of grass. Turn around the
 * disc to the nearest clear bearing instead.
 */
import { angleDiff, dirToHeading, headingToDir } from '../../core/math';
import type { HoleWorld, TreeInstance, Vec3, WallBox } from '../../core/types';
import { CAM } from '../../render/camera/config';
import { floorAt, insideTree, trunkSightFraction } from '../../render/camera/constrain';
import { LieView, SIGHT_LIE, wallHides, wallsGap } from '../../render/camera/walls';
import type { Vector3 } from 'three';

const STEP_DEG = 20;
/** A turn this far from the wanted bearing costs as much as a blocked view (deg). */
const TURN_COST_DEG = 400;
/**
 * How far off center a hold puts what it shows besides its subject (deg): about a third of the way to
 * the frame's edge, clear of the callouts down the middle. The chains and reaction shots use it too.
 */
export const THIRD_DEG = 12;
/** Beyond this the basket is a speck on the horizon, too small for the callouts to hide (m). */
const BASKET_NEAR_M = 45;
/** The most the outcome hold turns off the line to the basket: past it the basket beside the disc reads as off to one side (deg). */
const BASKET_MAX_TURN_DEG = 45;

/** A trunk hides more than its radius: the base flares, and the disc lies right at the foot of it (m). */
const TRUNK_FLARE_M = 0.25;

const DEG = Math.PI / 180;
const pos = { x: 0, y: 0, z: 0 };
const dir = { x: 0, y: 0, z: 0 };
const nearTrees: TreeInstance[] = [];
const nearWalls: WallBox[] = [];
const lieView = new LieView();

/**
 * Whether a trunk stands across the sight line from the hold camera to the disc, however close to
 * the disc. holdCost's trunk check (the camera module's) passes over trunks within a metre or two of
 * the subject, which suits the view the player already had; a framing turned off that view must not
 * swing such a trunk in front of the disc.
 */
function trunkBeforeDisc(world: HoleWorld, target: Vec3, h: number, distance: number, height: number): boolean {
  headingToDir(h, dir);
  const dx = -dir.x * distance, dz = -dir.z * distance;
  world.treesNear(target.x + dx / 2, target.z + dz / 2, distance / 2 + 1, nearTrees);
  for (const t of nearTrees) {
    const tx = t.x - target.x, tz = t.z - target.z;
    const u = (tx * dx + tz * dz) / (distance * distance);
    if (u <= 0 || u >= 1) continue;
    if (target.y + height * u > t.y + t.height) continue;
    if (Math.hypot(tx - dx * u, tz - dz * u) < t.trunkRadius + TRUNK_FLARE_M) return true;
  }
  return false;
}

/**
 * The bearing to hold a resting disc from: over the disc toward the basket. Straight along that line,
 * a basket within BASKET_NEAR_M stands top center, right where the callouts are; so the hold turns
 * round the disc until it stands THIRD_DEG off center, on the side of the line the camera is on now
 * (`from`, its bearing to the disc), else on the other. When neither is clear it is the plain view
 * along the line, turned clear by clearHoldHeading as before: stepping off a blocked framing tends to
 * land back near the line, but with the sight line grazing whatever blocked it. A null world (tests)
 * skips the clear checks.
 */
export function outcomeHoldHeading(
  world: HoleWorld | null, rest: Vec3, basket: Vec3, from: number, distance: number, height: number,
): number {
  const dx = basket.x - rest.x, dz = basket.z - rest.z;
  const d = Math.hypot(dx, dz);
  const line = dirToHeading(dx, dz);
  const plain = () => (world ? clearHoldHeading(world, rest, line, Number.isFinite(from) ? from : line, distance, height) : line);
  if (d > BASKET_NEAR_M || d < 1e-6) return plain();
  // Turned by t round the disc, the camera sees the basket atan(d sin t / (d cos t + distance)) off
  // center; solve that for THIRD_DEG.
  const a = THIRD_DEG * DEG;
  const turn = Math.min(BASKET_MAX_TURN_DEG * DEG, a + Math.asin(Math.min(1, (distance * Math.sin(a)) / d)));
  const side = Number.isFinite(from) && angleDiff(from, line) < 0 ? -1 : 1;
  for (const s of [side, -side]) {
    const h = line + s * turn;
    if (!world || (holdCost(world, rest, h, distance, height) === 0 && !trunkBeforeDisc(world, rest, h, distance, height))) return h;
  }
  return plain();
}

/**
 * Cost of holding from bearing `h`: 0 when the spot is clear, the ground stays below it, and no trunk
 * or wall hides the disc. As at the lie, the hold looks over a low wall and goes round a high one.
 */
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
  if (world.walls.length) cost += wallCost(world, target);
  return cost;
}

/** The hold spot in `pos` against or inside a wall, or a wall between it and the target, the walls judged whole as at the lie. */
function wallCost(world: HoleWorld, target: Vec3): number {
  // A disc resting in a doorway is seen through it, not swallowed by the wall filled in.
  lieView.at(world, target.x, target.y + 0.1, target.z).wallsNear((pos.x + target.x) / 2, (pos.z + target.z) / 2, Math.hypot(pos.x - target.x, pos.z - target.z) / 2 + 1, nearWalls);
  if (nearWalls.length === 0) return 0;
  let cost = 0;
  if (wallsGap(nearWalls, pos.x, pos.y, pos.z) < CAM.walls.lensMargin) cost += 1;
  if (wallHides(nearWalls, pos, target.x, target.y, target.z, SIGHT_LIE)) cost += 1;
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
