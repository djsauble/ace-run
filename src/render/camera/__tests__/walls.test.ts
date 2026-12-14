import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { headingToDir } from '../../../core/math';
import { defaultSettings } from '../../../core/storage';
import type { CameraShot, GameRenderer, HoleWorld, ThrowResult, Vec3, WallDef, WindField } from '../../../core/types';
import { discById } from '../../../data/discs';
import { releaseFromAngles, simulateThrow } from '../../../physics/sim';
import { makeTestWorld } from '../../../testing/worlds';
import { CAM } from '../config';
import { createAceCameraDirector, type AceCameraDirector } from '../director';
import { reactionHold } from '../../../app/round/reactionShot';
import { outcomeHoldHeading } from '../../../app/round/holdView';
import { predictionFrom } from '../debugSet';
import { flightPlan } from '../flightPlan';
import { pushOutOfWalls, segmentBox, wallGap } from '../walls';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

function director(world: HoleWorld, side: 1 | -1 = 1): { d: AceCameraDirector; cam: PerspectiveCamera } {
  const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 4000);
  const d = createAceCameraDirector({ camera } as unknown as GameRenderer, { ...defaultSettings(), cameraShake: false }, { reducedMotion: () => true });
  d.setHole(world);
  d.setAimSide(side);
  return { d, cam: camera };
}

const SIZE = { minX: -80, maxX: 80, minZ: -200, maxZ: 60 };

function world(walls: WallDef[], basket = { x: 0, z: -150 }): HoleWorld {
  return makeTestWorld({ walls, size: SIZE, basket });
}

/** Nearest any box comes to the point. */
function lensGap(w: HoleWorld, p: Vector3): number {
  let g = Infinity;
  for (const b of w.walls) g = Math.min(g, wallGap(b, p.x, p.y, p.z));
  return g;
}

/**
 * True when a wall hides q from p, found by walking the segment in 2 cm steps (independent of the
 * slab test the camera uses). A railing hides only within 1.5 m of the lens.
 */
function hidden(w: HoleWorld, p: Vector3, q: Vec3): boolean {
  const len = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
  const n = Math.ceil(len / 0.02);
  for (let i = 1; i < n; i++) {
    const f = i / n;
    const x = p.x + (q.x - p.x) * f, y = p.y + (q.y - p.y) * f, z = p.z + (q.z - p.z) * f;
    for (const b of w.walls) {
      if (b.kind === 'railing' && f * len > CAM.walls.railReach) continue;
      if (wallGap(b, x, y, z) === 0) return true;
    }
  }
  return false;
}

/** Where the walk from a along d first meets a box (m), up to max. */
function firstWall(w: HoleWorld, a: Vec3, dx: number, dz: number, max: number, railings: boolean): number {
  for (let s = 0; s <= max; s += 0.02) {
    for (const b of w.walls) {
      if (!railings && b.kind === 'railing') continue;
      if (wallGap(b, a.x + dx * s, a.y, a.z + dz * s) === 0) return s;
    }
  }
  return Infinity;
}

/**
 * True when the ground track from p to q crosses, or p stands over, a wall the aim camera goes round
 * rather than over: the view is from over the top of it.
 */
function overHigh(w: HoleWorld, p: Vec3, q: Vec3): boolean {
  const len = Math.hypot(q.x - p.x, q.z - p.z);
  const n = Math.ceil(len / 0.02);
  for (let i = 0; i < n; i++) {
    const x = p.x + ((q.x - p.x) * i) / n, z = p.z + ((q.z - p.z) * i) / n;
    for (const b of w.walls) if (b.top > CAM.walls.lookOver && wallGap(b, x, b.y + b.top / 2, z) === 0) return true;
  }
  return false;
}

