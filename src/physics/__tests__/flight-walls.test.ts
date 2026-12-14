import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import type { DiscDef, HoleWorld, ThrowResult, Vec3, WallBox, WallDef, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { makeTestWorld } from '../../testing/worlds';
import { DiscBody, WALL_PARAMS } from '../colliders';
import { toPrediction } from '../predict';
import { releaseFromAngles, simulateThrowWith } from '../sim';
import { boxLocal, makeWallWorld, type TestWall } from './wallWorld';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

const SIZE = { minX: -100, maxX: 100, minZ: -120, maxZ: 60 };
/** Every wall here runs along x at this z unless it says otherwise; the thrower stands at +z. */
const WZ = -4;

function world(walls: TestWall[]): HoleWorld {
  return makeWallWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2 }, walls);
}
const across = (kind: TestWall['kind'], height: number, extra: Partial<TestWall> = {}): TestWall => ({
  kind, from: { x: -40, z: WZ }, to: { x: 40, z: WZ }, height, ...extra,
});

interface Shot {
  speed: number; x?: number; y?: number; z?: number; heading?: number; hyzer?: number; launch?: number; nose?: number;
  spinSign?: 1 | -1; disc?: DiscDef;
}
const driver = discById('tempest');
const putter = discById('anchor');

function fly(w: HoleWorld, s: Shot, seed = 1, ideal = false): ThrowResult {
  const disc = s.disc ?? driver;
  const rel = releaseFromAngles(disc, {
    position: { x: s.x ?? 0, y: s.y ?? 1.2, z: s.z ?? 0 },
    speed: s.speed,
    heading: s.heading ?? 0,
    hyzerDeg: s.hyzer ?? 0,
    launchDeg: s.launch ?? 0,
    noseDeg: s.nose ?? 0,
    spinRatio: 0.5,
    spinSign: s.spinSign ?? -1,
  });
  return simulateThrowWith(w, CALM, disc, rel, { seed, ideal }, []);
}

const wallHits = (r: ThrowResult) => r.events.filter((e) => e.type === 'wall');

/** Sample index at time t. */
const idx = (r: ThrowResult, t: number) => Math.min(r.count - 1, Math.max(0, Math.round(t * r.sampleHz)));
/** Mean velocity between two times, from the samples. */
function velocity(r: ThrowResult, t0: number, t1: number): Vec3 {
  const a = idx(r, t0), b = idx(r, t1);
  const dt = (b - a) / r.sampleHz;
  const s = r.samples;
  return { x: (s[b * 7] - s[a * 7]) / dt, y: (s[b * 7 + 1] - s[a * 7 + 1]) / dt, z: (s[b * 7 + 2] - s[a * 7 + 2]) / dt };
}

/** Did the center cross the wall line above `height`? */
function wentOver(r: ThrowResult, height: number): boolean {
  for (let i = 1; i < r.count; i++) {
    const za = r.samples[(i - 1) * 7 + 2], zb = r.samples[i * 7 + 2];
    if (za >= WZ && zb < WZ && (r.samples[(i - 1) * 7 + 1] + r.samples[i * 7 + 1]) / 2 > height) return true;
  }
  return false;
}

