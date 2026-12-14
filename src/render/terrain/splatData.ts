/**
 * The ground's splat (buildSplat) made off the main thread: the preview worker builds it from its
 * own copy of the world and hands over its textures' arrays and settings; the terrain then takes it
 * instead of building its own. A splat with anything the copy does not know how to carry is not
 * sent, and the terrain builds it as before.
 */
import { DataTexture, type TypedArray } from 'three';
import type { HoleWorld } from '../../core/types';
import { buildSplat, type SplatData } from './splat';

/** The texture settings carried over; buildSplat sets no others. */
const TEXTURE_KEYS = [
  'name', 'format', 'type', 'internalFormat', 'minFilter', 'magFilter', 'wrapS', 'wrapT', 'anisotropy', 'flipY', 'unpackAlignment',
  'premultiplyAlpha', 'generateMipmaps', 'colorSpace', 'mapping',
] as const;

interface TextureData {
  data: TypedArray;
  width: number;
  height: number;
  props: Record<string, unknown>;
}

/** The splat as plain data: its numbers and flags as they are, its textures as TextureData. */
export type SplatTransfer = Record<string, number | boolean | null | TextureData>;

const isPlainDataTexture = (v: unknown): v is DataTexture =>
  !!v && typeof v === 'object' && (v as DataTexture).isDataTexture === true && Object.getPrototypeOf(v) === DataTexture.prototype;

/** The splat as data, with the buffers to transfer; null if it holds anything else. */
export function splatToData(s: SplatData): { data: SplatTransfer; transfer: ArrayBuffer[] } | null {
  const data: SplatTransfer = {};
  const transfer = new Set<ArrayBuffer>();
  for (const [k, v] of Object.entries(s)) {
    if (k === 'dispose') continue;
    if (v === null || typeof v === 'number' || typeof v === 'boolean') {
      data[k] = v;
    } else if (isPlainDataTexture(v)) {
      const img = v.image as { data: TypedArray; width: number; height: number };
      const props: Record<string, unknown> = {};
      for (const p of TEXTURE_KEYS) props[p] = v[p];
      // The heights texture shares the world's own array; the copy sent is its own.
      const own = img.data.slice() as TypedArray;
      transfer.add(own.buffer as ArrayBuffer);
      data[k] = { data: own, width: img.width, height: img.height, props };
    } else {
      return null;
    }
  }
  return { data, transfer: [...transfer] };
}

/** The splat the data was made from, its textures ready to upload. */
export function splatFromData(d: SplatTransfer): SplatData {
  const out: Record<string, unknown> = {};
  const textures: DataTexture[] = [];
  for (const [k, v] of Object.entries(d)) {
    if (v === null || typeof v !== 'object') {
      out[k] = v;
      continue;
    }
    const t = new DataTexture(v.data, v.width, v.height);
    Object.assign(t, v.props);
    t.needsUpdate = true;
    textures.push(t);
    out[k] = t;
  }
  out.dispose = () => {
    for (const t of textures) t.dispose();
  };
  return out as unknown as SplatData;
}

/** The splat for a world, as data for the main thread; null when it cannot travel. */
export function splatData(world: HoleWorld): { data: SplatTransfer; transfer: ArrayBuffer[] } | null {
  const s = buildSplat(world);
  const d = splatToData(s);
  s.dispose();
  return d;
}

const GIVEN = new WeakMap<HoleWorld, SplatTransfer>();

/** A splat made elsewhere for this world (the worker's), for the terrain to take when it builds. */
export function giveSplat(world: HoleWorld, data: SplatTransfer): void {
  GIVEN.set(world, data);
}

/** The splat given for this world, once; undefined when none was given. */
export function takeSplat(world: HoleWorld): SplatData | undefined {
  const d = GIVEN.get(world);
  if (!d) return undefined;
  GIVEN.delete(world);
  return splatFromData(d);
}
