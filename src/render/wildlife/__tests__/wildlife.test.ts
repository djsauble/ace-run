import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import type { GraphicsQuality, HoleWorld, WindState } from '../../../core/types';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { trunkRadiusAt } from '../../../physics/colliders';
import { POSE, R_NONE, type Animal } from '../animal';
import { createAnimalBatch, rigFor } from '../batch';
import { HANG, LINE, P_STAND, SOAR } from '../birds';
import { PELICAN } from '../shapes';
import { reach } from '../kinds';
import { WildlifeSim } from '../sim';
import { castFor, spawnWildlife } from '../spawn';

const WIND: WindState = { heading: 1.2, speed: 5, gust: 0.3 };
const H = 1 / 60;

/** A hole of each theme, a pond, a sea hole with a creek, a park pond, brick ruins, and dry-stone walls on the moor. */
const HOLES: [string, number][] = [
  ['cedar-hollow', 2], ['cedar-hollow', 16], ['saltgrass-links', 4], ['saltgrass-links', 18], ['copper-mesa', 7], ['copper-mesa', 17],
  ['foundry-park', 8], ['foundry-park', 10], ['stag-moor', 1], ['stag-moor', 13],
];

const worlds = new Map<string, HoleWorld>();
function world(c: string, h: number): HoleWorld {
  const k = `${c}/${h}`;
  let w = worlds.get(k);
  if (!w) {
    w = buildHoleWorld(courseById(c), h);
    worlds.set(k, w);
  }
  return w;
}

function make(c: string, h: number, quality: GraphicsQuality = 'high', seed = 0): WildlifeSim {
  const sim = new WildlifeSim(world(c, h), { quality, seed });
  spawnWildlife(sim);
  return sim;
}

const isWaterBird = (a: Animal) => a.kind.id === 'drake' || a.kind.id === 'hen' || a.kind.id === 'pelican' || a.kind.id === 'gull';
const flying = (a: Animal) => a.air;

describe('placement', () => {
  it('is the same every time for a hole and seed, and differs with the seed', { timeout: 120_000 }, () => {
    for (const [c, h] of HOLES) {
      const a = make(c, h).animals.map((x) => [x.kind.id, x.x, x.y, x.z, x.mode]);
      const b = make(c, h).animals.map((x) => [x.kind.id, x.x, x.y, x.z, x.mode]);
      expect(b).toEqual(a);
      const d = make(c, h, 'high', 99).animals.map((x) => [x.kind.id, x.x, x.y, x.z, x.mode]);
      expect(d).not.toEqual(a);
    }
  });

  it('puts nothing in water (bar water birds), in a trunk, on a tee, on the green, or on the fairway in front of the tee', { timeout: 120_000 }, () => {
    for (const [c, h] of HOLES) {
      const sim = make(c, h, 'ultra');
      const w = sim.world;
      expect(sim.animals.length).toBeGreaterThan(4);
      for (const a of sim.animals) {
        const where = `${c} ${h} ${a.kind.id} at ${a.x.toFixed(1)},${a.z.toFixed(1)}`;
        expect(Number.isFinite(a.x + a.y + a.z), where).toBe(true);
        if (flying(a)) continue;
        if (a.perch) {
          // On a perch: feet at the top of a snag, a conifer, a wall, or a standing stone, or on the outside of a crown.
          const t = a.perch.tree;
          if (a.perch.kind === 'wall') expect(a.y, `${where} sunk into a wall`).toBeGreaterThanOrEqual(a.perch.y);
          else if (a.perch.kind === 'top') expect(a.y, `${where} sunk into a treetop`).toBeGreaterThanOrEqual(t!.y + t!.height);
          else expect(Math.hypot(a.x - t!.x, a.z - t!.z), `${where} inside a crown`).toBeGreaterThan(t!.canopyRadius * 0.5);
          continue;
        }
        const wet = w.waterLevelAt(a.x, a.z) > w.heightAt(a.x, a.z) + 0.05;
        if (wet) expect(isWaterBird(a), `${where} is in water`).toBe(true);
        // Clear of every trunk at its own height above the base.
        const near = w.treesNear(a.x, a.z, 6, []);
        for (const t of near) {
          if (t.archetype === 'shrub') continue;
          const hh = Math.max(0.05, a.y - t.y);
          const r = trunkRadiusAt(t, hh);
          const d = Math.hypot(a.x - t.x, a.z - t.z);
          // A squirrel on a trunk sits on the bark, never in it.
          if (hh < t.height) expect(d, `${where} is inside a trunk`).toBeGreaterThan(r);
        }
        expect(w.surfaceAt(a.x, a.z), `${where} on a tee`).not.toBe('tee');
        for (const id of ['pro', 'am'] as const) {
          const t = w.tees[id];
          expect(Math.hypot(a.x - t.x, a.z - t.z), `${where} by the ${id} tee`).toBeGreaterThan(Math.max(t.width, t.length) / 2 + 3);
        }
        expect(Math.hypot(a.x - w.basket.x, a.z - w.basket.z), `${where} on the green`).toBeGreaterThan(w.greenRadius);
        const pi = w.pathInfo(a.x, a.z);
        if (pi.along < 40) expect(Math.abs(pi.offset) > pi.halfWidth, `${where} on the fairway near the tee`).toBe(true);
      }
    }
  });

  it('has pelicans wherever the hole meets the sea, on every tier', { timeout: 60_000 }, () => {
    const course = courseById('saltgrass-links');
    for (const hole of course.holes) {
      const w = world('saltgrass-links', hole.number);
      if (!w.water.some((x) => x.kind === 'sea')) continue;
      for (const q of ['low', 'medium', 'high', 'ultra'] as const) {
        const sim = make('saltgrass-links', hole.number, q);
        const pel = sim.animals.filter((a) => a.kind.id === 'pelican');
        expect(pel.length, `hole ${hole.number} ${q}`).toBeGreaterThanOrEqual(3);
        expect(pel.some((a) => a.mode === LINE), `hole ${hole.number} ${q} has a line`).toBe(true);
      }
    }
  });
});

