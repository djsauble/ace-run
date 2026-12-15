import { describe, expect, it } from 'vitest';
import { createRng, hashSeed } from '../../../core/rng';
import type { GraphicsQuality, HoleWorld, WindState } from '../../../core/types';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import type { Animal } from '../animal';
import { bodyGap, D_ALERT, D_BACK, D_FLEE, D_GRAZE, D_GROOM, D_LOOK, D_WALK, deerGround, ROLE_BUCK } from '../deer';
import { crownAt, F_DRY, F_OPEN } from '../habitat';
import { WildlifeSim } from '../sim';
import { castFor, deerViews, sightFrom, spawnWildlife, type View } from '../spawn';
import { meshHeightAt } from '../../terrain/splat';

const WIND: WindState = { heading: 1.2, speed: 5, gust: 0.3 };
const H = 1 / 60;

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

const deerOf = (sim: WildlifeSim) => sim.animals.filter((a) => a.kind.wary);

/** The courses with deer: the forest, the desert, and the moor. */
const DEER_COURSES = ['cedar-hollow', 'copper-mesa', 'stag-moor'];
/** Which deer each theme has. */
const DEER_KIND: Record<string, string> = { forest: 'deer', desert: 'muledeer', highlands: 'reddeer' };
/**
 * Of the moor's twelve deer holes, how many at least show their deer from the tee (a third; the
 * rest from where the drive lands, as on the other courses).
 */
const MOOR_FROM_TEE = 4;

/** Holes with deer on High, by course (found once). */
const withDeer = new Map<string, number[]>();
function deerHoles(c: string): number[] {
  let list = withDeer.get(c);
  if (!list) {
    list = courseById(c).holes.map((h) => h.number).filter((n) => deerOf(make(c, n)).length > 0);
    withDeer.set(c, list);
  }
  return list;
}

/** Distance from a point to a deer's body: a capsule from rump to nose, 0.3 m round. */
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

/** A straight disc past `target`, aimed `miss` m to its side and `up` m above it. Closest approach to any deer's body. */
function flyPast(sim: WildlifeSim, target: Animal, miss: number, up: number, speed: number, heading: number, lead = 45): number {
  const dx = Math.cos(heading);
  const dz = Math.sin(heading);
  const sx = target.x - dx * lead - dz * miss;
  const sz = target.z - dz * lead + dx * miss;
  const sy = target.y + up;
  const p = { x: 0, y: 0, z: 0 };
  let minD = Infinity;
  for (let t = 0; t < (lead * 2) / speed; t += H) {
    p.x = sx + dx * speed * t;
    p.y = sy;
    p.z = sz + dz * speed * t;
    sim.setDisc(p);
    sim.update(H, WIND);
    for (const a of sim.animals) if (a.kind.wary) minD = Math.min(minD, toBody(a, p.x, p.y, p.z));
  }
  sim.setDisc(null);
  return minD;
}

const CALM = [D_GRAZE, D_LOOK, D_GROOM, D_WALK];

describe('deer placement', () => {
  it('live on two holes in three of the forest, the desert, and the moor, and never on the links or in the park', { timeout: 240_000 }, () => {
    for (const c of DEER_COURSES) {
      const n = deerHoles(c).length;
      expect(n, c).toBeGreaterThanOrEqual(10);
      expect(n, c).toBeLessThanOrEqual(13);
    }
    // The open moor always has room for them: exactly the twelve holes the hash picks.
    expect(deerHoles('stag-moor').length).toBe(12);
    for (const h of [1, 4, 9, 18]) expect(deerOf(make('saltgrass-links', h, 'ultra')).length, `links ${h}`).toBe(0);
    for (const hole of courseById('foundry-park').holes) expect(deerOf(make('foundry-park', hole.number, 'ultra')).length, `park ${hole.number}`).toBe(0);
    expect(castFor('links', 'ultra').deer ?? 0).toBe(0);
    for (const d of ['deer', 'muledeer', 'reddeer']) expect(castFor('urban', 'ultra')[d] ?? 0).toBe(0);
  });

  it('stand as one group, on open dry ground, well clear of the tee and the basket, in bounds', { timeout: 180_000 }, () => {
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c)) for (const [q, seed] of [['ultra', 0], ['high', 0], ['high', 1]] as const) {
        const sim = make(c, h, q, seed);
        const w = sim.world;
        const deer = deerOf(sim);
        expect(new Set(deer.map((a) => a.group)).size, `${c} ${h} groups`).toBe(1);
        expect(deer.filter((a) => a.role === ROLE_BUCK).length, `${c} ${h} bucks`).toBeLessThanOrEqual(1);
        for (const a of deer) {
          const where = `${c} ${h} ${q} seed ${seed} ${a.kind.id}#${a.id} at ${a.x.toFixed(1)},${a.z.toFixed(1)}`;
          expect(a.kind.id, where).toBe(DEER_KIND[w.theme]);
          expect(w.waterLevelAt(a.x, a.z) > w.heightAt(a.x, a.z) + 0.02, `${where} in water`).toBe(false);
          expect(sim.habitat.at(a.x, a.z) & (F_DRY | F_OPEN), `${where} not open ground`).toBe(F_DRY | F_OPEN);
          expect(w.surfaceAt(a.x, a.z), `${where} on the green`).not.toBe('green');
          for (const t of [w.tees.pro, w.tees.am]) expect(Math.hypot(a.x - t.x, a.z - t.z), `${where} by a tee`).toBeGreaterThan(25);
          expect(Math.hypot(a.x - w.basket.x, a.z - w.basket.z), `${where} by the basket`).toBeGreaterThan(25);
          expect(a.x > w.bounds.minX && a.x < w.bounds.maxX && a.z > w.bounds.minZ && a.z < w.bounds.maxZ, `${where} out of bounds`).toBe(true);
          expect(w.obAt(a.x, a.z), `${where} past the stakes`).toBe(0);
          for (const b of deer) if (b !== a) expect(Math.hypot(a.x - b.x, a.z - b.z), `${where} on top of another`).toBeGreaterThan(1.5);
        }
      }
    }
  });

  it('scale with the tier, and the same holes have them on every tier and seed', { timeout: 180_000 }, () => {
    expect(castFor('forest', 'low').deer).toBe(1);
    expect(castFor('desert', 'low').muledeer).toBe(1);
    expect(castFor('highlands', 'low').reddeer).toBe(1);
    for (const c of DEER_COURSES) {
      for (const h of courseById(c).holes.map((x) => x.number)) {
        const on = deerHoles(c).includes(h);
        const n = (q: GraphicsQuality, seed = 0) => deerOf(make(c, h, q, seed)).length;
        const low = n('low');
        const medium = n('medium');
        const high = n('high');
        const ultra = n('ultra');
        expect(low, `${c} ${h} low`).toBeLessThanOrEqual(1);
        expect(medium, `${c} ${h} medium`).toBeLessThanOrEqual(2);
        expect(ultra, `${c} ${h} ultra`).toBeLessThanOrEqual(3);
        if (on) {
          expect(high, `${c} ${h} high`).toBeGreaterThanOrEqual(2);
          expect(medium, `${c} ${h} medium`).toBeGreaterThanOrEqual(1);
          expect(ultra, `${c} ${h} ultra`).toBeGreaterThanOrEqual(2);
        } else expect(low + medium + high + ultra, `${c} ${h} should have none`).toBe(0);
        expect(n('high', 99) > 0, `${c} ${h} seed 99`).toBe(on);
      }
    }
  });

  it('is the same every time for a hole and seed', { timeout: 90_000 }, () => {
    for (const c of DEER_COURSES) {
      const h = deerHoles(c)[0];
      const a = deerOf(make(c, h)).map((x) => [x.x, x.z, x.mode, x.role]);
      const b = deerOf(make(c, h)).map((x) => [x.x, x.z, x.mode, x.role]);
      expect(b).toEqual(a);
    }
  });
});

