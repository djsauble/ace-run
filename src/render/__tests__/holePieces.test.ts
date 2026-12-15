/**
 * The pieces of a hole view made off the main thread (holePieces.ts) or a piece at a time must be
 * exactly what the one-shot builders make: the same trees, rasters, spots, and geometry.
 */
import { Color, Vector3, type BufferGeometry, type Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../course';
import { buildUncached } from '../../course/world';
import { courseById } from '../../courses';
import { giveHolePieces, holePieces, holePiecesTransfer } from '../holePieces';
import { farForestSteps, farForestTrees, packFarForest, takeFarForest, unpackFarForest } from '../props/farForest';
import { fernSpots, fernSpotsSteps, takeFernSpots } from '../props/fernSpots';
import { QUALITY } from '../quality';
import { backdropSteps, createBackdrop } from '../terrain/backdrop';
import { marshField } from '../terrain/marsh';
import { takeReeds } from '../terrain/reedData';
import { createMarshTufts, createReeds } from '../terrain/reeds';
import { seaOutline, waterBodySteps } from '../terrain/water';
import { takeWaterBody, waterBodyData } from '../terrain/waterData';
import { Habitat, takeHabitat } from '../wildlife/habitat';
import type { AceRenderer } from '../renderer';

function run<T>(g: Generator<void, T, void>): { value: T; steps: number } {
  let steps = 0;
  for (;;) {
    const r = g.next();
    if (r.done) return { value: r.value, steps };
    steps++;
  }
}

function sameGeometry(a: BufferGeometry, b: BufferGeometry): void {
  expect(Object.keys(b.attributes).sort()).toEqual(Object.keys(a.attributes).sort());
  for (const k of Object.keys(a.attributes)) {
    expect(b.attributes[k].itemSize).toBe(a.attributes[k].itemSize);
    expect(b.attributes[k].array).toEqual(a.attributes[k].array);
  }
  expect(b.index?.array ?? null).toEqual(a.index?.array ?? null);
  expect(b.boundingSphere).toEqual(a.boundingSphere);
  expect(b.boundingBox).toEqual(a.boundingBox);
}

function sameHabitat(a: Habitat, b: Habitat): void {
  expect(b.flags).toEqual(a.flags);
  expect(b.shade).toEqual(a.shade);
  expect(b.paved).toBe(a.paved);
  expect(b.coast).toEqual(a.coast);
  expect(b.perches.map((p) => [p.x, p.y, p.z, p.h, p.kind, p.tree?.id])).toEqual(a.perches.map((p) => [p.x, p.y, p.z, p.h, p.kind, p.tree?.id]));
  expect(b.climbs.map((t) => t.id)).toEqual(a.climbs.map((t) => t.id));
  expect(b.cover.map((t) => t.id)).toEqual(a.cover.map((t) => t.id));
  expect(b.rocks).toEqual(a.rocks);
}

const fakeAce = {
  fogColor: (c = new Color()) => c.setRGB(0.4, 0.45, 0.5),
  fogColorToward: (_d: unknown, c = new Color()) => c.setRGB(0.55, 0.5, 0.45),
  sunColor: (c = new Color()) => c.setRGB(1, 0.9, 0.75),
  sunIntensity: () => 5,
  sunDirection: (v = new Vector3()) => v.set(0.4, 0.4, -0.6).normalize(),
  environmentInfo: () => ({ time: 'midday' }),
  exposure: () => 0.6,
  scene: { fog: { density: 0.0008 } },
} as unknown as AceRenderer;

const HOLES = [['cedar-hollow', 8], ['saltgrass-links', 12], ['foundry-park', 11], ['stag-moor', 12], ['copper-mesa', 17]] as const;

describe('hole view pieces', () => {
  for (const [id, hole] of HOLES) {
    it(`${id} ${hole}: the worker's pieces, after postMessage, are what the builders make`, () => {
      const course = courseById(id);
      const world = buildHoleWorld(course, hole);
      const budget = QUALITY.high.treeFullDetailM / 80;
      // The worker's own world, and its reply as a transfer would deliver it.
      const sent = holePieces(buildUncached(course, hole), budget);
      const got = structuredClone(sent, { transfer: holePiecesTransfer(sent) });
      const w = buildUncached(course, hole);
      giveHolePieces(w, got);

      expect(takeFarForest(w, budget)).toEqual(farForestTrees(world, { budget }));
      sameHabitat(new Habitat(world), new Habitat(w, takeHabitat(w)));
      expect(takeFernSpots(w)).toEqual(fernSpots(world));
      const body = run(waterBodySteps(world)).value;
      const taken = takeWaterBody(w);
      if (body) sameGeometry(body, taken!);
      else expect(taken).toBeUndefined();
      const placed = takeReeds(w)!;
      const r0 = createReeds(world, {}).mesh;
      const r1 = createReeds(w, {}, placed.reeds).mesh;
      if (r0) sameGeometry(r0.geometry, r1!.geometry);
      else expect(r1).toBeNull();
      const field = marshField(world);
      const t0 = createMarshTufts(world, field, {}).mesh;
      const t1 = createMarshTufts(w, field, {}, placed.tufts).mesh;
      if (t0) sameGeometry(t0.geometry, t1!.geometry);
      else expect(t1).toBeNull();
      // Each is taken once.
      expect(takeFarForest(w, budget)).toBeUndefined();
      expect(takeHabitat(w)).toBeNull();
      expect(takeFernSpots(w)).toBeUndefined();
      expect(takeWaterBody(w)).toBeUndefined();
      expect(takeReeds(w)).toBeUndefined();
    }, 180_000);

    it(`${id} ${hole}: each piece made in steps is the one-shot result`, () => {
      const world = buildHoleWorld(courseById(id), hole);
      for (const q of ['low', 'high', 'ultra'] as const) {
        const budget = QUALITY[q].treeFullDetailM / 80;
        expect(run(farForestSteps(world, { budget })).value).toEqual(farForestTrees(world, { budget }));
      }
      sameHabitat(new Habitat(world), run(Habitat.steps(world)).value);
      sameHabitat(new Habitat(world), run(Habitat.steps(world, structuredClone(new Habitat(world).data()))).value);
      expect(run(fernSpotsSteps(world)).value).toEqual(fernSpots(world));
      const body = waterBodyData(world);
      const stepped = run(waterBodySteps(world)).value;
      expect(body === null).toBe(stepped === null);
      const sea = seaOutline(world);
      const a = createBackdrop(fakeAce, world, sea).object;
      const b = run(backdropSteps(fakeAce, world, sea));
      expect(b.steps).toBeGreaterThan(0);
      expect(b.value.object.map((m: Mesh) => m.name)).toEqual(a.map((m: Mesh) => m.name));
      a.forEach((m: Mesh, i: number) => sameGeometry(m.geometry, b.value.object[i].geometry));
    }, 180_000);
  }

  it('drops the wood made for another tier', () => {
    const world = buildUncached(courseById('cedar-hollow'), 7);
    const d = packFarForest(farForestTrees(world, { budget: 1 }), 1);
    expect(unpackFarForest(structuredClone(d))).toEqual(farForestTrees(world, { budget: 1 }));
    giveHolePieces(world, { ...holePieces(world, 1), far: d });
    expect(takeFarForest(world, 0.5)).toBeUndefined();
  }, 120_000);
});
