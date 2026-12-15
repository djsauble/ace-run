/**
 * The ground's geometry (the 1 m grid and the skirt) made off the main thread: the preview worker
 * builds it from its own copy of the world with the same functions the terrain uses, and hands the
 * arrays over; the terrain then takes them instead of building its own (makeGroundMeshes).
 */
import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3, type TypedArray } from 'three';
import type { HoleWorld } from '../../core/types';
import { buildGridGeometry, buildSkirtGeometry } from './ground';
import { giveSplat, type SplatTransfer } from './splatData';
import { seaOutline } from './water';

/** A BufferGeometry as plain data, its arrays transferable. */
export interface GeometryData {
  attributes: { name: string; array: TypedArray; itemSize: number; normalized: boolean }[];
  index: TypedArray | null;
  groups: { start: number; count: number; materialIndex?: number }[];
  drawRange: { start: number; count: number };
  /** min xyz, max xyz */
  box: number[] | null;
  /** center xyz, radius */
  sphere: number[] | null;
}

export interface GroundData {
  grid: GeometryData;
  skirt: GeometryData;
  /** The ground's splat (splatData.ts), when it could travel. */
  splat?: SplatTransfer | null;
}

export function toData(g: BufferGeometry): GeometryData {
  const attributes: GeometryData['attributes'] = [];
  for (const name of Object.keys(g.attributes)) {
    const a = g.attributes[name] as BufferAttribute;
    attributes.push({ name, array: a.array, itemSize: a.itemSize, normalized: a.normalized });
  }
  const b = g.boundingBox;
  const s = g.boundingSphere;
  return {
    attributes,
    index: g.index ? g.index.array : null,
    groups: g.groups.map((x) => ({ ...x })),
    drawRange: { start: g.drawRange.start, count: g.drawRange.count },
    box: b ? [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z] : null,
    sphere: s ? [s.center.x, s.center.y, s.center.z, s.radius] : null,
  };
}

/** The geometry the data was made from: the same arrays, bounds, groups, and draw range. */
export function geometryFrom(d: GeometryData): BufferGeometry {
  const g = new BufferGeometry();
  for (const a of d.attributes) g.setAttribute(a.name, new BufferAttribute(a.array, a.itemSize, a.normalized));
  if (d.index) g.setIndex(new BufferAttribute(d.index, 1));
  for (const x of d.groups) g.addGroup(x.start, x.count, x.materialIndex);
  g.setDrawRange(d.drawRange.start, d.drawRange.count);
  if (d.box) g.boundingBox = new Box3(new Vector3(d.box[0], d.box[1], d.box[2]), new Vector3(d.box[3], d.box[4], d.box[5]));
  if (d.sphere) g.boundingSphere = new Sphere(new Vector3(d.sphere[0], d.sphere[1], d.sphere[2]), d.sphere[3]);
  return g;
}

/** The ground's geometry for a world, as the terrain would build it. */
export function groundData(world: HoleWorld): GroundData {
  const grid = buildGridGeometry(world);
  const skirt = buildSkirtGeometry(world, grid, seaOutline(world));
  return { grid: toData(grid), skirt: toData(skirt) };
}

/** Every array buffer in the data, to transfer rather than copy. */
export function groundTransfer(d: GroundData): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  for (const g of [d.grid, d.skirt]) {
    for (const a of g.attributes) out.add(a.array.buffer as ArrayBuffer);
    if (g.index) out.add(g.index.buffer as ArrayBuffer);
  }
  return [...out];
}

const GIVEN = new WeakMap<HoleWorld, GroundData>();

/** Geometry (and splat) made elsewhere for this world (the worker's), for the terrain to take when it builds. */
export function giveGround(world: HoleWorld, data: GroundData): void {
  GIVEN.set(world, data);
  if (data.splat) giveSplat(world, data.splat);
}

/** The geometry given for this world, once; undefined when none was given. */
export function takeGround(world: HoleWorld): { grid: BufferGeometry; skirt: BufferGeometry } | undefined {
  const d = GIVEN.get(world);
  if (!d) return undefined;
  GIVEN.delete(world);
  return { grid: geometryFrom(d.grid), skirt: geometryFrom(d.skirt) };
}