describe('deer and the disc', () => {
  it('never come within 2 m of a disc in flight, from any side, high or low, fast or slow', { timeout: 450_000 }, () => {
    let tried = 0;
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c).slice(0, 6)) {
        const n = deerOf(make(c, h, 'ultra')).length;
        for (let i = 0; i < n; i++) {
          for (const [miss, up, speed, heading] of [
            [0, 0.6, 24, 0.3], [0.5, 1.2, 28, 2.2], [1.5, 0.4, 18, 4.0], [3, 1.6, 26, 5.4], [0, 2.5, 22, 1.2], [0.8, 0.9, 32, 3.3],
          ] as const) {
            const sim = make(c, h, 'ultra');
            for (let k = 0; k < 120; k++) sim.update(H, WIND);
            const a = deerOf(sim)[i];
            const minD = flyPast(sim, a, miss, up, speed, heading);
            tried++;
            const where = `${c} ${h} disc at ${a.kind.id}#${a.id} (miss ${miss}, up ${up}, ${speed} m/s, heading ${heading})`;
            expect(minD, where).toBeGreaterThan(2);
            // Clear by running, not by the never-touch net shoving them aside.
            expect(sim.nudgeMaxWary, `${where}: nudged`).toBeLessThan(0.15);
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(60);
  });

  it('get clear in time of a throw from the tee that curves, fades, or drops onto them', { timeout: 450_000 }, () => {
    let tried = 0;
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c).slice(0, 5)) {
        const n = deerOf(make(c, h, 'ultra')).length;
        for (let i = 0; i < n; i++) {
          // Sideways bow (m, either way), apex over the line (m), speed (m/s): each ends on the deer.
          for (const [bow, apex, speed] of [[0, 6, 26], [15, 14, 22], [-10, 3, 30], [20, 8, 28]] as const) {
            const sim = make(c, h, 'ultra');
            const tee = sim.world.tees.pro;
            sim.setGolfer({ x: tee.x, y: tee.y, z: tee.z });
            for (let k = 0; k < 120; k++) sim.update(H, WIND);
            const a = deerOf(sim)[i];
            const L = Math.hypot(a.x - tee.x, a.z - tee.z);
            const ux = (a.x - tee.x) / L;
            const uz = (a.z - tee.z) / L;
            const y0 = tee.y + 1.2;
            const y1 = a.y - 0.2;
            const p = { x: 0, y: 0, z: 0 };
            let minD = Infinity;
            for (let t = 0; t <= L / speed; t += H) {
              const u = (t * speed) / L;
              const side = bow * 4 * u * (1 - u);
              p.x = tee.x + ux * L * u + uz * side;
              p.z = tee.z + uz * L * u - ux * side;
              p.y = y0 + (y1 - y0) * u + apex * 4 * u * (1 - u);
              sim.setDisc(p);
              sim.update(H, WIND);
              for (const b of deerOf(sim)) minD = Math.min(minD, toBody(b, p.x, p.y, p.z));
            }
            sim.setDisc(null);
            tried++;
            const where = `${c} ${h} at ${a.kind.id}#${a.id} (bow ${bow}, apex ${apex}, ${speed} m/s)`;
            expect(minD, where).toBeGreaterThan(2);
            expect(sim.nudgeMaxWary, `${where}: nudged`).toBeLessThan(0.15);
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(40);
  });

  it('get clear in time of a throw from down the fairway that curves onto them or just past them', { timeout: 450_000 }, () => {
    let tried = 0;
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c).slice(-4)) {
        const w = world(c, h);
        const n = deerOf(make(c, h, 'high', 5)).length;
        for (const frac of [0.3, 0.55]) {
          const at = w.path[Math.floor(frac * (w.path.length - 1))];
          const gy = w.heightAt(at.x, at.z);
          for (let i = 0; i < n; i++) {
            // Sideways bow (m), apex (m), speed (m/s), and how far past the deer it ends (m).
            for (const [bow, apex, speed, past] of [[0, 5, 24, 0], [12, 9, 22, 3], [-8, 3, 26, 0]] as const) {
              const sim = make(c, h, 'high', 5);
              sim.setGolfer({ x: at.x, y: gy, z: at.z });
              for (let k = 0; k < 240; k++) sim.update(H, WIND);
              const a = deerOf(sim)[i];
              const L0 = Math.hypot(a.x - at.x, a.z - at.z);
              if (L0 > 150 || L0 < 15) continue;
              const ux = (a.x - at.x) / L0;
              const uz = (a.z - at.z) / L0;
              const L = L0 + past;
              const y0 = gy + 1.2;
              const y1 = a.y - 0.2;
              const p = { x: 0, y: 0, z: 0 };
              let minD = Infinity;
              for (let t = 0; t <= L / speed; t += H) {
                const u = (t * speed) / L;
                const side = bow * 4 * u * (1 - u);
                p.x = at.x + ux * L * u + uz * side;
                p.z = at.z + uz * L * u - ux * side;
                p.y = y0 + (y1 - y0) * u + apex * 4 * u * (1 - u);
                sim.setDisc(p);
                sim.update(H, WIND);
                for (const b of deerOf(sim)) minD = Math.min(minD, toBody(b, p.x, p.y, p.z));
              }
              sim.setDisc(null);
              tried++;
              const where = `${c} ${h} from ${frac} at ${a.kind.id}#${a.id} (bow ${bow}, apex ${apex}, ${speed} m/s, ${past} m past)`;
              expect(minD, where).toBeGreaterThan(2);
              // From 20 to 40 m a disc can arrive before a deer has turned and got going, so the net
              // may help; the look-ahead spreads that over frames, so no single shove is large.
              expect(sim.nudgeMaxWary, `${where}: nudged`).toBeLessThan(0.3);
            }
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(30);
  });

  // The skip button plays a flight at 4x, and a bots' round runs 8x or faster, while the wildlife
  // steps by the real frame. The game tells the pace; a fast flight must still read as one, not as
  // a string of jumps.
  for (const pace of [4, 8]) {
    it(`get clear of a flight played back at ${pace}x, and read its speed as it looks`, { timeout: 450_000 }, () => {
      let tried = 0;
      for (const c of DEER_COURSES) {
        for (const h of deerHoles(c).slice(0, 4)) {
          const n = deerOf(make(c, h)).length;
          for (let i = 0; i < n; i++) {
            for (const [miss, heading] of [[0, 0.3], [1.5, 1.9], [0, 3.5], [3, 5.1]] as const) {
              const sim = make(c, h);
              for (let k = 0; k < 120; k++) sim.update(H, WIND);
              sim.setPace(pace);
              const a = deerOf(sim)[i];
              // 25 m/s in game time, from 60 m off: at this pace it arrives within a second of real time.
              const dx = Math.cos(heading);
              const dz = Math.sin(heading);
              const sx = a.x - dx * 60 - dz * miss;
              const sz = a.z - dz * 60 + dx * miss;
              const p = { x: 0, y: a.y + 1.5, z: 0 };
              let minD = Infinity;
              let seen = 0;
              let clock = 0;
              for (let f = 0; 25 * f * H * pace <= 110; f++) {
                const s = 25 * f * H * pace;
                p.x = sx + dx * s;
                p.z = sz + dz * s;
                sim.setDisc(p);
                const t0 = sim.time;
                sim.update(H, WIND);
                if (f === 10) {
                  seen = Math.hypot(sim.dvx, sim.dvy, sim.dvz);
                  clock = (sim.time - t0) / H;
                }
                for (const b of deerOf(sim)) minD = Math.min(minD, toBody(b, p.x, p.y, p.z));
              }
              sim.setDisc(null);
              sim.setPace(1);
              tried++;
              const where = `${c} ${h} at ${a.kind.id}#${a.id} at ${pace}x (miss ${miss}, heading ${heading})`;
              expect(clock, `${where}: clock`).toBeCloseTo(pace, 3);
              expect(seen, `${where}: measured speed`).toBeGreaterThan(25 * pace * 0.9);
              expect(seen, `${where}: measured speed`).toBeLessThan(25 * pace * 1.1);
              expect(minD, where).toBeGreaterThan(2);
              expect(sim.nudgeMaxWary, `${where}: nudged`).toBeLessThan(0.3);
            }
          }
        }
      }
      expect(tried).toBeGreaterThan(60);
    });
  }

  // Nothing about the disc sets the pace: a fast drive, a fall, a kick off a trunk all leave it at 1.
  it('keep to real time while not told otherwise, whatever the disc does', () => {
    const sim = make('cedar-hollow', deerHoles('cedar-hollow')[0]);
    const w = sim.world;
    const p = { x: 0, y: 0, z: 0 };
    let x = w.tees.pro.x;
    let y = 2;
    let z = w.tees.pro.z;
    let vx = 30;
    let vy = 4;
    let vz = -36;
    for (let f = 0; f < 300; f++) {
      // A drive at 47 m/s, then a kick off a trunk, then a drop much faster than gravity.
      if (f === 100) {
        vx = -8;
        vz = 6;
        vy = 0;
      }
      if (f >= 200) vy -= 60 * H;
      x += vx * H;
      y += vy * H;
      z += vz * H;
      p.x = x;
      p.y = y;
      p.z = z;
      sim.setDisc(p);
      const t0 = sim.time;
      sim.update(H, WIND);
      expect((sim.time - t0) / H, `frame ${f}`).toBeCloseTo(1, 9);
    }
  });

  it('take a real jump (a new throw, the disc back in a hand) as no speed at all, at any pace', () => {
    const sim = make('cedar-hollow', deerHoles('cedar-hollow')[0]);
    const p = { x: 0, y: 2, z: 0 };
    for (const pace of [1, 4, 8]) {
      sim.setPace(pace);
      // In flight down the line, then put back 120 m away with no frame between.
      for (let f = 0; f < 20; f++) {
        p.x = f * 25 * H * pace;
        p.z = -f * 10 * H * pace;
        sim.setDisc(p);
        sim.update(H, WIND);
      }
      expect(Math.hypot(sim.dvx, sim.dvz), `${pace}x in flight`).toBeGreaterThan(26.9 * pace * 0.9);
      p.x -= 120;
      sim.setDisc(p);
      sim.update(H, WIND);
      expect(Math.hypot(sim.dvx, sim.dvy, sim.dvz), `${pace}x the frame of the jump`).toBe(0);
      // Then it sits in the hand: still no speed.
      for (let f = 0; f < 5; f++) {
        sim.setDisc(p);
        sim.update(H, WIND);
      }
      expect(Math.hypot(sim.dvx, sim.dvy, sim.dvz), `${pace}x in the hand`).toBeLessThan(0.5);
      sim.setDisc(null);
      sim.setPace(1);
      sim.update(H, WIND);
    }
  });

  // The skip button is held only while the player wants: the hole's life must follow it both ways,
  // and the flight must still read as one flight across the change.
  for (const pace of [4, 8]) {
    it(`follow the skip pressed and let go mid-flight (${pace}x), even when it is let go as the disc hits something`, () => {
      for (const kick of [false, true]) {
        const sim = make('cedar-hollow', deerHoles('cedar-hollow')[0]);
        const w = sim.world;
        const p = { x: 0, y: 3, z: 0 };
        let x = w.tees.pro.x;
        let z = w.tees.pro.z;
        let vx = 13;
        let vz = -18;
        const rate: number[] = [];
        const seen: number[] = [];
        for (let f = 0; f < 240; f++) {
          const k = f < 60 || f >= 120 ? 1 : pace;
          sim.setPace(k);
          // A kick off a trunk the frame the skip is let go: turned square and slowed to 7 m/s.
          if (kick && f === 120) {
            vx = 4.2;
            vz = 5.6;
          }
          x += vx * H * k;
          z += vz * H * k;
          p.x = x;
          p.z = z;
          sim.setDisc(p);
          const t0 = sim.time;
          sim.update(H, WIND);
          rate.push((sim.time - t0) / H);
          seen.push(Math.hypot(sim.dvx, sim.dvz));
        }
        const where = `${pace}x${kick ? ' let go at a kick' : ''}`;
        for (let f = 0; f < 240; f++) expect(rate[f], `${where}: frame ${f}`).toBeCloseTo(f < 60 || f >= 120 ? 1 : pace, 6);
        // Read as one flight across the press and the plain release: the speed as seen, at once.
        const v = Math.hypot(13, 18);
        expect(seen[60], `${where}: pressed`).toBeGreaterThan(v * pace * 0.9);
        expect(seen[60], `${where}: pressed`).toBeLessThan(v * pace * 1.1);
        if (!kick) {
          expect(seen[120], `${where}: let go`).toBeGreaterThan(v * 0.9);
          expect(seen[120], `${where}: let go`).toBeLessThan(v * 1.1);
        }
      }
    });
  }

  it('bound away from a disc passing 10 m off, and only stare and walk from one passing 20 m off', { timeout: 180_000 }, () => {
    for (const c of DEER_COURSES) {
      const h = deerHoles(c)[1];
      for (const [miss, run] of [[10, true], [20, false]] as const) {
        const sim = make(c, h);
        for (let k = 0; k < 120; k++) sim.update(H, WIND);
        const a = deerOf(sim)[0];
        const seen = new Set<number>();
        const dx = Math.cos(0.8);
        const dz = Math.sin(0.8);
        const p = { x: 0, y: a.y + 1.5, z: 0 };
        for (let t = 0; t < 4; t += H) {
          p.x = a.x - dx * 45 - dz * miss + dx * 24 * t;
          p.z = a.z - dz * 45 + dx * miss + dz * 24 * t;
          sim.setDisc(p);
          sim.update(H, WIND);
          seen.add(a.mode);
        }
        sim.setDisc(null);
        expect(seen.has(D_FLEE), `${c} ${h} miss ${miss}: modes ${[...seen]}`).toBe(run);
        if (!run) expect(seen.has(D_ALERT), `${c} ${h} miss ${miss}: modes ${[...seen]}`).toBe(true);
      }
    }
  });

  it('bound away from a disc that comes down near them', { timeout: 60_000 }, () => {
    const c = 'cedar-hollow';
    const sim = make(c, deerHoles(c)[0]);
    for (let k = 0; k < 120; k++) sim.update(H, WIND);
    const a = deerOf(sim)[0];
    // A putt-speed roll that stops 9 m away: not a threat in the air, but it lands close.
    const p = { x: a.x + 14, y: a.y, z: a.z };
    for (let t = 0; t < 1; t += H) {
      p.x -= 5 * H;
      sim.setDisc(p);
      sim.update(H, WIND);
    }
    sim.setDisc(null);
    for (let k = 0; k < 30; k++) sim.update(H, WIND);
    expect(a.mode).toBe(D_FLEE);
  });
});

describe('deer over a long round', () => {
  it('graze, walk, and stop only inside the stakes when left alone', { timeout: 450_000 }, () => {
    let samples = 0;
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c)) {
        const sim = make(c, h, 'high', 0);
        const w = sim.world;
        for (let k = 0; k < 60 * 60; k++) {
          sim.update(H, WIND);
          if (k % 30) continue;
          for (const a of deerOf(sim)) {
            if (a.mode === D_FLEE || a.mode === D_WALK) continue;
            samples++;
            expect(w.obAt(a.x, a.z), `${c} ${h} ${a.kind.id}#${a.id} mode ${a.mode} at ${a.x.toFixed(1)},${a.z.toFixed(1)} t=${(k / 60).toFixed(0)}`).toBe(0);
          }
        }
      }
    }
    expect(samples).toBeGreaterThan(5000);
  });

  it('stay in bounds, off the green and out of water, and outside the rings round the tees and the basket while they move', { timeout: 450_000 }, () => {
    let samples = 0;
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c).slice(0, 4)) {
        const sim = make(c, h, 'ultra', 3);
        const w = sim.world;
        const deer = deerOf(sim);
        const p = { x: 0, y: 0, z: 0 };
        // The golfer walks the hole; every 12 s a disc goes down the fairway from where they are.
        const N = 60 * 150;
        for (let k = 0; k < N; k++) {
          const i = Math.floor((k / N) * w.path.length);
          const at = w.path[Math.min(w.path.length - 1, i)];
          if (k % 300 === 0) sim.setGolfer({ x: at.x, y: at.y, z: at.z });
          const ph = k % 720;
          if (ph < 150) {
            const q = w.path[Math.min(w.path.length - 1, i + Math.floor(ph * 0.25))];
            p.x = q.x;
            p.y = q.y + 3;
            p.z = q.z;
            sim.setDisc(p);
          } else if (ph === 150) sim.setDisc(null);
          sim.update(H, WIND);
          if (k % 20) continue;
          for (const a of deer) {
            samples++;
            const where = `${c} ${h} ${a.kind.id}#${a.id} mode ${a.mode} at ${a.x.toFixed(1)},${a.z.toFixed(1)} t=${(k / 60).toFixed(1)}`;
            const b = w.bounds;
            expect(a.x > b.minX && a.x < b.maxX && a.z > b.minZ && a.z < b.maxZ, `${where} out of bounds`).toBe(true);
            for (const t of [w.tees.pro, w.tees.am]) expect(Math.hypot(a.x - t.x, a.z - t.z), `${where} by a tee`).toBeGreaterThan(24.9);
            expect(Math.hypot(a.x - w.basket.x, a.z - w.basket.z), `${where} by the basket`).toBeGreaterThan(24.9);
            expect(w.surfaceAt(a.x, a.z), `${where} on the green`).not.toBe('green');
            expect(w.waterLevelAt(a.x, a.z) > w.heightAt(a.x, a.z) + 0.05, `${where} in water`).toBe(false);
          }
        }
      }
    }
    expect(samples).toBeGreaterThan(5000);
  });
});

