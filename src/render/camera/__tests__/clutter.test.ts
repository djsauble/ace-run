import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { headingToDir } from '../../../core/math';
import { defaultSettings } from '../../../core/storage';
import type { GameRenderer, HoleWorld, Vec3, WindField } from '../../../core/types';
import { discById } from '../../../data/discs';
import { releaseFromAngles, simulateThrow } from '../../../physics/sim';
import { makeTestWorld, type TestRock, type TestTree } from '../../../testing/worlds';
import { crownCover } from '../canopy';
import { clutterGap, framedOut, gatherClutter, segmentBlocked, type Blob } from '../clutter';
import { CAM } from '../config';
import { createAceCameraDirector, type AceCameraDirector } from '../director';
import { flightPlan } from '../flightPlan';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x, _y, _z, _t, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

function director(world: HoleWorld, aspect = 16 / 9): { d: AceCameraDirector; cam: PerspectiveCamera } {
  const camera = new PerspectiveCamera(50, aspect, 0.1, 4000);
  const d = createAceCameraDirector({ camera } as unknown as GameRenderer, { ...defaultSettings(), cameraShake: false }, { reducedMotion: () => true });
  d.setHole(world);
  return { d, cam: camera };
}

function world(trees: TestTree[] = [], rocks: TestRock[] = []): HoleWorld {
  return makeTestWorld({ basket: { x: 0, z: -150 }, size: { minX: -80, maxX: 80, minZ: -200, maxZ: 60 }, surface: 'rough', trees, rocks });
}

const shrub = (x: number, z: number, height = 2.1, canopyRadius = 1.4): TestTree => ({ x, z, species: 'shrub', height, canopyRadius, canopyBottom: 0.1 });

const blobs: Blob[] = [];
function gap(w: HoleWorld, p: Vector3): number {
  gatherClutter(w, p.x, p.z, 3, blobs);
  return clutterGap(blobs, p.x, p.y, p.z);
}

/** The golfer from the start of the run-up to the release, feet to raised hand, left of the line. */
function golferPoints(lie: Vec3, heading: number): Vector3[] {
  const d = headingToDir(heading);
  const pts: Vector3[] = [];
  for (const back of [CAM.aim.stanceBack, 0.9, 0]) {
    for (const h of [0, 1, 2.1]) {
      for (const lat of [-0.9, -0.3, 0.3]) pts.push(new Vector3(lie.x - d.x * back - d.z * lat, lie.y + h, lie.z - d.z * back + d.x * lat));
    }
  }
  return pts;
}

function hiddenFraction(w: HoleWorld, cam: Vector3, pts: Vector3[]): number {
  gatherClutter(w, cam.x, cam.z, 12, blobs);
  return pts.filter((p) => segmentBlocked(blobs, cam, p.x, p.y, p.z)).length / pts.length;
}

function lookOf(cam: PerspectiveCamera): Vector3 {
  return cam.getWorldDirection(new Vector3()).multiplyScalar(30).add(cam.position);
}