describe('walls: hits', () => {
  it('a square hit on brick rebounds toward the thrower and names the box', () => {
    const w = world([across('brick', 2.5)]);
    const r = fly(w, { speed: 22 });
    const hits = wallHits(r);
    expect(hits.length).toBeGreaterThan(0);
    const box = w.walls.find((b) => b.id === hits[0].wallId)!;
    expect(box.kind).toBe('brick');
    expect(Math.abs(hits[0].position.z - WZ)).toBeLessThan(0.4);
    expect(hits[0].intensity).toBeGreaterThan(0.6);
    expect(hits[0].surface).toBeUndefined();
    const after = velocity(r, hits[0].t + 0.01, hits[0].t + 0.06);
    expect(after.z).toBeGreaterThan(0);
    expect(r.rest.position.z).toBeGreaterThan(WZ);
  });

  it('a glancing hit deflects less than a square one', () => {
    const w = world([across('brick', 2.5)]);
    const turn = (heading: number) => {
      const r = fly(w, { speed: 22, heading, z: 0 }, 3);
      const hit = wallHits(r)[0];
      expect(hit).toBeDefined();
      const a = velocity(r, hit.t - 0.03, hit.t - 0.005);
      const b = velocity(r, hit.t + 0.005, hit.t + 0.03);
      const cos = (a.x * b.x + a.z * b.z) / (Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z));
      return { angle: Math.acos(Math.max(-1, Math.min(1, cos))), keep: Math.hypot(b.x, b.z) / Math.hypot(a.x, a.z) };
    };
    const square = turn(0);
    const glance = turn(1.3);
    expect(square.angle).toBeGreaterThan(Math.PI * 0.75);
    expect(glance.angle).toBeLessThan(Math.PI * 0.3);
    expect(glance.angle).toBeLessThan(square.angle / 3);
    // A glancing hit keeps most of its speed; a square one loses most of it.
    expect(glance.keep).toBeGreaterThan(0.75);
    expect(square.keep).toBeLessThan(0.6);
  });

  it('restitution goes by kind: brick and stone are dead, iron gives a little more', () => {
    const rebound = (kind: TestWall['kind']) => {
      const w = world([across(kind, 2.5)]);
      const r = fly(w, { speed: 16, disc: putter }, 1, true);
      const hit = wallHits(r)[0];
      expect(hit).toBeDefined();
      const a = velocity(r, hit.t - 0.025, hit.t - 0.005);
      const b = velocity(r, hit.t + 0.005, hit.t + 0.025);
      return -b.z / a.z;
    };
    const brick = rebound('brick');
    const stone = rebound('stone');
    const railing = rebound('railing');
    expect(brick).toBeGreaterThan(WALL_PARAMS.brick.restitution - 0.08);
    expect(brick).toBeLessThan(WALL_PARAMS.brick.restitution + 0.08);
    expect(stone).toBeGreaterThan(WALL_PARAMS.stone.restitution - 0.08);
    expect(stone).toBeLessThan(WALL_PARAMS.stone.restitution + 0.08);
    expect(railing).toBeGreaterThan(WALL_PARAMS.railing.restitution - 0.08);
    expect(railing).toBeLessThan(WALL_PARAMS.railing.restitution + 0.08);
    expect(railing).toBeGreaterThan(brick + 0.08);
  });

  it('a lamp post stops a disc that hits it square', () => {
    const w = world([{ kind: 'post', from: { x: 0, z: WZ }, height: 4 }]);
    const r = fly(w, { speed: 20 });
    expect(wallHits(r).length).toBeGreaterThan(0);
    expect(r.rest.position.z).toBeGreaterThan(WZ);
    // Thrown a disc's width to the side, it flies on.
    const miss = fly(w, { speed: 20, x: 0.07 + 0.11 + 0.02 });
    expect(wallHits(miss)).toHaveLength(0);
  });

  it('a slow disc only rests against a wall, it does not ring it', () => {
    const w = world([across('brick', 1.2)]);
    // Dropped right against the face.
    const r = fly(w, { speed: 0.3, z: WZ + 0.175 + 0.12, y: 0.4, hyzer: 80 });
    expect(wallHits(r)).toHaveLength(0);
    expect(r.rest.position.z).toBeGreaterThan(WZ + 0.175);
  });
});