describe('deer among the brush and each other', () => {
  it('never stand in a shrub, and keep 1.2 m between their bodies while they stand, graze, and at the end of a run', { timeout: 450_000 }, () => {
    let samples = 0;
    const STANDING = [D_GRAZE, D_LOOK, D_GROOM, D_ALERT, D_BACK];
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c)) {
        for (const seed of [0, 3]) {
          const sim = make(c, h, 'ultra', seed);
          const w = sim.world;
          const deer = deerOf(sim);
          const shrubs = w.trees.filter((t) => t.archetype === 'shrub');
          const p = { x: 0, y: 0, z: 0 };
          // Quiet, then the golfer walks the hole and a disc goes down the fairway every 12 s.
          const N = 60 * 90;
          for (let k = 0; k < N; k++) {
            const i = Math.floor((Math.max(0, k - 1800) / N) * w.path.length);
            const at = w.path[Math.min(w.path.length - 1, i)];
            if (k >= 1800 && k % 300 === 0) sim.setGolfer({ x: at.x, y: at.y, z: at.z });
            const ph = k % 720;
            if (k >= 1800 && ph < 150) {
              const q = w.path[Math.min(w.path.length - 1, i + Math.floor(ph * 0.25))];
              p.x = q.x;
              p.y = q.y + 3;
              p.z = q.z;
              sim.setDisc(p);
            } else if (ph === 150) sim.setDisc(null);
            sim.update(H, WIND);
            if (k % 15) continue;
            // A step to the next mouthful is a walk: only those standing count.
            const still = (a: Animal) => STANDING.includes(a.mode) && !(a.mode === D_GRAZE && a.sub === 1);
            for (const a of deer) {
              if (!still(a)) continue;
              samples++;
              const where = `${c} ${h} seed ${seed} ${a.kind.id}#${a.id} mode ${a.mode} at ${a.x.toFixed(1)},${a.z.toFixed(1)} t=${(k / 60).toFixed(1)}`;
              // The hooves, fore and hind, clear of every shrub's crown.
              const fx = Math.sin(a.yaw) * a.s;
              const fz = Math.cos(a.yaw) * a.s;
              for (const t of shrubs) {
                if (Math.abs(t.x - a.x) > 4 || Math.abs(t.z - a.z) > 4) continue;
                for (const u of [0.24, -0.36]) {
                  expect(Math.hypot(a.x + fx * u - t.x, a.z + fz * u - t.z), `${where}: in a shrub`).toBeGreaterThan(t.canopyRadius);
                }
              }
              for (const b of deer) if (b !== a && still(b)) expect(bodyGap(a, b), `${where}: against ${b.kind.id}#${b.id} (mode ${b.mode})`).toBeGreaterThan(1.2);
            }
          }
        }
      }
    }
    expect(samples).toBeGreaterThan(20_000);
  });

  // A juniper or a pinyon whose crown comes down to a deer's back is brush to it.
  it('never stand, graze, or walk with the body inside a low crown', { timeout: 300_000 }, () => {
    let samples = 0;
    for (const h of deerHoles('copper-mesa')) {
      for (const seed of [0, 1]) {
        const sim = make('copper-mesa', h, 'high', seed);
        const w = sim.world;
        const deer = deerOf(sim);
        const low = w.trees.filter((t) => t.archetype !== 'shrub' && t.canopyBottom < 1.2);
        const p = { x: 0, y: 0, z: 0 };
        for (let k = 0; k < 60 * 60; k++) {
          // A disc down the fairway every 12 s to set them moving.
          const ph = k % 720;
          if (ph < 150) {
            const q = w.path[Math.min(w.path.length - 1, Math.floor((k / 3600) * w.path.length) + Math.floor(ph * 0.25))];
            p.x = q.x;
            p.y = q.y + 3;
            p.z = q.z;
            sim.setDisc(p);
          } else if (ph === 150) sim.setDisc(null);
          sim.update(H, WIND);
          if (k % 15) continue;
          for (const a of deer) {
            if (a.mode === D_FLEE) continue;
            samples++;
            for (const t of low) {
              if (Math.abs(t.x - a.x) > 5 || Math.abs(t.z - a.z) > 5) continue;
              const where = `copper-mesa ${h} seed ${seed} ${a.kind.id}#${a.id} mode ${a.mode} at ${a.x.toFixed(1)},${a.z.toFixed(1)} t=${(k / 60).toFixed(1)}: in the ${t.species} at ${t.x.toFixed(1)},${t.z.toFixed(1)}`;
              expect(Math.hypot(a.x - t.x, a.z - t.z), where).toBeGreaterThanOrEqual(crownAt(t, 1.0));
            }
          }
        }
      }
    }
    expect(samples).toBeGreaterThan(10_000);
  });

  // However two came to stand inside each other (a run cut short, the net's nudge), one walks out
  // at once, in about the same time of the hole's own clock at any pace.
  for (const pace of [1, 4]) {
    it(`part at once when one stands inside another (${pace}x)`, { timeout: 60_000 }, () => {
      let tried = 0;
      for (const c of DEER_COURSES) {
        for (const h of deerHoles(c).slice(0, 3)) {
          const sim = make(c, h);
          sim.setPace(pace);
          for (let k = 0; k < 60; k++) sim.update(H, WIND);
          const deer = deerOf(sim);
          if (deer.length < 2) continue;
          const [a, b] = deer;
          // Side by side and overlapping, both grazing.
          b.x = a.x + Math.cos(a.yaw) * 0.35;
          b.z = a.z - Math.sin(a.yaw) * 0.35;
          b.yaw = a.yaw + 0.3;
          b.mode = D_GRAZE;
          b.sub = 0;
          expect(bodyGap(a, b)).toBeLessThan(0);
          tried++;
          let under = 0;
          for (let k = 0; k < 180; k++) {
            const t0 = sim.time;
            sim.update(H, WIND);
            if (k === 0) expect(a.mode === D_WALK || b.mode === D_WALK, `${c} ${h} at ${pace}x: one walks off at once`).toBe(true);
            if (bodyGap(a, b) < 1.2) under += sim.time - t0;
          }
          const where = `${c} ${h} at ${pace}x: modes ${a.mode}, ${b.mode}`;
          // From 0.3 m inside to 1.2 m apart is a turn and some 1.5 m of walking.
          expect(under, `${where}: seconds inside 1.2 m`).toBeLessThan(1.8);
          expect(bodyGap(a, b), where).toBeGreaterThanOrEqual(1.2);
        }
      }
      expect(tried).toBeGreaterThan(3);
    });
  }

  it('stand where the player sees them: 30 to 80 m from the tee or the landing spot, in view, not hidden by the ground, on nearly every deer hole', { timeout: 180_000 }, () => {
    for (const seed of [0, 1]) {
      // The open moor counted apart, so it cannot cover for a drop in the woods or the desert.
      const tally = { wild: { seen: 0, fromTee: 0, holes: 0 }, moor: { seen: 0, fromTee: 0, holes: 0 } };
      const missed: string[] = [];
      for (const c of DEER_COURSES) {
        for (const h of deerHoles(c)) {
          const sim = make(c, h, 'high', seed);
          const w = sim.world;
          const deer = deerOf(sim);
          const t = tally[w.theme === 'highlands' ? 'moor' : 'wild'];
          t.holes++;
          const tee = w.tees.pro;
          const fx = Math.sin(tee.heading);
          const fz = -Math.cos(tee.heading);
          // Where a drive usually comes to rest: 80 m out, or 60% of the way down a short hole.
          let li = w.path.findIndex((q) => Math.hypot(q.x - tee.x, q.z - tee.z) > 80);
          if (li < 0 || li > w.path.length * 0.6) li = Math.floor(w.path.length * 0.6);
          const lp = w.path[li];
          const lq = w.path[Math.min(w.path.length - 1, li + 25)];
          const ll = Math.hypot(lq.x - lp.x, lq.z - lp.z);
          const views = [
            [tee.x - fx * 7.6, meshHeightAt(w, tee.x, tee.z) + 2.5, tee.z - fz * 7.6, fx, fz],
            [lp.x - ((lq.x - lp.x) / ll) * 7.6, meshHeightAt(w, lp.x, lp.z) + 2.5, lp.z - ((lq.z - lp.z) / ll) * 7.6, (lq.x - lp.x) / ll, (lq.z - lp.z) / ll],
          ];
          // A deer counts when it is in the window and the ground leaves two of legs, body, and head in sight.
          const inSight = ([x, y, z, dx, dz]: number[], a: Animal) => {
            const d = Math.hypot(a.x - x, a.z - z);
            if (d < 30 || d > 80 || ((a.x - x) * dx + (a.z - z) * dz) / d < Math.cos(0.56)) return false;
            let clear = 0;
            for (const up of [0.55, 0.95, 1.35]) {
              const ty = meshHeightAt(w, a.x, a.z) + up;
              let cut = false;
              for (let t = 1; t < d - 0.6 && !cut; t += 0.5) cut = meshHeightAt(w, x + ((a.x - x) * t) / d, z + ((a.z - z) * t) / d) > y + ((ty - y) * t) / d;
              if (!cut) clear++;
            }
            return clear >= 2;
          };
          const tee1 = deer.some((a) => inSight(views[0], a));
          if (tee1) t.fromTee++;
          if (tee1 || deer.some((a) => inSight(views[1], a))) t.seen++;
          else missed.push(`${c} ${h}`);
        }
      }
      const { wild, moor } = tally;
      expect(wild.seen, `seed ${seed}: ${wild.seen} of ${wild.holes} deer holes; not seen on ${missed.join(', ')}`).toBeGreaterThanOrEqual(wild.holes - 3);
      // The tee's view is the one every player has, and for longest.
      expect(wild.fromTee, `seed ${seed}: ${wild.fromTee} of ${wild.holes} deer holes seen from the tee`).toBeGreaterThanOrEqual(Math.floor(wild.holes * 0.4));
      // The moor is open: nothing there should hide them, from the tee or from where the drive lands.
      expect(moor.holes, `seed ${seed}: moor deer holes`).toBe(12);
      expect(moor.seen, `seed ${seed}: moor holes not seen: ${missed.join(', ')}`).toBe(moor.holes);
      expect(moor.fromTee, `seed ${seed}: ${moor.fromTee} of ${moor.holes} moor holes seen from the tee`).toBeGreaterThanOrEqual(MOOR_FROM_TEE);
    }
  });
});

