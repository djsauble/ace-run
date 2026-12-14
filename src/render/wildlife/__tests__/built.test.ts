import { describe, expect, it } from 'vitest';
import type { CourseDef, GraphicsQuality, HoleWorld, Vec3, WallBox, WindState } from '../../../core/types';
import { buildHoleWorld, stressCourse } from '../../../course';
import { wallBoxDistance } from '../../../course/walls';
import { courseById } from '../../../courses';
import type { Animal } from '../animal';
import { D_FLEE } from '../deer';
import { F_PAVE, KEEP_DEER, KEEP_FOOT, segBoxGap } from '../habitat';
import { KINDS } from '../kinds';
import { R_BOLT, R_FREEZE, S_FREEZE, S_RUN } from '../mammals';
import { WildlifeSim } from '../sim';
import { duckPond, spawnWildlife } from '../spawn';

const WIND: WindState = { heading: 1.2, speed: 5, gust: 0.3 };
const H = 1 / 60;

const worlds = new Map<string, HoleWorld>();
function world(c: CourseDef, h: number): HoleWorld {
  const k = `${c.id}/${h}`;
  let w = worlds.get(k);
  if (!w) {
    w = buildHoleWorld(c, h);
    worlds.set(k, w);
  }
  return w;
}

/** Distance from a point to a deer's body: a capsule from rump to nose, 0.3 m round (as deer.test.ts). */
function toBody(a: Animal, x: number, y: number, z: number): number {
  const fx = Math.sin(a.yaw);
  const fz = Math.cos(a.yaw);
  const half = 0.55 * a.s;
  const rx = x - a.x;
  const ry = y - (a.y + 0.1 * a.s);
  const rz = z - a.z;
  const t = Math.max(-half, Math.min(half, rx * fx + rz * fz));
  return Math.hypot(rx - fx * t, ry, rz - fz * t) - 0.3 * a.s;
}

/** On its feet on the ground: not flying, perched, on a trunk, or afloat. */
function onFoot(a: Animal): boolean {
  return !a.hidden && !a.air && !a.perch && !a.basis && !(a.lvl > -Infinity);
}

/** Running from trouble: the one time an animal may pass inside its keep-out of a wall. */
function fleeing(a: Animal): boolean {
  if (a.kind.wary) return a.mode === D_FLEE;
  const b = a.kind.base;
  if (b === 'rabbit' || b === 'jackrabbit') return a.mode === R_FREEZE || a.mode === R_BOLT;
  if (b === 'squirrel') return a.mode === S_FREEZE || a.mode === S_RUN;
  return false;
}

/** Distance from an animal's center to the nearest wall box's footprint, out to its keep-out (m). */
function keepGap(w: HoleWorld, a: Animal, near: WallBox[]): number {
  const K = a.kind.wary ? KEEP_DEER : KEEP_FOOT;
  let g = K;
  for (const b of w.wallsNear(a.x, a.z, K, near)) g = Math.min(g, wallBoxDistance(b, a.x, a.z));
  return g;
}

interface Tally {
  steps: number;
  /** Least distance from a grounded animal's center to a wall box's footprint (m). */
  wallGap: number;
  wallWho: string;
  /** On foot at the start, or sampled each second when not running, inside its keep-out of a wall. */
  inKeep: number;
  keepWho: string;
  /** Frames an animal on its way somewhere (running or not) was headed for a spot inside its keep-out. */
  keepTarget: number;
  targetWho: string;
  inWall: number;
  onPaving: number;
  pavingWho: string;
  discMin: number;
  discWho: string;
  deerMin: number;
  throws: number;
  perchedOnWalls: number;
  /** Frames a bird in the air had its center inside a wall box. */
  airInWall: number;
  airWho: string;
  /** Frames a bird in the air rose or fell more than 0.3 m beyond its own climb, not at the ground. */
  pops: number;
  popWho: string;
}

/**
 * 150 s of a round on one hole: a golfer walks from the tee to where each throw lands (and now and
 * then right up to an animal), throwing curving, rising and falling discs down the fairway and at
 * the animals, some of them against the walls. With `walls`, the golfer instead walks the paving
 * and along the walls a step off them, so the open side of a walled corner is where the golfer
 * stands, and throws mostly at the animal nearest a wall, at birds on wall tops, and at the walls.
 */