describe('pelicans', () => {
  it('roost on the beach by the play, and fly their lines low over the sea past the hole', { timeout: 120_000 }, () => {
    const course = courseById('saltgrass-links');
    for (const hole of course.holes) {
      const w = world('saltgrass-links', hole.number);
      if (!w.water.some((x) => x.kind === 'sea')) continue;
      const sim = make('saltgrass-links', hole.number, 'high');
      const level = sim.habitat.coast!.level;
      const edge = (x: number, z: number) => {
        let b = Infinity;
        for (let j = 0; j < w.path.length; j++) b = Math.min(b, Math.hypot(x - w.path[j].x, z - w.path[j].z) - w.pathHalfWidth[j]);
        return b;
      };
      const pel = sim.animals.filter((a) => a.kind.id === 'pelican');
      for (const a of pel.filter((x) => x.role === P_STAND)) {
        expect(edge(a.x, a.z), `hole ${hole.number} stander far from the play`).toBeLessThan(45);
        expect(w.waterLevelAt(a.x, a.z) > w.heightAt(a.x, a.z) + 0.05, `hole ${hole.number} stander in the sea`).toBe(false);
      }
      const line = pel.filter((a) => a.mode === LINE);
      let near = 0;
      let seen = 0;
      let wet = 0;
      let steps = 0;
      for (let t = 0; t < 240; t += 0.1) {
        sim.update(0.1, WIND);
        steps++;
        let any = false;
        for (const a of line) {
          const d = edge(a.x, a.z);
          if (d < 120) any = true;
          if (d > 200) continue;
          seen++;
          // Over the sea as it is drawn: the raster near the hole, or ground below sea level beyond it.
          if (sim.habitat.seaAt(a.x, a.z) || w.heightAt(a.x, a.z) < level) wet++;
          expect(a.y - Math.max(level, sim.floorAt(a.x, a.z)), `hole ${hole.number} pelican height`).toBeGreaterThan(0.4);
          expect(a.y - level, `hole ${hole.number} pelican height`).toBeLessThan(24);
        }
        if (any) near++;
      }
      expect(near / steps, `hole ${hole.number}: a line comes by the fairway`).toBeGreaterThan(0.4);
      expect(wet / seen, `hole ${hole.number}: lines near the play fly over the sea`).toBeGreaterThan(0.9);
    }
  });
});