describe('deer in plain view', () => {
  // The same sight lines the placement uses: trunks with their flare, crowns as drawn (a juniper
  // round, the lowest boughs hanging), brush, and the ground. Checked against renders of every deer
  // hole on seed 0, where it no longer claims a deer the frame does not show.
  it('show on most deer holes from the tee or the landing spot, past trunks, crowns, and brush, and never behind the tee', { timeout: 180_000 }, () => {
    for (const seed of [0, 1]) {
      const tally = { wild: { seen: 0, fromTee: 0, holes: 0 }, moor: { seen: 0, fromTee: 0, holes: 0 } };
      const missed: string[] = [];
      for (const c of DEER_COURSES) {
        for (const h of deerHoles(c)) {
          const sim = make(c, h, 'high', seed);
          const w = sim.world;
          const deer = deerOf(sim);
          const n = tally[w.theme === 'highlands' ? 'moor' : 'wild'];
          n.holes++;
          const views = deerViews(sim);
          const shown = (v: View) => deer.some((a) => {
            const d = Math.hypot(a.x - v.x, a.z - v.z);
            return d >= 30 && d <= 80 && ((a.x - v.x) * v.dx + (a.z - v.z) * v.dz) / d > Math.cos(0.56) && sightFrom(sim, v.x, v.y, v.z, a.x, a.z, []) >= 0.66;
          });
          const tee = shown(views[0]);
          if (tee) n.fromTee++;
          if (tee || shown(views[1])) n.seen++;
          else missed.push(`${c} ${h}`);
          const t = w.tees.pro;
          for (const a of deer) expect((a.x - t.x) * Math.sin(t.heading) - (a.z - t.z) * Math.cos(t.heading), `${c} ${h} seed ${seed}: behind the tee`).toBeGreaterThan(0);
        }
      }
      const { wild, moor } = tally;
      // The densest redwood holes have no open line from either place; the rest do, and every one on the moor.
      expect(wild.seen, `seed ${seed}: ${wild.seen} of ${wild.holes} deer holes; not seen on ${missed.join(', ')}`).toBeGreaterThanOrEqual(wild.holes - 4);
      expect(wild.fromTee, `seed ${seed}: ${wild.fromTee} of ${wild.holes} deer holes seen from the tee`).toBeGreaterThanOrEqual(Math.floor(wild.holes * 0.4));
      expect(moor.seen, `seed ${seed}: moor holes not seen: ${missed.join(', ')}`).toBe(moor.holes);
      expect(moor.fromTee, `seed ${seed}: ${moor.fromTee} of ${moor.holes} moor holes seen from the tee`).toBeGreaterThanOrEqual(MOOR_FROM_TEE);
    }
  });
});

