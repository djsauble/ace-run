/**
 * GPU textures the ground shares across hole views: the theme's photo sets packed into two
 * texture arrays, a tileable noise texture, and a tileable ripple normal map for water.
 *
 * The splat shader needs eight or so sets of albedo, normal, roughness, and height. As separate
 * 2D textures that would blow through the 16 sampler units (the sun cascades and the environment
 * take five), so each set becomes one layer of two arrays:
 *   albedo array (sRGB): RGB albedo, A roughness
 *   detail array (linear): RG normal (OpenGL convention), B height, A unused
 *
 * Arrays are cached per renderer and theme and counted; the last release disposes them, so a
 * renderer's memory returns to where it was once every hole view is gone.
 */
import {
  DataArrayTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';
import { createRng } from '../../core/rng';
import type { ThemeId } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { SETS, themeLayers, type SetId } from './layers';

export const LAYER_SIZE = 1024;

export interface GroundArrays {
  albedo: DataArrayTexture;
  detail: DataArrayTexture;
  sets: SetId[];
  /** Array layer for each slot, in SLOTS order. */
  slotLayer: number[];
  /** Array layer for steep rock (cliff faces), which may differ from the rock slot's top layer. */
  rockSideLayer: number;
  /** Array layer for paving and the ground under brick, railings, and posts. */
  pathLayer: number;
}

interface Counted<T> {
  value: Promise<T>;
  refs: number;
  dispose: (v: T) => void;
}

const caches = new WeakMap<AceRenderer, Map<string, Counted<unknown>>>();

function acquire<T>(ace: AceRenderer, key: string, make: () => Promise<T>, dispose: (v: T) => void): { value: Promise<T>; release: () => void } {
  let map = caches.get(ace);
  if (!map) caches.set(ace, (map = new Map()));
  let entry = map.get(key) as Counted<T> | undefined;
  if (!entry) {
    entry = { value: make(), refs: 0, dispose };
    map.set(key, entry as Counted<unknown>);
    const e = entry;
    // A failed build should not stay cached.
    e.value.catch(() => {
      if (map.get(key) === e) map.delete(key);
    });
  }
  entry.refs++;
  const e = entry;
  let released = false;
  return {
    value: e.value,
    release: () => {
      if (released) return;
      released = true;
      e.refs--;
      if (e.refs > 0) return;
      if (map.get(key) === e) map.delete(key);
      e.value.then((v) => e.dispose(v), () => {});
    },
  };
}

/* ───────────────────────────── Ground arrays ───────────────────────────── */

export function acquireGroundArrays(ace: AceRenderer, theme: ThemeId): { value: Promise<GroundArrays>; release: () => void } {
  return acquire(ace, `ground:${theme}`, () => buildGroundArrays(ace, theme), (g) => {
    g.albedo.dispose();
    g.detail.dispose();
  });
}

async function buildGroundArrays(ace: AceRenderer, theme: ThemeId): Promise<GroundArrays> {
  const { sets, slotLayer, rockSideLayer, pathLayer } = themeLayers(theme);
  const S = LAYER_SIZE;
  const layerBytes = S * S * 4;
  const albedo = new Uint8Array(layerBytes * sets.length);
  const detail = new Uint8Array(layerBytes * sets.length);
  const canvas = new OffscreenCanvas(S, S);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable for ground texture packing');

  // Start every download at once; pack in order as they land.
  const loads = sets.map((id) => {
    const base = SETS[id].base;
    const paths = [`${base}_albedo.jpg`, `${base}_rough.jpg`, `${base}_normal.jpg`, `${base}_disp.jpg`];
    return { paths, textures: paths.map((p) => ace.assets.texture(p, { color: false }).catch(() => null)) };
  });

  const pixels = async (p: Promise<{ image: unknown } | null>): Promise<Uint8ClampedArray | null> => {
    const t = await p;
    const img = t?.image as CanvasImageSource | undefined;
    if (!img) return null;
    ctx.clearRect(0, 0, S, S);
    ctx.drawImage(img, 0, 0, S, S);
    return ctx.getImageData(0, 0, S, S).data;
  };

  let warned = false;
  await ace.assets.track(`Ground (${theme})`, async (report) => {
    for (let l = 0; l < sets.length; l++) {
      const { paths, textures } = loads[l];
      const o = l * layerBytes;
      const alb = await pixels(textures[0]);
      if (!alb && !warned) {
        warned = true;
        console.warn(`Ground textures missing (${paths[0]}); run npm run assets. Using flat colors.`);
      }
      // A missing scan becomes its own mean color, so the recolor still lands on the slot's color.
      const flat = SETS[sets[l]].mean.map((v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)));
      const rough = await pixels(textures[1]);
      for (let i = 0; i < S * S; i++) {
        const k = i * 4;
        albedo[o + k] = alb ? alb[k] : flat[0];
        albedo[o + k + 1] = alb ? alb[k + 1] : flat[1];
        albedo[o + k + 2] = alb ? alb[k + 2] : flat[2];
        albedo[o + k + 3] = rough ? rough[k] : 230;
      }
      const nrm = await pixels(textures[2]);
      const disp = await pixels(textures[3]);
      for (let i = 0; i < S * S; i++) {
        const k = i * 4;
        detail[o + k] = nrm ? nrm[k] : 128;
        detail[o + k + 1] = nrm ? nrm[k + 1] : 128;
        detail[o + k + 2] = disp ? disp[k] : 128;
        detail[o + k + 3] = 255;
      }
      // The packed copy is all the GPU needs; drop the decoded images.
      for (const p of paths) ace.assets.releaseTexture(p, false);
      report((l + 1) / sets.length);
    }
  });

  const make = (data: Uint8Array, srgb: boolean) => {
    const t = new DataArrayTexture(data, S, S, sets.length);
    t.format = RGBAFormat;
    t.type = UnsignedByteType;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = Math.min(ace.quality().anisotropy, ace.three.capabilities.getMaxAnisotropy());
    t.needsUpdate = true;
    t.name = `ace-ground-${theme}-${srgb ? 'albedo' : 'detail'}`;
    return t;
  };
  return { albedo: make(albedo, true), detail: make(detail, false), sets, slotLayer, rockSideLayer, pathLayer };
}