/** The golfer at the lie and along the run-up the wall leaves, and the aim line's first 6 m up to the first wall. */
function mustSee(w: HoleWorld, lie: Vec3, heading: number, putt: boolean, side: 1 | -1 = 1): Vec3[] {
  const d = headingToDir(heading);
  const bx = d.z * 0.3 * side, bz = -d.x * 0.3 * side;
  const stance = putt ? 0.5 : CAM.aim.stanceBack;
  const back = Math.min(stance, firstWall(w, { ...lie, y: lie.y + 0.3 }, -d.x, -d.z, stance + 0.35, true) - 0.35);
  const pts: Vec3[] = [];
  const add = (b: number, h: number) => {
    const p = { x: lie.x - d.x * b + bx, y: lie.y + h, z: lie.z - d.z * b + bz };
    if (lensGap(w, new Vector3(p.x, p.y, p.z)) > 0.05) pts.push(p);
  };
  for (const h of [0.7, 1.2, 1.8]) add(0, h);
  // The release itself.
  pts.push({ x: lie.x, y: lie.y + 1, z: lie.z });
  if (back > 0.05) for (const h of [1.2, 1.8]) add(back, h);
  const stop = firstWall(w, { ...lie, y: lie.y + 1 }, d.x, d.z, 6, false) - 0.3;
  for (const s of [1.5, 3, 4.5, 6]) if (s <= stop) pts.push({ x: lie.x + d.x * s, y: lie.y + 1, z: lie.z + d.z * s });
  return pts;
}

function aimShot(lie: Vec3, heading: number, putt = false): CameraShot {
  return { kind: 'aim', lie, heading, putt, look: { yaw: 0, pitch: 0 }, landing: null };
}

/** The settled aim camera for a lie. */
function aimAt(w: HoleWorld, lie: Vec3, heading: number, putt = false, side: 1 | -1 = 1): { cam: PerspectiveCamera; d: AceCameraDirector } {
  const { d, cam } = director(w, side);
  d.set(aimShot(lie, heading, putt));
  d.cut();
  d.update(0);
  for (let i = 0; i < 90; i++) d.update(1 / 60);
  cam.updateMatrixWorld();
  return { d, cam };
}

function inFrame(cam: PerspectiveCamera, p: Vec3): boolean {
  const s = new Vector3(p.x, p.y, p.z).project(cam);
  return s.z < 1 && Math.abs(s.x) <= 1 && Math.abs(s.y) <= 1;
}

/** A point on the aim line, s meters out, at the release's height. */
function linePoint(lie: Vec3, heading: number, s: number): Vec3 {
  const d = headingToDir(heading);
  return { x: lie.x + d.x * s, y: lie.y + 1, z: lie.z + d.z * s };
}

interface AimReport {
  gap: number;
  hidden: number;
  seen: number;
  offFrame: number;
  rise: number;
  turnDeg: number;
  moved: number;
  pos: Vector3;
}

const LIE = { x: 0, y: 0, z: -40 };
const OPEN = world([]);
const base = aimAt(OPEN, LIE, 0).cam.position.clone();

function report(w: HoleWorld, lie: Vec3 = LIE, heading = 0, putt = false, side: 1 | -1 = 1): AimReport {
  const { cam } = aimAt(w, lie, heading, putt, side);
  const p = cam.position.clone();
  const pts = mustSee(w, lie, heading, putt, side);
  let hid = 0;
  let off = 0;
  for (const q of pts) {
    if (hidden(w, p, q)) hid++;
    if (!inFrame(cam, q)) off++;
  }
  const b = lie === LIE && heading === 0 && !putt && side === 1 ? base : aimAt(world([], w.basket), lie, heading, putt, side).cam.position;
  const a0 = Math.atan2(b.x - lie.x, b.z - lie.z);
  const a1 = Math.atan2(p.x - lie.x, p.z - lie.z);
  let turn = ((a1 - a0) * 180) / Math.PI;
  turn = ((turn + 540) % 360) - 180;
  return { gap: lensGap(w, p), hidden: hid, seen: pts.length, offFrame: off, rise: p.y - b.y, turnDeg: turn, moved: p.distanceTo(b), pos: p };
}

/** A straight wall across the line at z, from x0 to x1. */
const across = (kind: WallDef['kind'], z: number, height: number, x0 = -20, x1 = 20): WallDef => ({ kind, path: [{ x: x0, z }, { x: x1, z }], height });
/** A straight wall along the line at x, from z0 to z1. */
const along = (kind: WallDef['kind'], x: number, height: number, z0 = -60, z1 = -20): WallDef => ({ kind, path: [{ x, z: z0 }, { x, z: z1 }], height });

const LOW: [WallDef['kind'], number] = ['stone', 1.3];
const HIGH: [WallDef['kind'], number] = ['brick', 4];