function play(c: CourseDef, h: number, seed: number, quality: GraphicsQuality = 'ultra', walls = false): Tally {
  const w = world(c, h);
  const sim = new WildlifeSim(w, { quality, seed });
  spawnWildlife(sim);
  const t: Tally = { steps: 0, wallGap: Infinity, wallWho: '', inKeep: 0, keepWho: '', keepTarget: 0, targetWho: '', inWall: 0, onPaving: 0, pavingWho: '', discMin: Infinity, discWho: '', deerMin: Infinity, throws: 0, perchedOnWalls: 0, airInWall: 0, airWho: '', pops: 0, popWho: '' };
  const lastY = new Map<Animal, number>();
  const lastVy = new Map<Animal, number>();
  const near: WallBox[] = [];
  let r = (seed + 1) * 7919;
  const rand = () => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647;
  };
  const tee = w.tees.pro;
  const g = { x: tee.x, y: tee.y, z: tee.z };
  // The golfer's walk, the disc's flight, and what comes next.
  let walkTo: { x: number; z: number } | null = null;
  let walked = 0;
  let flight: { x0: number; y0: number; z0: number; x1: number; z1: number; T: number; peak: number; bend: number; t: number; y1?: number } | null = null;
  let wait = 2;
  const disc: Vec3 = { x: 0, y: 0, z: 0 };
  const perched = new Set<Animal>();
  const keep = (a: Animal, when: string) => {
    if (!onFoot(a) || fleeing(a)) return;
    const g = keepGap(w, a, near);
    if (g >= (a.kind.wary ? KEEP_DEER : KEEP_FOOT)) return;
    t.inKeep++;
    t.keepWho ||= `${c.id} ${h} seed ${seed} ${a.kind.id}#${a.id} mode ${a.mode} ${g.toFixed(2)} m from a wall ${when}`;
  };
  for (const a of sim.animals) keep(a, 'at the start');
  // Where the wall-walking golfer goes: paving clear of walls, and a step off the walls themselves.
  const beat: { x: number; z: number }[] = [];
  if (walls) {
    for (let i = 0; i < 4000 && beat.length < 30; i++) {
      const x = w.bounds.minX + rand() * (w.bounds.maxX - w.bounds.minX);
      const z = w.bounds.minZ + rand() * (w.bounds.maxZ - w.bounds.minZ);
      if (w.surfaceAt(x, z) === 'path' && w.wallsNear(x, z, 0.2, near).length === 0) beat.push({ x, z });
    }
    for (const b of w.walls.slice(0, 60)) if (rand() < 0.3) beat.push({ x: b.x + Math.cos(b.heading) * (b.halfThickness + 1.5), z: b.z + Math.sin(b.heading) * (b.halfThickness + 1.5) });
  }
  const wallGapOf = (x: number, z: number) => {
    let m = Infinity;
    for (const b of w.wallsNear(x, z, 40, near)) m = Math.min(m, wallBoxDistance(b, x, z));
    return m;
  };
  for (let k = 0; k < 150 * 60; k++) {
    const time = k * H;
    if (flight) {
      flight.t += H;
      const u = Math.min(1, flight.t / flight.T);
      const dx = flight.x1 - flight.x0;
      const dz = flight.z1 - flight.z0;
      const l = Math.hypot(dx, dz) || 1;
      // A fade: sideways off the line, most of it late.
      const side = flight.bend * u * u;
      disc.x = flight.x0 + dx * u - (dz / l) * side;
      disc.z = flight.z0 + dz * u + (dx / l) * side;
      disc.y = flight.y0 + ((flight.y1 ?? w.heightAt(disc.x, disc.z) + 0.1) - flight.y0) * u + flight.peak * 4 * u * (1 - u);
      sim.setDisc(disc);
      if (u >= 1) {
        sim.setDisc(null);
        walkTo = { x: disc.x, z: disc.z };
        flight = null;
      }
    } else if (walkTo) {
      const dx = walkTo.x - g.x;
      const dz = walkTo.z - g.z;
      const d = Math.hypot(dx, dz);
      walked += H;
      if (d < 0.8 || walked > 5) {
        // A long way still to go: the golfer is at the lie, as the game places them there.
        g.x = walkTo.x;
        g.z = walkTo.z;
        g.y = w.heightAt(g.x, g.z);
        walkTo = null;
        walked = 0;
        wait = 0.5 + rand();
      } else {
        g.x += (dx / d) * 1.4 * H;
        g.z += (dz / d) * 1.4 * H;
        g.y = w.heightAt(g.x, g.z);
      }
      sim.setGolfer(g);
    } else if ((wait -= H) <= 0 && walls) {
      const live = sim.animals.filter((a) => !a.hidden);
      if (rand() < 0.35 && beat.length) {
        const p = beat[Math.floor(rand() * beat.length)];
        walkTo = { x: p.x, z: p.z };
      } else {
        let tx: number;
        let ty: number;
        let tz: number;
        const onWall = live.filter((a) => a.perch?.kind === 'wall');
        let byWall: Animal | null = null;
        let bm = Infinity;
        for (const a of live) {
          if (!onFoot(a)) continue;
          const m = wallGapOf(a.x, a.z);
          if (m < bm) {
            bm = m;
            byWall = a;
          }
        }
        const pick = rand();
        if (pick < 0.25 && onWall.length) {
          const a = onWall[Math.floor(rand() * onWall.length)];
          tx = a.x;
          ty = a.y;
          tz = a.z;
        } else if (pick < 0.65 && byWall) {
          tx = byWall.x + (rand() - 0.5) * 2;
          tz = byWall.z + (rand() - 0.5) * 2;
          ty = w.heightAt(tx, tz) + 0.3;
        } else if (pick < 0.8) {
          const b = w.walls[Math.floor(rand() * w.walls.length)];
          tx = b.x;
          tz = b.z;
          ty = b.y + b.top + 0.05;
        } else {
          tx = g.x + 30;
          tz = g.z;
          ty = w.heightAt(tx, tz);
        }
        const d = Math.hypot(tx - g.x, tz - g.z);
        if (d > 8 && d < 140) {
          const speed = 16 + rand() * 12;
          // Low and flat, ending where it was aimed.
          flight = { x0: g.x, y0: g.y + 1.4, z0: g.z, x1: tx, z1: tz, T: d / speed, peak: rand() * 3, bend: (rand() - 0.5) * 10, t: 0, y1: ty };
          t.throws++;
        } else wait = 0.4;
      }
    } else if (wait <= 0) {
      const live = sim.animals.filter((a) => !a.hidden);
      if (rand() < 0.2 && live.length) {
        // Walk right up to one.
        const a = live[Math.floor(rand() * live.length)];
        walkTo = { x: a.x + 1.5, z: a.z };
      } else {
        // Throw: down the fairway, or at an animal (some stand by a wall).
        let tx: number;
        let tz: number;
        if (rand() < 0.5 && live.length) {
          const a = live[Math.floor(rand() * live.length)];
          tx = a.x + (rand() - 0.5) * 3;
          tz = a.z + (rand() - 0.5) * 3;
        } else {
          const pi = w.pathInfo(g.x, g.z);
          const i = Math.min(w.path.length - 1, Math.round((pi.along + 40 + rand() * 60) / 2));
          tx = w.path[i].x + (rand() - 0.5) * 20;
          tz = w.path[i].z + (rand() - 0.5) * 20;
        }
        const d = Math.hypot(tx - g.x, tz - g.z);
        if (d > 8) {
          const speed = 18 + rand() * 10;
          flight = { x0: g.x, y0: g.y + 1.5, z0: g.z, x1: tx, z1: tz, T: d / speed, peak: 1 + rand() * 8, bend: (rand() - 0.5) * 16, t: 0 };
          t.throws++;
        } else wait = 0.5;
      }
    }
    sim.update(H, WIND);
    t.steps++;
    if ((k + 1) % 60 === 0) for (const a of sim.animals) keep(a, `at t=${((k + 1) * H).toFixed(0)}`);
    for (const a of sim.animals) {
      // Every spot an animal on its feet heads for, at a run or a walk, is clear of its keep-out.
      if (!onFoot(a) || a.spd < 0.05 || (a.tx === a.x && a.tz === a.z)) continue;
      const K = a.kind.wary ? KEEP_DEER : KEEP_FOOT;
      let m = K;
      for (const b of w.wallsNear(a.tx, a.tz, K, near)) m = Math.min(m, wallBoxDistance(b, a.tx, a.tz));
      if (m >= K) continue;
      t.keepTarget++;
      t.targetWho ||= `${c.id} ${h} seed ${seed} ${a.kind.id}#${a.id} mode ${a.mode} headed ${m.toFixed(2)} m from a wall at t=${time.toFixed(1)}`;
    }
    for (const a of sim.animals) {
      if (a.hidden) {
        lastY.delete(a);
        continue;
      }
      const who = `${c.id} ${h} seed ${seed} ${a.kind.id}#${a.id} mode ${a.mode} at ${a.x.toFixed(2)},${a.z.toFixed(2)} t=${time.toFixed(1)}`;
      if (sim.discOn) {
        const dd = Math.hypot(a.x - sim.dx, a.y - sim.dy, a.z - sim.dz);
        if (dd < t.discMin) {
          t.discMin = dd;
          t.discWho = who;
        }
        if (a.kind.wary) t.deerMin = Math.min(t.deerMin, toBody(a, sim.dx, sim.dy, sim.dz));
      }
      const y0 = lastY.get(a);
      const vy0 = lastVy.get(a) ?? 0;
      lastY.set(a, a.y);
      lastVy.set(a, a.vy);
      if (a.air) {
        for (const b of w.wallsNear(a.x, a.z, 0, near)) {
          if (wallBoxDistance(b, a.x, a.z) <= 0 && a.y > b.y + b.bottom && a.y < b.y + b.top) {
            t.airInWall++;
            t.airWho ||= `${who} in box ${b.id}`;
          }
        }
        // The ground's own clamp (0.4 of the bird's size over it) is older than walls; any other
        // jump is one.
        const dy = y0 === undefined ? 0 : a.y - y0;
        const atFloor = a.y < Math.max(sim.habitat.groundY(a.x, a.z), w.waterLevelAt(a.x, a.z)) + 0.4 * a.s + 0.05;
        if (Math.min(Math.abs(dy - vy0 * H), Math.abs(dy - a.vy * H)) > 0.3 && !atFloor) {
          t.pops++;
          t.popWho ||= `${who} y ${y0?.toFixed(2)} -> ${a.y.toFixed(2)}`;
        }
      }
      if (a.air || a.basis || a.lvl > -Infinity) continue;
      if (a.perch) {
        if (a.perch.kind === 'wall') perched.add(a);
        continue;
      }
      // On its feet on the ground: outside every wall, and off the paving.
      for (const b of w.wallsNear(a.x, a.z, 3, near)) {
        const gap = wallBoxDistance(b, a.x, a.z);
        if (gap <= 0) t.inWall++;
        if (gap < t.wallGap) {
          t.wallGap = gap;
          t.wallWho = who;
        }
      }
      if (w.surfaceAt(a.x, a.z) === 'path') {
        t.onPaving++;
        t.pavingWho ||= who;
      }
    }
  }
  t.perchedOnWalls = perched.size;
  return t;
}

