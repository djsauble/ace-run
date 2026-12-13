import { describe, expect, it } from 'vitest';
import type { DiscDef, HoleWorld, ThrowResult, Vec3, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { makeTestWorld, type TestWorldOptions } from '../../testing/worlds';
import { trunkRadiusAt } from '../colliders';
import { releaseFromAngles, simulateThrowWith } from '../sim';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

function world(opts: TestWorldOptions = {}): HoleWorld {
  return makeTestWorld({ size: { minX: -100, maxX: 100, minZ: -200, maxZ: 40 }, basket: { x: 0, z: -190 }, cell: 2, ...opts });
}

interface Shot { speed: number; height?: number; launch?: number; hyzer?: number; nose?: number; x?: number; heading?: number }
function fly(w: HoleWorld, disc: DiscDef, s: Shot, seed = 1, ideal = false): ThrowResult {
  const rel = releaseFromAngles(disc, {
    position: { x: s.x ?? 0, y: s.height ?? 1, z: 0 },
    speed: s.speed,
    heading: s.heading ?? 0,
    hyzerDeg: s.hyzer ?? 0,
    launchDeg: s.launch ?? 0,
    noseDeg: s.nose ?? 0,
    spinRatio: 0.5,
    spinSign: -1,
  });
  return simulateThrowWith(w, CALM, disc, rel, { seed, ideal }, []);
}

/** Position at time t, from the samples. */
function at(r: ThrowResult, t: number): Vec3 {
  const i = Math.min(r.count - 1, Math.max(0, Math.round(t * r.sampleHz)));
  return { x: r.samples[i * 7], y: r.samples[i * 7 + 1], z: r.samples[i * 7 + 2] };
}

const putter = discById('anchor');
const driver = discById('tempest');

describe('trunks', () => {
  const shot: Shot = { speed: 22, height: 1.5 };
  const trunkR = 0.35;
  const treeZ = -20;
  // Where the disc's center crosses the tree's z with no tree there.
  const clear = fly(world(), driver, shot);
  let lineX = 0;
  let lineY = 0;
  for (let i = 1; i < clear.count; i++) {
    if (clear.samples[i * 7 + 2] <= treeZ) {
      lineX = clear.samples[i * 7];
      lineY = clear.samples[i * 7 + 1];
      break;
    }
  }
  // A snag has a trunk and no canopy, so only the trunk is in play.
  const snagAt = (x: number) => world({ trees: [{ x, z: treeZ, species: 'snag', height: 12, trunkRadius: trunkR }] });
  // The trunk tapers, so measure it where the disc passes.
  const reach = trunkRadiusAt(snagAt(0).trees[0], lineY) + driver.diameterM / 2;

  /** Travel direction after the hit, in radians off the original line (0 straight on, π straight back). */
  function deflection(r: ThrowResult, t: number): { angle: number; forward: boolean } {
    const a = at(r, t + 0.02);
    const b = at(r, t + 0.12);
    return { angle: Math.abs(Math.atan2(b.x - a.x, -(b.z - a.z))), forward: b.z < a.z };
  }

  it('a square hit rebounds toward the thrower', () => {
    const r = fly(snagAt(lineX), driver, shot);
    const hit = r.events.find((e) => e.type === 'trunk');
    expect(hit).toBeDefined();
    expect(hit!.treeId).toBe(0);
    expect(hit!.intensity).toBeGreaterThan(0.6);
    const d = deflection(r, hit!.t);
    expect(d.forward).toBe(false);
    expect(d.angle).toBeGreaterThan(Math.PI / 2);
    expect(r.rest.position.z).toBeGreaterThan(treeZ);
  });

  it('a glancing hit deflects a little and carries on', () => {
    // The rim just clips the bark: impact parameter 97% of the reach.
    const r = fly(snagAt(lineX - 0.97 * reach), driver, shot);
    const hit = r.events.find((e) => e.type === 'trunk');
    expect(hit).toBeDefined();
    expect(hit!.intensity).toBeLessThan(0.4);
    const d = deflection(r, hit!.t);
    expect(d.forward).toBe(true);
    expect(d.angle).toBeLessThan((30 * Math.PI) / 180);
    expect(r.rest.position.z).toBeLessThan(treeZ - 5);
  });

  it('deflects less the more glancing the hit', () => {
    let prev = Infinity;
    for (const f of [0.2, 0.5, 0.8, 0.95]) {
      const r = fly(snagAt(lineX - f * reach), driver, shot);
      const hit = r.events.find((e) => e.type === 'trunk');
      expect(hit).toBeDefined();
      const d = deflection(r, hit!.t);
      expect(d.angle).toBeLessThan(prev);
      prev = d.angle;
    }
  });

  it('is seeded and repeatable', () => {
    const w = snagAt(lineX);
    const a = fly(w, driver, shot, 7);
    const b = fly(w, driver, shot, 7);
    const c = fly(w, driver, shot, 8);
    expect(Array.from(b.samples)).toEqual(Array.from(a.samples));
    expect(c.rest.position).not.toEqual(a.rest.position);
  });
});

describe('canopies', () => {
  // A broad maple. The disc passes through the canopy off to the side of the trunk.
  const tree = { x: 1.4, z: -25, species: 'maple' as const, height: 10, trunkRadius: 0.3, canopyRadius: 3.5, canopyBottom: 1.0 };
  const w = world({ trees: [tree] });
  const shot: Shot = { speed: 22, height: 5.5, launch: 0, nose: 0 };

  /** Path length inside the ellipsoid canopy, from the samples. */
  function chord(r: ThrowResult): number {
    const cb = tree.canopyBottom;
    const av = (tree.height - cb) / 2;
    let len = 0;
    for (let i = 1; i < r.count; i++) {
      const x = r.samples[i * 7], y = r.samples[i * 7 + 1], z = r.samples[i * 7 + 2];
      const d2 = (x - tree.x) ** 2 + (z - tree.z) ** 2;
      const ey = (y - (cb + av)) / av;
      if (d2 / tree.canopyRadius ** 2 + ey * ey < 1) {
        const px = r.samples[(i - 1) * 7], py = r.samples[(i - 1) * 7 + 1], pz = r.samples[(i - 1) * 7 + 2];
        len += Math.hypot(x - px, y - py, z - pz);
      }
    }
    return len;
  }
  const strikes = (r: ThrowResult) => r.events.filter((e) => e.type === 'foliage').length - 1;

  it('ideal mode passes through without a strike', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = fly(w, driver, shot, seed, true);
      expect(r.events.filter((e) => e.type === 'foliage')).toHaveLength(1);
      expect(r.events.some((e) => e.type === 'trunk')).toBe(false);
    }
  });

  it('normal mode strikes at about the branchiness rate', () => {
    const L = chord(fly(w, driver, shot, 1, true));
    expect(L).toBeGreaterThan(3);
    const branchiness = 0.25;
    const expected = 1 - (1 - branchiness) ** L;
    const n = 300;
    let hit = 0;
    for (let seed = 1; seed <= n; seed++) if (strikes(fly(w, driver, shot, seed)) > 0) hit++;
    expect(Math.abs(hit / n - expected)).toBeLessThan(0.08);
  });

  it('a strike takes speed and changes the line', () => {
    let checked = 0;
    for (let seed = 1; seed <= 60 && checked < 10; seed++) {
      const r = fly(w, driver, shot, seed);
      const ev = r.events.filter((e) => e.type === 'foliage');
      if (ev.length < 2) continue;
      checked++;
      const s = ev[1];
      const a = at(r, s.t + 0.02);
      const b = at(r, s.t + 0.07);
      const after = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 0.05;
      expect(after).toBeLessThan(s.speed * 0.75);
    }
    expect(checked).toBeGreaterThan(5);
  });
});