describe('deer and the golfer', () => {
  it('stare and walk off from a golfer 30 m away, bound off from one 15 m away, and keep their distance after', { timeout: 180_000 }, () => {
    for (const c of DEER_COURSES) {
      for (const h of deerHoles(c).slice(0, 4)) {
        for (const [d, run] of [[30, false], [15, true]] as const) {
          const sim = make(c, h);
          for (let k = 0; k < 120; k++) sim.update(H, WIND);
          const a = deerOf(sim)[0];
          // The golfer stands off to one side, away from the line to the basket.
          const w = sim.world;
          const bx = w.basket.x - a.x;
          const bz = w.basket.z - a.z;
          const bl = Math.hypot(bx, bz) || 1;
          sim.setGolfer({ x: a.x - (bz / bl) * d, y: a.y, z: a.z + (bx / bl) * d });
          const seen = new Set<number>();
          for (let k = 0; k < 60 * 25; k++) {
            sim.update(H, WIND);
            seen.add(a.mode);
          }
          const where = `${c} ${h} golfer at ${d} m: modes ${[...seen]}`;
          expect(seen.has(D_FLEE), where).toBe(run);
          if (!run) expect(seen.has(D_ALERT) && seen.has(D_WALK), where).toBe(true);
          for (const b of deerOf(sim)) expect(Math.hypot(b.x - sim.gx, b.z - sim.gz), `${where}: ${b.kind.id}#${b.id} still near`).toBeGreaterThan(30);
        }
      }
    }
  });

  it('settle again when it is quiet, and drift back toward where they were', { timeout: 120_000 }, () => {
    const c = 'copper-mesa';
    const sim = make(c, deerHoles(c)[0]);
    for (let k = 0; k < 120; k++) sim.update(H, WIND);
    const a = deerOf(sim)[0];
    sim.setGolfer({ x: a.x + 10, y: a.y, z: a.z });
    for (let k = 0; k < 60 * 8; k++) sim.update(H, WIND);
    const away = Math.hypot(a.x - a.hx, a.z - a.hz);
    expect(away).toBeGreaterThan(10);
    sim.setGolfer(null);
    for (let k = 0; k < 60 * 240; k++) sim.update(H, WIND);
    for (const b of deerOf(sim)) {
      expect(CALM.includes(b.mode) || b.mode === D_BACK, `${b.kind.id}#${b.id} mode ${b.mode}`).toBe(true);
      expect(b.alarm).toBeLessThan(0.05);
    }
    expect(Math.hypot(a.x - a.hx, a.z - a.hz)).toBeLessThan(away);
  });
});