describe('walls and paving', () => {
  it('the straight-line gap to a wall box is the least gap along the line', () => {
    const b: WallBox = { id: 0, wall: 0, kind: 'brick', x: 3, y: 0, z: -2, heading: 0.7, halfLength: 2.5, halfThickness: 0.2, bottom: 0, top: 2 };
    let r = 12345;
    const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647) * 16 - 8;
    for (let i = 0; i < 300; i++) {
      const x0 = rand() + 3;
      const z0 = rand() - 2;
      const dx = rand();
      const dz = rand();
      let brute = Infinity;
      for (let k = 0; k <= 2000; k++) brute = Math.min(brute, wallBoxDistance(b, x0 + (dx * k) / 2000, z0 + (dz * k) / 2000));
      expect(segBoxGap(b, x0, z0, dx, dz)).toBeCloseTo(brute, 2);
    }
  });

  it('the park and the moor have walls and paving where the stress holes say', { timeout: 60_000 }, () => {
    for (const theme of ['urban', 'highlands'] as const) {
      const w = world(stressCourse(theme), 1);
      expect(w.walls.length, theme).toBeGreaterThan(20);
      const sim = new WildlifeSim(w, { quality: 'ultra', seed: 0 });
      expect(sim.habitat.walled && sim.habitat.paved, theme).toBe(true);
      expect(sim.habitat.flags.some((f) => f & F_PAVE), theme).toBe(true);
      expect(sim.habitat.perches.some((p) => p.kind === 'wall'), `${theme}: wall tops to perch on`).toBe(true);
    }
  });

  // Seeds 0 to 2 on the stress holes, and one run each on walled holes of the two new courses (the
  // moor's with deer).
  const RUNS: [CourseDef, number, number][] = [
    ...[0, 1, 2].flatMap((s) => [[stressCourse('urban'), 1, s], [stressCourse('highlands'), 1, s]] as [CourseDef, number, number][]),
    [courseById('foundry-park'), 10, 0], [courseById('foundry-park'), 14, 2], [courseById('foundry-park'), 16, 0],
    [courseById('stag-moor'), 1, 0], [courseById('stag-moor'), 18, 0],
  ];
  for (const [c, h, seed] of RUNS) {
    it(`${c.id} ${h} seed ${seed}: over 150 s of play nothing lives by a wall, stands in one, or walks on paving, and the disc never touches anything`, { timeout: 240_000 }, () => {
      const t = play(c, h, seed);
      expect(t.throws, 'throws').toBeGreaterThan(8);
      expect(t.inWall, `inside a wall: ${t.wallWho}`).toBe(0);
      // Only a run from trouble takes an animal inside its keep-out of a wall.
      expect(t.inKeep, `by a wall: ${t.keepWho}`).toBe(0);
      expect(t.keepTarget, `headed for a wall: ${t.targetWho}`).toBe(0);
      expect(t.wallGap, `nearest a wall: ${t.wallWho}`).toBeGreaterThan(0.25);
      expect(t.onPaving, `on paving: ${t.pavingWho}`).toBe(0);
      // Birds go over walls, not through them, and never jump onto one.
      expect(t.airInWall, `in the air inside a wall: ${t.airWho}`).toBe(0);
      expect(t.pops, `a jump in the air: ${t.popWho}`).toBe(0);
      expect(t.discMin, `nearest the disc: ${t.discWho}`).toBeGreaterThan(0.5);
      if (t.deerMin < Infinity) expect(t.deerMin, 'deer nearest the disc').toBeGreaterThan(2);
    });
  }
});