const CASES: { name: string; walls: WallDef[]; high: boolean }[] = [];
for (const [label, [kind, h], high] of [['low', LOW, false], ['high', HIGH, true]] as const) {
  CASES.push({ name: `${label} wall 1.5 m behind`, walls: [across(kind, LIE.z + 1.5, h)], high });
  CASES.push({ name: `${label} wall 0.6 m behind`, walls: [across(kind, LIE.z + 0.6, h)], high });
  CASES.push({ name: `${label} wall 1.5 m beside, camera side`, walls: [along(kind, 1.5, h)], high });
  CASES.push({ name: `${label} wall 1.5 m beside, far side`, walls: [along(kind, -1.5, h)], high });
  CASES.push({ name: `${label} wall 2 m in front`, walls: [across(kind, LIE.z - 2, h)], high });
  CASES.push({ name: `${label} corner behind and to the camera side`, walls: [{ kind, path: [{ x: -20, z: LIE.z + 1.5 }, { x: 1.5, z: LIE.z + 1.5 }, { x: 1.5, z: LIE.z - 20 }], height: h }], high });
  CASES.push({
    name: `${label} walled enclosure`,
    walls: [{ kind, path: [{ x: -5, z: LIE.z + 5 }, { x: 5, z: LIE.z + 5 }, { x: 5, z: LIE.z - 5 }, { x: -5, z: LIE.z - 5 }, { x: -5, z: LIE.z + 5 }], height: h }],
    high,
  });
}

/** The same walls turned by `a` round the lie, for a throw along heading `a`. */
function turned(walls: WallDef[], a: number): WallDef[] {
  const c = Math.cos(a), s = Math.sin(a);
  return walls.map((wd) => ({ ...wd, path: wd.path.map((p) => ({ x: LIE.x + (p.x - LIE.x) * c - (p.z - LIE.z) * s, z: LIE.z + (p.x - LIE.x) * s + (p.z - LIE.z) * c })) }));
}

