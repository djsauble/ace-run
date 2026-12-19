import { CIRCLE1_M, CIRCLE2_M, SURFACE_PROPS, surfaceProps } from '../core/constants';
import { clamp, dist2D, radToDeg } from '../core/math';
import type { GolferDef, HoleWorld, LieInfo, SurfaceType, ThemeId, TreeInstance, Vec3, WallBox } from '../core/types';
import { wallBoxDistance } from '../course/walls';
import { TUNING } from '../tuning';
import type { LieTuning } from '../tuning/lie';

/** DESIGN §6: these lies carry no penalty at all, whatever the slope or trunks. */
const CLEAN: ReadonlySet<SurfaceType> = new Set<SurfaceType>(['tee', 'fairway', 'green']);

const treeScratch: TreeInstance[] = [];
const wallScratch: WallBox[] = [];
const normalScratch: Vec3 = { x: 0, y: 1, z: 0 };

/** Base power and error multipliers for a surface, with the balance pass overrides applied. */
export function surfaceLieFactors(surface: SurfaceType, tuning: LieTuning = TUNING.lie, theme?: ThemeId): { power: number; error: number } {
  const base = theme ? surfaceProps(theme, surface) : SURFACE_PROPS[surface];
  const o = tuning.surfaceOverrides[surface];
  return { power: o?.liePower ?? base.liePower, error: o?.lieError ?? base.lieError };
}

/** Fraction of a lie penalty the golfer's scramble removes, 0..scrambleRelief. */
export function scrambleRelief(golfer: GolferDef, tuning: LieTuning = TUNING.lie): number {
  const span = tuning.scrambleCeil - tuning.scrambleFloor;
  const t = span > 0 ? clamp((golfer.attributes.scramble - tuning.scrambleFloor) / span, 0, 1) : 1;
  return tuning.scrambleRelief * t;
}

export function makeLie(world: HoleWorld, x: number, z: number, onTee: boolean, golfer: GolferDef): LieInfo {
  return makeLieWith(world, x, z, onTee, golfer, TUNING.lie);
}

/** makeLie with explicit tuning, for tests and the balance pass. */
export function makeLieWith(
  world: HoleWorld, x: number, z: number, onTee: boolean, golfer: GolferDef, tuning: LieTuning,
): LieInfo {
  const y = world.heightAt(x, z);
  const surface: SurfaceType = onTee ? 'tee' : world.surfaceAt(x, z);
  const n = world.normalAt(x, z, normalScratch);
  const slopeDeg = radToDeg(Math.acos(clamp(n.y, -1, 1)));

  // Closest trunk or wall surface within reach; 1 when the lie touches it.
  let obstruction = 0;
  const reach = tuning.trunkRadiusM;
  if (reach > 0) {
    for (const t of world.treesNear(x, z, reach, treeScratch)) {
      const gap = Math.max(0, dist2D(x, z, t.x, t.z) - t.trunkRadius);
      obstruction = Math.max(obstruction, clamp(1 - gap / reach, 0, 1));
    }
    treeScratch.length = 0;
    if ((world.walls?.length ?? 0) > 0) {
      const headroom = tuning.relief.wallHeadroomM;
      for (const b of world.wallsNear(x, z, reach, wallScratch)) {
        // A lintel clear overhead is not in the swing.
        if (b.bottom > 0 && b.y + b.bottom - y >= headroom) continue;
        obstruction = Math.max(obstruction, clamp(1 - wallBoxDistance(b, x, z) / reach, 0, 1));
      }
      wallScratch.length = 0;
    }
  }

  let powerFactor = 1;
  let errorFactor = 1;
  if (!onTee && !CLEAN.has(surface)) {
    const base = surfaceLieFactors(surface, tuning, world.theme);
    const slopePen = tuning.slopeErrorMax * clamp(slopeDeg / tuning.slopeRefDeg, 0, 1);
    const trunkPen = tuning.trunkPowerMax * obstruction;
    const rawPower = base.power * (1 - trunkPen);
    const rawError = base.error * (1 + slopePen);
    const keep = 1 - scrambleRelief(golfer, tuning);
    powerFactor = 1 - (1 - rawPower) * keep;
    errorFactor = 1 + (rawError - 1) * keep;
  }

  const d = dist2D(x, z, world.basket.x, world.basket.z);
  return {
    position: { x, y, z },
    surface,
    onTee,
    distanceToBasket: d,
    elevationToBasket: world.basket.y - y,
    slopeDeg,
    obstruction,
    powerFactor,
    errorFactor,
    inCircle1: d <= CIRCLE1_M,
    inCircle2: d <= CIRCLE2_M,
  };
}