describe('a golfer who walks the walls', () => {
  // The open side of a walled corner is where this golfer stands, so the spots an animal there would
  // choose are all too near the golfer: it still runs on clear of the wall, and never lies up by it.
  for (const [h, seed, q] of [[14, 5, 'low'], [14, 9, 'high'], [6, 1, 'low']] as const) {
    it(`foundry-park ${h} seed ${seed} ${q}: no animal rests by a wall, makes its home there, or heads for a spot by one`, { timeout: 240_000 }, () => {
      const t = play(courseById('foundry-park'), h, seed, q, true);
      expect(t.throws, 'throws').toBeGreaterThan(8);
      expect(t.inKeep, `by a wall: ${t.keepWho}`).toBe(0);
      expect(t.keepTarget, `headed for a wall: ${t.targetWho}`).toBe(0);
      expect(t.inWall, `inside a wall: ${t.wallWho}`).toBe(0);
      expect(t.discMin, `nearest the disc: ${t.discWho}`).toBeGreaterThan(0.5);
    });
  }
});

describe('the park', () => {
  it('its animals are tame: they keep two thirds of their wild distance from a golfer', { timeout: 60_000 }, () => {
    const park = new WildlifeSim(world(courseById('foundry-park'), 1), { quality: 'high' });
    const wood = new WildlifeSim(world(courseById('cedar-hollow'), 2), { quality: 'high' });
    for (const sim of [park, wood]) sim.setGolfer({ x: 0, y: 0, z: 0 });
    // Behind the golfer, so only the distance counts, not the line of play.
    const k = KINDS.squirrel;
    const d = k.golferClear;
    const away = (sim: WildlifeSim, r: number) => sim.golferZone(-sim.gdx * r, -sim.gdz * r, d);
    expect(away(wood, d * 0.8)).toBe(true);
    expect(away(park, d * 0.8)).toBe(false);
    expect(away(park, d * 0.6)).toBe(true);
    expect(park.tame).toBeCloseTo(2 / 3, 6);
    expect(wood.tame).toBe(1);
  });

  it('has its own cast: squirrels, robins, sparrows, crows, rabbits, mallards on every duck pond, and nothing of the desert', { timeout: 120_000 }, () => {
    const seen = new Set<string>();
    for (const hole of courseById('foundry-park').holes) {
      const w = world(courseById('foundry-park'), hole.number);
      const sim = new WildlifeSim(w, { quality: 'ultra' });
      spawnWildlife(sim);
      for (const a of sim.animals) seen.add(a.kind.id);
      const ducks = sim.animals.filter((a) => a.kind.id === 'drake' || a.kind.id === 'hen');
      // A pond big enough always has its pair; a fountain's basin has none.
      expect(ducks.length, `park ${hole.number}: ducks`).toBe(w.water.some(duckPond) ? 2 : 0);
    }
    expect([...seen].sort()).toEqual(['crow', 'drake', 'hen', 'rabbit', 'robin', 'sparrow', 'squirrel']);
  });
});