describe('aim camera near walls', () => {
  for (const c of CASES) {
    for (const [side, a] of [[1, 0], [-1, 0], [1, 0.7]] as const) {
      it(`keeps the lens off the wall, the golfer and line in view, and the line in frame (${c.name}, aim side ${side}, turned ${a})`, () => {
        const w = world(turned(c.walls, a));
        const r = report(w, LIE, a, false, side);
        expect(r.gap).toBeGreaterThanOrEqual(0.3);
        expect(r.hidden).toBe(0);
        const { cam } = aimAt(w, LIE, a, false, side);
        // The golfer at the release stays in the frame, and the view looks down the line: its first 6 m show.
        for (const h of [0.7, 1.2, 1.8]) expect(inFrame(cam, { x: LIE.x, y: LIE.y + h, z: LIE.z })).toBe(true);
        expect(inFrame(cam, linePoint(LIE, a, 6))).toBe(true);
        if (c.high) {
          // Round or in front of a high wall, never up over it.
          expect(overHigh(w, r.pos, LIE)).toBe(false);
        } else if (!/0.6 m behind/.test(c.name)) {
          // Over a low wall, square to the line.
          expect(Math.abs(r.turnDeg)).toBeLessThan(10);
        }
      });
    }
  }

  it('moves only as far as the view needs', () => {
    // Beside the lie or in front of it, nothing stands between the lens and what it shows.
    for (const c of CASES.filter((k) => / beside| in front|low walled/.test(k.name))) expect(report(world(c.walls)).moved, c.name).toBeLessThan(0.01);
    // Behind it, a low wall is looked over, and a high one is gone round.
    const low = report(world([across(LOW[0], LIE.z + 1.5, LOW[1])]));
    expect(low.rise).toBeGreaterThan(0.5);
    expect(low.rise).toBeLessThan(3);
    const high = report(world([across(HIGH[0], LIE.z + 1.5, HIGH[1])]));
    expect(Math.abs(high.turnDeg)).toBeGreaterThan(30);
    // Inside a small walled yard with high walls, the camera comes in front of them, into the yard.
    const yard = report(world(CASES.find((k) => k.name === 'high walled enclosure')!.walls));
    expect(Math.abs(yard.pos.x - LIE.x)).toBeLessThan(5);
    expect(Math.abs(yard.pos.z - LIE.z)).toBeLessThan(5);
  });

  it('looks over a low wall behind a putt, square to the line, with the basket in frame', () => {
    for (const back of [1, 1.5]) {
      const w = world([across(LOW[0], LIE.z + back, LOW[1])], { x: LIE.x, z: LIE.z - 8 });
      const r = report(w, LIE, 0, true);
      expect(r.gap).toBeGreaterThanOrEqual(0.3);
      expect(r.hidden).toBe(0);
      expect(r.rise, `${back} m`).toBeGreaterThan(0.5);
      expect(Math.abs(r.turnDeg), `${back} m`).toBeLessThan(10);
      expect(inFrame(aimAt(w, LIE, 0, true).cam, { x: w.basket.x, y: w.basket.y + CAM.putt.chainsY, z: w.basket.z })).toBe(true);
    }
  });

  it('comes round a high wall behind a putt with the basket still in frame', () => {
    for (const [back, dist] of [[1, 6], [1.5, 6], [1.5, 12], [3, 12]] as const) {
      for (const side of [1, -1] as const) {
        const w = world([across(HIGH[0], LIE.z + back, HIGH[1])], { x: LIE.x, z: LIE.z - dist });
        const r = report(w, LIE, 0, true, side);
        const { cam } = aimAt(w, LIE, 0, true, side);
        const tag = `${back} m behind, basket ${dist} m, side ${side}`;
        expect(r.gap, tag).toBeGreaterThanOrEqual(0.3);
        expect(r.hidden, tag).toBe(0);
        expect(overHigh(w, r.pos, LIE), tag).toBe(false);
        for (const h of [0.7, 1.2, 1.8]) expect(inFrame(cam, { x: LIE.x, y: LIE.y + h, z: LIE.z }), tag).toBe(true);
        expect(inFrame(cam, { x: w.basket.x, y: w.basket.y + CAM.putt.chainsY, z: w.basket.z }), tag).toBe(true);
      }
    }
  });

  it('keeps the lens out of the golfer in a small high-walled yard', () => {
    for (const h of [2.2, 4]) {
      const w = world([{ kind: 'brick', path: [{ x: -2, z: LIE.z + 2 }, { x: 2, z: LIE.z + 2 }, { x: 2, z: LIE.z - 2 }, { x: -2, z: LIE.z - 2 }, { x: -2, z: LIE.z + 2 }], height: h }]);
      const r = report(w);
      const { cam } = aimAt(w, LIE, 0);
      expect(r.gap).toBeGreaterThanOrEqual(0.3);
      expect(r.hidden).toBe(0);
      // Clear of the run-up (the lie and up to 1.8 m behind it), or high over it.
      const runUp = Math.abs(r.pos.x - LIE.x) < 1.2 && r.pos.z > LIE.z - 1.2 && r.pos.z < LIE.z + 3;
      expect(runUp && r.pos.y < LIE.y + 2.4, `${h} m`).toBe(false);
      for (const y of [0.7, 1.2, 1.8]) expect(inFrame(cam, { x: LIE.x, y: LIE.y + y, z: LIE.z }), `${h} m`).toBe(true);
    }
  });

  it('is not parked right behind a railing', () => {
    // A tall railing just in front of where the aim camera would stand: see-through further off,
    // but not at point-blank range.
    const w = world([across('railing', LIE.z + 6.5, 2.4)]);
    const { cam } = aimAt(w, LIE, 0);
    const p = cam.position;
    for (const q of mustSee(w, LIE, 0, false)) expect(hidden(w, p, q)).toBe(false);
    expect(lensGap(w, p)).toBeGreaterThanOrEqual(0.3);
  });

  it('keeps clear while the line swings round in a corner', () => {
    const w = world(CASES.find((k) => k.name === 'high corner behind and to the camera side')!.walls);
    const { d, cam } = director(w);
    d.set(aimShot(LIE, -0.6));
    d.cut();
    d.update(0);
    let worst = Infinity;
    for (let i = 0; i <= 120; i++) {
      d.set(aimShot(LIE, -0.6 + (1.2 * i) / 120));
      d.update(1 / 60);
      worst = Math.min(worst, lensGap(w, cam.position));
    }
    expect(worst).toBeGreaterThanOrEqual(0.3);
  });
});

