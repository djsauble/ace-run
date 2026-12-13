import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { headingToDir } from '../../../core/math';
import { defaultSettings } from '../../../core/storage';
import type { CameraShot, GameRenderer, HoleWorld, ThrowResult, Vec3, WindField } from '../../../core/types';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { discById } from '../../../data/discs';
import { releaseFromAngles, simulateThrow } from '../../../physics/sim';
import { makeTestWorld } from '../../../testing/worlds';
import { CAM } from '../config';
import { createAceCameraDirector, type AceCameraDirector } from '../director';
import { makeHillyWorld } from '../testWorlds';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

function fakeRenderer(): GameRenderer {
  const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 4000);
  return { camera } as unknown as GameRenderer;
}

function director(world: HoleWorld, opts: { shake?: boolean; reduced?: boolean } = {}): { d: AceCameraDirector; cam: PerspectiveCamera } {
  const gr = fakeRenderer();
  const d = createAceCameraDirector(gr, { ...defaultSettings(), cameraShake: opts.shake ?? true }, { reducedMotion: () => opts.reduced ?? false });
  d.setHole(world);
  return { d, cam: gr.camera };
}

function aim(_world: HoleWorld, lie: Vec3, heading: number, putt = false): CameraShot {
  return { kind: 'aim', lie, heading, putt, look: { yaw: 0, pitch: 0 }, landing: null };
}

function throwOn(world: HoleWorld, o: { heading?: number; hyzer?: number; speed?: number; launch?: number; disc?: string; from?: Vec3 } = {}): ThrowResult {
  const disc = discById(o.disc ?? 'tempest');
  const from = o.from ?? world.tees.pro;
  return simulateThrow(world, CALM, disc, releaseFromAngles(disc, {
    position: { x: from.x, y: from.y + 1, z: from.z },
    speed: o.speed ?? 27,
    heading: o.heading ?? 0,
    hyzerDeg: o.hyzer ?? 0,
    launchDeg: o.launch ?? 9,
    noseDeg: -1,
    spinRatio: 0.5,
    spinSign: -1,
  }), { seed: 5 });
}

const HILLY = makeHillyWorld({ size: { minX: -150, maxX: 150, minZ: -260, maxZ: 60 }, basket: { x: 10, z: -180 }, amp: 7, cell: 2 });

describe('ground and trunk constraints', () => {
  it('keeps the camera above hilly ground whatever the shot asks for', () => {
    const { d, cam } = director(HILLY);
    for (let i = 0; i < 40; i++) {
      const x = -80 + i * 4;
      const z = -20 - i * 4;
      const g = HILLY.heightAt(x, z);
      // A hold that asks for a camera 3 m under the ground.
      d.set({ kind: 'hold', target: { x, y: g, z }, distance: 6, heading: i * 0.3, height: -3 });
      d.cut();
      d.update(1 / 60);
      const under = HILLY.heightAt(cam.position.x, cam.position.z);
      expect(cam.position.y).toBeGreaterThanOrEqual(under + CAM.limits.groundClearance - 1e-6);
    }
  });

  it('pushes the camera out of trunks', () => {
    const world = makeTestWorld({ trees: [{ x: 0, z: -30, trunkRadius: 0.5, height: 25, species: 'snag' }] });
    const tree = world.trees[0];
    const { d, cam } = director(world);
    // Ask for a camera dead inside the trunk, looking at a point beyond it.
    for (const h of [0, 0.7, 2, -1.5]) {
      const dir = headingToDir(h);
      d.set({ kind: 'hold', target: { x: tree.x + dir.x * 4, y: 1, z: tree.z + dir.z * 4 }, distance: 4, heading: h, height: 1 });
      d.cut();
      d.update(1 / 60);
      const r = Math.hypot(cam.position.x - tree.x, cam.position.z - tree.z);
      expect(r).toBeGreaterThanOrEqual(tree.trunkRadius + CAM.limits.trunkClearance - 1e-6);
    }
  });

  it('stays out of the trunk while blending past it', () => {
    const world = makeTestWorld({ trees: [{ x: 0, z: -50, trunkRadius: 0.6, height: 25, species: 'snag' }] });
    const tree = world.trees[0];
    const { d, cam } = director(world);
    d.set({ kind: 'hold', target: { x: 0, y: 1, z: -40 }, distance: 20, heading: 0, height: 1 });
    d.cut();
    d.update(1 / 60);
    d.set({ kind: 'hold', target: { x: 0, y: 1, z: -70 }, distance: 6, heading: 0, height: 1 });
    for (let i = 0; i < 120; i++) {
      d.update(1 / 60);
      const r = Math.hypot(cam.position.x - tree.x, cam.position.z - tree.z);
      expect(r).toBeGreaterThanOrEqual(tree.trunkRadius + CAM.limits.trunkClearance - 1e-6);
    }
  });
});

