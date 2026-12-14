/**
 * How far a golfer can hope to hole out from: their longest perfect drive with a little roll.
 * It decides whether "for an ace", "for eagle", and the like are worth saying (DESIGN §14, voice).
 */
import type { DiscDef, GolferDef, HoleWorld, LieInfo, Vec3 } from '../core/types';
import { discById } from '../data/discs';
import { PERFECT } from '../physics/predict';
import { simulateThrow } from '../physics/sim';
import { computeRelease, defaultSetup, perfectSwing } from '../physics/throwModel';
import { STILL_AIR } from '../physics/wind';

/** A drive rolls on after it lands; the reach allows for some of it. */
export const REACH_ROLL = 1.12;
/** Each meter the basket sits below the lie adds this much reach, and each meter above takes it away. */
export const REACH_PER_DROP_M = 1.5;

const cache = new Map<string, number>();

const FLAT_LIE: LieInfo = {
  position: { x: 0, y: 0, z: 0 }, surface: 'fairway', onTee: false, distanceToBasket: 5000, elevationToBasket: 0,
  slopeDeg: 0, obstruction: 0, powerFactor: 1, errorFactor: 1, inCircle1: false, inCircle2: false,
};

/** Flat, still-air carry of the golfer's longest perfect full-power drive (m). Cached per golfer. */
export function longestCarry(golfer: GolferDef): number {
  const a = golfer.attributes;
  const key = `${golfer.id}|${a.power}|${a.forehand}|${golfer.handedness}|${golfer.appearance.heightM}|${golfer.bag.join(',')}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let best = 0;
  for (const id of golfer.bag) {
    let disc: DiscDef;
    try {
      disc = discById(id);
    } catch {
      continue;
    }
    if (disc.class === 'putter') continue;
    const setup = defaultSetup(golfer, disc, golfer.preferredStyle, 'drive', 0);
    const release = computeRelease({ golfer, disc, setup, swing: perfectSwing(1), lie: FLAT_LIE, difficulty: PERFECT, seed: 1 });
    const res = simulateThrow(flatWorld(), STILL_AIR, disc, release, { seed: 1, ideal: true, stopAtGround: true, sampleHz: 10, maxTime: 12 });
    const p = res.events.length ? res.events[res.events.length - 1].position : res.rest.position;
    best = Math.max(best, Math.hypot(p.x, p.z));
  }
  cache.set(key, best);
  return best;
}

/** How far from the basket this golfer can hole out from this lie (m). */
export function holeOutReach(golfer: GolferDef, lie: LieInfo): number {
  const flat = longestCarry(golfer) * REACH_ROLL * lie.powerFactor;
  return Math.max(0, flat - REACH_PER_DROP_M * lie.elevationToBasket);
}

let flat: HoleWorld | null = null;

/** Endless flat fairway with nothing on it. */
function flatWorld(): HoleWorld {
  if (flat) return flat;
  const tee = { x: 0, y: 0, z: 0, heading: 0, width: 1.5, length: 3.5 };
  flat = {
    courseId: 'flat', theme: 'links', number: 1, name: 'Flat', par: 3, tip: '',
    bounds: { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 },
    tees: { pro: tee, am: tee },
    basket: { x: 0, y: 0, z: -5000 },
    path: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -5000 }],
    pathHalfWidth: [20, 20],
    lengthM: { pro: 5000, am: 5000 },
    exposure: 1,
    greenRadius: 0,
    grid: { originX: 0, originZ: 0, cell: 1, cols: 1, rows: 1, heights: new Float32Array(1), surface: new Uint8Array([1]), ob: new Uint8Array(1) },
    trees: [], rocks: [], walls: [], water: [], obRegions: [], mandos: [], dropZone: null,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: Vec3) => {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return out;
    },
    surfaceAt: () => 'fairway',
    obAt: () => 0,
    waterLevelAt: () => -Infinity,
    treesNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
    rocksNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
    wallsNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
    pathInfo: (x: number, z: number) => ({ along: Math.max(0, -z), offset: x, halfWidth: 20 }),
  };
  return flat;
}