function throwFrom(w: HoleWorld, from: Vec3, o: { heading?: number; hyzer?: number; speed?: number; launch?: number; disc?: string }): ThrowResult {
  const disc = discById(o.disc ?? 'tempest');
  return simulateThrow(w, CALM, disc, releaseFromAngles(disc, {
    position: { x: from.x, y: from.y + 1, z: from.z },
    speed: o.speed ?? 26,
    heading: o.heading ?? 0,
    hyzerDeg: o.hyzer ?? 0,
    launchDeg: o.launch ?? 9,
    noseDeg: -1,
    spinRatio: 0.5,
    spinSign: -1,
  }), { seed: 5 });
}

interface FlightReport { maxStep: number; minGap: number; longestHidden: number; hiddenFrames: number; frames: number; offFrames: number; maxTurn: number; wallEvents: number; rest: Vec3 }

/** Runs the flight camera through a throw and measures how long walls hide the disc. */
function flightReport(w: HoleWorld, result: ThrowResult, from: Vec3, heading: number, hz = 60): FlightReport {
  const { d, cam } = director(w);
  d.set(aimShot(from, heading));
  d.cut();
  d.update(0);
  let minGap = Infinity, run = 0, longest = 0, hid = 0, n = 0, off = 0, maxTurn = 0, maxStep = 0;
  let prev: Vector3 | null = null;
  const last = cam.position.clone();
  const s = result.samples;
  for (let t = 0; t <= result.stats.totalTime + 1; t += 1 / hz) {
    d.set({ kind: 'flight', result, t, putt: false });
    d.update(1 / hz);
    cam.updateMatrixWorld();
    const p = cam.position;
    minGap = Math.min(minGap, lensGap(w, p));
    maxStep = Math.max(maxStep, p.distanceTo(last) * hz);
    last.copy(p);
    const i = Math.min(result.count - 1, Math.floor(t * result.sampleHz));
    const q = { x: s[i * 7], y: s[i * 7 + 1], z: s[i * 7 + 2] };
    if (hidden(w, p, q)) {
      run += 1 / hz;
      hid++;
      longest = Math.max(longest, run);
    } else run = 0;
    if (!inFrame(cam, q)) off++;
    const dir = cam.getWorldDirection(new Vector3());
    if (prev) maxTurn = Math.max(maxTurn, (dir.angleTo(prev) * hz * 180) / Math.PI);
    prev = dir;
    n++;
  }
  return { maxStep, minGap, longestHidden: longest, hiddenFrames: hid, frames: n, offFrames: off, maxTurn, wallEvents: result.events.filter((e) => e.type === 'wall').length, rest: result.rest.position };
}

const TEE = { x: 0, y: 0, z: 0 };
const FLIGHTS: { name: string; walls: WallDef[]; throw: Parameters<typeof throwFrom>[2] }[] = [
  { name: 'over a low wall', walls: [across('stone', -45, 1.3, -40, 40)], throw: { launch: 9 } },
  { name: 'over a low wall, landing behind it', walls: [across('stone', -60, 1.3, -40, 40)], throw: { launch: 7, speed: 21, disc: 'compass' } },
  { name: 'through a gateway', walls: [{ kind: 'brick', path: [{ x: -30, z: -18 }, { x: 30, z: -18 }], height: 5, openings: [{ from: 27, to: 33 }] }], throw: { launch: 4, speed: 24 } },
  { name: 'through a doorway', walls: [{ kind: 'brick', path: [{ x: -30, z: -14 }, { x: 30, z: -14 }], height: 5, openings: [{ from: 28, to: 32, head: 2.6 }] }], throw: { launch: 2, speed: 22 } },
  { name: 'over a high wall, landing behind it', walls: [across('brick', -55, 2.5, -40, 40)], throw: { launch: 12, speed: 20, disc: 'compass' } },
  { name: 'into a high wall', walls: [across('brick', -35, 5)], throw: { launch: 6 } },
  { name: 'into a railing', walls: [across('railing', -30, 1.1)], throw: { launch: 0, speed: 20, hyzer: 10 } },
  { name: 'past lamp posts', walls: [{ kind: 'post', path: [{ x: 1, z: -25 }], height: 4.5 }, { kind: 'post', path: [{ x: -1.5, z: -45 }], height: 4.5 }], throw: { launch: 5 } },
];