/** True when the disc at time t projects inside the frame. */
function inFrame(cam: PerspectiveCamera, result: ThrowResult, t: number): boolean {
  const i = Math.min(result.count - 1, Math.floor(t * result.sampleHz));
  const s = result.samples;
  cam.updateMatrixWorld();
  const p = new Vector3(s[i * 7], s[i * 7 + 1], s[i * 7 + 2]).project(cam);
  return p.z < 1 && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1;
}

/** Runs a scripted sequence of shots and records the camera at every 1/6 s. */
function record(world: HoleWorld, hz: number, result: ThrowResult): { pos: Vector3; dir: Vector3; fov: number }[] {
  const { d, cam } = director(world, { shake: false });
  const tee = world.tees.pro;
  const lie = { x: tee.x, y: tee.y, z: tee.z };
  const landing = { x: 8, y: world.heightAt(8, -90), z: -90 };
  const dt = 1 / hz;
  const out: { pos: Vector3; dir: Vector3; fov: number }[] = [];
  const steps = Math.round(9 * hz);
  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    let shot: CameraShot;
    if (t < 1) shot = aim(world, lie, 0.05);
    else if (t < 2.5) shot = { kind: 'target', lie, heading: 0.05, landing };
    else if (t < 3.5) shot = aim(world, lie, 0.3);
    else if (t < 7) shot = { kind: 'flight', result, t: t - 3.5, putt: false };
    else shot = { kind: 'orbit', target: result.rest.position, distance: 8, height: 3, speed: 0.4 };
    d.set(shot);
    if (i === 0) d.cut();
    d.update(i === 0 ? 0 : dt);
    // Record on the shared 1/6 s grid that 30, 60, and 144 Hz all land on.
    if (Math.abs(t * 6 - Math.round(t * 6)) < 1e-6) {
      out.push({ pos: cam.position.clone(), dir: cam.getWorldDirection(new Vector3()), fov: cam.fov });
    }
  }
  return out;
}

describe('frame-rate independence', () => {
  it('follows the same path at 30, 60, and 144 Hz', () => {
    const result = throwOn(HILLY, { heading: 0.05 });
    const a = record(HILLY, 30, result);
    const b = record(HILLY, 60, result);
    const c = record(HILLY, 144, result);
    expect(a.length).toBe(b.length);
    expect(a.length).toBe(c.length);
    let maxPos = 0;
    let maxDeg = 0;
    let maxFov = 0;
    for (let i = 0; i < a.length; i++) {
      for (const o of [b[i], c[i]]) {
        maxPos = Math.max(maxPos, a[i].pos.distanceTo(o.pos));
        maxDeg = Math.max(maxDeg, (a[i].dir.angleTo(o.dir) * 180) / Math.PI);
        maxFov = Math.max(maxFov, Math.abs(a[i].fov - o.fov));
      }
    }
    expect(maxPos).toBeLessThan(0.03);
    expect(maxDeg).toBeLessThan(0.25);
    expect(maxFov).toBeLessThan(0.2);
  });
});

