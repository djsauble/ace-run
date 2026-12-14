/**
 * The camera at windows, doorways, and gateways in high walls, at a disc resting behind a post, and
 * what its search near walls costs a frame.
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { headingToDir } from '../../../core/math';
import { defaultSettings } from '../../../core/storage';
import type { GameRenderer, HoleWorld, ThrowResult, Vec3, WallBox, WallDef, WindField } from '../../../core/types';
import { discById } from '../../../data/discs';
import { releaseFromAngles, simulateThrow } from '../../../physics/sim';
import { makeTestWorld } from '../../../testing/worlds';
import { outcomeHoldHeading } from '../../../app/round/holdView';
import { CAM } from '../config';
import { createAceCameraDirector, type AceCameraDirector } from '../director';
import { ClutterDodge } from '../dodge';
import { segmentBox, wallGap } from '../walls';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

const SIZE = { minX: -80, maxX: 80, minZ: -200, maxZ: 60 };

function director(world: HoleWorld, side: 1 | -1 = 1): { d: AceCameraDirector; cam: PerspectiveCamera } {
  const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 4000);
  const d = createAceCameraDirector({ camera } as unknown as GameRenderer, { ...defaultSettings(), cameraShake: false }, { reducedMotion: () => true });
  d.setHole(world);
  d.setAimSide(side);
  return { d, cam: camera };
}

function lensGap(w: HoleWorld, p: Vec3): number {
  let g = Infinity;
  for (const b of w.walls) g = Math.min(g, wallGap(b, p.x, p.y, p.z));
  return g;
}

/** A box that hides q from p, found by walking the segment in 2 cm steps; railings only within 1.5 m of p. */
function hiddenBy(w: HoleWorld, p: Vec3, q: Vec3): WallBox | null {
  const len = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
  const n = Math.ceil(len / 0.02);
  for (let i = 1; i < n; i++) {
    const f = i / n;
    const x = p.x + (q.x - p.x) * f, y = p.y + (q.y - p.y) * f, z = p.z + (q.z - p.z) * f;
    for (const b of w.walls) {
      if (b.kind === 'railing' && f * len > CAM.walls.railReach) continue;
      if (wallGap(b, x, y, z) === 0) return b;
    }
  }
  return null;
}

function settledAim(w: HoleWorld, lie: Vec3, heading: number, putt: boolean, side: 1 | -1): PerspectiveCamera {
  const { d, cam } = director(w, side);
  d.set({ kind: 'aim', lie, heading, putt, look: { yaw: 0, pitch: 0 }, landing: null });
  d.cut();
  d.update(0);
  for (let i = 0; i < 90; i++) d.update(1 / 60);
  cam.updateMatrixWorld();
  return cam;
}

/** Where the walk from a along d first meets a box (m), up to max: a doorway or a window counts as wall. */
function firstWall(w: HoleWorld, a: Vec3, dx: number, dz: number, max: number): number {
  for (let s = 0; s <= max; s += 0.02) {
    for (const b of w.walls) if (wallGap({ ...b, bottom: 0, top: Math.max(b.top, 1) }, a.x + dx * s, a.y, a.z + dz * s) === 0) return s;
  }
  return Infinity;
}

/** The golfer, feet to head, where they stand and partway back the run-up, as far back as the wall leaves room. */
function golfer(w: HoleWorld, lie: Vec3, heading: number, putt: boolean, side: 1 | -1): Vec3[] {
  const d = headingToDir(heading);
  const bx = d.z * 0.3 * side, bz = -d.x * 0.3 * side;
  const pts: Vec3[] = [];
  const room = firstWall(w, { ...lie, y: lie.y + 0.3 }, -d.x, -d.z, 2.2) - 0.35;
  for (const back of [0, Math.min(putt ? 0.5 : 0.9, room)]) {
    if (back < 0) continue;
    for (const h of [0.1, 0.5, 0.9, 1.3, 1.8]) {
      const p = { x: lie.x - d.x * back + bx, y: lie.y + h, z: lie.z - d.z * back + bz };
      if (lensGap(w, p) > 0.1) pts.push(p);
    }
  }
  return pts;
}

/** A 4.5 m brick wall across z = -40, 40 m long, with one opening 2 m wide centered on x = 0. */
const WALL_Z = -40;
function walled(opening: { sill?: number; head?: number }): HoleWorld {
  const walls: WallDef[] = [{ kind: 'brick', path: [{ x: -20, z: WALL_Z }, { x: 20, z: WALL_Z }], height: 4.5, openings: [{ from: 19, to: 21, ...opening }] }];
  return makeTestWorld({ walls, size: SIZE, basket: { x: 0, z: -150 } });
}