describe('batches', () => {
  it('disposing one leaves the rig buffers it shares with the others alone', () => {
    const a = createAnimalBatch(PELICAN, 4, 'a');
    const b = createAnimalBatch(PELICAN, 4, 'b');
    let left: string[] = [];
    let index = true;
    a.mesh.geometry.addEventListener('dispose', (e) => {
      left = Object.keys(e.target.attributes);
      index = e.target.index !== null;
    });
    a.dispose();
    // three frees the GPU buffer of every attribute a disposed geometry still holds.
    expect(left.sort()).toEqual(['iPoseA', 'iPoseB', 'iPoseC', 'iShade']);
    expect(index).toBe(false);
    const rig = rigFor(PELICAN).geometry;
    expect(b.mesh.geometry.getAttribute('position')).toBe(rig.getAttribute('position'));
    expect(b.mesh.geometry.index).toBe(rig.index);
    b.dispose();
  });
});

describe('quality tiers', () => {
  it('scale the counts and drop the many-small kinds on Low', { timeout: 240_000 }, () => {
    for (const theme of ['forest', 'links', 'desert', 'urban', 'highlands'] as const) {
      const sum = (q: GraphicsQuality) => Object.values(castFor(theme, q)).reduce((x, y) => x + y, 0);
      expect(sum('low'), theme).toBeLessThan(sum('medium'));
      expect(sum('medium'), theme).toBeLessThan(sum('high'));
      expect(sum('high'), theme).toBeLessThanOrEqual(sum('ultra'));
      if (theme === 'urban' || theme === 'highlands') expect(sum('high'), theme).toBeLessThan(sum('ultra'));
      const low = castFor(theme, 'low');
      for (const costly of ['junco', 'sparrow', 'sanderling', 'lizard', 'pelFish']) expect(low[costly] ?? 0).toBe(0);
      // Deer: one at most on Low, a pair on Medium, two or three above; none on the links or in the park.
      const deer = ({ forest: 'deer', desert: 'muledeer', highlands: 'reddeer', links: null, urban: null } as const)[theme];
      if (deer) expect((['low', 'medium', 'high', 'ultra'] as const).map((q) => castFor(theme, q)[deer])).toEqual([1, 2, 3, 3]);
      else for (const d of ['deer', 'muledeer', 'reddeer']) expect(castFor(theme, 'ultra')[d] ?? 0, `${theme} ${d}`).toBe(0);
    }
    // The park has more squirrels than the woods, rising by tier.
    expect((['low', 'medium', 'high', 'ultra'] as const).map((q) => castFor('urban', q).squirrel)).toEqual([3, 4, 5, 6]);
    for (const [c, h] of HOLES) {
      const n = (q: GraphicsQuality) => make(c, h, q).animals.length;
      expect(n('low'), `${c} ${h}`).toBeLessThan(n('high'));
      expect(n('ultra'), `${c} ${h}`).toBeLessThanOrEqual(36);
    }
    // Every hole of the two new courses, every tier: never more than 36.
    for (const c of ['foundry-park', 'stag-moor']) {
      for (const hole of courseById(c).holes) {
        const n = (['low', 'medium', 'high', 'ultra'] as const).map((q) => make(c, hole.number, q).animals.length);
        expect(n[0], `${c} ${hole.number} low < high`).toBeLessThan(n[2]);
        expect(Math.max(...n), `${c} ${hole.number}`).toBeLessThanOrEqual(36);
      }
    }
  });
});