describe('flight shots', () => {
  const throws: { name: string; heading: number; hyzer: number; speed: number; launch: number; disc: string }[] = [
    { name: 'straight drive', heading: 0.05, hyzer: 0, speed: 27, launch: 9, disc: 'tempest' },
    { name: 'hyzer left', heading: 0.3, hyzer: 25, speed: 26, launch: 8, disc: 'talon' },
    { name: 'anhyzer right', heading: -0.3, hyzer: -30, speed: 27, launch: 10, disc: 'mirage' },
    { name: 'roller', heading: 0.1, hyzer: -70, speed: 26, launch: 5, disc: 'switchback' },
    { name: 'low skip', heading: -0.1, hyzer: 20, speed: 25, launch: 2, disc: 'talon' },
    { name: 'approach', heading: 0.6, hyzer: 5, speed: 17, launch: 10, disc: 'compass' },
  ];

  for (const th of throws) {
    it(`never puts the camera in the ground on a hilly hole (${th.name})`, () => {
      const result = throwOn(HILLY, th);
      for (const hz of [30, 60]) {
        const { d, cam } = director(HILLY);
        const tee = HILLY.tees.pro;
        d.set(aim(HILLY, { x: tee.x, y: tee.y, z: tee.z }, th.heading));
        d.cut();
        d.update(0);
        const total = result.stats.totalTime + 1.5;
        let prevDir: Vector3 | null = null;
        let maxTurn = 0;
        let frames = 0;
        let offFrames = 0;
        for (let t = 0; t <= total; t += 1 / hz) {
          d.set({ kind: 'flight', result, t, putt: false });
          d.update(1 / hz);
          frames++;
          if (!inFrame(cam, result, t)) offFrames++;
          const p = cam.position;
          expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
          expect(p.y).toBeGreaterThan(HILLY.heightAt(p.x, p.z) + 0.5);
          const dir = cam.getWorldDirection(new Vector3());
          if (prevDir) maxTurn = Math.max(maxTurn, dir.angleTo(prevDir) * hz);
          prevDir = dir;
        }
        // No wild spins: the view never turns faster than 120°/s, bounces and stops included.
        expect((maxTurn * 180) / Math.PI).toBeLessThan(120);
        expect(offFrames / frames).toBeLessThan(0.03);
      }
    });
  }

  it('putt flights stay behind the golfer and keep the basket in view', () => {
    const world = makeTestWorld({ basket: { x: 0, z: -12 } });
    const from = { x: 0, y: 0, z: 0 };
    const result = throwOn(world, { heading: 0, speed: 9, launch: 4, disc: 'anchor', from });
    const { d, cam } = director(world);
    d.set(aim(world, from, 0, true));
    d.cut();
    d.update(0);
    for (let t = 0; t < result.stats.totalTime; t += 1 / 60) {
      d.set({ kind: 'flight', result, t, putt: true });
      d.update(1 / 60);
      expect(cam.position.z).toBeGreaterThan(0.5);
      cam.updateMatrixWorld();
      const b = new Vector3(world.basket.x, world.basket.y + 1, world.basket.z).project(cam);
      expect(Math.abs(b.x)).toBeLessThan(0.6);
      expect(Math.abs(b.y)).toBeLessThan(0.6);
    }
  });
});

describe('shots', () => {
  it('map looks straight down with the hole running up the screen', () => {
    const world = makeTestWorld({ basket: { x: 60, z: -120 } });
    const { d, cam } = director(world);
    d.set({ kind: 'map' });
    d.cut();
    d.update(1 / 60);
    const dir = cam.getWorldDirection(new Vector3());
    expect(dir.y).toBeLessThan(-0.999);
    cam.updateMatrixWorld();
    const tee = new Vector3(world.tees.pro.x, world.tees.pro.y, world.tees.pro.z).project(cam);
    const basket = new Vector3(world.basket.x, world.basket.y, world.basket.z).project(cam);
    expect(basket.y).toBeGreaterThan(tee.y + 0.8);
    expect(Math.abs(basket.x - tee.x)).toBeLessThan(0.05);
    for (const p of [tee, basket]) {
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
  });

  it('aim keeps the horizon level and the golfer low in frame', () => {
    const { d, cam } = director(HILLY);
    const tee = HILLY.tees.pro;
    d.set(aim(HILLY, { x: tee.x, y: tee.y, z: tee.z }, 0.4));
    d.cut();
    d.update(1 / 60);
    const right = new Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    expect(Math.abs(right.y)).toBeLessThan(1e-6);
    cam.updateMatrixWorld();
    const head = new Vector3(tee.x, tee.y + 1.8, tee.z).project(cam);
    expect(head.y).toBeLessThan(0);
    expect(head.y).toBeGreaterThan(-0.9);
  });

  it('flyover runs from the basket end to behind the tee', () => {
    const { d, cam } = director(HILLY);
    const ps: Vector3[] = [];
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      d.set({ kind: 'flyover', progress: p });
      d.cut();
      d.update(1 / 60);
      ps.push(cam.position.clone());
      expect(cam.position.y).toBeGreaterThan(HILLY.heightAt(cam.position.x, cam.position.z) + 1);
    }
    expect(ps[0].distanceTo(new Vector3(HILLY.basket.x, HILLY.basket.y, HILLY.basket.z))).toBeLessThan(25);
    expect(ps[4].z).toBeGreaterThan(HILLY.tees.pro.z);
    for (let i = 1; i < ps.length; i++) expect(ps[i].z).toBeGreaterThan(ps[i - 1].z);
  });

  it('shot changes blend; cut jumps', () => {
    const { d, cam } = director(HILLY);
    const tee = HILLY.tees.pro;
    const lie = { x: tee.x, y: tee.y, z: tee.z };
    d.set(aim(HILLY, lie, 0));
    d.cut();
    d.update(1 / 60);
    const start = cam.position.clone();
    d.set({ kind: 'map' });
    d.update(1 / 60);
    expect(cam.position.distanceTo(start)).toBeLessThan(2);
    d.cut();
    d.update(1 / 60);
    expect(cam.position.y - start.y).toBeGreaterThan(100);
  });
});

