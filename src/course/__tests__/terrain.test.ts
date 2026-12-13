import { describe, expect, it } from 'vitest';
import { surfaceCode } from '../../core/constants';
import { createNoise2D } from '../../core/noise';
import { hashSeed } from '../../core/rng';
import type { CourseDef, HoleDef } from '../../core/types';
import { compileFeatures } from '../terrain';
import { buildUncached, worldInternals } from '../world';

/** Largest step between neighboring 1 m nodes across one plateau. */
function plateauStep(height: number, radius: number, edge: number, seed: number): number {
  const f = compileFeatures([{ kind: 'plateau', x: 0, z: 0, radius, height, edge }], { x: 0, z: 0 }, seed);
  const R = Math.ceil(radius + 1.4 * edge + 2);
  let worst = 0;
  for (let a = -R; a <= R; a++) {
    let px = f(-R, a);
    let pz = f(a, -R);
    for (let b = -R + 1; b <= R; b++) {
      const hx = f(b, a);
      const hz = f(a, b);
      worst = Math.max(worst, Math.abs(hx - px), Math.abs(hz - pz));
      px = hx;
      pz = hz;
    }
  }
  return worst;
}

describe('plateau rims', () => {
  it('soften as the edge widens, however tall the plateau', () => {
    for (const height of [8, 20, 35]) {
      const steps = [10, 20, 40, 80].map((edge) => plateauStep(height, 150, edge, 1234));
      for (let k = 1; k < steps.length; k++) expect(steps[k], `height ${height}`).toBeLessThan(steps[k - 1] * 0.75);
      expect(steps[3], `height ${height}`).toBeLessThan((3.2 * height) / 80);
    }
  });
  it('stay under 2.5 m steps when the edge is at least 1.5 × the height', () => {
    for (const height of [6, 15, 30]) {
      for (const radius of [25, 120]) {
        for (const seed of [1, 2, 3]) expect(plateauStep(height, radius, 1.5 * height, seed), `h ${height} r ${radius} seed ${seed}`).toBeLessThan(2.5);
      }
    }
  });
  it('keep the 14 m rim wobble for wobbles up to 2.4 m, so existing holes do not move', () => {
    // A wobble of 0.35 × 6 = 2.1 m: the rim offset must follow the 14 m noise exactly.
    const seed = 99;
    const f = compileFeatures([{ kind: 'plateau', x: 0, z: 0, radius: 100, height: 3, edge: 6 }], { x: 0, z: 0 }, seed);
    const n = createNoise2D(hashSeed(seed, 'plateau'));
    for (let k = 0; k < 40; k++) {
      const a = (k / 40) * Math.PI * 2;
      const x = Math.cos(a) * 103;
      const z = Math.sin(a) * 103;
      const dd = 103 + 2.1 * n(x / 14, z / 14);
      const t = Math.min(1, Math.max(0, (dd - 100) / 6));
      expect(f(x, z)).toBeCloseTo(3 * (1 - t * t * (3 - 2 * t)), 9);
    }
  });
});

describe('sand', () => {
  function washCourse(circles: number): CourseDef {
    const sand: HoleDef['sand'] = [];
    for (let k = 0; k < circles; k++) sand.push({ x: -30 + 8 * Math.sin(k * 0.4), z: -10 - (300 * k) / Math.max(1, circles), radius: 3 + (k % 4) });
    return {
      id: `sand-${circles}`, name: 'Sand', location: 'Here', theme: 'desert', blurb: '', difficulty: 1, seed: 11, defaultWind: 'calm', defaultTime: 'midday', signatureHole: 1,
      holes: [{
        number: 1, name: 'Wash', par: 5, seed: 3, path: [{ x: 0, z: 0, w: 15 }, { x: 0, z: -320, w: 15 }],
        vegetation: { density: 0, shrubs: 0 }, sand, tip: 'Sand.',
      }],
    };
  }
  it('paints every circle with its ragged edge and nothing else', () => {
    const course = washCourse(60);
    const w = buildUncached(course, 1);
    const g = w.grid;
    const under = worldInternals(w)!.under;
    const edge = createNoise2D(hashSeed(hashSeed(course.seed, course.holes[0].seed, 1), 'edgeC'));
    const sand = surfaceCode('sand');
    let painted = 0;
    for (const sd of course.holes[0].sand!) {
      const reach = sd.radius * 1.15;
      for (let z = Math.ceil(sd.z - reach); z <= sd.z + reach; z++) {
        for (let x = Math.ceil(sd.x - reach); x <= sd.x + reach; x++) {
          const d = Math.hypot(x - sd.x, z - sd.z);
          if (!(d < reach && d < sd.radius * (1 + 0.12 * edge(x / 4, z / 4)))) continue;
          const i = (z - g.originZ) * g.cols + (x - g.originX);
          if (under[i] === sand || under[i] === surfaceCode('rock')) painted++;
          else expect.fail(`(${x}, ${z}) inside a sand circle reads ${under[i]}`);
        }
      }
    }
    expect(painted).toBeGreaterThan(1000);
  });
  it('costs little per circle: the surface pass culls circles by their box', () => {
    const t = (circles: number) => {
      let best = Infinity;
      for (let k = 0; k < 3; k++) best = Math.min(best, worldInternals(buildUncached(washCourse(circles), 1))!.phases.surfaces);
      return best;
    };
    const few = t(1);
    const many = t(400);
    // Looping over all 400 circles at every node made this pass over 15 times slower.
    expect(many).toBeLessThan(few * 2.5 + 5);
  });
});