describe('the moor', () => {
  it('has its own cast: red deer, a hare, grouse, ravens, a buzzard', { timeout: 120_000 }, () => {
    const seen = new Set<string>();
    for (const hole of courseById('stag-moor').holes) {
      const sim = new WildlifeSim(world(courseById('stag-moor'), hole.number), { quality: 'ultra' });
      spawnWildlife(sim);
      for (const a of sim.animals) seen.add(a.kind.id);
      expect(sim.animals.filter((a) => a.kind.id === 'buzzard').length, `moor ${hole.number}`).toBe(1);
    }
    expect([...seen].sort()).toEqual(['buzzard', 'grouse', 'hare', 'raven', 'reddeer']);
  });

  it('keeps its grouse in the heather and its red deer larger than a black-tail', { timeout: 60_000 }, () => {
    const sim = new WildlifeSim(world(courseById('stag-moor'), 3), { quality: 'ultra' });
    spawnWildlife(sim);
    const grouse = sim.animals.filter((a) => a.kind.id === 'grouse');
    expect(grouse.length).toBeGreaterThanOrEqual(3);
    // The covey's center is placed in the heather.
    expect(grouse.filter((a) => sim.world.surfaceAt(a.x, a.z) === 'deepRough').length).toBeGreaterThan(0);
    expect(KINDS.reddeer.size).toBeGreaterThan(1);
    expect(KINDS.reddeer.base).toBe('deer');
  });
});

