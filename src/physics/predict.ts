/**
 * Shot preview (DESIGN §8): the shot thrown perfectly at a given power. Zero execution error,
 * ideal mode (no random branch strikes or trunk scatter), the real wind field or still air.
 */
import { DIFFICULTIES } from '../data/difficulty';
import type {
  DifficultyDef, DiscDef, FlightPrediction, GolferDef, HoleWorld, LieInfo, ShotSetup, ThrowResult, Vec3, WindField,
} from '../core/types';
import { simulateThrow } from './sim';
import { computeRelease, perfectSwing } from './throwModel';
import { STILL_AIR } from './wind';

/** A difficulty with no execution error at all. */
export const PERFECT: DifficultyDef = { ...DIFFICULTIES.amateur, errorScale: 0, noiseScale: 0 };

/** Preview simulation settings. Rollers on long slopes can run on; a preview gives up sooner. */
const PREVIEW_MAX_TIME = 15;
const PREVIEW_SAMPLE_HZ = 60;
const PREVIEW_SEED = 1;

export function predictFlight(
  world: HoleWorld, wind: WindField | null, golfer: GolferDef, disc: DiscDef, setup: ShotSetup, power: number, lie: LieInfo,
): FlightPrediction {
  return predictFlightDetailed(world, wind, golfer, disc, setup, power, lie).prediction;
}

/** predictFlight, plus the full simulation it came from. */
export function predictFlightDetailed(
  world: HoleWorld, wind: WindField | null, golfer: GolferDef, disc: DiscDef, setup: ShotSetup, power: number, lie: LieInfo,
): { prediction: FlightPrediction; result: ThrowResult } {
  const release = computeRelease({
    golfer, disc, setup, swing: perfectSwing(power), lie, difficulty: PERFECT, seed: PREVIEW_SEED,
  });
  const result = simulateThrow(world, wind ?? STILL_AIR, disc, release, {
    seed: PREVIEW_SEED, ideal: true, maxTime: PREVIEW_MAX_TIME, sampleHz: PREVIEW_SAMPLE_HZ,
  });
  return { prediction: toPrediction(world, result), result };
}

/** Turn a simulation into a preview: the air path, the landing, the rest, and the first block. */
export function toPrediction(world: HoleWorld, r: ThrowResult): FlightPrediction {
  const s = r.samples;
  const ground = r.events.find((e) => e.type === 'ground' || e.type === 'water');
  const landingT = ground ? ground.t : r.stats.totalTime;
  // Air path: samples up to the landing, then the exact landing point.
  const last = Math.min(r.count - 1, Math.floor(landingT * r.sampleHz));
  const count = last + 2;
  const points = new Float32Array(count * 3);
  for (let i = 0; i <= last; i++) {
    points[i * 3] = s[i * 7];
    points[i * 3 + 1] = s[i * 7 + 1];
    points[i * 3 + 2] = s[i * 7 + 2];
  }
  const landing: Vec3 = ground ? { ...ground.position } : { ...r.rest.position };
  points[(count - 1) * 3] = landing.x;
  points[(count - 1) * 3 + 1] = landing.y;
  points[(count - 1) * 3 + 2] = landing.z;

  let blocked: Vec3 | null = null;
  for (const e of r.events) {
    if (e.t > landingT) break;
    if (e.type === 'trunk' || e.type === 'rock' || e.type === 'wall') {
      blocked = { ...e.position };
      break;
    }
  }
  const rest = r.rest.position;
  return {
    points,
    count,
    landing,
    rest: { ...rest },
    restSurface: r.rest.surface,
    restOb: r.rest.inWater || world.obAt(rest.x, rest.z) === 1,
    restInBasket: r.rest.inBasket,
    blocked,
    apex: r.stats.apex,
    carry: r.stats.carry,
    total: r.stats.total,
    airTime: r.stats.airTime,
  };
}
