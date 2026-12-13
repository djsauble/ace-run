import { describe, expect, it } from 'vitest';
import { surfaceCode } from '../../core/constants';
import type { HoleWorld, Vec2, Vec3, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { simulateThrow } from '../../physics';
import { releaseFromAngles } from '../../physics/sim';
import { worldInternals } from '../index';
import { WET_MARGIN_M } from '../water';
import { eachWorld } from './groups';

const hasWater = (w: HoleWorld) => w.water.length > 0;

function edgeDist(x: number, z: number, poly: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b.x - a.x, ez = b.z - a.z;
    const l2 = ex * ex + ez * ez;
    let t = l2 > 0 ? ((x - a.x) * ex + (z - a.z) * ez) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    best = Math.min(best, Math.hypot(x - a.x - ex * t, z - a.z - ez * t));
  }
  return best;
}

/**
 * Points across every outline edge, from outside it to well inside, plus points across each creek
 * reach boundary. Positive inset is inside (outlines have positive area, so inside is on the left).
 */
function edgeProbes(w: HoleWorld, insets: number[], every = 1): { x: number; z: number; inset: number }[] {
  const out: { x: number; z: number; inset: number }[] = [];
  const b = w.bounds;
  for (const body of w.water) {
    const P = body.polygon;
    for (let i = 0; i < P.length; i += every) {
      const a = P[i];
      const c = P[(i + 1) % P.length];
      const ex = c.x - a.x, ez = c.z - a.z;
      const len = Math.hypot(ex, ez) || 1;
      for (const along of [0.02, 0.5]) {
        const px = a.x + ex * along, pz = a.z + ez * along;
        for (const inset of insets) {
          const x = px + (-ez / len) * inset;
          const z = pz + (ex / len) * inset;
          if (x < b.minX + 2 || x > b.maxX - 2 || z < b.minZ + 2 || z > b.maxZ - 2) continue;
          out.push({ x, z, inset });
        }
      }
    }
  }
  return out;
}

describe('water', () => {
  eachWorld('surfaceAt, obAt, waterLevelAt, and the rasters agree everywhere', (w, fail) => {
    const probes = edgeProbes(w, [-0.6, -0.2, -0.05, 0.02, 0.08, 0.15, 0.25, 0.35, 0.5, 0.8, 1.2, 2]);
    const g = w.grid;
    for (let i = 0; i < g.surface.length; i += 7) {
      probes.push({ x: g.originX + (i % g.cols) * g.cell + 0.37, z: g.originZ + Math.floor(i / g.cols) * g.cell + 0.61, inset: NaN });
    }
    for (const { x, z } of probes) {
      const lvl = w.waterLevelAt(x, z);
      const wet = lvl > -Infinity;
      const at = `(${x.toFixed(2)}, ${z.toFixed(2)})`;
      if ((w.surfaceAt(x, z) === 'water') !== wet) fail(`surfaceAt ${w.surfaceAt(x, z)} but waterLevelAt ${lvl} at ${at}`);
      if (wet && w.obAt(x, z) !== 1) fail(`water but obAt ${w.obAt(x, z)} at ${at}`);
      if (wet && !(w.heightAt(x, z) < lvl - WET_MARGIN_M)) fail(`water but the ground is ${(w.heightAt(x, z) - lvl).toFixed(3)} m from the surface at ${at}`);
    }
    const water = surfaceCode('water');
    for (let i = 0; i < g.surface.length; i++) {
      if (g.surface[i] !== water && g.ob[i] !== 1) continue;
      const x = g.originX + (i % g.cols) * g.cell;
      const z = g.originZ + Math.floor(i / g.cols) * g.cell;
      const wet = w.waterLevelAt(x, z) > -Infinity;
      if ((g.surface[i] === water) !== wet) fail(`surface raster and waterLevelAt differ at node (${x}, ${z})`);
      if (wet && g.ob[i] !== 1) fail(`OB raster is dry at wet node (${x}, ${z})`);
    }
  }, hasWater);

  eachWorld('the carved bed is under the water everywhere inside an outline, reach steps included', (w, fail) => {
    const inner = worldInternals(w)!;
    for (const { x, z, inset } of edgeProbes(w, [0.01, 0.05, 0.1, 0.2, 0.35, 0.6, 1])) {
      if (!inner.water.contains(x, z)) continue;
      const lvl = inner.water.levelAt(x, z);
      const h = inner.heightFn(x, z);
      if (h > lvl + 1e-9) fail(`ground ${(h - lvl).toFixed(3)} m above the water ${inset} m inside at (${x.toFixed(2)}, ${z.toFixed(2)})`);
    }
  }, hasWater);

  eachWorld('water fills its outline but for a thin fringe', (w, fail) => {
    const inner = worldInternals(w)!;
    let deepDry = 0;
    let example = '';
    for (const { x, z } of edgeProbes(w, [0.75, 1, 1.5])) {
      if (!inner.water.contains(x, z) || w.waterLevelAt(x, z) > -Infinity) continue;
      // Measured from the nearest edge of any outline, so overlapping bodies do not mislead.
      if (Math.min(...w.water.map((q) => edgeDist(x, z, q.polygon))) < 0.7) continue;
      deepDry++;
      example = `(${x.toFixed(1)}, ${z.toFixed(1)})`;
    }
    if (deepDry) fail(`${deepDry} point(s) 0.7 m or more inside an outline are dry, such as ${example}`);
  }, hasWater);

  const calm: WindField = {
    state: { heading: 0, speed: 0, gust: 0 },
    sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => { out.x = 0; out.y = 0; out.z = 0; return out; },
  };
  const disc = discById('anchor');
  eachWorld('physics sees a disc at rest as wet exactly where surfaceAt says water', (w, fail) => {
    for (const { x, z, inset } of edgeProbes(w, [-0.3, 0.05, 0.2, 0.4, 0.8], 5)) {
      const release = releaseFromAngles(disc, {
        position: { x, y: w.heightAt(x, z) + 0.3, z }, speed: 0.3, heading: 0, hyzerDeg: 0, launchDeg: -80, noseDeg: 0, spinRatio: 0.2, spinSign: -1,
      });
      const r = simulateThrow(w, calm, disc, release, { seed: 1, maxTime: 6 });
      const p = r.rest.position;
      const wet = w.surfaceAt(p.x, p.z) === 'water';
      if (wet !== r.rest.inWater) fail(`dropped ${inset} m inside, rests at (${p.x.toFixed(2)}, ${p.z.toFixed(2)}): surfaceAt ${w.surfaceAt(p.x, p.z)}, inWater ${r.rest.inWater}`);
    }
  }, hasWater);
});