describe('shrubs, rocks, and water', () => {
  it('a shrub stops a disc', () => {
    const w = world({ trees: [{ x: 0, z: -15, species: 'shrub', height: 1.6, canopyRadius: 1.3, canopyBottom: 0.05 }] });
    const r = fly(w, driver, { speed: 25, height: 0.9, launch: 0 });
    expect(r.events.some((e) => e.type === 'foliage')).toBe(true);
    expect(Math.hypot(r.rest.position.x, r.rest.position.z + 15)).toBeLessThan(2.5);
  });

  it('a rock bounces a disc', () => {
    const w = world({ rocks: [{ x: 0, z: -12, radius: 1.5, squash: 0.6 }] });
    const r = fly(w, putter, { speed: 15, height: 0.6, launch: 0 });
    const hit = r.events.find((e) => e.type === 'rock');
    expect(hit).toBeDefined();
    expect(hit!.surface).toBe('rock');
    const a = at(r, hit!.t + 0.01);
    const b = at(r, hit!.t + 0.08);
    // Thrown up off the rock face or knocked back.
    expect(b.y - a.y > 0.05 || b.z - a.z > 0.05).toBe(true);
  });

  it('water sets rest.inWater', () => {
    const w = world({ pond: { minX: -30, maxX: 30, minZ: -70, maxZ: -25, level: -0.1, depth: 0.8 } });
    const r = fly(w, putter, { speed: 18, height: 1, launch: 4 });
    expect(r.events.some((e) => e.type === 'water')).toBe(true);
    expect(r.rest.inWater).toBe(true);
    expect(r.rest.surface).toBe('water');
    expect(r.firstGround).toBeGreaterThan(0);
    expect(r.stats.totalTime).toBeLessThan(30);
    const last = r.events[r.events.length - 1];
    expect(last.type).toBe('rest');
  });
});