/**
 * A straight wall box standing on flat ground, with nothing walled within `room` m of the spot
 * `off` m out from its face on one side but the same wall running on straight. Returns the box, the way out on that side, and the spot.
 */
function openFace(w: HoleWorld, kinds: string[], off: number, room: number) {
  const near: WallBox[] = [];
  for (const b of w.walls) {
    if (!kinds.includes(b.kind) || b.bottom > 0 || b.halfLength < 1) continue;
    for (const sg of [1, -1]) {
      // Across the run is (-sz, sx) for a run along (sin heading, -cos heading).
      const nx = Math.cos(b.heading) * sg;
      const nz = Math.sin(b.heading) * sg;
      const x = b.x + nx * (b.halfThickness + off);
      const z = b.z + nz * (b.halfThickness + off);
      if (w.wallsNear(x, z, room, near).some((o) => o !== b && !(o.wall === b.wall && Math.abs(Math.sin(o.heading - b.heading)) < 0.05))) continue;
      if (Math.abs(w.heightAt(x, z) - b.y) > 0.25 || w.waterLevelAt(x, z) > -Infinity) continue;
      return { b, nx, nz, x, z };
    }
  }
  throw new Error(`no open ${kinds.join('/')} wall face`);
}

interface Throws {
  throws: number;
  /** Least distance from any animal but a deer to the disc, and from a deer's body to it (m). */
  discMin: number;
  discWho: string;
  deerMin: number;
  deerWho: string;
  /** Frames with an animal on its feet with its body in a wall. */
  bodyIn: number;
  bodyWho: string;
  /** A deer's largest move in one frame (m). */
  deerJump: number;
  jumpWho: string;
}

/**
 * Natural play with low throws at the animals that live nearest the walls: a golfer walks the
 * fairway, and every couple of seconds a disc is thrown through the spot where the animal of the
 * kind (deer, or anything else on foot) standing nearest a wall is, along that wall or from any
 * side, 0.2 to 0.4 m up for small animals and up to 1.5 m for deer. Nothing is put anywhere by hand.
 */
