import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { buildGridGeometry, buildSkirtGeometry } from '../ground';
import { geometryFrom, giveGround, groundData, takeGround } from '../groundData';
import { seaOutline } from '../water';

describe('ground geometry made off the main thread', () => {
  it('is the geometry the terrain builds, after a trip through postMessage', () => {
    for (const [id, hole] of [['saltgrass-links', 12], ['cedar-hollow', 7]] as const) {
      const world = buildHoleWorld(courseById(id), hole);
      const grid = buildGridGeometry(world);
      const skirt = buildSkirtGeometry(world, grid, seaOutline(world));
      // As the worker's reply arrives: a structured clone.
      const data = structuredClone(groundData(world));
      for (const [own, d] of [[grid, data.grid], [skirt, data.skirt]] as const) {
        const g = geometryFrom(d);
        expect(Object.keys(g.attributes)).toEqual(Object.keys(own.attributes));
        for (const k of Object.keys(own.attributes)) {
          expect(g.attributes[k].itemSize).toBe(own.attributes[k].itemSize);
          expect(g.attributes[k].array).toEqual(own.attributes[k].array);
        }
        expect(g.index!.array).toEqual(own.index!.array);
        expect(g.boundingBox).toEqual(own.boundingBox);
        expect(g.boundingSphere).toEqual(own.boundingSphere);
        expect(g.drawRange).toEqual(own.drawRange);
        expect(g.groups).toEqual(own.groups);
      }
    }
    }, 120_000);

  it('is taken once', () => {
    const world = buildHoleWorld(courseById('cedar-hollow'), 8);
    giveGround(world, groundData(world));
    expect(takeGround(world)).toBeDefined();
    expect(takeGround(world)).toBeUndefined();
  }, 60_000);
});