const OPENINGS: [string, { sill?: number; head?: number }][] = [
  ['window', { sill: 1, head: 2.4 }],
  ['doorway', { head: 2.3 }],
  ['gateway', {}],
];

describe('the aim camera at an opening in a high wall', () => {
  for (const [name, opening] of OPENINGS) {
    it(`never looks through a ${name} past the golfer it cannot show whole, and never stands beyond the wall for it`, () => {
      const w = walled(opening);
      const ht = 0.35 / 2;
      let cases = 0;
      for (const off of [-2.5, -1.5, -1, -0.6, 0.6, 1, 1.5, 2.5]) {
        // The lie, off the wall's face; off > 0 is the tee side (+z).
        const lie = { x: 0, y: 0, z: WALL_Z + Math.sign(off) * (ht + Math.abs(off)) };
        // Away from the wall, along it, and back toward it.
        const away = off > 0 ? Math.PI : 0;
        for (const heading of [away, away + 0.6, away - 0.6, away + Math.PI / 2]) {
          for (const putt of [false, true]) {
            for (const side of [1, -1] as const) {
              const cam = settledAim(w, lie, heading, putt, side);
              const p = cam.position;
              const tag = `${name} off ${off} heading ${heading.toFixed(2)} putt ${putt} side ${side} lens ${p.toArray().map((v) => v.toFixed(2))}`;
              cases++;
              expect(lensGap(w, p), tag).toBeGreaterThanOrEqual(0.3);
              // Beyond the wall: across its line from the lie, within its length, below its top.
              const beyond = Math.sign(p.z - WALL_Z) !== Math.sign(off) && Math.abs(p.z - WALL_Z) > ht && Math.abs(p.x) < 20 && p.y < 4.5;
              const body = golfer(w, lie, heading, putt, side);
              for (const q of body) expect(hiddenBy(w, p, q), `${tag}: golfer at ${q.y.toFixed(1)} m`).toBeNull();
              if (name !== 'gateway') {
                expect(beyond, tag).toBe(false);
              } else if (beyond) {
                // Through a gateway only with room to spare: every line to the golfer and to the start
                // of the line clears the gate's sides by a margin.
                const d = headingToDir(heading);
                const line = [1.5, 3].map((s) => ({ x: lie.x + d.x * s, y: lie.y + 1, z: lie.z + d.z * s }));
                for (const q of [...body, ...line]) {
                  for (const b of w.walls) expect(segmentBox(b, p.x, p.y, p.z, q.x, q.y, q.z, Infinity, 0.15, 0), `${tag}: room past a jamb`).toBe(Infinity);
                }
              }
            }
          }
        }
      }
      expect(cases).toBe(128);
    });
  }

  it('keeps a golfer standing in a doorway, and the start of the line, in sight', () => {
    const w = walled({ head: 2.3 });
    // In the doorway, under the lintel, the line turned off the wall's run as far as it leaves the
    // doorway, and straight through it.
    for (const lie of [{ x: 0, y: 0, z: WALL_Z }, { x: 0.4, y: 0, z: WALL_Z }]) {
      for (const heading of [Math.PI / 2 + 0.3, Math.PI / 2 - 0.3, -Math.PI / 2 + 0.3, -Math.PI / 2 - 0.6, 0, Math.PI]) {
        for (const putt of [false, true]) {
          for (const side of [1, -1] as const) {
            const cam = settledAim(w, lie, heading, putt, side);
            const p = cam.position;
            const tag = `lie ${lie.x} heading ${heading.toFixed(2)} putt ${putt} side ${side} lens ${p.toArray().map((v) => v.toFixed(2))}`;
            expect(lensGap(w, p), tag).toBeGreaterThanOrEqual(0.3);
            const d = headingToDir(heading);
            const bx = d.z * 0.3 * side, bz = -d.x * 0.3 * side;
            for (const h of [0.3, 0.9, 1.5]) {
              const q = { x: lie.x + bx, y: h, z: lie.z + bz };
              if (lensGap(w, q) > 0.05) expect(hiddenBy(w, p, q), `${tag}: golfer at ${h} m`).toBeNull();
            }
            // The line from 1.5 m out, as far as it runs before it meets the wall.
            const stop = firstWall(w, { x: lie.x + d.x * 0.6, y: 1, z: lie.z + d.z * 0.6 }, d.x, d.z, 4) + 0.6;
            for (const s of [1.5, 2.5, 4]) {
              if (s > stop - 0.3) break;
              expect(hiddenBy(w, p, { x: lie.x + d.x * s, y: 1, z: lie.z + d.z * s }), `${tag}: line at ${s} m`).toBeNull();
            }
          }
        }
      }
    }
  });

  it('reads a sill under a window in a high wall as the wall, not as a low wall to look over', () => {
    const w = walled({ sill: 1, head: 2.4 });
    // Facing away from the wall, a step from the window: the usual camera would stand beyond it.
    const lie = { x: 0, y: 0, z: WALL_Z + 0.175 + 1 };
    const cam = settledAim(w, lie, Math.PI, false, 1);
    expect(cam.position.z).toBeGreaterThan(WALL_Z + 0.175);
  });
});