/*
 * Red deer (they part surely: kinds.ts surePart) planted inside each other where the ground is
 * tightest: beside the brush, the rings round the tees and the basket, and the bounds.
 */
const MOOR_TIGHT = [1, 3, 4, 5, 8, 12, 13, 15, 16];

const nearTrees: HoleWorld['trees'] = [];

/** How far (x, z) is inside each place a deer may not be (m; booleans 1): the brush's crowns, the rings, the bounds' margin, a wall's keep-out, water, out of bounds, a hazard. */
function offLimits(sim: WildlifeSim, x: number, z: number): number[] {
  const w = sim.world;
  let brush = 0;
  for (const t of w.treesNear(x, z, 8, nearTrees)) {
    const r = t.archetype === 'shrub' ? t.canopyRadius : t.canopyBottom < 1.2 ? crownAt(t, 1.0) : -1;
    if (r > 0) brush = Math.max(brush, r - Math.hypot(x - t.x, z - t.z));
  }
  const b = w.bounds;
  const ring = Math.max(0, ...[w.tees.pro, w.tees.am, w.basket].map((p) => 25 - Math.hypot(x - p.x, z - p.z)));
  const keep = sim.habitat.walled ? Math.max(0, 6 - sim.habitat.wallGap(x, z, 6)) : 0;
  return [brush, ring, Math.max(0, b.minX + 1 - x, x - b.maxX + 1, b.minZ + 1 - z, z - b.maxZ + 1), keep, sim.wet(x, z) ? 1 : 0, w.obAt(x, z) === 1 ? 1 : 0, w.obAt(x, z) === 2 ? 1 : 0];
}
const OFF_NAMES = ['brush', 'a ring', 'the bounds margin', 'a wall keep-out', 'water', 'out of bounds', 'a hazard'];

