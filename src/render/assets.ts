/**
 * Cached loaders for textures, texture sets, and HDRIs, with progress the app can show.
 *
 * Paths are relative to `public/assets/` ("ground/forest_floor_albedo.jpg"). Absolute URLs pass
 * through. `tools/fetch-assets.mjs` writes the files; see its header for the manifest format and
 * the texture set naming (`<base>_albedo.jpg`, `<base>_normal.jpg`, `<base>_rough.jpg`, ...).
 *
 * Images decode off the main thread with createImageBitmap, flipped so that UVs follow the usual
 * three.js convention (v = 1 at the top of the image). Color maps get sRGB, data maps stay linear.
 */
import {
  ClampToEdgeWrapping,
  FloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  MirroredRepeatWrapping,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  type Wrapping,
  type WebGLRenderer,
} from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

/** Thrown when an asset is absent (404, or the dev server's HTML fallback). */
export class AssetMissingError extends Error {
  constructor(readonly url: string, reason: string) {
    super(`Asset missing: ${url} (${reason})`);
    this.name = 'AssetMissingError';
  }
}

/**
 * Thrown when an asset is there but could not be had: the network failed (fetch's TypeError, a
 * connection reset mid-download) or the bytes would not decode. Kept apart from a bug in our own
 * code, which can also be a TypeError, so callers with a fallback catch only this.
 */
export class AssetLoadError extends Error {
  constructor(readonly url: string, reason: string, options?: { cause?: unknown }) {
    super(`Could not load ${url} (${reason})`, options);
    this.name = 'AssetLoadError';
  }
}