/** Flies a straight disc past one animal, aimed `miss` m to its side, `up` m above it. */
/** A straight disc past `target`. `pace` plays it faster than the wildlife's own frames (a skip held, a bots' round). */
function flyPast(sim: WildlifeSim, target: Animal, miss: number, up: number, speed: number, heading: number, pace = 1): { minD: number; who: string; start: [number, number, number] } {
  const lead = 40;
  const dx = Math.cos(heading);
  const dz = Math.sin(heading);
  // Lead a flying target: aim where it will be when the disc gets there.
  const T = lead / speed;
  const vx = target.air ? Math.sin(target.yaw) * target.spd : 0;
  const vz = target.air ? Math.cos(target.yaw) * target.spd : 0;
  const tx = target.x + vx * T;
  const tz = target.z + vz * T;
  const sx = tx - dx * lead - dz * miss;
  const sz = tz - dz * lead + dx * miss;
  const sy = target.y + up;
  const start: [number, number, number] = [target.x, target.y, target.z];
  let minD = Infinity;
  let who = '';
  const p = { x: 0, y: 0, z: 0 };
  sim.setPace(pace);
  for (let t = 0; t < (lead * 2) / speed; t += H * pace) {
    p.x = sx + dx * speed * t;
    p.y = sy;
    p.z = sz + dz * speed * t;
    sim.setDisc(p);
    sim.update(H, WIND);
    for (const a of sim.animals) {
      if (a.hidden) continue;
      const d = Math.hypot(a.x - p.x, a.y - p.y, a.z - p.z);
      if (d < minD) {
        minD = d;
        who = `${a.kind.id}#${a.id} mode ${a.mode}`;
      }
    }
  }
  sim.setDisc(null);
  sim.setPace(1);
  return { minD, who, start };
}