function throwsAtWalls(c: CourseDef, holes: number[], seed: number, deer: boolean, dt: number, secs: number): Throws {
  const out: Throws = { throws: 0, discMin: Infinity, discWho: '', deerMin: Infinity, deerWho: '', bodyIn: 0, bodyWho: '', deerJump: 0, jumpWho: '' };
  const near: WallBox[] = [];
  for (const h of holes) {
    const w = world(c, h);
    const sim = new WildlifeSim(w, { quality: 'ultra', seed });
    spawnWildlife(sim);
    if (deer && !sim.animals.some((a) => a.kind.wary)) continue;
    let r = (seed * 31 + h) * 7919 + 1;
    const rand = () => ((r = (r * 48271) % 2147483647) / 2147483647);
    const g = { x: w.tees.pro.x, y: w.tees.pro.y, z: w.tees.pro.z };
    const disc: Vec3 = { x: 0, y: 0, z: 0 };
    let fl: { x0: number; z0: number; ux: number; uz: number; L: number; h: number; T: number; t: number } | null = null;
    let cool = 0;
    const last = new Map<Animal, [number, number]>();
    for (let k = 0; k < Math.round(secs / dt); k++) {
      const f = ((k * dt) % 150) / 150;
      const p = w.path[Math.min(w.path.length - 1, Math.floor(f * w.path.length))];
      if (!fl) {
        g.x = p.x;
        g.z = p.z;
        g.y = w.heightAt(g.x, g.z);
        sim.setGolfer(g);
      } else {
        fl.t += dt;
        const u = Math.min(1, fl.t / fl.T);
        disc.x = fl.x0 + fl.ux * fl.L * u;
        disc.z = fl.z0 + fl.uz * fl.L * u;
        disc.y = w.heightAt(disc.x, disc.z) + fl.h;
        sim.setDisc(disc);
        if (u >= 1) {
          sim.setDisc(null);
          fl = null;
          cool = 2;
        }
      }
      if (!fl && (cool -= dt) <= 0) {
        let best: Animal | null = null;
        let bestGap = Infinity;
        let bestWall: WallBox | null = null;
        for (const a of sim.animals) {
          if (!onFoot(a) || !!a.kind.wary !== deer) continue;
          for (const b of w.wallsNear(a.x, a.z, 60, near)) {
            const gap = wallBoxDistance(b, a.x, a.z);
            if (gap < bestGap) {
              bestGap = gap;
              best = a;
              bestWall = b;
            }
          }
        }
        cool = 1;
        if (best && bestWall) {
          const a = best;
          const back = deer ? 15 : 12;
          let ang = rand() * Math.PI * 2;
          let ux = Math.cos(ang);
          let uz = Math.sin(ang);
          if (rand() < 0.5) {
            const sg = rand() < 0.5 ? 1 : -1;
            ux = Math.sin(bestWall.heading) * sg;
            uz = -Math.cos(bestWall.heading) * sg;
          }
          // Thrown from a hand, not out of thin air beside something: it starts 8 m from every animal.
          const clear = (vx: number, vz: number) => sim.animals.every((o) => o.hidden || Math.hypot(o.x - (a.x - vx * back), o.z - (a.z - vz * back)) > 8);
          for (let i = 0; i < 12 && !clear(ux, uz); i++) {
            ang = rand() * Math.PI * 2;
            ux = Math.cos(ang);
            uz = Math.sin(ang);
          }
          if (clear(ux, uz)) {
            const L = 2 * back;
            fl = { x0: a.x - ux * back, z0: a.z - uz * back, ux, uz, L, h: deer ? 0.3 + rand() * 1.2 : 0.2 + rand() * 0.2, T: L / (deer ? 20 + rand() * 8 : 18 + rand() * 12), t: 0 };
            out.throws++;
          }
        }
      }
      sim.update(dt, WIND);
      for (const a of sim.animals) {
        if (a.hidden) {
          last.delete(a);
          continue;
        }
        const who = `${c.id} ${h} seed ${seed} ${a.kind.id}#${a.id} t=${(k * dt).toFixed(2)}`;
        if (sim.discOn) {
          if (a.kind.wary) {
            const d = toBody(a, disc.x, disc.y, disc.z);
            if (d < out.deerMin) {
              out.deerMin = d;
              out.deerWho = who;
            }
          } else {
            const d = Math.hypot(a.x - disc.x, a.y - disc.y, a.z - disc.z);
            if (d < out.discMin) {
              out.discMin = d;
              out.discWho = who;
            }
          }
        }
        if (!onFoot(a)) continue;
        for (const b of w.wallsNear(a.x, a.z, a.rch, near)) {
          // Under a lintel is a way through.
          if (b.bottom > 0 && a.y + 0.5 * a.rch <= b.y + b.bottom) continue;
          if (wallBoxDistance(b, a.x, a.z) < a.rch - 0.01) {
            out.bodyIn++;
            out.bodyWho ||= who;
          }
        }
        if (a.kind.wary) {
          const p0 = last.get(a);
          if (p0) {
            const j = Math.hypot(a.x - p0[0], a.z - p0[1]);
            if (j > out.deerJump) {
              out.deerJump = j;
              out.jumpWho = who;
            }
          }
          last.set(a, [a.x, a.z]);
        }
      }
    }
  }
  return out;
}

