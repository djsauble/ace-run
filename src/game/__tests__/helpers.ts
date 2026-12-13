/** Test helpers for the round engine: fake throws, a hand-built course, and injected deps. */
import type {
  CourseDef, FlightEvent, FlightEventType, GolferDef, HoleDef, HoleWorld, PlayerConfig, RoundConfig, RoundEngine,
  ShotSetup, SurfaceType, SwingResult, ThrowOutcome, ThrowResult, Vec2, Vec3, WindState,
} from '../../core/types';
import { GOLFERS } from '../../data/golfers';
import { makeTestWorld, type TestWorldOptions } from '../../testing/worlds';
import type { RoundDeps } from '../round';

export const SETUP: ShotSetup = {
  discId: 'anchor', style: 'backhand', shot: 'drive', heading: 0, hyzerDeg: 0, launchDeg: 9, noseDeg: -1,
};
export const PUTT: ShotSetup = { ...SETUP, shot: 'putt', launchDeg: 3, noseDeg: 0 };
export const SWING: SwingResult = { mechanic: 'threeClick', power: 0.9, timing: 0, path: 0, tempo: 0, quality: 'perfect' };

export interface FakeThrowOpts {
  /** Ground-track waypoints between the start and the rest point. */
  via?: Vec2[];
  events?: (FlightEventType | (Partial<FlightEvent> & { type: FlightEventType }))[];
  inBasket?: boolean;
  inWater?: boolean;
  /** Rest surface. Defaults to the world's surface at rest, else fairway. */
  surface?: SurfaceType;
  world?: HoleWorld;
}

/** A ThrowResult whose ground track runs from `from` through `via` to `to`, sampled every 0.5 m. */
export function fakeThrow(from: Vec2 | Vec3, to: Vec2, opts: FakeThrowOpts = {}): ThrowResult {
  const pts: Vec2[] = [{ x: from.x, z: from.z }, ...(opts.via ?? []), { x: to.x, z: to.z }];
  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.5));
    for (let k = 0; k < n; k++) {
      xs.push(a.x + ((b.x - a.x) * k) / n);
      zs.push(a.z + ((b.z - a.z) * k) / n);
    }
  }
  xs.push(to.x);
  zs.push(to.z);
  const count = xs.length;
  const samples = new Float32Array(count * 7);
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 1;
    samples[i * 7] = xs[i];
    samples[i * 7 + 1] = 1 + 4 * t * (1 - t);
    samples[i * 7 + 2] = zs[i];
    samples[i * 7 + 6] = 1;
  }
  const w = opts.world;
  const y = w ? w.heightAt(to.x, to.z) : 0;
  const rest: Vec3 = { x: to.x, y, z: to.z };
  const events: FlightEvent[] = (opts.events ?? []).map((e) => {
    const base = typeof e === 'string' ? { type: e } : e;
    return { t: 1, position: rest, speed: 5, intensity: 0.5, ...base };
  });
  const total = Math.hypot(to.x - from.x, to.z - from.z);
  return {
    sampleHz: 120,
    count,
    samples,
    events,
    firstGround: count - 1,
    rest: {
      position: rest,
      orientation: { x: 0, y: 0, z: 0, w: 1 },
      surface: opts.surface ?? (w ? w.surfaceAt(to.x, to.z) : 'fairway'),
      inBasket: opts.inBasket ?? false,
      inWater: opts.inWater ?? false,
    },
    stats: { releaseSpeed: 20, spinRpm: 900, carry: total, total, apex: 4, airTime: 3, totalTime: 4 },
  };
}

/** Throw for the current player to a point. */
export function throwTo(engine: RoundEngine, to: Vec2, opts: Omit<FakeThrowOpts, 'world'> = {}, setup = SETUP): ThrowOutcome {
  const t = engine.turn();
  if (!t) throw new Error('no turn');
  return engine.resolveThrow(setup, SWING, fakeThrow(t.lie.position, to, { ...opts, world: engine.world() }));
}

/** Throw for the current player straight into the basket. */
export function holeIt(engine: RoundEngine, opts: Omit<FakeThrowOpts, 'world' | 'inBasket'> = {}, setup = SETUP): ThrowOutcome {
  const b = engine.world().basket;
  return throwTo(engine, { x: b.x, z: b.z }, { events: ['chains', 'holed'], ...opts, inBasket: true }, setup);
}