/** True for an asset that is missing or could not be fetched or decoded: what an optional asset's fallback covers. */
export function isAssetUnavailable(err: unknown): err is AssetMissingError | AssetLoadError {
  return err instanceof AssetMissingError || err instanceof AssetLoadError;
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function assetUrl(path: string): string {
  if (/^(https?:|data:|blob:|\/)/.test(path)) return path;
  return `${import.meta.env.BASE_URL}assets/${path}`;
}

export type WrapMode = 'repeat' | 'clamp' | 'mirror';

export interface TextureOptions {
  /** True for color (albedo) maps, which load as sRGB. False for normal, roughness, AO, masks. Default true. */
  color?: boolean;
  /** Default 'repeat', since ground and bark tile. A pair sets S and T apart. */
  wrap?: WrapMode | [WrapMode, WrapMode];
  /** UV repeat. When given, the call returns a clone that shares the GPU image with the cached texture. */
  repeat?: number | [number, number];
  /** Anisotropic filtering. Defaults to the active quality tier, clamped to the GPU limit. */
  anisotropy?: number;
}

export interface TextureSet {
  albedo: Texture;
  normal: Texture | null;
  roughness: Texture | null;
  ao: Texture | null;
}

export interface TextureSetOptions {
  /** Which maps to load beside albedo. Default ['normal', 'rough']. */
  maps?: ('normal' | 'rough' | 'ao')[];
  wrap?: TextureOptions['wrap'];
  repeat?: TextureOptions['repeat'];
  anisotropy?: number;
}

/** A decoded equirectangular HDR. RGBA floats, row 0 is the top of the image (the zenith). */
export interface HdriData {
  url: string;
  width: number;
  height: number;
  data: Float32Array;
}

export interface LoadProgress {
  /** Tasks finished, including failed ones. */
  done: number;
  total: number;
  /** 0..1, counting bytes of tasks still in flight. 1 when nothing is pending. */
  fraction: number;
  /** Label of a task still running, or null. */
  current: string | null;
}

interface Task {
  label: string;
  /** 0..1 */
  part: number;
  finished: boolean;
}

const SET_SUFFIX = { normal: '_normal.jpg', rough: '_rough.jpg', ao: '_ao.jpg' } as const;

export class AssetLoader {
  private textures = new Map<string, Promise<Texture>>();
  private loaded = new Set<Texture>();
  private hdris = new Map<string, Promise<HdriData>>();
  private tasks: Task[] = [];
  private listeners = new Set<(p: LoadProgress) => void>();
  private maxAnisotropy: number;
  private defaultAnisotropy: number;
  private disposed = false;

  constructor(renderer: WebGLRenderer, anisotropy: number) {
    this.maxAnisotropy = Math.max(1, renderer.capabilities.getMaxAnisotropy());
    this.defaultAnisotropy = Math.min(anisotropy, this.maxAnisotropy);
  }

  /** Textures that have finished loading. The renderer walks them after a lost context comes back. */
  loadedTextures(): Texture[] {
    return [...this.loaded];
  }

  /** Called by the renderer on a quality change. Updates cached textures that use the default. */
  setDefaultAnisotropy(n: number): void {
    const next = Math.min(Math.max(1, n), this.maxAnisotropy);
    if (next === this.defaultAnisotropy) return;
    this.defaultAnisotropy = next;
    for (const p of this.textures.values()) {
      p.then((t) => {
        if (t.userData.aceDefaultAniso) {
          t.anisotropy = next;
          t.needsUpdate = true;
        }
      }, () => {});
    }
  }

  /** A cached texture. Concurrent and repeated calls share one download and one GPU upload. */
  async texture(path: string, opts: TextureOptions = {}): Promise<Texture> {
    const url = assetUrl(path);
    const color = opts.color ?? true;
    const key = `${url}|${color ? 'srgb' : 'linear'}`;
    let p = this.textures.get(key);
    if (!p) {
      p = this.track(path, (report) => this.loadTexture(url, color, report));
      this.textures.set(key, p);
      // A failed load should not poison the cache.
      p.catch(() => this.textures.delete(key));
    }
    const base = await p;
    applyWrap(base, opts.wrap ?? 'repeat');
    if (opts.anisotropy !== undefined) {
      base.anisotropy = Math.min(opts.anisotropy, this.maxAnisotropy);
      base.userData.aceDefaultAniso = false;
    }
    if (opts.repeat === undefined) return base;
    const t = base.clone();
    const [rx, ry] = typeof opts.repeat === 'number' ? [opts.repeat, opts.repeat] : opts.repeat;
    t.repeat.set(rx, ry);
    t.needsUpdate = true;
    return t;
  }

  /**
   * Loads `<base>_albedo.jpg` plus the requested data maps (`_normal.jpg`, `_rough.jpg`, `_ao.jpg`).
   * A missing data map comes back null; a missing albedo rejects.
   */
  async textureSet(base: string, opts: TextureSetOptions = {}): Promise<TextureSet> {
    const maps = opts.maps ?? ['normal', 'rough'];
    const common = { wrap: opts.wrap, repeat: opts.repeat, anisotropy: opts.anisotropy };
    const data = (kind: 'normal' | 'rough' | 'ao') =>
      maps.includes(kind) ? this.texture(base + SET_SUFFIX[kind], { ...common, color: false }).catch(() => null) : Promise.resolve(null);
    const [albedo, normal, roughness, ao] = await Promise.all([
      this.texture(`${base}_albedo.jpg`, { ...common, color: true }),
      data('normal'),
      data('rough'),
      data('ao'),
    ]);
    return { albedo, normal, roughness, ao };
  }

  /** A cached, decoded Radiance .hdr. The caller makes its own GPU texture from the floats. */
  hdri(path: string): Promise<HdriData> {
    const url = assetUrl(path);
    let p = this.hdris.get(url);
    if (!p) {
      p = this.track(path, async (report) => {
        const buf = await fetchBytes(url, report);
        const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(2, buf.byteLength)));
        if (head !== '#?') throw new AssetMissingError(url, 'not a Radiance HDR');
        let parsed: ReturnType<HDRLoader['parse']>;
        try {
          parsed = new HDRLoader().setDataType(FloatType).parse(buf);
        } catch (err) {
          // A truncated or damaged file: HDRLoader throws on bad headers and short scanlines.
          throw new AssetLoadError(url, `could not decode: ${reasonOf(err)}`, { cause: err });
        }
        // A short file with flat scanlines parses without complaint into too few pixels.
        if (!parsed.width || !parsed.height || !(parsed.data instanceof Float32Array) || parsed.data.length < parsed.width * parsed.height * 4) {
          throw new AssetLoadError(url, 'could not decode: too short');
        }
        return { url, width: parsed.width, height: parsed.height, data: parsed.data };
      });
      this.hdris.set(url, p);
      p.catch(() => this.hdris.delete(url));
    }
    return p;
  }

  /** Forget a cached HDRI's floats. Textures made from it belong to the caller. */
  releaseHdri(path: string): void {
    this.hdris.delete(assetUrl(path));
  }

  /** Dispose a cached texture's GPU copy and forget it. Clones made with `repeat` must be disposed by their owner. */
  releaseTexture(path: string, color = true): void {
    const key = `${assetUrl(path)}|${color ? 'srgb' : 'linear'}`;
    const p = this.textures.get(key);
    if (!p) return;
    this.textures.delete(key);
    p.then((t) => disposeTexture(t), () => {});
  }

  /**
   * Add your own async work (tree generation, shader warm-up) to the progress the app shows.
   * `report(0..1)` may be called while it runs.
   */
  track<T>(label: string, work: (report: (part: number) => void) => Promise<T>): Promise<T> {
    const task: Task = { label, part: 0, finished: false };
    this.tasks.push(task);
    this.emit();
    const report = (part: number) => {
      task.part = Math.min(1, Math.max(0, part));
      this.emit();
    };
    const finish = () => {
      task.finished = true;
      task.part = 1;
      this.emit();
    };
    let run: Promise<T>;
    try {
      run = work(report);
    } catch (err) {
      run = Promise.reject(err);
    }
    return run.then(
      (v) => {
        finish();
        return v;
      },
      (err) => {
        finish();
        throw err;
      },
    );
  }

  progress(): LoadProgress {
    let done = 0;
    let sum = 0;
    let current: string | null = null;
    for (const t of this.tasks) {
      if (t.finished) done++;
      else if (current === null) current = t.label;
      sum += t.finished ? 1 : t.part;
    }
    const total = this.tasks.length;
    return { done, total, fraction: total === 0 ? 1 : sum / total, current };
  }

  /** Start a fresh progress count, for example when a new course starts loading. Cached assets stay. */
  resetProgress(): void {
    this.tasks = this.tasks.filter((t) => !t.finished);
    this.emit();
  }

  /** Listen for progress. Returns an unsubscribe function. */
  onProgress(cb: (p: LoadProgress) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  dispose(): void {
    this.disposed = true;
    for (const p of this.textures.values()) p.then((t) => disposeTexture(t), () => {});
    this.textures.clear();
    this.hdris.clear();
    this.listeners.clear();
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const p = this.progress();
    for (const cb of this.listeners) cb(p);
  }

  private async loadTexture(url: string, color: boolean, report: (part: number) => void): Promise<Texture> {
    const buf = await fetchBytes(url, report);
    const blob = new Blob([buf]);
    // Browser color management would alter normal and roughness values.
    const bitmap = await createImageBitmap(blob, {
      imageOrientation: 'flipY',
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    }).catch((err: unknown) => {
      throw new AssetLoadError(url, `could not decode: ${reasonOf(err)}`, { cause: err });
    });
    if (this.disposed) {
      bitmap.close();
      throw new Error('AssetLoader disposed');
    }
    const t = new Texture(bitmap);
    t.name = url;
    // The bitmap is already flipped; WebGL ignores UNPACK_FLIP_Y for ImageBitmap.
    t.flipY = false;
    t.colorSpace = color ? SRGBColorSpace : NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = this.defaultAnisotropy;
    t.userData.aceDefaultAniso = true;
    applyWrap(t, 'repeat');
    t.needsUpdate = true;
    this.loaded.add(t);
    t.addEventListener('dispose', () => this.loaded.delete(t));
    return t;
  }
}

