/**
 * The throw cannot start beyond a wall (DESIGN §5 "Walls"): the hand's path from over the lie to the
 * release point (ReleaseState.from to position) is swept against walls before the flight, and a wall
 * across it is struck at once. And the first knock on each kind of wall always rings, so its callout
 * is never lost.
 */
import { describe, expect, it } from 'vitest';
import type { GolferDef, HoleWorld, LieInfo, ShotType, ThrowResult, ThrowStyle, Vec3, WallBox, WallKind, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { wallCallouts } from '../../game/round';
import { makeTestWorld } from '../../testing/worlds';
import { PERFECT } from '../predict';
import { releaseFromAngles, simulateThrowWith } from '../sim';
import { computeRelease, defaultSetup, perfectSwing, releasePoint } from '../throwModel';
import { boxLocal, footprintDist, makeWallWorld } from './wallWorld';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

const SIZE = { minX: -150, maxX: 150, minZ: -150, maxZ: 40 };
const CALLOUT: Record<WallKind, string> = { brick: 'brickHit', stone: 'stoneHit', railing: 'ironHit', post: 'ironHit', log: 'logHit' };
/** Heights as the courses build them: a park railing, a lamp post, a ruin wall, a dyke. */
const HEIGHT: Record<WallKind, number> = { railing: 1.1, post: 4.2, brick: 1.4, stone: 1.3, log: 0.45 };
const GAPS = [0.31, 0.35, 0.4, 0.45];

function lieAt(x: number, z: number): LieInfo {
  return {
    position: { x, y: 0, z }, surface: 'fairway', onTee: false, distanceToBasket: 100, elevationToBasket: 0, slopeDeg: 0,
    obstruction: 0, powerFactor: 1, errorFactor: 1, inCircle1: false, inCircle2: false,
  };
}

/** A short and a tall golfer, each right- and left-handed. */
const GOLFERS: GolferDef[] = [golferById('priya'), golferById('dane')].flatMap((g) => [
  { ...g, handedness: 'right' as const },
  { ...g, handedness: 'left' as const },
]);
const SHOTS: { style: ThrowStyle; shot: ShotType; disc: string; power: number }[] = [
  { style: 'backhand', shot: 'drive', disc: 'tempest', power: 0.8 },
  { style: 'forehand', shot: 'drive', disc: 'tempest', power: 0.8 },
  { style: 'backhand', shot: 'putt', disc: 'anchor', power: 0.5 },
];

/** A long run along x at z = 0, or a lamp post at the origin turned `angle` (rad) to the throw. */
function wallWorld(kind: WallKind, angle: number): HoleWorld {
  const opts = { size: SIZE, basket: { x: 0, z: -140 }, tee: { x: 0, z: 30 }, cell: 1 };
  if (kind === 'post') {
    const box: WallBox = { id: 0, wall: 0, kind, x: 0, y: 0, z: 0, heading: angle, halfLength: 0.07, halfThickness: 0.07, bottom: 0, top: HEIGHT.post };
    return makeWallWorld(opts, [box]);
  }
  return makeWallWorld(opts, [{ kind, from: { x: -120, z: 0 }, to: { x: 120, z: 0 }, height: HEIGHT[kind] }]);
}

/**
 * Where the center went: through the wall below its top, or over its top. A run lies along x at
 * z = 0; a post is the box itself.
 */
function crossing(r: ThrowResult, box: WallBox, from: Vec3): { through: boolean; over: boolean } {
  const s = r.samples;
  let through = false, over = false;
  const run = box.kind !== 'post';
  // The hand's path itself may pass over a low top: the flight then starts beyond it.
  if (run && from.z > 0 && s[2] < 0) {
    if (s[1] > box.top) over = true;
    else through = true;
  }
  for (let i = 0; i < r.count; i++) {
    const x = s[i * 7], y = s[i * 7 + 1], z = s[i * 7 + 2];
    if (y < box.top) {
      if (run ? Math.abs(z) < box.halfThickness : footprintDist(box, x, z) === 0) through = true;
    }
    if (run && i > 0) {
      const za = s[(i - 1) * 7 + 2];
      if ((za >= 0) !== (z >= 0)) {
        if ((y + s[(i - 1) * 7 + 1]) / 2 > box.top) over = true;
        else through = true;
      }
    }
  }
  return { through, over };
}

describe('the throw cannot start beyond a wall', () => {
  // Lies just outside free relief (0.3 m), facing the wall square and at 30 and 60 degrees to it.
  it.each(['railing', 'post', 'brick', 'stone'] as const)('lies 0.31 to 0.45 m from a %s: every throw stops at it', (kind) => {
    let n = 0, struck = 0, overs = 0;
    for (const deg of [0, 30, -30, 60, -60]) {
      const angle = (deg * Math.PI) / 180;
      const w = wallWorld(kind, angle);
      const box = w.walls[0];
      for (const gap of GAPS) for (const g of GOLFERS) for (const s of SHOTS) {
        const disc = discById(s.disc);
        let heading: number, lie: LieInfo;
        if (kind === 'post') {
          // Aimed straight at the post's center: the release point is on the line to it, the post
          // turned to the throw, and the lie `gap` from its nearest face.
          heading = 0;
          const off = releasePoint(g, s.style, s.shot, { x: 0, y: 0, z: 0 }, heading);
          let lo = 0, hi = 3;
          for (let i = 0; i < 50; i++) {
            const k = (lo + hi) / 2;
            if (footprintDist(box, -off.x, k) < gap) lo = k; else hi = k;
          }
          lie = lieAt(-off.x, lo);
        } else {
          heading = angle;
          lie = lieAt(0, box.halfThickness + gap);
        }
        const rel = computeRelease({ golfer: g, disc, setup: defaultSetup(g, disc, s.style, s.shot, heading), swing: perfectSwing(s.power), lie, difficulty: PERFECT, seed: 1 });
        expect(rel.from).toEqual({ x: lie.position.x, y: rel.position.y, z: lie.position.z });
        n++;
        const r = simulateThrowWith(w, CALM, disc, rel, { seed: n }, []);
        const hits = r.events.filter((e) => e.type === 'wall');
        const { through, over } = crossing(r, box, rel.from!);
        const label = `${kind} ${deg}° ${gap} m ${g.id} ${g.handedness} ${s.style} ${s.shot}`;
        expect(through, label).toBe(false);
        if (over) { overs++; continue; }
        // On the lie's side from the first sample to the rest.
        if (kind === 'post') {
          expect(footprintDist(box, r.samples[0], r.samples[2]), label).toBeGreaterThan(0.05);
          // Square on, it rebounds; off a turned face it glances aside. Never on behind the post.
          if (deg === 0) expect(r.rest.position.z, label).toBeGreaterThan(0);
          else expect(r.rest.position.z > 0 || Math.abs(r.rest.position.x) > 0.5, label).toBe(true);
        } else {
          expect(r.samples[2], label).toBeGreaterThan(box.halfThickness);
          expect(r.rest.position.z, label).toBeGreaterThan(0);
        }
        expect(hits.length, label).toBeGreaterThan(0);
        expect(w.walls[hits[0].wallId!].kind).toBe(kind);
        expect(wallCallouts(w, r.events), label).toContain(CALLOUT[kind]);
        if (hits[0].t === 0) struck++;
      }
    }
    expect(n).toBe(5 * GAPS.length * GOLFERS.length * SHOTS.length);
    // Most of these start with the release point at, in, or past the wall: struck on the hand's path.
    expect(struck).toBeGreaterThan(n / 2);
    // Only a tall golfer's hand rises above a 1.1 m railing.
    if (kind === 'railing') expect(overs).toBeLessThan(n / 4);
    else expect(overs).toBe(0);
  }, 120_000);

  it('a release struck on the hand\'s path rebounds toward the lie, and calls the wall', () => {
    const w = wallWorld('railing', 0);
    const g = golferById('mara');
    const disc = discById('tempest');
    // 0.31 m short of the railing: the release point is 3 cm past it.
    const lie = lieAt(0, 0.03 + 0.31);
    const rel = computeRelease({ golfer: g, disc, setup: defaultSetup(g, disc, 'backhand', 'drive', 0), swing: perfectSwing(0.8), lie, difficulty: PERFECT, seed: 1 });
    expect(rel.position.z).toBeLessThan(-0.03);
    const r = simulateThrowWith(w, CALM, disc, rel, { seed: 3 }, []);
    expect(r.events[0].type).toBe('release');
    expect(r.events[0].position).toEqual(rel.position);
    const hit = r.events[1];
    expect(hit.type).toBe('wall');
    expect(hit.t).toBe(0);
    expect(hit.intensity).toBeGreaterThan(0.6);
    expect(hit.position.z).toBeGreaterThan(0.03);
    expect(r.samples[2]).toBeGreaterThan(0.03);
    expect(r.rest.position.z).toBeGreaterThan(0.5);
    expect(r.stats.releaseSpeed).toBeCloseTo(Math.hypot(rel.velocity.x, rel.velocity.y, rel.velocity.z), 9);
    expect(wallCallouts(w, r.events)).toEqual(['ironHit']);
  });

  it('a hand that clips a post\'s side still throws the disc into its front', () => {
    const w = wallWorld('post', 0);
    const g = golferById('dane');
    const disc = discById('tempest');
    // The release point is wholly past the post, the hand's path in by its side.
    const off = releasePoint(g, 'backhand', 'drive', { x: 0, y: 0, z: 0 }, 0);
    const lie = lieAt(-off.x, 0.25);
    const rel = computeRelease({ golfer: g, disc, setup: defaultSetup(g, disc, 'backhand', 'drive', 0), swing: perfectSwing(0.8), lie, difficulty: PERFECT, seed: 1 });
    expect(rel.position.z).toBeLessThan(-0.07 - 0.05);
    const r = simulateThrowWith(w, CALM, disc, rel, { seed: 1 }, []);
    const hit = r.events.find((e) => e.type === 'wall')!;
    expect(hit.t).toBe(0);
    expect(hit.position.z).toBeGreaterThan(0.07);
    expect(Math.abs(hit.position.x)).toBeLessThan(0.07);
    expect(r.rest.position.z).toBeGreaterThan(0);
  });

  it('a hand thrown along a wall is eased off it, and nothing rings', () => {
    const w = wallWorld('brick', 0);
    const g = golferById('dane');
    const disc = discById('tempest');
    // Throwing along the wall with it on the throwing side: the release point is 0.27 m to that side.
    const lie = lieAt(0, 0.175 + 0.31);
    const setup = defaultSetup(g, disc, 'backhand', 'drive', -Math.PI / 2);
    const rel = computeRelease({ golfer: g, disc, setup, swing: perfectSwing(0.8), lie, difficulty: PERFECT, seed: 1 });
    expect(rel.position.z).toBeLessThan(0.175 + 0.1);
    const r = simulateThrowWith(w, CALM, disc, rel, { seed: 1 }, []);
    expect(r.samples[2]).toBeGreaterThan(0.175 + 0.1);
    expect(r.events.filter((e) => e.type === 'wall' && e.t === 0)).toHaveLength(0);
  });

  it('a release with no hand\'s path is not swept', () => {
    // The flight simulator alone, for tools that build a release by hand: nothing before the first step.
    const w = wallWorld('railing', 0);
    const disc = discById('tempest');
    const base = { position: { x: 0, y: 1, z: 0.2 }, speed: 22, heading: 0, hyzerDeg: 0, launchDeg: 8, noseDeg: 0, spinRatio: 0.5, spinSign: -1 as const };
    const plain = simulateThrowWith(w, CALM, disc, releaseFromAngles(disc, base), { seed: 1 }, []);
    const clear = simulateThrowWith(w, CALM, disc, { ...releaseFromAngles(disc, base), from: { x: 0, y: 1, z: 0.6 } }, { seed: 1 }, []);
    expect(Array.from(clear.samples)).toEqual(Array.from(plain.samples));
    expect(clear.events).toEqual(plain.events);
  });

  it('trees and rocks are not part of the hand\'s sweep', () => {
    // A lie close beside a trunk and a boulder, release points in and past them: from or no from, the same flight.
    const opts = { size: SIZE, basket: { x: 0, z: -140 }, cell: 1 };
    const w = makeTestWorld({
      ...opts,
      trees: [{ x: 0.3, z: 0, species: 'oak', height: 12, trunkRadius: 0.25 }],
      rocks: [{ x: -3, z: 0, radius: 0.4 }],
    });
    const g = golferById('dane');
    const disc = discById('tempest');
    for (const [lx, lz, h] of [[0.0, 0.55, 0], [-3.2, 0.75, 0.2], [-0.2, 0.5, 0.4]] as const) {
      const rel = computeRelease({ golfer: g, disc, setup: defaultSetup(g, disc, 'backhand', 'drive', h), swing: perfectSwing(0.8), lie: lieAt(lx, lz), difficulty: PERFECT, seed: 1 });
      const { from: _from, ...bare } = rel;
      for (const seed of [1, 2]) {
        const a = simulateThrowWith(w, CALM, disc, rel, { seed }, []);
        const b = simulateThrowWith(w, CALM, disc, bare, { seed }, []);
        expect(Array.from(a.samples)).toEqual(Array.from(b.samples));
        expect(a.events).toEqual(b.events);
      }
    }
  });

  it('no tunnelling from the release: lies 0.31 to 1.0 m from a railing or a brick wall', () => {
    // A slice of the release grid, which runs whole as a script.
    let n = 0, overs = 0;
    for (const kind of ['railing', 'brick'] as const) {
      const w = makeWallWorld({ size: SIZE, basket: { x: 0, z: -140 }, cell: 2 }, [{ kind, from: { x: -300, z: 0 }, to: { x: 300, z: 0 }, height: 3 }]);
      const ht = w.walls[0].halfThickness;
      for (const gap of [0.31, 0.4, 0.55, 0.7, 1.0]) for (let a = -80; a <= 80; a += 20) {
        const g = GOLFERS[n % 4];
        const s = SHOTS[n % 3];
        n++;
        const disc = discById(s.disc);
        const h = (a * Math.PI) / 180;
        const rel = computeRelease({
          golfer: g, disc, setup: defaultSetup(g, disc, s.style, s.shot, h),
          swing: { mechanic: 'threeClick', power: 0.4 + (n % 4) * 0.2, timing: ((n % 5) - 2) * 0.1, path: 0, tempo: 0, quality: 'good' },
          lie: lieAt((n * 0.37) % 3, ht + gap), difficulty: PERFECT, seed: n,
        });
        const r = simulateThrowWith(w, CALM, disc, rel, { seed: n }, []);
        const { through, over } = crossing(r, w.walls[0], rel.from!);
        expect(through).toBe(false);
        if (!over) expect(r.rest.position.z).toBeGreaterThan(ht);
        else overs++;
      }
    }
    expect(n).toBe(90);
    // A few drives glance up and over a 3 m wall; most stay on the lie's side.
    expect(overs).toBeLessThan(n / 5);
  }, 60_000);
});

describe('wall callouts', () => {
  it('two kinds knocked within 0.2 s, the second quietly: both ring, both are called', () => {
    // A slow disc into the corner of a railing and a brick wall: the railing, then the brick 12 ms later.
    const w = makeWallWorld({ size: { minX: -50, maxX: 50, minZ: -60, maxZ: 40 }, basket: { x: 0, z: -50 }, cell: 1 }, [
      { kind: 'railing', from: { x: -6, z: -2 }, to: { x: 1, z: -2 }, height: 1.1 },
      { kind: 'brick', from: { x: 1.2, z: 2 }, to: { x: 1.2, z: -2.5 }, height: 1.4 },
    ]);
    const disc = discById('anchor');
    const rel = releaseFromAngles(disc, { position: { x: 0.6, y: 0.8, z: -1 }, speed: 3, heading: (20 * Math.PI) / 180, hyzerDeg: 0, launchDeg: 0, noseDeg: 0, spinRatio: 0.3, spinSign: -1 });
    const r = simulateThrowWith(w, CALM, disc, rel, { seed: 1 }, []);
    const hits = r.events.filter((e) => e.type === 'wall');
    expect(hits.map((e) => w.walls[e.wallId!].kind)).toEqual(['railing', 'brick']);
    expect(hits[1].t - hits[0].t).toBeLessThan(0.2);
    expect(hits[1].intensity).toBeLessThan(0.25);
    expect(wallCallouts(w, r.events)).toEqual(['ironHit', 'brickHit']);
  });
});