describe('flight camera near walls', () => {
  for (const f of FLIGHTS) {
    it(`keeps the disc in sight and the lens off the wall (${f.name})`, () => {
      const w = world(f.walls);
      const r = throwFrom(w, TEE, f.throw);
      const fr = flightReport(w, r, TEE, f.throw.heading ?? 0);
      expect(fr.minGap).toBeGreaterThanOrEqual(0.3);
      expect(fr.longestHidden).toBeLessThanOrEqual(0.3);
      expect(fr.maxTurn).toBeLessThan(120);
      expect(fr.offFrames / fr.frames).toBeLessThan(0.03);
      // No jolt beyond what the same throw makes on an open hole.
      const o = world([]);
      const open = flightReport(o, throwFrom(o, TEE, f.throw), TEE, f.throw.heading ?? 0);
      expect(fr.maxStep).toBeLessThan(open.maxStep * 1.15 + 3);
    });
  }

  it('stops the chase at a wall as at a trunk', () => {
    const w = world([across('brick', -35, 5)]);
    const r = throwFrom(w, TEE, { launch: 6 });
    const hit = r.events.find((e) => e.type === 'wall');
    expect(hit).toBeTruthy();
    const plan = flightPlan(r, w);
    expect(plan.tHit).toBe(hit!.t);
    expect(plan.tSwing).toBeLessThanOrEqual(Math.max(CAM.flight.hold + 0.2, hit!.t));
    // The preview built from it stops there too.
    expect(predictionFrom(w, r).blocked).not.toBeNull();
  });
});

describe('holds, orbits, the target view, and the flyover near walls', () => {
  it('holds a disc at rest behind a wall from a side that sees it', () => {
    for (const [kind, h] of [LOW, HIGH]) {
      const w = world([across(kind, -60, h)]);
      // The disc rests a meter past the wall on the tee side; the basket lies beyond the wall.
      const rest = { x: 0, y: 0, z: -58.6 };
      const heading = outcomeHoldHeading(w, rest, w.basket, 0, 5, 1.7);
      const { d, cam } = director(w);
      d.set({ kind: 'hold', target: rest, distance: 5, heading, height: 1.7 });
      d.cut();
      d.update(0);
      for (let i = 0; i < 60; i++) d.update(1 / 60);
      expect(lensGap(w, cam.position)).toBeGreaterThanOrEqual(0.3);
      expect(hidden(w, cam.position, rest)).toBe(false);
    }
  });

  it('frames a reaction at the lie clear of a high wall', () => {
    const w = world([across(HIGH[0], LIE.z - 1.5, HIGH[1])]);
    // The golfer faces the wall; the usual reaction camera would stand inside or behind it.
    const hold = reactionHold(w, LIE, 0, 1.8, 1, w.basket, { kind: 'hold', target: { x: 0, y: 0, z: 0 }, distance: 0, heading: 0, height: 0 });
    const { d, cam } = director(w);
    d.set(hold);
    d.cut();
    d.update(0);
    for (let i = 0; i < 60; i++) d.update(1 / 60);
    expect(lensGap(w, cam.position)).toBeGreaterThanOrEqual(0.3);
    for (const y of [0.7, 1.2, 1.8]) expect(hidden(w, cam.position, { x: LIE.x, y, z: LIE.z })).toBe(false);
  });

  it('orbits a basket with a wall close by without entering it or hiding the basket for long', () => {
    for (const [kind, h] of [LOW, HIGH]) {
      const w = makeTestWorld({ walls: [{ kind, path: [{ x: -10, z: -154.5 }, { x: 10, z: -154.5 }], height: h }], size: SIZE, basket: { x: 0, z: -150 } });
      const target = { x: w.basket.x, y: w.basket.y + 1, z: w.basket.z };
      const { d, cam } = director(w);
      d.orbitFrom(Math.PI);
      d.set({ kind: 'orbit', target, distance: 5, height: 1.2, speed: 0.5 });
      d.cut();
      d.update(0);
      let run = 0, longest = 0, worst = Infinity;
      for (let i = 0; i < 60 * 14; i++) {
        d.update(1 / 60);
        worst = Math.min(worst, lensGap(w, cam.position));
        if (hidden(w, cam.position, target)) longest = Math.max(longest, (run += 1 / 60));
        else run = 0;
      }
      expect(worst).toBeGreaterThanOrEqual(0.3);
      expect(longest).toBeLessThanOrEqual(0.3);
    }
  });

  it('keeps the target view of a landing behind a high wall clear', () => {
    const w = world([across('brick', -62, 5)]);
    const landing = { x: 0, y: 0, z: -66 };
    const { d, cam } = director(w);
    d.set({ kind: 'target', lie: { x: 0, y: 0, z: -15 }, heading: 0, landing });
    d.cut();
    d.update(0);
    for (let i = 0; i < 60; i++) d.update(1 / 60);
    expect(lensGap(w, cam.position)).toBeGreaterThanOrEqual(0.3);
    expect(hidden(w, cam.position, { ...landing, y: 0.5 })).toBe(false);
  });

  it('flies over a wall and a chimney stack across the fairway, not through them', () => {
    const w = world([
      across('brick', -50, 5, -30, 30),
      { kind: 'brick', path: [{ x: 0, z: -100 }], height: 22, thickness: 3 },
    ]);
    const { d, cam } = director(w);
    let worst = Infinity, maxStep = 0;
    const last = new Vector3();
    for (let i = 0; i <= 600; i++) {
      d.set({ kind: 'flyover', progress: i / 600 });
      if (i === 0) d.cut();
      d.update(i === 0 ? 0 : 6 / 600);
      worst = Math.min(worst, lensGap(w, cam.position));
      if (i > 0) maxStep = Math.max(maxStep, cam.position.distanceTo(last));
      last.copy(cam.position);
    }
    expect(worst).toBeGreaterThanOrEqual(0.3);
    // No jump: the flyover rides up over them.
    expect(maxStep).toBeLessThan(1);
  });
});