function toWrapping(mode: WrapMode): Wrapping {
  return mode === 'clamp' ? ClampToEdgeWrapping : mode === 'mirror' ? MirroredRepeatWrapping : RepeatWrapping;
}

function applyWrap(t: Texture, wrap: WrapMode | [WrapMode, WrapMode]): void {
  const [s, u] = Array.isArray(wrap) ? wrap : [wrap, wrap];
  const ws = toWrapping(s);
  const wt = toWrapping(u);
  if (t.wrapS !== ws || t.wrapT !== wt) {
    t.wrapS = ws;
    t.wrapT = wt;
    t.needsUpdate = true;
  }
}

function disposeTexture(t: Texture): void {
  t.dispose();
  const img = t.image as { close?: () => void } | null;
  img?.close?.();
}

/**
 * Fetch with byte progress. Treats a 404 or an HTML answer (the dev server's SPA fallback) as
 * missing, and a network failure, before or during the body, as an AssetLoadError.
 */
async function fetchBytes(url: string, report: (part: number) => void): Promise<ArrayBuffer> {
  const res = await net(url, fetch(url));
  if (!res.ok) throw new AssetMissingError(url, `HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html')) throw new AssetMissingError(url, 'got HTML');
  const total = Number(res.headers.get('content-length') ?? 0);
  if (!res.body || !total) {
    const buf = await net(url, res.arrayBuffer());
    report(1);
    return buf;
  }
  const reader = res.body.getReader();
  const out = new Uint8Array(total);
  let got = 0;
  for (;;) {
    const { done, value } = await net(url, reader.read());
    if (done) break;
    if (got + value.length > out.length) {
      // Compressed transfer: the header counted encoded bytes. Fall back to growing.
      const bigger = new Uint8Array(Math.max(out.length * 2, got + value.length));
      bigger.set(out.subarray(0, got));
      return finishGrowing(url, reader, bigger, got, value, report);
    }
    out.set(value, got);
    got += value.length;
    report(got / total);
  }
  report(1);
  return out.buffer.slice(0, got) as ArrayBuffer;
}

/**
 * Only the network steps are wrapped: fetch and body reads reject with a TypeError (or an
 * AbortError), and a TypeError from anywhere else is a bug that should not pass for a lost download.
 */
function net<T>(url: string, step: Promise<T>): Promise<T> {
  return step.catch((err: unknown) => {
    throw new AssetLoadError(url, reasonOf(err), { cause: err });
  });
}

async function finishGrowing(
  url: string,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  buf: Uint8Array,
  got: number,
  pending: Uint8Array,
  report: (part: number) => void,
): Promise<ArrayBuffer> {
  let out = buf;
  let chunk: Uint8Array | undefined = pending;
  while (chunk) {
    if (got + chunk.length > out.length) {
      const bigger = new Uint8Array(Math.max(out.length * 2, got + chunk.length));
      bigger.set(out.subarray(0, got));
      out = bigger;
    }
    out.set(chunk, got);
    got += chunk.length;
    const next = await net(url, reader.read());
    chunk = next.done ? undefined : next.value;
  }
  report(1);
  return out.buffer.slice(0, got) as ArrayBuffer;
}