describe('walls: openings, lintels, and sills', () => {
  it('a gateway the disc fits through lets it by; one too narrow does not', () => {
    // The opening is centered on x = 0.
    const gap = (width: number) => world([across('brick', 2.5, { openings: [{ from: 40 - width / 2, to: 40 + width / 2 }] })]);
    const wide = fly(gap(0.5), { speed: 20 });
    expect(wallHits(wide)).toHaveLength(0);
    expect(wide.rest.position.z).toBeLessThan(WZ - 10);
    const narrow = fly(gap(0.15), { speed: 20 });
    expect(wallHits(narrow).length).toBeGreaterThan(0);
    expect(narrow.rest.position.z).toBeGreaterThan(WZ);
  });

  it('a slot fits a disc on edge but not flat, and a letterbox the reverse', () => {
    // A tall slot 0.08 m wide.
    const slot = world([across('brick', 2.5, { openings: [{ from: 39.96, to: 40.04 }] })]);
    const edge = fly(slot, { speed: 20, hyzer: 90, z: -2 });
    expect(wallHits(edge)).toHaveLength(0);
    expect(edge.samples[7 * idx(edge, 0.3) + 2]).toBeLessThan(WZ);
    const flat = fly(slot, { speed: 20, z: -2 });
    expect(wallHits(flat).length).toBeGreaterThan(0);
    // A letterbox 0.1 m tall, from 1.15 to 1.25 m.
    const letterbox = world([across('brick', 2.5, { openings: [{ from: 38, to: 42, sill: 1.15, head: 1.25 }] })]);
    const flat2 = fly(letterbox, { speed: 20, y: 1.2, z: -2 });
    expect(wallHits(flat2)).toHaveLength(0);
    expect(flat2.samples[7 * idx(flat2, 0.3) + 2]).toBeLessThan(WZ);
    const edge2 = fly(letterbox, { speed: 20, y: 1.2, hyzer: 90, z: -2 });
    expect(wallHits(edge2).length).toBeGreaterThan(0);
  });

  it('a disc passes under a lintel, and one thrown into it bounces off it', () => {
    const w = world([across('brick', 3, { openings: [{ from: 39, to: 41, head: 1.9 }] })]);
    const under = fly(w, { speed: 20, y: 1.2, z: -1 });
    expect(wallHits(under)).toHaveLength(0);
    expect(under.rest.position.z).toBeLessThan(WZ - 10);
    const into = fly(w, { speed: 20, y: 2.3, z: -1 });
    const hit = wallHits(into)[0];
    expect(hit).toBeDefined();
    const lintel = w.walls.find((b) => b.id === hit.wallId)!;
    expect(lintel.bottom).toBeCloseTo(1.9);
    expect(into.rest.position.z).toBeGreaterThan(WZ);
  });

  it('a disc clears a sill above it and hits one below it', () => {
    const w = world([across('stone', 2.5, { openings: [{ from: 38, to: 42, sill: 0.8, head: 2.2 }] })]);
    const over = fly(w, { speed: 20, y: 1.4, z: -1 });
    expect(wallHits(over)).toHaveLength(0);
    expect(over.rest.position.z).toBeLessThan(WZ - 10);
    const low = fly(w, { speed: 20, y: 0.5, z: -1 });
    const hit = wallHits(low)[0];
    expect(hit).toBeDefined();
    const sill = w.walls.find((b) => b.id === hit.wallId)!;
    expect(sill.top).toBeCloseTo(0.8);
    expect(sill.bottom).toBe(0);
  });

  it('a disc goes over a low wall it clears', () => {
    const w = world([across('stone', 0.7)]);
    const r = fly(w, { speed: 20, y: 1.3, launch: 5 });
    expect(wallHits(r)).toHaveLength(0);
    expect(r.rest.position.z).toBeLessThan(WZ - 10);
  });
});

describe('walls: on the ground', () => {
  it('a roller meets a wall and stays on its side', () => {
    // Unwalled, this roller lands near 18 m and rolls past 80 m.
    const w = world([{ kind: 'brick', from: { x: -60, z: -55 }, to: { x: 60, z: -55 }, height: 1 }]);
    const r = fly(w, { speed: 24, y: 1, hyzer: -70, launch: 5, spinSign: 1, disc: discById('switchback') });
    const roll = r.events.find((e) => e.type === 'roll');
    expect(roll).toBeDefined();
    expect(wallHits(r).length).toBeGreaterThan(0);
    expect(roll!.t).toBeLessThan(wallHits(r)[0].t);
    expect(wallHits(r)[0].position.y).toBeLessThan(0.3);
    expect(r.rest.position.z).toBeGreaterThan(-55);
  });

  it('a disc skidding flat along the ground stops at the wall foot', () => {
    // Unwalled, it touches down at 3 m and slides to rest near 9 m.
    const w = world([{ kind: 'railing', from: { x: -40, z: -6 }, to: { x: 40, z: -6 }, height: 1.1 }]);
    const r = fly(w, { speed: 18, y: 0.3, launch: -4 });
    const hit = wallHits(r)[0];
    expect(hit).toBeDefined();
    expect(r.events.find((e) => e.type === 'ground')!.t).toBeLessThan(hit.t);
    expect(hit.position.y).toBeLessThan(0.15);
    expect(r.rest.position.z).toBeGreaterThan(-6);
  });

  it('a wall on a slope stays solid all the way down', () => {
    const w = makeWallWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2, slope: { heading: Math.PI / 2, grade: 0.25 } },
      [{ kind: 'brick', from: { x: -6, z: -10 }, to: { x: 6, z: -10 }, height: 1 }]);
    // Low along the downhill end of a box, where the ground sits below the box's base.
    for (const x of [-4.4, -1.4, 1.6, 4.6]) {
      const r = fly(w, { speed: 15, x, y: w.heightAt(x, 0) + 0.3, launch: -2 });
      expect(r.rest.position.z).toBeGreaterThan(-10);
    }
  });
});