/** Up to `n` spots a deer may stand on, each within `m` m of what `edge` measures, 4 m or more apart. */
function tightSpots(sim: WildlifeSim, edge: (x: number, z: number) => number, m: number, n: number, seed: string): { x: number; z: number }[] {
  const w = sim.world;
  const b = w.bounds;
  const k = deerOf(sim)[0].kind;
  const rng = createRng(hashSeed('tight', w.courseId, w.number, seed));
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < 40_000 && out.length < n; i++) {
    const x = b.minX + rng.next() * (b.maxX - b.minX);
    const z = b.minZ + rng.next() * (b.maxZ - b.minZ);
    if (!deerGround(sim, k, x, z, 0.6) || edge(x, z) > m || out.some((p) => Math.hypot(p.x - x, p.z - z) < 4)) continue;
    out.push({ x, z });
  }
  return out;
}

/** Every number and flag of the group's deer, to put them back between trials. */
function keepDeer(sim: WildlifeSim): () => void {
  const saved = deerOf(sim).map((a) => {
    const s: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(a)) if (typeof v === 'number' || typeof v === 'boolean') s[key] = v;
    return [a, s] as const;
  });
  return () => {
    for (const [a, s] of saved) Object.assign(a, s);
  };
}

/** Puts b inside a at (x, z): r m off in direction dir from a's heading, facing alike or opposed, both grazing. */
function plantPair(sim: WildlifeSim, a: Animal, b: Animal, x: number, z: number, yaw: number, r: number, dir: number, opposed: boolean): void {
  const h = sim.habitat;
  const put = (q: Animal, px: number, pz: number, y: number) => {
    q.y += h.groundY(px, pz) - h.groundY(q.x, q.z);
    q.x = px;
    q.z = pz;
    q.yaw = Math.atan2(Math.sin(y), Math.cos(y));
    q.gx0 = 1e9;
    q.gz0 = 1e9;
    q.mode = D_GRAZE;
    q.sub = 0;
    q.mt = 0;
    q.md = 1e9;
    q.st = 4;
    q.spd = 0;
    q.tx = q.cx = px;
    q.tz = q.cz = pz;
    q.lookT = 0;
  };
  put(a, x, z, yaw);
  put(b, x + Math.sin(yaw + dir) * r, z + Math.cos(yaw + dir) * r, opposed ? yaw + Math.PI : yaw);
}

