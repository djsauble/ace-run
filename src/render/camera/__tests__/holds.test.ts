import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { headingToDir } from '../../../core/math';
import { defaultSettings } from '../../../core/storage';
import type { GameRenderer, HoleWorld, Vec3 } from '../../../core/types';
import { makeTestWorld } from '../../../testing/worlds';
import { CAM } from '../config';
import { leafSightClear } from '../constrain';
import { createAceCameraDirector, type AceCameraDirector } from '../director';

function director(world: HoleWorld): { d: AceCameraDirector; cam: PerspectiveCamera } {
  const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 4000);
  const d = createAceCameraDirector({ camera } as unknown as GameRenderer, { ...defaultSettings(), cameraShake: false }, { reducedMotion: () => true });
  d.setHole(world);
  return { d, cam: camera };
}

/** Degrees the camera looks below the horizon. */
function downDeg(cam: PerspectiveCamera): number {
  const dir = cam.getWorldDirection(new Vector3());
  return (Math.asin(-dir.y) * 180) / Math.PI;
}

const OPEN = makeTestWorld({ basket: { x: 0, z: -150 }, size: { minX: -100, maxX: 100, minZ: -220, maxZ: 60 } });

describe('outcome holds', () => {
  it('swing round the disc from the far side instead of over it', () => {
    const rest = { x: 0, y: 0, z: -80 };
    const toBasket = Math.PI; // The basket lies down -Z; heading 0 faces -Z, so the hold sits on +Z.
    for (const fromDeg of [60, 100, 140, 175]) {
      const { d, cam } = director(OPEN);
      // A landing view on the far side of the disc, as the flight camera leaves it.
      const h0 = toBasket + (fromDeg * Math.PI) / 180;
      d.set({ kind: 'hold', target: rest, distance: 9, heading: h0, height: 1.5 });
      d.cut();
      d.update(1 / 60);
      d.set({ kind: 'hold', target: { ...rest, x: rest.x + 3 }, distance: 5, heading: 0, height: 1.7 });
      let minDist = Infinity;
      let maxDown = 0;
      for (let i = 0; i < 90; i++) {
        d.update(1 / 60);
        minDist = Math.min(minDist, Math.hypot(cam.position.x - rest.x - 3, cam.position.z - rest.z));
        maxDown = Math.max(maxDown, downDeg(cam));
      }
      // Never nearer than the nearer end of the move, never looking steeply down.
      expect(minDist).toBeGreaterThan(5 * 0.95);
      expect(maxDown).toBeLessThan(35);
    }
  });

  it('frame the disc low, with the way on to the basket above it', () => {
    const { d, cam } = director(OPEN);
    const rest = { x: 0, y: 0, z: -60 };
    d.set({ kind: 'hold', target: rest, distance: 5, heading: 0, height: 1.7 });
    d.cut();
    d.update(1 / 60);
    cam.updateMatrixWorld();
    const disc = new Vector3(rest.x, rest.y, rest.z).project(cam);
    const basket = new Vector3(OPEN.basket.x, OPEN.basket.y + 1, OPEN.basket.z).project(cam);
    // The disc in the lower part of the frame, the basket 90 m on inside it, above the disc.
    expect(disc.y).toBeLessThan(-0.25);
    expect(disc.y).toBeGreaterThan(-0.8);
    expect(Math.abs(basket.x)).toBeLessThan(0.2);
    expect(basket.y).toBeLessThan(0.9);
    expect(basket.y).toBeGreaterThan(disc.y + 0.3);
  });
});

describe('target view', () => {
  // A wood of tall firs with low crowns around a lie, and a clearing ahead.
  const trees: { x: number; z: number; species: 'fir'; height: number; canopyRadius: number; canopyBottom: number }[] = [];
  for (let x = -24; x <= 24; x += 4) {
    for (let z = -70; z <= 10; z += 4) {
      if (Math.abs(x) < 3 && z < -44) continue; // a lane out to the fairway
      trees.push({ x: x + (z % 8 === 0 ? 1.2 : -1.2), z, species: 'fir', height: 26, canopyRadius: 3.2, canopyBottom: 4 });
    }
  }
  const WOODS = makeTestWorld({ basket: { x: 0, z: -150 }, trees, surface: 'forestFloor', size: { minX: -80, maxX: 80, minZ: -220, maxZ: 60 } });

  it('shows the landing from a lie in the woods, not the canopy', () => {
    const { d, cam } = director(WOODS);
    const lie = { x: 0.8, y: 0, z: -30 };
    const landing = { x: 0.5, y: 0, z: -42 };
    d.set({ kind: 'target', lie, heading: 0, landing });
    d.cut();
    d.update(1 / 60);
    const subject = new Vector3(landing.x, landing.y + 0.5, landing.z);
    expect(leafSightClear(WOODS, cam.position, subject)).toBe(true);
    cam.updateMatrixWorld();
    const p = subject.clone().project(cam);
    expect(Math.abs(p.x)).toBeLessThan(1);
    expect(Math.abs(p.y)).toBeLessThan(1);
  });

  it('keeps the full high view for a long throw over open ground', () => {
    const { d, cam } = director(OPEN);
    const lie = { x: 0, y: 0, z: 0 };
    const landing = { x: 0, y: 0, z: -110 };
    d.set({ kind: 'target', lie, heading: 0, landing });
    d.cut();
    d.update(1 / 60);
    expect(cam.position.y).toBeCloseTo(CAM.target.up, 0);
    const back = headingToDir(0) as Vec3;
    expect(Math.hypot(cam.position.x - (landing.x - back.x * CAM.target.back), cam.position.z - (landing.z - back.z * CAM.target.back))).toBeLessThan(0.5);
  });

  it('comes lower and nearer for a short throw', () => {
    const { d, cam } = director(OPEN);
    d.set({ kind: 'target', lie: { x: 0, y: 0, z: 0 }, heading: 0, landing: { x: 0, y: 0, z: -12 } });
    d.cut();
    d.update(1 / 60);
    expect(cam.position.y).toBeLessThan(CAM.target.up * 0.5);
    expect(cam.position.y).toBeGreaterThan(2);
  });
});