/** How deep a resting disc sits in a box (m); negative is clear of it. Inside, on, or under all count. */
function inBox(b: WallBox, r: ThrowResult, disc: DiscDef): number {
  const p = r.rest.position;
  const body = DiscBody.fromDisc(disc);
  Object.assign(body.q, r.rest.orientation);
  body.sync();
  const n = body.n;
  const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
  const { u, w: wv } = boxLocal(b, p.x, p.z);
  const du = b.halfLength + body.reach(n.x * ux + n.z * uz) - Math.abs(u);
  const dw = b.halfThickness + body.reach(-n.x * uz + n.z * ux) - Math.abs(wv);
  const y = p.y - b.y;
  const ry = body.reach(n.y);
  // Under a lintel with room to spare is fine; anything else in the column counts.
  if (b.bottom > 0 && y + ry < b.bottom) return -1;
  if (y - ry > b.top + 0.02) return -1;
  return Math.min(du, dw);
}

describe('walls: tops', () => {
  const walls: TestWall[] = [
    { kind: 'brick', from: { x: -10, z: 0 }, to: { x: 10, z: 0 }, height: 1.2 },
    { kind: 'stone', from: { x: -10, z: 10 }, to: { x: 10, z: 12 }, height: 1.4 },
    { kind: 'railing', from: { x: -10, z: -10 }, to: { x: 10, z: -10 }, height: 1.1 },
    { kind: 'post', from: { x: 20, z: 0 }, height: 4 },
    { kind: 'stone', from: { x: 20, z: 10 }, height: 2.2, thickness: 0.8 },
    { kind: 'brick', from: { x: 30, z: -10 }, to: { x: 30, z: -5 }, height: 2.5, openings: [{ from: 2, to: 3.2, head: 1.9 }] },
  ];
  const w = makeWallWorld({ size: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 }, basket: { x: 0, z: -45 }, tee: { x: 0, z: 45 }, cell: 1 }, walls);
  const discs = ['anchor', 'tempest', 'keystone'].map(discById);


  it('sheds every disc dropped on a top: 1,000 seeded drops, none at rest inside, on, or under a box', () => {
    const rng = createRng(42);
    let worst = -Infinity;
    let shed = 0;
    for (let i = 0; i < 1000; i++) {
      const b = w.walls[rng.int(w.walls.length)];
      const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
      const u = rng.range(-b.halfLength, b.halfLength);
      const across = rng.range(-b.halfThickness, b.halfThickness);
      const disc = discs[i % 3];
      const rel = releaseFromAngles(disc, {
        position: { x: b.x + ux * u - uz * across, y: b.y + b.top + rng.range(0.15, 1.2), z: b.z + uz * u + ux * across },
        speed: rng.range(0.05, 1.5), heading: rng.range(-Math.PI, Math.PI), hyzerDeg: rng.range(-90, 90),
        launchDeg: rng.range(-60, 20), noseDeg: rng.range(-20, 20), spinRatio: rng.range(0, 0.6), spinSign: rng.next() < 0.5 ? 1 : -1,
      });
      const r = simulateThrowWith(w, CALM, disc, rel, { seed: i }, []);
      const p = r.rest.position;
      // On the ground, not up on a wall.
      const body = DiscBody.fromDisc(disc);
      expect(p.y - w.heightAt(p.x, p.z)).toBeLessThan(body.radius + 0.02);
      for (const c of w.walls) worst = Math.max(worst, inBox(c, r, disc));
      if (r.events.some((e) => e.type === 'wall' && e.wallId === b.id)) shed++;
    }
    expect(worst).toBeLessThan(0.005);
    // Most drops strike the top they were dropped on (a tilted disc's low rim can miss a thin bar).
    expect(shed).toBeGreaterThan(600);
  }, 120_000);

  it('a disc set down flat on a wide top slides off to the nearer side', () => {
    const top = makeWallWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2 }, [across('stone', 1.2, { thickness: 1.2 })]);
    for (const off of [-0.3, 0.3]) {
      const r = fly(top, { speed: 0.01, y: 1.2 + 0.02, z: WZ + off, disc: putter });
      expect(Math.sign(r.rest.position.z - WZ)).toBe(Math.sign(off));
      expect(Math.abs(r.rest.position.z - WZ)).toBeGreaterThan(0.6);
      expect(r.rest.position.y - top.heightAt(r.rest.position.x, r.rest.position.z)).toBeLessThan(0.15);
    }
  });

  // Tops closer together than a disc is wide: each would shed toward the other, so the shed keeps
  // the way it started and carries the disc over both.
  const crowded: { name: string; walls: WallDef[]; pick: (rng: ReturnType<typeof createRng>) => Vec3 }[] = [
    ...[0.03, 0.1, 0.15].map((gap) => ({
      name: `two brick walls ${gap} m apart`,
      walls: [
        { kind: 'brick' as const, path: [{ x: -5, z: -20 }, { x: 5, z: -20 }], height: 1 },
        { kind: 'brick' as const, path: [{ x: -5, z: -20.35 - gap }, { x: 5, z: -20.35 - gap }], height: 1 },
      ],
      pick: (rng: ReturnType<typeof createRng>) => ({ x: rng.range(-3, 3), y: rng.range(1.15, 1.7), z: -20 - (0.35 + gap) / 2 + rng.range(-0.3, 0.3) }),
    })),
    {
      name: 'a 1.2 m and a 0.9 m stone wall 0.1 m apart',
      walls: [
        { kind: 'stone', path: [{ x: -5, z: -20 }, { x: 5, z: -20 }], height: 1.2 },
        { kind: 'stone', path: [{ x: -5, z: -20.7 }, { x: 5, z: -20.7 }], height: 0.9 },
      ],
      pick: (rng) => ({ x: rng.range(-3, 3), y: rng.range(1.35, 1.9), z: rng.range(-20.9, -19.8) }),
    },
    {
      name: 'a stone wall bent back on itself at 15 degrees',
      walls: [{ kind: 'stone', path: [{ x: -5, z: -20 }, { x: 0, z: -20 }, { x: -5 * Math.cos(Math.PI / 12), z: -20 - 5 * Math.sin(Math.PI / 12) }], height: 1.1 }],
      pick: (rng) => ({ x: rng.range(-1.4, -0.2), y: rng.range(1.3, 1.8), z: -20 - rng.range(0, 0.8) * Math.tan(Math.PI / 24) }),
    },
    {
      name: 'two standing stones 5 cm apart',
      walls: [
        { kind: 'stone', path: [{ x: 0, z: -20 }], height: 2.2, thickness: 0.9 },
        { kind: 'stone', path: [{ x: 0.95, z: -20 }], height: 2.0, thickness: 0.9 },
      ],
      pick: (rng) => ({ x: rng.range(-0.3, 1.25), y: rng.range(2.35, 2.9), z: rng.range(-20.4, -19.6) }),
    },
  ];
  for (const scene of crowded) {
    it(`sheds off ${scene.name}: on the ground soon, quietly, with no jump at the end`, () => {
      const cw = makeTestWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2, walls: scene.walls });
      const rng = createRng(scene.name.length * 31 + 7);
      for (let i = 0; i < 150; i++) {
        const disc = discs[i % 3];
        const rel = releaseFromAngles(disc, {
          position: scene.pick(rng), speed: rng.range(0, 2), heading: rng.range(-Math.PI, Math.PI),
          hyzerDeg: rng.range(-60, 60), launchDeg: rng.range(-30, 0), noseDeg: 0, spinRatio: rng.range(0, 0.4), spinSign: 1,
        });
        const r = simulateThrowWith(cw, CALM, disc, rel, { seed: i + 1 }, []);
        const p = r.rest.position;
        expect(r.stats.totalTime).toBeLessThan(15);
        expect(wallHits(r).length).toBeLessThanOrEqual(10);
        expect(p.y - cw.heightAt(p.x, p.z)).toBeLessThan(DiscBody.fromDisc(disc).radius + 0.02);
        for (const c of cw.walls) expect(inBox(c, r, disc)).toBeLessThan(0.005);
        // The rest pose is where the flight left it, give or take a settle.
        const s = r.samples, k = r.count;
        expect(Math.hypot(s[(k - 1) * 7] - s[(k - 2) * 7], s[(k - 1) * 7 + 1] - s[(k - 2) * 7 + 1], s[(k - 1) * 7 + 2] - s[(k - 2) * 7 + 2])).toBeLessThan(0.05);
      }
    }, 60_000);
  }

  it('a fast disc that skims a low top flies on over it', () => {
    let skims = 0;
    for (const [kind, height, thickness] of [['stone', 0.8, 0.6], ['stone', 1.2, 0.6], ['brick', 1.0, undefined]] as const) {
      const sw = world([across(kind, height, thickness ? { thickness } : {})]);
      const ht = sw.walls[0].halfThickness;
      for (const speed of [20, 23, 26]) {
        // Release heights 4 m out, stepped finely so some flights first touch the top itself.
        for (let y = height - 0.05; y < height + 0.4; y += 0.01) {
          for (const ideal of [true, false]) {
            const r = fly(sw, { speed, y, z: WZ + 4, launch: -2.5 }, 11, ideal);
            const first = wallHits(r)[0];
            if (!first || Math.abs(first.position.z - WZ) >= ht || first.position.y - sw.heightAt(first.position.x, first.position.z) < height) continue;
            skims++;
            expect(r.rest.position.z).toBeLessThan(WZ - ht - 0.2);
          }
        }
      }
    }
    expect(skims).toBeGreaterThan(10);
  }, 60_000);

  it('a disc rattling between stepped walls rings only now and then', () => {
    const sw = makeTestWorld({
      size: SIZE, basket: { x: 0, z: -110 }, cell: 2,
      walls: [0.8, 1.4, 2.0].map((height, k) => ({ kind: 'brick' as const, path: [{ x: -5, z: -20 - 0.36 * k }, { x: 5, z: -20 - 0.36 * k }], height })),
    });
    const rng = createRng(16);
    let most = 0;
    for (let i = 0; i < 150; i++) {
      const disc = discs[i % 3];
      const rel = releaseFromAngles(disc, {
        position: { x: rng.range(-3, 3), y: rng.range(2.2, 3.5), z: rng.range(-20.9, -19.8) }, speed: rng.range(0, 4),
        heading: rng.range(-Math.PI, Math.PI), hyzerDeg: rng.range(-90, 90), launchDeg: rng.range(-60, 10), noseDeg: 0,
        spinRatio: rng.range(0, 0.6), spinSign: 1,
      });
      const hits = wallHits(simulateThrowWith(sw, CALM, disc, rel, { seed: 7000 + i }, []));
      most = Math.max(most, hits.length);
      for (let k = 1; k < hits.length; k++) {
        if (hits[k].intensity < 0.25) expect(hits[k].t - hits[k - 1].t).toBeGreaterThanOrEqual(0.2 - 1e-9);
      }
    }
    expect(most).toBeLessThanOrEqual(8);
  }, 60_000);
});