/** A point `d` m short of the basket on the tee side (the test basket sits straight down -Z). */
export function short(engine: RoundEngine, d: number): Vec2 {
  const b = engine.world().basket;
  return { x: b.x, z: b.z + d };
}

/** A course of straight holes 100 m (par 3), 200 m (par 4), or 300 m (par 5) long. */
export function testCourse(pars: number[], id = 'test-course'): CourseDef {
  const holes: HoleDef[] = pars.map((par, i) => ({
    number: i + 1,
    name: `Hole ${i + 1}`,
    par: par as 3 | 4 | 5,
    seed: i + 1,
    path: [{ x: 0, z: 0, w: 10 }, { x: 0, z: -holeLength(par), w: 10 }],
    vegetation: { density: 0 },
    tip: 'Test hole.',
  }));
  return {
    id, name: 'Test Course', location: 'Nowhere', theme: 'links', blurb: 'Flat.', difficulty: 1, seed: 1,
    defaultWind: 'calm', defaultTime: 'midday', signatureHole: 1, holes,
  };
}

export function holeLength(par: number): number {
  return par === 3 ? 100 : par === 4 ? 200 : 300;
}

export interface DepsOpts {
  /** Extra world options per hole number. */
  world?: (hole: HoleDef) => TestWorldOptions;
  /** Edit the built world (add mandos, a drop zone, a second tee). */
  patch?: (world: HoleWorld, hole: HoleDef) => HoleWorld;
  golfers?: GolferDef[];
}

export const DAY_WIND: WindState = { heading: 0.5, speed: 3, gust: 0.3 };

export function testDeps(course: CourseDef, opts: DepsOpts = {}): Partial<RoundDeps> & { built: number[]; windSeeds: number[] } {
  const cache = new Map<number, HoleWorld>();
  const built: number[] = [];
  const windSeeds: number[] = [];
  return {
    built,
    windSeeds,
    courses: [course],
    golfers: opts.golfers ?? GOLFERS,
    buildHoleWorld: (c, n) => {
      built.push(n);
      const cached = cache.get(n);
      if (cached) return cached;
      const hole = c.holes.find((h) => h.number === n)!;
      const base = makeTestWorld({
        par: hole.par,
        basket: { x: 0, z: -holeLength(hole.par) },
        ...(opts.world?.(hole) ?? {}),
      });
      const w = opts.patch ? opts.patch({ ...base, number: n }, hole) : { ...base, number: n };
      cache.set(n, w);
      return w;
    },
    rollWind: () => ({ ...DAY_WIND }),
    createWindField: (state, _world, seed) => {
      windSeeds.push(seed);
      return {
        state,
        sample: (_x, _y, _z, _t, out) => {
          out.x = Math.sin(state.heading) * state.speed;
          out.y = 0;
          out.z = -Math.cos(state.heading) * state.speed;
          return out;
        },
      };
    },
  };
}

export function player(i: number, over: Partial<PlayerConfig> = {}): PlayerConfig {
  const ids = ['bo', 'mara', 'dane', 'priya'];
  return {
    name: `P${i + 1}`, golferId: ids[i % ids.length], device: 'kbm', swing: 'threeClick', difficulty: 'amateur',
    tee: 'pro', color: '#32CD32', ...over,
  };
}

export function roundConfig(course: CourseDef, over: Partial<RoundConfig> = {}): RoundConfig {
  return {
    courseId: course.id,
    holes: course.holes.map((h) => h.number),
    mode: 'stroke',
    players: [player(0)],
    wind: 'breezy',
    timeOfDay: 'midday',
    gimmeM: 3,
    maxOverPar: 4,
    seed: 7,
    ...over,
  };
}

/**
 * Play the current hole to the end with a fixed number of strokes per player. Each throw before the
 * last lands short of the basket, farther for those with more throws left, outside the gimme.
 */
export function playHole(engine: RoundEngine, targets: number[]): void {
  if (engine.state.phase === 'intro') engine.startHole();
  let guard = 0;
  while (engine.state.phase === 'turn') {
    if (guard++ > 200) throw new Error('hole did not finish');
    const t = engine.turn();
    if (!t) {
      engine.advance();
      continue;
    }
    const left = targets[t.playerIndex] - t.throwNumber;
    if (left <= 0) holeIt(engine);
    else throwTo(engine, short(engine, 5 + 10 * left));
    engine.advance();
  }
}