describe('animals keep away from walls', () => {
  for (const dt of [1 / 60, 1 / 30]) {
    const fps = Math.round(1 / dt);
    it(`at ${fps} frames a second, low discs thrown through the park's and the moor's small animals nearest the walls come no nearer than 0.5 m, and no body is ever in a wall`, { timeout: 240_000 }, () => {
      for (const [c, holes] of [[courseById('foundry-park'), [10, 14, 16]], [courseById('stag-moor'), [1, 14, 18]], [stressCourse('urban'), [1]]] as [CourseDef, number[]][]) {
        const t = throwsAtWalls(c, holes, 0, false, dt, 150);
        expect(t.throws, `${c.id} throws`).toBeGreaterThan(20 * holes.length);
        expect(t.discMin, `nearest the disc: ${t.discWho}`).toBeGreaterThan(0.5);
        expect(t.bodyIn, `in a wall: ${t.bodyWho}`).toBe(0);
      }
    });

    it(`at ${fps} frames a second, discs thrown through the red deer nearest the walls stay 2 m off their bodies, and no deer is in a wall${fps === 60 ? ' or moved more than 0.3 m in a frame' : ''}`, { timeout: 240_000 }, () => {
      const t = throwsAtWalls(courseById('stag-moor'), [1, 4, 11, 18], 1, true, dt, 150);
      expect(t.throws, 'throws').toBeGreaterThan(40);
      expect(t.deerMin, `nearest the disc: ${t.deerWho}`).toBeGreaterThan(2);
      expect(t.bodyIn, `in a wall: ${t.bodyWho}`).toBe(0);
      // At 30 frames a second a deer at a full run covers 0.22 m a frame, and the net's push when a
      // disc comes straight at it adds to that, as on open ground; at 60 the push stays small.
      if (fps === 60) expect(t.deerJump, `a deer's frame: ${t.jumpWho}`).toBeLessThan(0.3);
    });
  }
});

describe('the wall rule', () => {
  it('a small bird does not cross a railing between frames at 10 frames a second, below its top', { timeout: 60_000 }, () => {
    const w = world(courseById('foundry-park'), 6);
    const f = openFace(w, ['railing'], 0.3, 0.9);
    const sim = new WildlifeSim(w, { quality: 'ultra', seed: 0 });
    spawnWildlife(sim);
    const bird = sim.animals.find((a) => a.kind.id === 'sparrow') ?? sim.animals.find((a) => a.kind.fly && a.rch < 0.2)!;
    expect(bird).toBeTruthy();
    const top = f.b.y + f.b.top;
    // In the air 0.3 m off the railing, well below its top, flying straight at it at 8 m/s.
    bird.air = true;
    bird.perch = null;
    bird.x = f.x;
    bird.z = f.z;
    bird.y = f.b.y + 0.35 * f.b.top;
    bird.yaw = Math.atan2(-f.nx, -f.nz);
    bird.spd = 8;
    bird.vy = 0;
    bird.dvx = bird.dvz = 0;
    const tx = f.x - f.nx * 6;
    const tz = f.z - f.nz * 6;
    const side = (x: number, z: number) => (x - f.b.x) * f.nx + (z - f.b.z) * f.nz;
    for (let k = 0; k < 20; k++) {
      const x0 = bird.x;
      const y0 = bird.y;
      const z0 = bird.z;
      sim.flyToward(bird, tx, bird.y, tz, 8, 0.1);
      const crossed = side(x0, z0) > 0 !== side(bird.x, bird.z) > 0;
      // Across it only above its top: the step's line clears the top all the way over.
      if (crossed) expect(Math.min(y0, bird.y), `step ${k}: ${x0.toFixed(2)},${z0.toFixed(2)} to ${bird.x.toFixed(2)},${bird.z.toFixed(2)}`).toBeGreaterThanOrEqual(top);
      expect(wallBoxDistance(f.b, bird.x, bird.z) > 0 || bird.y >= top, `step ${k}: inside the railing`).toBe(true);
    }
  });
});