describe('aim camera and shrubs', () => {
  const lie = { x: 0, y: 0, z: -40 };
  // A shrub where the aim camera would stand, 7.6 m back and a little right of the line.
  const SHRUB_BEHIND = world([shrub(0.6, -40 + 6.4)]);

  it('gets out of a shrub behind the golfer and keeps the golfer framed', () => {
    for (const aspect of [16 / 9, 16 / 10]) {
      const { d, cam } = director(SHRUB_BEHIND, aspect);
      d.set({ kind: 'aim', lie, heading: 0, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
      d.cut();
      for (let i = 0; i < 60; i++) d.update(1 / 60);
      cam.updateMatrixWorld();
      expect(gap(SHRUB_BEHIND, cam.position)).toBeGreaterThan(0.3);
      const pts = golferPoints(lie, 0);
      expect(hiddenFraction(SHRUB_BEHIND, cam.position, pts)).toBe(0);
      expect(framedOut(pts, cam.position, lookOf(cam), cam.fov, aspect, 1)).toBe(0);
    }
  });

  it('leaves the aim view alone with no shrub near', () => {
    const open = world([shrub(30, -40)]);
    const a = director(open);
    const b = director(world());
    for (const { d } of [a, b]) {
      d.set({ kind: 'aim', lie, heading: 0, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
      d.cut();
      d.update(1 / 60);
    }
    expect(a.cam.position.distanceTo(b.cam.position)).toBeLessThan(1e-9);
    expect(a.d.pose().clutter.elev).toBe(0);
  });

  it('slides rather than pops as turning the aim brings a shrub behind', () => {
    const { d, cam } = director(SHRUB_BEHIND);
    let h = -0.6;
    d.set({ kind: 'aim', lie, heading: h, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
    d.cut();
    d.update(1 / 60);
    let prev = cam.position.clone();
    let maxStep = 0;
    let minGap = Infinity;
    // A player turning with the keys, about 34°/s, through the shrub and out the other side.
    for (let i = 0; i < 70; i++) {
      h += 0.01;
      d.set({ kind: 'aim', lie, heading: h, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
      d.update(1 / 60);
      maxStep = Math.max(maxStep, cam.position.distanceTo(prev));
      minGap = Math.min(minGap, gap(SHRUB_BEHIND, cam.position));
      prev = cam.position.clone();
    }
    // The aim's own swing at this turn rate moves the lens about 0.08 m a frame; a pop would be a meter.
    expect(maxStep).toBeLessThan(0.2);
    expect(minGap).toBeGreaterThan(-0.05);
  });

  it('does not search again while the aim holds still', () => {
    const { d } = director(SHRUB_BEHIND);
    d.set({ kind: 'aim', lie, heading: 0, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
    d.cut();
    d.update(1 / 60);
    const before = d.pose().clutter;
    for (let i = 0; i < 120; i++) d.update(1 / 60);
    // Looking around turns the view, not the camera's spot.
    d.set({ kind: 'aim', lie, heading: 0, putt: false, look: { yaw: 0.6, pitch: 0.2 }, landing: null });
    for (let i = 0; i < 30; i++) d.update(1 / 60);
    expect(d.pose().clutter).toEqual(before);
  });

  it('stays out of a boulder behind the lie', () => {
    const W = world([], [{ x: 0.5, z: -40 + 7.2, radius: 1.6, squash: 0.8 }]);
    const { d, cam } = director(W);
    d.set({ kind: 'aim', lie, heading: 0, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
    d.cut();
    for (let i = 0; i < 60; i++) d.update(1 / 60);
    expect(gap(W, cam.position)).toBeGreaterThan(0.3);
    expect(hiddenFraction(W, cam.position, golferPoints(lie, 0))).toBe(0);
  });
});

describe('other shots and shrubs', () => {
  it('holds on a disc beside a shrub from clear air, with the disc in sight', () => {
    const rest = { x: 0, y: 0, z: -60 };
    // The hold wants the camera 5 m behind the disc on its line: right where this shrub stands.
    const W = world([shrub(0.2, -55, 2.2, 1.6)]);
    const { d, cam } = director(W);
    d.set({ kind: 'hold', target: rest, distance: 5, heading: 0, height: 1.7 });
    d.cut();
    for (let i = 0; i < 60; i++) d.update(1 / 60);
    expect(gap(W, cam.position)).toBeGreaterThan(0.3);
    expect(hiddenFraction(W, cam.position, [new Vector3(rest.x, 0.05, rest.z)])).toBe(0);
  });

  it('lifts an orbit over shrubs round the basket instead of passing through them', () => {
    const ring: TestTree[] = [];
    for (let a = 0; a < 6; a++) ring.push(shrub(Math.sin(a) * 9, -150 + Math.cos(a) * 9, 2.3, 1.7));
    const W = world(ring);
    const { d, cam } = director(W);
    d.set({ kind: 'orbit', target: { x: 0, y: 1, z: -150 }, distance: 9, height: 1.5, speed: 0.5 });
    d.cut();
    let minGap = Infinity;
    let prev: Vector3 | null = null;
    let maxStep = 0;
    for (let i = 0; i < 760; i++) {
      d.update(1 / 60);
      minGap = Math.min(minGap, gap(W, cam.position));
      if (prev) maxStep = Math.max(maxStep, cam.position.distanceTo(prev));
      prev = cam.position.clone();
    }
    expect(minGap).toBeGreaterThan(0);
    // The orbit itself moves 0.075 m a frame.
    expect(maxStep).toBeLessThan(0.2);
  });

  it('never blends through a shrub between two holds', () => {
    const W = world([shrub(0, -57, 2.2, 1.6)]);
    const { d, cam } = director(W);
    d.set({ kind: 'hold', target: { x: 0, y: 0, z: -50 }, distance: 6, heading: 0, height: 1.5 });
    d.cut();
    d.update(1 / 60);
    d.set({ kind: 'hold', target: { x: 0, y: 0, z: -66 }, distance: 6, heading: Math.PI, height: 1.5 });
    let minGap = Infinity;
    for (let i = 0; i < 90; i++) {
      d.update(1 / 60);
      minGap = Math.min(minGap, gap(W, cam.position));
    }
    expect(minGap).toBeGreaterThanOrEqual(CAM.clutter.hardMargin - 0.05);
  });

  it('moves the landing camera off a spot full of shrubs', () => {
    const disc = discById('tempest');
    const rel = releaseFromAngles(disc, { position: { x: 0, y: 1, z: 0 }, speed: 22, heading: 0, hyzerDeg: 0, launchDeg: 8, noseDeg: -1, spinRatio: 0.5, spinSign: -1 });
    const open = world();
    const r0 = simulateThrow(open, CALM, disc, rel, { seed: 3 });
    const p0 = flightPlan(r0, open);
    // A thicket over the spot it picks in the open, clear of the disc's path.
    const thicket: TestTree[] = [];
    for (let dx = -3; dx <= 3; dx += 3) for (let dz = -3; dz <= 3; dz += 3) thicket.push(shrub(p0.landCam.x + dx, p0.landCam.z + dz, 2.4, 1.6));
    const W = world(thicket);
    const r1 = simulateThrow(W, CALM, disc, rel, { seed: 3 });
    expect(r1.rest.position.x).toBeCloseTo(r0.rest.position.x, 2);
    expect(r1.rest.position.z).toBeCloseTo(r0.rest.position.z, 2);
    const p1 = flightPlan(r1, W);
    expect(p1.landCam.distanceTo(p0.landCam)).toBeGreaterThan(3);
    expect(gap(W, p1.landCam)).toBeGreaterThan(CAM.clutter.lensMargin);
    // Nor do shrubs stand between it and the landing.
    gatherClutter(W, p1.landCam.x, p1.landCam.z, 20, blobs);
    expect(segmentBlocked(blobs, p1.landCam, p1.landing.x, p1.landing.y + 0.3, p1.landing.z)).toBe(false);
  });
});

describe('target view in the woods', () => {
  // Tall firs with low crowns all round a lie, and a narrow lane out.
  const trees: TestTree[] = [];
  for (let x = -30; x <= 30; x += 4) {
    for (let z = -80; z <= 10; z += 4) {
      if (Math.abs(x) < 3 && z < -44) continue;
      trees.push({ x: x + (z % 8 === 0 ? 1.2 : -1.2), z, species: 'fir', height: 26, canopyRadius: 3.2, canopyBottom: 4 });
    }
  }
  const WOODS = makeTestWorld({ basket: { x: 0, z: -150 }, trees, surface: 'forestFloor', size: { minX: -80, maxX: 80, minZ: -220, maxZ: 60 } });

  it('keeps leaves to a small part of the frame for short and long throws', () => {
    for (const span of [5, 12, 30]) {
      const { d, cam } = director(WOODS);
      const lie = { x: 0.8, y: 0, z: -30 };
      const landing = { x: 0.6, y: 0, z: -30 - span };
      d.set({ kind: 'target', lie, heading: 0, landing });
      d.cut();
      d.update(1 / 60);
      const near = WOODS.treesNear(landing.x, landing.z, 60, []);
      const cover = crownCover(near, cam.position, lookOf(cam), cam.fov, 16 / 9, 0, 80, 16, 9);
      expect(cover).toBeLessThan(0.35);
    }
  });
});

describe('orbit from a bearing', () => {
  const W = world();
  const basket = { x: 0, y: 0.45, z: -150 };

  it('starts where it is told, and turns the view to put the basket off center', () => {
    const { d, cam } = director(W);
    d.set({ kind: 'hold', target: { x: 0, y: 0, z: -140 }, distance: 6, heading: Math.PI, height: 1.5 });
    d.cut();
    d.update(1 / 60);
    const want = 1.2;
    d.orbitFrom(want, 12);
    d.set({ kind: 'orbit', target: basket, distance: 3.2, height: 0.75, speed: 0.15 });
    d.cut();
    d.update(1 / 60);
    const bearing = Math.atan2(basket.x - cam.position.x, -(basket.z - cam.position.z));
    expect(Math.abs(bearing - want)).toBeLessThan(0.01);
    cam.updateMatrixWorld();
    const s = new Vector3(basket.x, basket.y, basket.z).project(cam);
    // 12° right of the basket puts it left of center by about tan(12°)/tan(half the width).
    expect(s.x).toBeLessThan(-0.15);
    expect(s.x).toBeGreaterThan(-0.4);
    // It then drifts at the asked speed.
    for (let i = 0; i < 60; i++) d.update(1 / 60);
    const b2 = Math.atan2(basket.x - cam.position.x, -(basket.z - cam.position.z));
    expect(b2 - want).toBeCloseTo(0.15, 1);
  });

  it('swings round to it over a set time with blendNext, never through the basket', () => {
    const { d, cam } = director(W);
    // The putt camera: 9 m behind the basket on the line.
    d.set({ kind: 'hold', target: basket, distance: 9, heading: 0, height: 1.5 });
    d.cut();
    d.update(1 / 60);
    d.orbitFrom(-Math.PI / 2 - 0.3);
    d.blendNext(0.6);
    d.set({ kind: 'orbit', target: basket, distance: 3.2, height: 0.75, speed: 0 });
    let minR = Infinity;
    let settledAt = -1;
    for (let i = 1; i <= 60; i++) {
      d.update(1 / 60);
      minR = Math.min(minR, Math.hypot(cam.position.x - basket.x, cam.position.z - basket.z));
      if (settledAt < 0 && !d.pose().blending) settledAt = i / 60;
    }
    expect(minR).toBeGreaterThan(3.2 * 0.95);
    expect(settledAt).toBeGreaterThan(0.5);
    expect(settledAt).toBeLessThan(0.7);
  });

  it('cuts with blendNext(0)', () => {
    const { d, cam } = director(W);
    d.set({ kind: 'hold', target: basket, distance: 9, heading: 0, height: 1.5 });
    d.cut();
    d.update(1 / 60);
    d.orbitFrom(Math.PI / 2);
    d.blendNext(0);
    d.set({ kind: 'orbit', target: basket, distance: 3.2, height: 0.75, speed: 0 });
    d.update(1 / 60);
    expect(d.pose().blending).toBe(false);
    expect(Math.hypot(cam.position.x - basket.x, cam.position.z - basket.z)).toBeCloseTo(3.2, 2);
  });
});
