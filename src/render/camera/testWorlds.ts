/**
 * A rolling test hole for camera tests and debug scenes: makeTestWorld with its plane swapped for
 * hills, so cameras and markers can be checked against real relief without the course generator.
 */
import type { HoleWorld, TreeInstance, Vec3 } from '../../core/types';
import { makeTestWorld, type TestWorldOptions } from '../../testing/worlds';

export function hillyHeight(amp: number): (x: number, z: number) => number {
  return (x, z) =>
    amp * (0.55 * Math.sin(x / 19 + 0.4) * Math.cos(z / 27) + 0.35 * Math.sin((x + z) / 13 + 1.1) + 0.25 * Math.cos((x - 2 * z) / 41));
}

export function makeHillyWorld(opts: TestWorldOptions & { amp?: number } = {}): HoleWorld {
  const base = makeTestWorld(opts);
  const h0 = hillyHeight(opts.amp ?? 6);
  const teeX = base.tees.pro.x;
  const teeZ = base.tees.pro.z;
  const off = h0(teeX, teeZ);
  const heightAt = (x: number, z: number) => h0(x, z) - off;
  const EPS = 0.25;
  const normalAt = (x: number, z: number, out: Vec3): Vec3 => {
    const dx = (heightAt(x + EPS, z) - heightAt(x - EPS, z)) / (2 * EPS);
    const dz = (heightAt(x, z + EPS) - heightAt(x, z - EPS)) / (2 * EPS);
    const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
    out.x = -dx * inv;
    out.y = inv;
    out.z = -dz * inv;
    return out;
  };
  for (const t of base.trees) t.y = heightAt(t.x, t.z);
  for (const r of base.rocks) r.y = heightAt(r.x, r.z);
  const g = base.grid;
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) g.heights[r * g.cols + c] = heightAt(g.originX + c * g.cell, g.originZ + r * g.cell);
  }
  const lift = (p: Vec3) => ({ ...p, y: heightAt(p.x, p.z) });
  const trees: TreeInstance[] = base.trees;
  return {
    ...base,
    tees: { pro: { ...base.tees.pro, y: heightAt(teeX, teeZ) }, am: { ...base.tees.am, y: heightAt(base.tees.am.x, base.tees.am.z) } },
    basket: lift(base.basket),
    path: base.path.map(lift),
    trees,
    heightAt,
    normalAt,
    waterLevelAt: () => -Infinity,
  };
}