describe('shake', () => {
  function shaken(opts: { shake: boolean; reduced: boolean }): number {
    const { d, cam } = director(HILLY, opts);
    const tee = HILLY.tees.pro;
    d.set(aim(HILLY, { x: tee.x, y: tee.y, z: tee.z }, 0));
    d.cut();
    d.update(1 / 60);
    const calm = cam.quaternion.clone();
    d.shake(1);
    let maxAngle = 0;
    for (let i = 0; i < 6; i++) {
      d.update(1 / 60);
      maxAngle = Math.max(maxAngle, cam.quaternion.angleTo(calm));
    }
    return maxAngle;
  }

  it('shakes when allowed', () => {
    expect(shaken({ shake: true, reduced: false })).toBeGreaterThan(0.002);
  });
  it('honors the setting and reduced motion', () => {
    expect(shaken({ shake: false, reduced: false })).toBeLessThan(1e-6);
    expect(shaken({ shake: true, reduced: true })).toBeLessThan(1e-6);
  });
  it('dies out fast', () => {
    const { d } = director(HILLY);
    d.set({ kind: 'map' });
    d.shake(1);
    for (let i = 0; i < 60; i++) d.update(1 / 60);
    expect(d.shakeLevel()).toBe(0);
  });
});

describe('flight shots on a real forest hole', () => {
  const world = buildHoleWorld(courseById('cedar-hollow'), 1);
  const tee = world.tees.pro;
  const base = Math.atan2(world.path[20].x - tee.x, -(world.path[20].z - tee.z));
  const near: HoleWorld['trees'] = [];
  for (const [deg, hyzer, disc] of [[0, 0, 'ridgeline'], [-8, 15, 'tempest'], [9, -20, 'mirage'], [4, 30, 'talon'], [-14, 0, 'compass']] as const) {
    it(`keeps out of the ground and trunks (aim ${deg}°, hyzer ${hyzer}, ${disc})`, () => {
      const heading = base + (deg * Math.PI) / 180;
      const result = throwOn(world, { heading, hyzer, disc, speed: 25 });
      const { d, cam } = director(world);
      d.set(aim(world, { x: tee.x, y: tee.y, z: tee.z }, heading));
      d.cut();
      d.update(0);
      let prevDir: Vector3 | null = null;
      let maxTurn = 0;
      let frames = 0;
      let offFrames = 0;
      for (let t = 0; t <= result.stats.totalTime + 1; t += 1 / 60) {
        d.set({ kind: 'flight', result, t, putt: false });
        d.update(1 / 60);
        const p = cam.position;
        expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
        expect(p.y).toBeGreaterThan(world.heightAt(p.x, p.z) + 0.5);
        world.treesNear(p.x, p.z, 1, near);
        for (const tr of near) {
          if (p.y > tr.y + tr.height) continue;
          expect(Math.hypot(p.x - tr.x, p.z - tr.z)).toBeGreaterThan(tr.trunkRadius + 0.3);
        }
        const dir = cam.getWorldDirection(new Vector3());
        if (prevDir) maxTurn = Math.max(maxTurn, dir.angleTo(prevDir) * 60);
        prevDir = dir;
        frames++;
        if (!inFrame(cam, result, t)) offFrames++;
      }
      expect((maxTurn * 180) / Math.PI).toBeLessThan(150);
      // The disc stays in the picture.
      expect(offFrames / frames).toBeLessThan(0.03);
    });
  }
});
