import { Mesh, PerspectiveCamera, Scene, type BufferAttribute, type ShaderMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import type { FlightPrediction, GameRenderer, HoleWorld } from '../../../core/types';
import { makeTestWorld } from '../../../testing/worlds';
import { FAR_COVER_M, ghostStrength, NEAR_COVER_M } from '../cover';
import { createAceFlightFx } from '../index';
import { registerWorld } from '../registry';

const flat = () => 0;
/** A tee on a rim: level ground to z = -10, then a drop of 30 m over 4 m to the floor below. */
const rim = (_x: number, z: number) => (z > -10 ? 0 : z < -14 ? -30 : -30 * ((-10 - z) / 4));
/** Level ground with an 8 m knoll 90 m out. */
const knoll = (x: number, z: number) => 8 * Math.exp(-(x * x + (z + 85) * (z + 85)) / 200);
const CAM = { x: 0, y: 2, z: 5 };
const seen = (h: (x: number, z: number) => number, x: number, y: number, z: number) => ghostStrength(h, CAM.x, CAM.y, CAM.z, x, y, z);

describe('ghost cover', () => {
  it('keeps the full ghost on level ground, near and far', () => {
    for (const d of [3, 8, 20, 60, 200]) expect(seen(flat, 0, 0.04, CAM.z - d)).toBe(1);
    expect(seen(flat, 0, 15, -80)).toBe(1);
  });

  it('drops the ghost when the rim in front of a tee hides the landing spot below', () => {
    // The sight line to the floor goes under the rim's turf about 4 m out.
    expect(seen(rim, 0, -30, -60)).toBe(0);
    expect(seen(rim, 6, -30, -40)).toBe(0);
    // A point still on the rim's top, or high over the drop, is not hidden by it.
    expect(seen(rim, 0, 0.04, -6)).toBe(1);
    expect(seen(rim, 0, 20, -60)).toBe(1);
    // A raised lip 19 to 21 m out, as at the Copper Mesa rim tees, still hides it outright: the
    // sight line clears the level top and passes under the lip alone.
    const lip = (_x: number, z: number) => (z > -14 ? 0 : z > -16 ? 1 : z > -20 ? -30 * ((-16 - z) / 4) : -30);
    expect(seen(lip, 0, -30, -422)).toBe(0);
  });

  it('keeps the ghost behind a far hill', () => {
    expect(seen(knoll, 0, 0.04, -150)).toBe(1);
    expect(seen(knoll, 3, 1, -115)).toBe(1);
  });

  it('fades between the near and far distances, with no jump as the aim sweeps', () => {
    // A low ridge 37 m out: in the fade band.
    const ridge = (_x: number, z: number) => Math.max(0, 1.5 - Math.abs(z + 32) * 0.5);
    const mid = seen(ridge, 0, -2, -80);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    // Sweep the target in toward the rim, from seen over the edge to hidden behind it: the
    // strength runs from 1 to 0 in small steps.
    let last = seen(rim, 0, -30, -400);
    let maxStep = 0;
    const values: number[] = [];
    for (let z = -400; z <= -15; z += 0.1) {
      const v = seen(rim, 0, -30, z);
      values.push(v);
      maxStep = Math.max(maxStep, Math.abs(v - last));
      last = v;
    }
    expect(values[0]).toBe(1);
    expect(values[values.length - 1]).toBe(0);
    expect(maxStep).toBeLessThan(0.05);
    expect(NEAR_COVER_M).toBeLessThan(FAR_COVER_M);
  });

  it('fades the ribbon and icon ghosts only where the rim hides them', () => {
    const base = makeTestWorld({ basket: { x: 0, z: -80 } });
    const world = { ...base, heightAt: rim, waterLevelAt: () => -Infinity } as unknown as HoleWorld;
    const gr = { scene: new Scene(), camera: new PerspectiveCamera(50, 16 / 9, 0.1, 4000), exposure: () => 0.5 } as unknown as GameRenderer;
    registerWorld(gr, world);
    const fx = createAceFlightFx(gr);
    // An arc from the hand that climbs, then falls to the floor below the rim.
    const n = 80;
    const points = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1);
      points[i * 3 + 1] = 1.2 + 12 * Math.sin(f * Math.PI) - 31.2 * f * f;
      points[i * 3 + 2] = 4 - f * 64;
    }
    const L = { x: 0, y: -30, z: -60 };
    const p = {
      points, count: n, landing: L, rest: L, restSurface: 'fairway', restOb: false, restInBasket: false, blocked: null,
      apex: 12, carry: 64, total: 64, airTime: 3,
    } as unknown as FlightPrediction;
    fx.setPrediction(p, '#32CD32', 'full');
    gr.camera.position.set(CAM.x, CAM.y, CAM.z);
    fx.update(1 / 60, gr.camera);

    const icon = fx.object.getObjectByName('fx-landing-icon')!;
    const ghostIcon = icon.children[1] as Mesh;
    expect(ghostIcon.visible).toBe(false);
    expect((ghostIcon.material as ShaderMaterial).uniforms.uOpacity.value).toBe(0);

    const arc = fx.object.getObjectByName('fx-arc')!.children[0] as Mesh;
    const k = arc.geometry.getAttribute('aGhost') as BufferAttribute;
    // High in the air nothing hides the line; its end, on the floor below the rim, is hidden by the rim.
    expect(k.getX(2 * (n >> 1))).toBe(1);
    expect(k.getX(2 * (n - 1))).toBe(0);

    // From a camera high over the drop the rim no longer hides it, and the ghost comes back.
    gr.camera.position.set(CAM.x, 40, CAM.z);
    fx.update(1 / 60, gr.camera);
    expect(ghostIcon.visible).toBe(true);
    expect((ghostIcon.material as ShaderMaterial).uniforms.uOpacity.value).toBeCloseTo(0.55, 6);
    for (let i = 0; i < n; i++) expect(k.getX(2 * i)).toBe(1);
    fx.dispose();
  });
});
