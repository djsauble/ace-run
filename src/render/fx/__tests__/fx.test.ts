import { BufferAttribute, Mesh, PerspectiveCamera, Scene, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import type { FlightPrediction, GameRenderer, ThrowResult } from '../../../core/types';
import { makeHillyWorld } from '../../camera/testWorlds';
import { createAceFlightFx } from '../index';
import { registerWorld } from '../registry';

function fakeRenderer(): GameRenderer {
  return { scene: new Scene(), camera: new PerspectiveCamera(50, 16 / 9, 0.1, 4000), exposure: () => 0.5 } as unknown as GameRenderer;
}

const world = makeHillyWorld({ basket: { x: 0, z: -120 }, amp: 5 });

function arcPrediction(blocked = false): FlightPrediction {
  const n = 60;
  const points = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const z = -i * 1.5;
    points[i * 3] = 0;
    points[i * 3 + 1] = world.heightAt(0, z) + 1 + Math.sin((i / (n - 1)) * Math.PI) * 10;
    points[i * 3 + 2] = z;
  }
  const L = { x: 0, y: world.heightAt(0, -88.5), z: -88.5 };
  return {
    points, count: n, landing: L, rest: { x: 2, y: world.heightAt(2, -95), z: -95 }, restSurface: 'fairway', restOb: false,
    restInBasket: false, blocked: blocked ? { x: 0, y: points[30 * 3 + 1], z: points[30 * 3 + 2] } : null,
    apex: 10, carry: 88.5, total: 95, airTime: 3,
  };
}

const shown = (root: Object3D, name: string) => root.getObjectByName(name)?.visible === true;

describe('flight fx', () => {
  it('honors the preview mode', () => {
    const gr = fakeRenderer();
    const fx = createAceFlightFx(gr);
    const all = ['fx-arc', 'fx-landing-ring', 'fx-landing-icon', 'fx-rest-disc', 'fx-rest-icon', 'fx-aim-line', 'fx-blocked-icon'];
    const expectShown = (names: string[]) => {
      for (const n of all) expect(shown(fx.object, n), n).toBe(names.includes(n));
    };
    fx.setPrediction(arcPrediction(), '#32CD32', 'full');
    expectShown(['fx-arc', 'fx-landing-ring', 'fx-landing-icon', 'fx-rest-disc', 'fx-rest-icon']);
    fx.setPrediction(arcPrediction(), '#32CD32', 'noWind');
    expectShown(['fx-arc', 'fx-landing-ring', 'fx-landing-icon', 'fx-rest-disc', 'fx-rest-icon']);
    fx.setPrediction(arcPrediction(), '#32CD32', 'landing');
    expectShown(['fx-landing-ring', 'fx-landing-icon']);
    fx.setPrediction(arcPrediction(), '#32CD32', 'none');
    expectShown(['fx-aim-line']);
    fx.setPrediction(arcPrediction(true), '#32CD32', 'full');
    expectShown(['fx-arc', 'fx-landing-ring', 'fx-landing-icon', 'fx-rest-disc', 'fx-rest-icon', 'fx-blocked-icon']);
    fx.setPrediction(null, '#32CD32', 'full');
    expectShown([]);
    expect(gr.scene.getObjectByName('flight-fx')).toBe(fx.object);
    fx.dispose();
    expect(gr.scene.getObjectByName('flight-fx')).toBeUndefined();
  });

  it('stops the arc at the obstacle', () => {
    const fx = createAceFlightFx(fakeRenderer());
    fx.setPrediction(arcPrediction(true), '#32CD32', 'full');
    const mesh = fx.object.getObjectByName('fx-arc')!.children[0] as Mesh;
    // 31 points up to the obstacle plus the obstacle itself: 31 segments of 6 indices.
    expect(mesh.geometry.drawRange.count).toBe(31 * 6);
  });

  it('lays the landing ring and lie markers on hilly ground', () => {
    const gr = fakeRenderer();
    registerWorld(gr, world);
    const fx = createAceFlightFx(gr);
    fx.setPrediction(arcPrediction(), '#32CD32', 'full');
    fx.setLieMarkers([{ position: { x: 10, y: world.heightAt(10, -40), z: -40 }, color: '#F2A541' }]);
    gr.camera.position.set(0, 3, 10);
    fx.update(1 / 60, gr.camera);
    for (const name of ['fx-landing-ring', 'fx-lie-disc']) {
      const mesh = fx.object.getObjectByName(name)!.children[0] as Mesh;
      const pos = mesh.geometry.getAttribute('position') as BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const above = pos.getY(i) - world.heightAt(pos.getX(i), pos.getZ(i));
        expect(above).toBeGreaterThan(0.02);
        expect(above).toBeLessThan(0.2);
      }
    }
  });

  it('draws the trail up to time t and the putt line on the ground', () => {
    const gr = fakeRenderer();
    registerWorld(gr, world);
    const fx = createAceFlightFx(gr);
    const n = 240;
    const samples = new Float32Array(n * 7);
    for (let i = 0; i < n; i++) {
      samples[i * 7 + 1] = 1 + i * 0.01;
      samples[i * 7 + 2] = -i * 0.2;
      samples[i * 7 + 6] = 1;
    }
    const result = { sampleHz: 120, count: n, samples } as unknown as ThrowResult;
    fx.setTrail(result, 1, '#5AB1F2');
    const trail = fx.object.getObjectByName('fx-trail')!;
    expect(trail.visible).toBe(true);
    const tm = trail.children[0] as Mesh;
    // Every other sample through 1 s, plus the head.
    expect(tm.geometry.drawRange.count).toBe((61 + 1 - 1) * 6);
    fx.setTrail(null, 0, '#5AB1F2');
    expect(trail.visible).toBe(false);

    fx.setPuttLine({ x: 0, y: world.heightAt(0, -100), z: -100 }, { x: 0, y: world.basket.y, z: -120 }, '#32CD32');
    const putt = fx.object.getObjectByName('fx-putt-line')!;
    expect(putt.visible).toBe(true);
    const pm = putt.children[0] as Mesh;
    const pos = pm.geometry.getAttribute('position') as BufferAttribute;
    const count = pm.geometry.drawRange.count / 6 + 1;
    for (let i = 0; i < count * 2; i++) {
      expect(Math.abs(pos.getY(i) - world.heightAt(pos.getX(i), pos.getZ(i)) - 0.03)).toBeLessThan(1e-3);
    }
    fx.setPuttLine(null, null, '#32CD32');
    expect(putt.visible).toBe(false);
  });
});