describe('slopes', () => {
  const grade = Math.tan((15 * Math.PI) / 180);
  // Rises toward heading π (+Z), so the throw toward −Z goes downhill.
  const down = world({ slope: { heading: Math.PI, grade } });
  const flat = world();

  /** Distance along the ground from first contact to rest. */
  function slide(r: ThrowResult): number {
    const i = r.firstGround * 7;
    const p = r.rest.position;
    return Math.hypot(p.x - r.samples[i], p.y - r.samples[i + 1], p.z - r.samples[i + 2]);
  }

  it('a disc landing on a 15° downslope slides or rolls farther and still comes to rest', () => {
    // Same landing in both worlds: released just above the surface, 3° into it, flat to it.
    for (const disc of [putter, driver]) {
      for (const speed of [8, 12, 16]) {
        for (const hyzer of [0, 20]) {
          const on = (slopeDeg: number): Shot => ({ speed, height: 0.15, launch: -slopeDeg - 3, nose: 0, hyzer });
          const f = fly(flat, disc, on(0));
          const d = fly(down, disc, on(15));
          expect(slide(d), `${disc.id} ${speed} m/s hyzer ${hyzer}`).toBeGreaterThan(slide(f) + 0.8);
          expect(d.stats.totalTime).toBeLessThan(30);
          expect(d.events[d.events.length - 1].type).toBe('rest');
          const p = d.rest.position;
          expect(p.y).toBeGreaterThanOrEqual(down.heightAt(p.x, p.z) - 0.01);
        }
      }
    }
  });

  it('ends on the slope from many releases; only a disc rolling on its rim may run to the cap', () => {
    // On an endless 15° plane a clean roller can keep rolling downhill until the 30 s cap.
    for (const hyzer of [-60, -30, 0, 30, 60]) {
      for (const speed of [8, 16, 24]) {
        const r = fly(down, driver, { speed, height: 1, launch: 5, hyzer });
        for (let i = 0; i < r.samples.length; i++) expect(Number.isFinite(r.samples[i])).toBe(true);
        if (r.stats.totalTime >= 30) expect(r.events.some((e) => e.type === 'roll'), `hyzer ${hyzer} speed ${speed}`).toBe(true);
        const p = r.rest.position;
        expect(p.y).toBeGreaterThanOrEqual(down.heightAt(p.x, p.z) - 0.01);
        expect(p.y).toBeLessThan(down.heightAt(p.x, p.z) + 0.2);
      }
    }
  });
});