describe('walls: no tunnelling', () => {
  // The full grid (thousands of throws) runs as a script; this is a slice of it.
  it.each(['railing', 'brick'] as const)('nothing goes through a %s', (kind) => {
    const z = -2;
    const tall = 3;
    const w = makeWallWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2 }, [{ kind, from: { x: -300, z }, to: { x: 300, z }, height: tall }]);
    let n = 0;
    for (const speed of [5, 14, 23, 32]) for (let a = -80; a <= 80; a += 20) for (const hyzer of [0, 30, 60, 90]) {
      n++;
      const h = (a * Math.PI) / 180;
      const back = 0.3 + (n % 5) * 0.4;
      const rel = releaseFromAngles(n % 2 ? driver : putter, {
        position: { x: (n * 0.37) % 3, y: 0.6 + (n % 4) * 0.3, z: z + back }, speed, heading: h, hyzerDeg: hyzer,
        launchDeg: 0, noseDeg: 0, spinRatio: 0.5, spinSign: n % 3 ? 1 : -1,
      });
      const r = simulateThrowWith(w, CALM, n % 2 ? driver : putter, rel, { seed: n }, []);
      for (let i = 0; i < r.count; i++) expect(r.samples[i * 7 + 2]).toBeGreaterThan(z);
      expect(r.rest.position.z).toBeGreaterThan(z);
    }
    expect(n).toBeGreaterThan(100);
  }, 120_000);
});