describe('wall geometry', () => {
  it('finds where a segment enters a box, as a walk along it does', () => {
    const w = world([{ kind: 'brick', path: [{ x: -3, z: -10 }, { x: 4, z: -13 }], height: 2.5, openings: [{ from: 3, to: 4.2, head: 1.9 }] }]);
    let checked = 0;
    for (let i = 0; i < 400; i++) {
      const a = new Vector3(Math.sin(i * 1.7) * 6, 0.2 + ((i * 0.37) % 3.5), -11.5 + Math.cos(i * 0.9) * 6);
      const b = new Vector3(Math.sin(i * 2.3 + 1) * 6, 0.2 + ((i * 0.61) % 3.5), -11.5 + Math.cos(i * 1.3 + 2) * 6);
      let first = Infinity;
      for (const box of w.walls) first = Math.min(first, segmentBox(box, a.x, a.y, a.z, b.x, b.y, b.z));
      const walked = hidden(w, a, b) || w.walls.some((box) => wallGap(box, a.x, a.y, a.z) === 0);
      // Grazing hits thinner than the walk's step may differ; skip those.
      if (Number.isFinite(first) !== walked) {
        const mid = a.clone().lerp(b, Math.min(1, first + 0.005));
        expect(w.walls.reduce((g, box) => Math.min(g, wallGap(box, mid.x, mid.y, mid.z)), Infinity)).toBeLessThan(0.03);
      } else checked++;
    }
    expect(checked).toBeGreaterThan(380);
  });

  it('pushes a point out of a wall the short way, clear of the boxes beside it', () => {
    const w = world([{ kind: 'stone', path: [{ x: -6, z: -10 }, { x: 6, z: -10 }, { x: 6, z: -20 }], height: 1.3 }]);
    for (const [x, y, z] of [[0, 0.5, -10.1], [5.9, 1.0, -10.2], [6.1, 0.4, -15], [-6.2, 1.2, -10], [3, 1.25, -9.9]]) {
      const p = new Vector3(x, y, z);
      pushOutOfWalls(w, p, CAM.walls.hardMargin);
      expect(lensGap(w, p)).toBeGreaterThanOrEqual(CAM.walls.hardMargin - 1e-6);
      expect(p.distanceTo(new Vector3(x, y, z))).toBeLessThan(1.2);
    }
  });
});