function throwFrom(w: HoleWorld, from: Vec3, heading: number, speed: number, launch: number): ThrowResult {
  const disc = discById('tempest');
  return simulateThrow(w, CALM, disc, releaseFromAngles(disc, {
    position: { x: from.x, y: from.y + 1, z: from.z }, speed, heading, hyzerDeg: 0, launchDeg: launch, noseDeg: -1, spinRatio: 0.5, spinSign: -1,
  }), { seed: 5 });
}

/** Runs the flight shot through the throw and a second past its end; the final lens, and the longest time a wall hid the disc after it landed. */
function flight(w: HoleWorld, r: ThrowResult, from: Vec3): { lens: Vector3; longest: number } {
  const { d, cam } = director(w);
  d.set({ kind: 'aim', lie: from, heading: 0, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
  d.cut();
  d.update(0);
  const land = r.events.find((e) => e.type === 'ground')?.t ?? 0;
  let run = 0, longest = 0;
  const s = r.samples;
  for (let t = 0; t <= r.stats.totalTime + 1; t += 1 / 60) {
    d.set({ kind: 'flight', result: r, t, putt: false });
    d.update(1 / 60);
    const i = Math.min(r.count - 1, Math.floor(t * r.sampleHz));
    const q = { x: s[i * 7], y: s[i * 7 + 1], z: s[i * 7 + 2] };
    if (t >= land && hiddenBy(w, cam.position, q)) longest = Math.max(longest, (run += 1 / 60));
    else run = 0;
  }
  return { lens: cam.position.clone(), longest };
}

describe('a disc at rest behind a post', () => {
  it('is not left hidden by a lamp post between the landing camera and the disc', () => {
    const tee = { x: 0, y: 0, z: 0 };
    const open = makeTestWorld({ size: SIZE });
    let tried = 0;
    for (const [speed, launch] of [[18, 6], [20, 8], [16, 10]] as const) {
      const r0 = throwFrom(open, tee, 0, speed, launch);
      const rest = r0.rest.position;
      const { lens } = flight(open, r0, tee);
      // A lamp post on the line from where the camera ends up to the disc, 2.5 m short of the disc.
      const dx = lens.x - rest.x, dz = lens.z - rest.z, L = Math.hypot(dx, dz);
      const post: WallDef = { kind: 'post', path: [{ x: rest.x + (dx / L) * 2.5, z: rest.z + (dz / L) * 2.5 }], height: 4.2 };
      const w = makeTestWorld({ size: SIZE, walls: [post] });
      const r = throwFrom(w, tee, 0, speed, launch);
      // The post must not be in the disc's way, so the disc comes to rest where it did.
      if (r.events.some((e) => e.type === 'wall') || Math.hypot(r.rest.position.x - rest.x, r.rest.position.z - rest.z) > 0.05) continue;
      tried++;
      // Without walls in mind the camera would end up with the post in front of the disc.
      expect(hiddenBy(w, lens, { x: rest.x, y: rest.y, z: rest.z })).not.toBeNull();
      expect(flight(w, r, tee).longest, `speed ${speed} launch ${launch}`).toBeLessThanOrEqual(0.3);
      // And the hold after it, from the bearing the game picks, sees the disc too.
      const { d, cam } = director(w);
      const camH = Math.atan2(rest.x - lens.x, -(rest.z - lens.z));
      const heading = outcomeHoldHeading(w, rest, w.basket, camH, 5, 1.7);
      d.set({ kind: 'hold', target: rest, distance: 5, heading, height: 1.7 });
      d.cut();
      d.update(0);
      let run = 0, longest = 0;
      for (let i = 0; i < 90; i++) {
        d.update(1 / 60);
        if (hiddenBy(w, cam.position, rest)) longest = Math.max(longest, (run += 1 / 60));
        else run = 0;
      }
      expect(longest).toBeLessThanOrEqual(0.3);
    }
    expect(tried).toBeGreaterThan(0);
  });
});

describe('the hand-over from one shot to the next', () => {
  it('cuts rather than blend round behind a wall that would hide the resting disc', () => {
    // A 2.2 m stone wall; the disc lies just past it, and the camera comes from the near side.
    const walls: WallDef[] = [{ kind: 'stone', path: [{ x: -12, z: -30 }, { x: 12, z: -30 }], height: 2.2 }];
    const w = makeTestWorld({ walls, size: SIZE, basket: { x: 0, z: -150 } });
    const rest = { x: 0.5, y: 0.02, z: -32 };
    let tried = 0;
    for (const heading of [Math.PI / 2, -Math.PI / 2, Math.PI / 2 + 0.6, -Math.PI / 2 - 0.6]) {
      const { d, cam } = director(w);
      // An aim from the near side, its camera well back from the wall.
      d.set({ kind: 'aim', lie: { x: 0, y: 0, z: -24 }, heading: Math.PI, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
      d.cut();
      d.update(0);
      for (let i = 0; i < 60; i++) d.update(1 / 60);
      if (!hiddenBy(w, cam.position, rest)) continue;
      tried++;
      // The hold, turned well under the app's 100° cut, so the director decides.
      d.set({ kind: 'hold', target: rest, distance: 5, heading, height: 1.7 });
      let run = 0, longest = 0;
      for (let i = 0; i < 90; i++) {
        d.update(1 / 60);
        if (hiddenBy(w, cam.position, rest)) longest = Math.max(longest, (run += 1 / 60));
        else run = 0;
      }
      expect(longest, `heading ${heading.toFixed(2)}`).toBeLessThanOrEqual(0.2);
    }
    expect(tried).toBeGreaterThan(0);
  });
});

describe('the search near walls', () => {
  it('scores no more than its budget of moves in a frame while the aim sweeps, and hides the golfer only for a moment', () => {
    // A yard of high walls with a window and a gateway close behind and beside the lie.
    const walls: WallDef[] = [
      { kind: 'brick', path: [{ x: -12, z: -37 }, { x: 6, z: -37 }, { x: 6, z: -55 }], height: 4.5, openings: [{ from: 8, to: 10, sill: 1, head: 2.4 }, { from: 22, to: 24.5 }] },
    ];
    const w = makeTestWorld({ walls, size: SIZE, basket: { x: 0, z: -150 } });
    const proto = ClutterDodge.prototype as unknown as { costOf: (...a: unknown[]) => number };
    const costOf = proto.costOf;
    let scored = 0;
    proto.costOf = function (this: unknown, ...a: unknown[]) {
      scored++;
      return costOf.apply(this, a);
    };
    try {
      for (const lie of [{ x: 0, y: 0, z: -38.5 }, { x: 4.5, y: 0, z: -42 }, { x: -3, y: 0, z: -39 }]) {
        for (const putt of [false, true]) {
          const { d, cam } = director(w);
          const shot = { kind: 'aim' as const, lie, heading: Math.PI, putt, look: { yaw: 0, pitch: 0 }, landing: null };
          d.set(shot);
          d.cut();
          d.update(0);
          for (let i = 0; i < 60; i++) d.update(1 / 60);
          let worst = 0, run = 0, longest = 0;
          for (let i = 0; i < 240; i++) {
            shot.heading = Math.PI + Math.sin((i / 120) * Math.PI) * 1.1;
            d.set(shot);
            scored = 0;
            d.update(1 / 60);
            worst = Math.max(worst, scored);
            const dd = headingToDir(shot.heading);
            const q = { x: lie.x + dd.z * 0.3, y: lie.y + 1.2, z: lie.z - dd.x * 0.3 };
            if (hiddenBy(w, cam.position, q)) longest = Math.max(longest, (run += 1 / 60));
            else run = 0;
          }
          const tag = `lie ${lie.x},${lie.z} putt ${putt}`;
          // The move under way may be scored once more as the search ends.
          expect(worst, tag).toBeLessThanOrEqual(CAM.walls.budget + 1);
          expect(longest, tag).toBeLessThanOrEqual(0.3);
        }
      }
    } finally {
      proto.costOf = costOf;
    }
  });

  it('does not cut back and forth while the aim sweeps', () => {
    const walls: WallDef[] = [
      { kind: 'brick', path: [{ x: -12, z: -37 }, { x: 6, z: -37 }, { x: 6, z: -55 }], height: 4.5, openings: [{ from: 8, to: 10, sill: 1, head: 2.4 }, { from: 22, to: 24.5 }] },
    ];
    const yard = makeTestWorld({ walls, size: SIZE, basket: { x: 0, z: -150 } });
    const window = walled({ sill: 1, head: 2.4 });
    const cases: [HoleWorld, Vec3, number][] = [];
    for (const lie of [{ x: 0, y: 0, z: -38.5 }, { x: 4.5, y: 0, z: -42 }, { x: -3, y: 0, z: -39 }, { x: 4, y: 0, z: -38.6 }]) {
      for (const h of [Math.PI, Math.PI / 2, -Math.PI / 2, 0.4]) cases.push([yard, lie, h]);
    }
    // Just off a window, facing away from it and along the wall.
    for (const off of [0.8, 1.5, -1.2]) for (const h of [off > 0 ? Math.PI : 0, Math.PI / 2]) cases.push([window, { x: 1, y: 0, z: WALL_Z + Math.sign(off) * (0.175 + Math.abs(off)) }, h]);
    let sweeps = 0, cuts = 0;
    for (const [w, lie, h0] of cases) {
      for (const putt of [false, true]) {
        for (const side of [1, -1] as const) {
          for (const secs of [1.5, 4]) {
            const { d, cam } = director(w, side);
            const shot = { kind: 'aim' as const, lie, heading: h0, putt, look: { yaw: 0, pitch: 0 }, landing: null };
            d.set(shot);
            d.cut();
            d.update(0);
            for (let i = 0; i < 60; i++) d.update(1 / 60);
            const prev = cam.position.clone();
            const n = Math.round(secs * 60);
            let last = -Infinity, mine = 0;
            for (let i = 0; i < n; i++) {
              shot.heading = h0 + Math.sin((i / n) * Math.PI) * 1.05;
              d.set(shot);
              d.update(1 / 60);
              if (cam.position.distanceTo(prev) > 5) {
                const tag = `lie ${lie.x},${lie.z} h ${h0.toFixed(2)} putt ${putt} side ${side} ${secs}s frame ${i}`;
                // Within half a second only once the view has been cut off a moment since.
                expect(i - last, `${tag}: cut again too soon`).toBeGreaterThanOrEqual(10);
                last = i;
                mine++;
              }
              prev.copy(cam.position);
            }
            // Out and back past a wall end may take one cut each way, no more.
            expect(mine, `lie ${lie.x},${lie.z} h ${h0.toFixed(2)} putt ${putt} side ${side} ${secs}s`).toBeLessThanOrEqual(2);
            sweeps++;
            cuts += mine;
          }
        }
      }
    }
    // Most sweeps never cut at all.
    expect(cuts, `${cuts} cuts in ${sweeps} sweeps`).toBeLessThan(sweeps / 4);
  }, 60_000);

  it('settles on the view a search from still would choose', () => {
    const w = walled({ sill: 1, head: 2.4 });
    for (const lie of [{ x: 0, y: 0, z: WALL_Z + 1.2 }, { x: 3, y: 0, z: WALL_Z - 1.5 }]) {
      for (const end of [Math.PI + 0.5, 0.4]) {
        const swept = director(w);
        const shot = { kind: 'aim' as const, lie, heading: end - 1, putt: false, look: { yaw: 0, pitch: 0 }, landing: null };
        swept.d.set(shot);
        swept.d.cut();
        swept.d.update(0);
        for (let i = 0; i <= 60; i++) {
          shot.heading = end - 1 + i / 60;
          swept.d.set(shot);
          swept.d.update(1 / 60);
        }
        // Easing back out of a move is slow (outTau): five seconds settles it to a millimetre or so.
        for (let i = 0; i < 300; i++) swept.d.update(1 / 60);
        const still = settledAim(w, lie, end, false, 1);
        expect(swept.cam.position.distanceTo(still.position), `lie ${lie.x},${lie.z} heading ${end}`).toBeLessThan(0.05);
      }
    }
  });
});