/** Steps a planted pair as the shipped test does, and 2 s more: seconds under 1.2 m, whether one walked at once, the gap after 180 frames, and the worst it went further into anywhere off limits. */
function runPair(sim: WildlifeSim, a: Animal, b: Animal): { under: number; walked: boolean; gap: number; worse: string } {
  const start = [offLimits(sim, a.x, a.z), offLimits(sim, b.x, b.z)];
  let under = 0;
  let walked = false;
  let gap = 0;
  let worse = '';
  let most = 0.01;
  for (let k = 0; k < 180 + 30; k++) {
    const t0 = sim.time;
    sim.update(H, WIND);
    if (k === 0) walked = a.mode === D_WALK || b.mode === D_WALK;
    if (k < 180 && bodyGap(a, b) < 1.2) under += sim.time - t0;
    if (k === 179) gap = bodyGap(a, b);
    [a, b].forEach((q, i) => {
      if (q.mode === D_FLEE) return;
      offLimits(sim, q.x, q.z).forEach((d, j) => {
        if (d - start[i][j] > most) {
          most = d - start[i][j];
          worse = `${i ? 'b' : 'a'} ${most.toFixed(2)} m further into ${OFF_NAMES[j]} at step ${k} (mode ${q.mode}/${q.sub})`;
        }
      });
    });
  }
  return { under, walked, gap, worse };
}

describe('red deer that stand inside each other', () => {
  // On the very same spot, facing the same way: no way is any more away from the other than any
  // other, so one walks out whichever way is open, even straight back from the stakes ahead with
  // the brush to either side.
  for (const pace of [1, 4]) {
    it(`part from one on the very same spot facing the stakes (${pace}x)`, { timeout: 120_000 }, () => {
      let tried = 0;
      for (const h of MOOR_TIGHT) {
        const sim = make('stag-moor', h, 'high', 1);
        for (let k = 0; k < 60; k++) sim.update(H, WIND);
        const [a, b] = deerOf(sim);
        const w = sim.world;
        const bd = w.bounds;
        const toStakes = (x: number, z: number) => Math.min(x - bd.minX, bd.maxX - x, z - bd.minZ, bd.maxZ - z) - 1;
        const back = keepDeer(sim);
        // Where the brush closes in too, so no way along the stakes is open either.
        const strip = (x: number, z: number) => Math.max(toStakes(x, z), -offLimits(sim, x, z)[0] - 1.5);
        const spots = tightSpots(sim, strip, 0.4, 4, 'stakes');
        // Where a pair once stood for good: the stakes ahead, a gorse to the side.
        if (h === 1) spots.push({ x: -53.067, z: -289.977 });
        for (const s of spots) {
          // Facing the nearest stretch of the bounds.
          const m = Math.min(s.x - bd.minX, bd.maxX - s.x, s.z - bd.minZ, bd.maxZ - s.z);
          const yaw = m === s.x - bd.minX ? -Math.PI / 2 : m === bd.maxX - s.x ? Math.PI / 2 : m === s.z - bd.minZ ? Math.PI : 0;
          back();
          sim.setPace(pace);
          plantPair(sim, a, b, s.x, s.z, yaw, 0, 0, false);
          const r = runPair(sim, a, b);
          const where = `stag-moor ${h} at ${s.x.toFixed(2)},${s.z.toFixed(2)} facing ${yaw.toFixed(2)}, ${pace}x`;
          expect(r.walked, `${where}: one walks off at once`).toBe(true);
          expect(r.under, `${where}: seconds inside 1.2 m`).toBeLessThan(1.8);
          expect(r.gap, where).toBeGreaterThanOrEqual(1.2);
          tried++;
        }
      }
      expect(tried).toBeGreaterThan(6);
    });
  }

  it('walk clear soon from beside the brush, the rings, and the stakes, and never further into any of them', { timeout: 300_000 }, () => {
    let tried = 0;
    for (const h of MOOR_TIGHT) {
      const sim = make('stag-moor', h, 'medium', 2);
      for (let k = 0; k < 60; k++) sim.update(H, WIND);
      const [a, b] = deerOf(sim);
      const back = keepDeer(sim);
      const bd = sim.world.bounds;
      const brush = (x: number, z: number) => -offLimits(sim, x, z)[0];
      const ring = (x: number, z: number) => Math.min(...[sim.world.tees.pro, sim.world.tees.am, sim.world.basket].map((p) => Math.hypot(x - p.x, z - p.z))) - 25;
      const stakes = (x: number, z: number) => Math.min(x - bd.minX, bd.maxX - x, z - bd.minZ, bd.maxZ - z) - 1;
      const edges: [string, (x: number, z: number) => number, number][] = [
        ['brush', brush, 1.2],
        ['a ring', ring, 0.5],
        ['a ring and the brush', (x, z) => Math.max(ring(x, z), brush(x, z) - 1), 1],
        ['the stakes and the brush', (x, z) => Math.max(stakes(x, z), brush(x, z) - 1), 1],
      ];
      for (const [what, edge, m] of edges) {
        for (const s of tightSpots(sim, edge, m, 4, what)) {
          const yaw = Math.atan2(s.x, s.z);
          for (const pace of [1, 4]) {
            for (const opposed of [false, true]) {
              for (const [r, dirs] of [[0, 1], [0.7, 4]]) {
                for (let d = 0; d < dirs; d++) {
                  back();
                  sim.setPace(pace);
                  plantPair(sim, a, b, s.x, s.z, yaw, r, (d / dirs) * Math.PI * 2 + 0.4, opposed);
                  if (bodyGap(a, b) >= 1.2) continue;
                  const res = runPair(sim, a, b);
                  const where = `stag-moor ${h} beside ${what} at ${s.x.toFixed(2)},${s.z.toFixed(2)}, b ${r} m off at ${d}/${dirs}${opposed ? ' opposed' : ''}, ${pace}x`;
                  expect(res.worse, where).toBe('');
                  expect(res.walked, `${where}: one walks off at once`).toBe(true);
                  expect(res.under, `${where}: seconds inside 1.2 m`).toBeLessThan(1.8);
                  expect(res.gap, where).toBeGreaterThanOrEqual(1.2);
                  tried++;
                }
              }
            }
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(200);
  });
});