describe('reactions', () => {
  it('every animal near a passing disc leaves its spot, and none is ever within half a meter of it', { timeout: 240_000 }, () => {
    let tried = 0;
    for (const [c, h] of HOLES) {
      const base = make(c, h, 'ultra');
      for (let i = 0; i < base.animals.length; i++) {
        for (const [miss, up, heading] of [[0.6, 0.6, 0.3], [2.5, 1.2, 2.2]] as const) {
          const sim = make(c, h, 'ultra');
          for (let k = 0; k < 120; k++) sim.update(H, WIND);
          const a = sim.animals[i];
          if (a.hidden) continue;
          const { minD, who, start } = flyPast(sim, a, miss, up, 24, heading);
          tried++;
          expect(minD, `${c} ${h} disc past ${a.kind.id}#${i} (miss ${miss}): closest ${who}`).toBeGreaterThan(0.5);
          if (!a.air && miss < reach(a.kind.spec) + a.kind.react * 0.5) {
            // Off its spot: moved, up a tree, under a rock, or in the air.
            const moved = Math.hypot(a.x - start[0], a.y - start[1], a.z - start[2]);
            expect(moved > 0.4 || a.hidden || a.air, `${c} ${h} ${a.kind.id}#${i} stayed put (moved ${moved.toFixed(2)} m, mode ${a.mode})`).toBe(true);
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(80);
  });

  for (const pace of [4, 8]) {
    it(`none is ever within half a meter of a disc played back at ${pace}x, nor shoved far in one frame`, { timeout: 240_000 }, () => {
      let tried = 0;
      for (const [c, h] of HOLES) {
        const base = make(c, h, 'ultra');
        for (let i = 0; i < base.animals.length; i++) {
          const sim = make(c, h, 'ultra');
          for (let k = 0; k < 120; k++) sim.update(H, WIND);
          const a = sim.animals[i];
          if (a.hidden || a.air) continue;
          sim.nudgeMax = 0;
          const { minD, who } = flyPast(sim, a, 0.6, 0.6, 24, 0.3, pace);
          tried++;
          expect(minD, `${c} ${h} disc past ${a.kind.id}#${i} at ${pace}x: closest ${who}`).toBeGreaterThan(0.5);
          // A tripwire on these sample holes, not a limit of the sim. At 8x one update is 0.13 s of the
          // animals' time, in which a running deer covers about 0.9 m: half a meter of easing off the
          // disc's line in that update is within a step of its run, not a pop.
          expect(sim.nudgeMax, `${c} ${h} disc past ${a.kind.id}#${i} at ${pace}x: shoved`).toBeLessThan(pace >= 8 ? 0.5 : 0.3);
        }
      }
      expect(tried).toBeGreaterThan(40);
    });
  }

  it('a disc far overhead earns only a look', () => {
    const sim = make('cedar-hollow', 2);
    for (let k = 0; k < 60; k++) sim.update(H, WIND);
    const a = sim.animals.find((x) => x.kind.id === 'squirrel' && !x.tree)!;
    const sq = sim.animals.find((x) => x.kind.id === 'squirrel')!;
    const target = a ?? sq;
    const x0 = target.x;
    const z0 = target.z;
    flyPast(sim, target, 0, 20, 24, 0.7);
    expect(Math.hypot(target.x - x0, target.z - z0)).toBeLessThan(3);
    expect(target.alarm).toBeLessThan(0.3);
  });

  it('they calm down and settle again afterwards', { timeout: 240_000 }, () => {
    for (const [c, h] of HOLES) {
      const sim = make(c, h, 'high');
      for (let k = 0; k < 60; k++) sim.update(H, WIND);
      for (const a of sim.animals.slice(0, 6)) if (!a.hidden) flyPast(sim, a, 1, 1, 24, 1.1);
      const stirred = sim.animals.filter((a) => a.alarm > 0.2).length;
      expect(stirred, `${c} ${h}`).toBeGreaterThan(0);
      for (let k = 0; k < 60 * 150; k++) sim.update(H, WIND);
      for (const a of sim.animals) {
        expect(a.alarm, `${c} ${h} ${a.kind.id}#${a.id} alarm`).toBeLessThan(0.05);
        expect(a.react, `${c} ${h} ${a.kind.id}#${a.id} still reacting`).toBe(R_NONE);
      }
      const away = sim.animals.filter((a) => a.hidden).length;
      expect(away, `${c} ${h} still hidden or away`).toBeLessThanOrEqual(1);
    }
  });

  it('keeps clear of the golfer and the aim line', { timeout: 240_000 }, () => {
    for (const [c, h] of HOLES) {
      const sim = make(c, h, 'ultra');
      const w = sim.world;
      for (let k = 0; k < 60; k++) sim.update(H, WIND);
      // Stand the golfer next to each grounded animal in turn and give them time to move.
      for (const a of sim.animals.slice(0, 8)) {
        if (a.air || a.hidden) continue;
        sim.setGolfer({ x: a.x + 2, y: a.y, z: a.z + 1 });
        for (let k = 0; k < 60 * 12; k++) sim.update(H, WIND);
        for (const b of sim.animals) {
          if (b.air || b.hidden || b.tree) continue;
          const d = Math.hypot(b.x - sim.gx, b.z - sim.gz);
          expect(d, `${c} ${h} ${b.kind.id}#${b.id} crowds the golfer`).toBeGreaterThan(Math.min(4, b.kind.golferClear * 0.4));
        }
      }
      void w;
    }
  });
});

describe('the line of play', () => {
  it('stays clear down the fairway from the golfer, not only toward the basket', { timeout: 240_000 }, () => {
    for (const [c, h] of HOLES) {
      const sim = make(c, h, 'ultra');
      const w = sim.world;
      // A second throw from the fairway: the line ahead follows the fairway, which on a dogleg is
      // not the line to the basket.
      const at = w.path[Math.floor(w.path.length * 0.3)];
      const ahead = w.path[Math.min(w.path.length - 1, Math.floor(w.path.length * 0.3) + 25)];
      const l = Math.hypot(ahead.x - at.x, ahead.z - at.z) || 1;
      const ux = (ahead.x - at.x) / l;
      const uz = (ahead.z - at.z) / l;
      sim.setGolfer({ x: at.x, y: at.y, z: at.z });
      for (let k = 0; k < 60 * 15; k++) sim.update(H, WIND);
      for (const a of sim.animals) {
        // Ducks on a pond ahead paddle off slowly; the disc flies over the water, not through them.
        if (a.air || a.hidden || a.tree || a.lvl > -Infinity) continue;
        const dx = a.x - at.x;
        const dz = a.z - at.z;
        const along = dx * ux + dz * uz;
        const lat = Math.abs(dx * uz - dz * ux);
        const inLine = along > 3 && along < 40 && lat < 2 + along * 0.2;
        expect(inLine, `${c} ${h} ${a.kind.id}#${a.id} sits ${along.toFixed(0)} m down the line of play`).toBe(false);
      }
    }
  });
});

describe('cost', () => {
  it('makes no objects per update: only the numbers V8 boxes at call boundaries', { timeout: 60_000 }, () => {
    // Steady life with a disc going back and forth through the hole. No arrays, objects, or
    // closures are made per frame; what remains is V8 boxing doubles passed to or returned from
    // helpers it did not inline, 16 bytes each. A single object or array per animal per frame
    // would add 50 to 100 bytes per animal and fail this bound.
    const sim = make('cedar-hollow', 2, 'ultra');
    expect(sim.animals.some((a) => a.kind.id === 'deer'), 'the hole measured has deer').toBe(true);
    const p = { x: 0, y: 2, z: 0 };
    let k = 0;
    const step = () => {
      const a = sim.animals[k % sim.animals.length];
      p.x = a.x + Math.sin(k * 0.1) * 8;
      p.z = a.z + Math.cos(k * 0.1) * 8;
      sim.setDisc(k % 1200 < 300 ? p : null);
      sim.update(H, WIND);
      k++;
    };
    for (let i = 0; i < 12000; i++) step();
    let best = Infinity;
    for (let attempt = 0; attempt < 6; attempt++) {
      const before = getHeapStatistics().used_heap_size;
      for (let i = 0; i < 1200; i++) step();
      const grew = getHeapStatistics().used_heap_size - before;
      // A collection in between makes the difference negative; keep the smallest non-negative.
      if (grew >= 0) best = Math.min(best, grew);
    }
    const perAnimal = best / 1200 / sim.animals.length;
    expect(perAnimal).toBeLessThan(160);
  });

  it('updates a full hole in well under half a millisecond', { timeout: 60_000 }, () => {
    expect(HOLES.filter(([c, h]) => make(c, h, 'ultra').animals.some((a) => a.kind.wary)).length, 'holes with deer among those timed').toBeGreaterThanOrEqual(2);
    for (const [c, h] of HOLES) {
      const sim = make(c, h, 'ultra');
      for (let k = 0; k < 600; k++) sim.update(H, WIND);
      const t0 = performance.now();
      const N = 600;
      for (let k = 0; k < N; k++) sim.update(H, WIND);
      const ms = (performance.now() - t0) / N;
      // A shared, busy machine runs this; the budget is 0.5 ms, the measured cost about 0.02 ms.
      expect(ms, `${c} ${h}`).toBeLessThan(0.25);
    }
  });

  it('poses stay finite in every mode', { timeout: 240_000 }, () => {
    for (const [c, h] of HOLES) {
      const sim = make(c, h, 'ultra');
      // A golfer walking down the hole and a disc now and then put the deer through every mode.
      const w = sim.world;
      const p = { x: 0, y: 0, z: 0 };
      for (let k = 0; k < 60 * 90; k++) {
        const at = w.path[Math.min(w.path.length - 1, Math.floor((k / (60 * 90)) * w.path.length))];
        if (k % 600 === 0) sim.setGolfer({ x: at.x, y: at.y, z: at.z });
        if (k % 900 < 120) {
          p.x = at.x + (k % 900) * 0.4;
          p.y = at.y + 2;
          p.z = at.z;
          sim.setDisc(p);
        } else if (k % 900 === 120) sim.setDisc(null);
        sim.update(H, WIND);
      }
      for (let i = 0; i < sim.poses.length; i++) expect(Number.isFinite(sim.poses[i])).toBe(true);
      expect(sim.poses.length).toBe(sim.animals.length * POSE);
      for (const a of sim.animals) {
        if (a.mode === SOAR || a.mode === HANG || a.mode === LINE) expect(a.air).toBe(true);
        expect(Number.isFinite(a.x + a.y + a.z + a.yaw + a.pitch + a.roll)).toBe(true);
      }
    }
  });
});
