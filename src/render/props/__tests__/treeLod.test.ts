/**
 * The tree system's sorting rules: cross-fades without jumps, shadow cascades that match the
 * renderer's, shadow casters found where their shadows land, and mirror culling that keeps what a
 * pond can show.
 */
import { DirectionalLight, Frustum, Matrix4, PerspectiveCamera, Sphere } from 'three';
import { describe, expect, it } from 'vitest';
import type { Vec2, WaterBody } from '../../../core/types';
import { CascadedSunShadow } from '../../environment';
import { QUALITY, QUALITY_ORDER } from '../../quality';
import { castsInto, createCascades, FADE_BAND, fitCascades, LOD_START, lodScaleFor, pickLod, waterMap, type Streak, type TreeWorld } from '../treeLod';

describe('levels of detail', () => {
  it('cross-fades: the two copies of a tree always add up to one, with no jump anywhere', () => {
    const r0 = 80;
    const levels = 4;
    const pick = { level: 0, fade: 0 };
    const weights = (d: number) => {
      pickLod(d, r0, levels, pick);
      const w = new Array(levels).fill(0);
      w[pick.level] += 1 - pick.fade;
      if (pick.fade > 0) w[pick.level + 1] += pick.fade;
      return w;
    };
    let prev = weights(0);
    for (let d = 0.05; d < r0 * 5; d += 0.05) {
      const w = weights(d);
      expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      for (let l = 0; l < levels; l++) expect(Math.abs(w[l] - prev[l])).toBeLessThan(0.05);
      prev = w;
    }
  });

  it('keeps full detail out to the tier range, and reaches each level past its band', () => {
    const pick = { level: 0, fade: 0 };
    expect(pickLod(79.9, 80, 4, pick)).toEqual({ level: 0, fade: 0 });
    for (let k = 0; k < LOD_START.length; k++) {
      const past = 80 * LOD_START[k] * (1 + FADE_BAND) + 0.01;
      expect(pickLod(past, 80, 4, pick).level).toBe(k + 1);
      expect(pick.fade).toBe(0);
    }
  });

  it('only young trees leave full detail early; shrubs and grown trees never do', () => {
    expect(lodScaleFor({ height: 1.5, archetype: 'shrub' })).toBe(1);
    expect(lodScaleFor({ height: 30, archetype: 'conifer' })).toBe(1);
    const young = lodScaleFor({ height: 6, archetype: 'broadleaf' });
    expect(young).toBeGreaterThan(1);
    expect(young).toBeLessThanOrEqual(2);
  });
});

describe('shadow cascades', () => {
  it('match the cascades render-core draws, tier by tier', () => {
    const cam = new PerspectiveCamera(55, 16 / 9, 0.1, 4000);
    cam.updateMatrixWorld();
    const light = new DirectionalLight();
    light.position.set(-0.7, 0.5, -0.5);
    light.updateMatrixWorld();
    for (const id of QUALITY_ORDER) {
      const q = QUALITY[id].shadows;
      const csm = new CascadedSunShadow();
      csm.configure(q.cascades, q.mapSize, q.distance);
      csm.updateMatrices(light, cam);
      const ours = fitCascades({ near: cam.near, far: cam.far, fov: cam.fov, aspect: cam.aspect, cascades: q.cascades, distance: q.distance, mapSize: q.mapSize, lambda: csm.splitLambda, fade: csm.fade }, 4, createCascades());
      const splits = csm.splits();
      expect(ours.count).toBe(q.cascades);
      for (let k = 0; k < ours.count; k++) {
        expect(ours.hi[k]).toBeCloseTo(splits[k + 1], 3);
        if (k > 0) expect(ours.lo[k]).toBeCloseTo(splits[k] - csm.fade * (splits[k] - splits[k - 1]), 3);
      }
      // The texel size picks each cascade's geometry; it should agree with the renderer's to a few percent.
      const data = (csm as unknown as { _cascadeData?: { w: number }[] })._cascadeData;
      if (data) {
        for (let k = 0; k < ours.count; k++) {
          const texel = ours.minHeight[k] / 8;
          expect(Math.abs(texel - data[k].w) / data[k].w).toBeLessThan(0.1);
        }
      }
    }
  });

  it('finds a tree out of view whose shadow falls into a cascade, and drops one whose shadow falls away', () => {
    // Camera at the origin, 1.7 m up, looking down -Z.
    const cam = new PerspectiveCamera(55, 16 / 9, 0.1, 4000);
    cam.position.set(0, 1.7, 0);
    cam.lookAt(0, 1.7, -10);
    cam.updateMatrixWorld();
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const sphere = new Sphere();
    const near = { lo: 0, hi: 26 };
    // A 30 m tree 45 m to the left, out of view; its shadow runs 40 m along +X, across the near view.
    const streak = (dirX: number): Streak => {
      const tx = -45;
      const tz = -15;
      const s: Streak = { ax: tx + dirX * 10, az: tz, ex: tx + dirX * 40, ez: tz, by: 0, za: 0, ze: 0, ext: 4 };
      // View depth along -Z.
      s.za = -(s.az - cam.position.z);
      s.ze = -(s.ez - cam.position.z);
      return s;
    };
    const depth = 15;
    expect(castsInto(frustum, sphere, false, depth, streak(1), near.lo, near.hi)).toBe(true);
    expect(castsInto(frustum, sphere, false, depth, streak(-1), near.lo, near.hi)).toBe(false);
    // A tree in view casts into the cascade that holds its own depth, not into one far beyond it.
    const still: Streak = { ax: 0, az: -40, ex: 0, ez: -40, by: 0, za: 40, ze: 40, ext: 3 };
    expect(castsInto(frustum, sphere, true, 40, still, 22, 63)).toBe(true);
    expect(castsInto(frustum, sphere, true, 40, still, 58, 250)).toBe(false);
  });
});

describe('water mirror', () => {
  // A 20 m square pond at level 0, its near edge 10 m ahead of the camera.
  const pond: Vec2[] = [{ x: -10, z: -10 }, { x: 10, z: -10 }, { x: 10, z: -30 }, { x: -10, z: -30 }];
  const inPond = (x: number, z: number) => x > -10 && x < 10 && z < -10 && z > -30;
  const world: TreeWorld = {
    bounds: { minX: -200, maxX: 200, minZ: -300, maxZ: 100 },
    water: [{ kind: 'pond', level: 0, polygon: pond } as WaterBody],
    waterLevelAt: (x, z) => (inPond(x, z) ? 0 : -Infinity),
  };
  const cam = { x: 0, y: 1.7, z: 0 };

  it('keeps a tree across the pond, whose reflection lands on the water', () => {
    const w = waterMap(world);
    w.prepare(cam);
    expect(w.level()).toBe(0);
    expect(w.reflects(cam, 0, 0.5, -45, 25, 4)).toBe(true);
  });

  it('drops trees whose reflection cannot land on the water', () => {
    const w = waterMap(world);
    w.prepare(cam);
    // Well off to the side of the pond, and behind the camera. (A tall tree's reflected top lands
    // near the camera's feet, so anything in the pond's direction counts, as it should.)
    expect(w.reflects(cam, 120, 0.5, -20, 25, 4)).toBe(false);
    expect(w.reflects(cam, 0, 0.5, 40, 25, 4)).toBe(false);
  });

  it('draws no mirror when the water is out of reach', () => {
    const w = waterMap(world);
    const far = { x: 0, y: 1.7, z: 900 };
    w.prepare(far);
    expect(w.level()).toBeNull();
    expect(w.reflects(far, 0, 0.5, -45, 25, 4)).toBe(false);
  });
});