describe('walls: determinism and ideal', () => {
  const w = world([across('stone', 2.5)]);
  const same = (a: ThrowResult, b: ThrowResult) =>
    a.count === b.count && a.samples.every((v, i) => v === b.samples[i]) && JSON.stringify(a.events) === JSON.stringify(b.events);

  it('the same seed flies the same', () => {
    expect(same(fly(w, { speed: 24, hyzer: 20 }, 9), fly(w, { speed: 24, hyzer: 20 }, 9))).toBe(true);
  });

  it('seeded scatter changes the rebound from seed to seed', () => {
    const rests = new Set([1, 2, 3, 4, 5].map((s) => fly(w, { speed: 24, hyzer: 20 }, s).rest.position.x.toFixed(3)));
    expect(rests.size).toBeGreaterThan(3);
  });

  it('ideal turns the scatter off', () => {
    // Up to the first touch of the ground, whose seeded bumps ideal does not smooth.
    const air = (r: ThrowResult) => r.samples.slice(0, 7 * idx(r, r.events.find((e) => e.type === 'ground')!.t));
    const a = fly(w, { speed: 24, hyzer: 20, y: 1.6 }, 1, true);
    const b = fly(w, { speed: 24, hyzer: 20, y: 1.6 }, 2, true);
    expect(wallHits(a).length).toBeGreaterThan(0);
    expect(air(a).every((v, i) => v === air(b)[i])).toBe(true);
    const c = fly(w, { speed: 24, hyzer: 20, y: 1.6 }, 1);
    const d = fly(w, { speed: 24, hyzer: 20, y: 1.6 }, 2);
    expect(air(c).every((v, i) => v === air(d)[i])).toBe(false);
  });

  it('a preview marks a flight into a wall as blocked', () => {
    const r = fly(w, { speed: 24 }, 1, true);
    const p = toPrediction(w, r);
    expect(p.blocked).not.toBeNull();
    expect(p.blocked!.z).toBeCloseTo(wallHits(r)[0].position.z, 5);
  });

  it('walls the disc never reaches change nothing, trunk scatter included', () => {
    const open = fly(makeTestWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2 }), { speed: 24, hyzer: 10 });
    const i = Array.from({ length: open.count }, (_, k) => k).find((k) => open.samples[k * 7 + 2] < -15)!;
    const trees = [{ x: open.samples[i * 7] + 0.1, z: -15, species: 'snag' as const, height: 12, trunkRadius: 0.3 }];
    const plain = makeTestWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2, trees });
    const walled = makeWallWorld({ size: SIZE, basket: { x: 0, z: -110 }, cell: 2, trees }, [{ kind: 'brick', from: { x: 60, z: 30 }, to: { x: 80, z: 30 }, height: 1 }]);
    for (const seed of [1, 2, 3]) {
      const a = fly(plain, { speed: 24, hyzer: 10 }, seed);
      const b = fly(walled, { speed: 24, hyzer: 10 }, seed);
      expect(a.events.some((e) => e.type === 'trunk')).toBe(true);
      expect(same(a, b)).toBe(true);
    }
  });
});