/* ───────────────────────────── Noise ───────────────────────────── */

/** Periodic value noise on a lattice of `period` cells, sampled at u, v in [0, 1). */
function periodicNoise(seed: number, period: number): (u: number, v: number) => number {
  const rng = createRng(seed);
  const lat = new Float32Array(period * period);
  for (let i = 0; i < lat.length; i++) lat[i] = rng.next() * 2 - 1;
  return (u, v) => {
    const x = u * period;
    const y = v * period;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    let fx = x - xi;
    let fy = y - yi;
    fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    fy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const x0 = ((xi % period) + period) % period;
    const y0 = ((yi % period) + period) % period;
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    const a = lat[y0 * period + x0];
    const b = lat[y0 * period + x1];
    const c = lat[y1 * period + x0];
    const d = lat[y1 * period + x1];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

function periodicFbm(seed: number, period: number, octaves: number): (u: number, v: number) => number {
  const layers = Array.from({ length: octaves }, (_, k) => periodicNoise(seed + k * 7919, period << k));
  let norm = 0;
  for (let k = 0; k < octaves; k++) norm += 0.5 ** k;
  return (u, v) => {
    let s = 0;
    for (let k = 0; k < octaves; k++) s += layers[k](u, v) * 0.5 ** k;
    return s / norm;
  };
}

export const NOISE_SIZE = 256;

/**
 * Tileable noise, four independent bands: R period 4, G period 8, B period 16, A period 32
 * lattice cells per tile, each an fbm. Values are 0..1 around 0.5.
 */
export function acquireNoiseTexture(ace: AceRenderer): { value: Promise<DataTexture>; release: () => void } {
  return acquire(ace, 'noise', async () => {
    const N = NOISE_SIZE;
    const bands = [periodicFbm(101, 4, 4), periodicFbm(202, 8, 3), periodicFbm(303, 16, 3), periodicFbm(404, 32, 2)];
    const data = new Uint8Array(N * N * 4);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const u = x / N;
        const v = y / N;
        const o = (y * N + x) * 4;
        for (let b = 0; b < 4; b++) data[o + b] = Math.max(0, Math.min(255, Math.round(127.5 + bands[b](u, v) * 180)));
      }
    }
    const t = new DataTexture(data, N, N, RGBAFormat, UnsignedByteType);
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = NoColorSpace;
    t.needsUpdate = true;
    t.name = 'ace-terrain-noise';
    return t;
  }, (t) => t.dispose());
}

/** A tileable ripple normal map (RGB normal, OpenGL convention) for water. */
export function acquireWaterNormals(ace: AceRenderer): { value: Promise<DataTexture>; release: () => void } {
  return acquire(ace, 'water-normals', async () => {
    const N = 512;
    const h = new Float32Array(N * N);
    const waves = [periodicFbm(11, 6, 3), periodicFbm(12, 14, 3), periodicFbm(13, 30, 2)];
    const rng = createRng(77);
    // A few long crests on top of the noise read as wind ripples rather than blobs.
    const crests = Array.from({ length: 6 }, () => ({ kx: 1 + rng.int(6), ky: rng.int(5) - 2, ph: rng.next() * Math.PI * 2, a: 0.25 + rng.next() * 0.2 }));
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const u = x / N;
        const v = y / N;
        let s = waves[0](u, v) * 1.0 + waves[1](u, v) * 0.55 + waves[2](u, v) * 0.25;
        for (const c of crests) s += c.a * Math.sin(2 * Math.PI * (c.kx * u + c.ky * v) * 3 + c.ph) * 0.12;
        h[y * N + x] = s;
      }
    }
    const data = new Uint8Array(N * N * 4);
    const k = 6;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const xl = (x - 1 + N) % N;
        const xr = (x + 1) % N;
        const yd = (y - 1 + N) % N;
        const yu = (y + 1) % N;
        const dx = (h[y * N + xr] - h[y * N + xl]) * k;
        const dy = (h[yu * N + x] - h[yd * N + x]) * k;
        const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
        const o = (y * N + x) * 4;
        data[o] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
        data[o + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
        data[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
        data[o + 3] = 255;
      }
    }
    const t = new DataTexture(data, N, N, RGBAFormat, UnsignedByteType);
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = NoColorSpace;
    t.anisotropy = Math.min(4, ace.three.capabilities.getMaxAnisotropy());
    t.needsUpdate = true;
    t.name = 'ace-water-normals';
    return t;
  }, (t) => t.dispose());
}

/** Raise or lower the arrays' anisotropy after a quality change. */
export function setGroundAnisotropy(ace: AceRenderer, g: GroundArrays): void {
  const a = Math.min(ace.quality().anisotropy, ace.three.capabilities.getMaxAnisotropy());
  for (const t of [g.albedo, g.detail]) {
    if (t.anisotropy !== a) {
      t.anisotropy = a;
      t.needsUpdate = true;
    }
  }
}
