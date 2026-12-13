import type { WebGLRenderer } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssetLoadError, AssetLoader, AssetMissingError } from '../assets';
import { optionalSky } from '../environment';

const renderer = { capabilities: { getMaxAnisotropy: () => 16 } } as unknown as WebGLRenderer;

/** A body that sends some bytes and then fails, as a connection reset mid-download does. */
function cutOff(bytes: Uint8Array, total: number): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.error(new TypeError('network error'));
    },
  });
  return new Response(body, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(total) } });
}

/** One sky load through optionalSky, with what it warned. */
async function skyWith(fetchImpl: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(fetchImpl));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const loader = new AssetLoader(renderer, 4);
  const result = await optionalSky('clear', () => loader.hdri('sky/test_1k.hdr'));
  return { result, warnings: warn.mock.calls.map((c) => String(c[0])), progress: loader.progress() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('optional sky HDRI', () => {
  it('falls back when fetch rejects (offline, connection reset)', async () => {
    const { result, warnings, progress } = await skyWith(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(result).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Failed to fetch');
    // The failed download still finishes its share of the loading bar.
    expect(progress.fraction).toBe(1);
  });

  it('falls back when the connection drops partway through the file', async () => {
    const { result, warnings } = await skyWith(async () => cutOff(new TextEncoder().encode('#?RADIANCE\n'), 1 << 20));
    expect(result).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it('falls back when the file will not decode', async () => {
    const bad = new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4 +X 4\n\x01\x02');
    const { result, warnings } = await skyWith(async () => new Response(bad, { headers: { 'content-type': 'application/octet-stream' } }));
    expect(result).toBeNull();
    expect(warnings[0]).toContain('decode');
  });

  it('falls back quietly on a 404, as before', async () => {
    const { result, warnings } = await skyWith(async () => new Response('404', { status: 404 }));
    expect(result).toBeNull();
    expect(warnings[0]).toContain('missing');
  });

  it('throws an error that is not about the file', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bug = new TypeError('Cannot read properties of undefined');
    await expect(optionalSky('clear', () => Promise.reject(bug))).rejects.toBe(bug);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('AssetLoader errors', () => {
  it('reports a network failure as AssetLoadError, a 404 as AssetMissingError', async () => {
    const loader = new AssetLoader(renderer, 4);
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    const err = await loader.hdri('sky/a_1k.hdr').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AssetLoadError);
    expect((err as AssetLoadError).cause).toBeInstanceOf(TypeError);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('404', { status: 404 })));
    await expect(loader.hdri('sky/b_1k.hdr')).rejects.toBeInstanceOf(AssetMissingError);
  });

  it('does not cache a failed download: the next round start tries again', async () => {
    const loader = new AssetLoader(renderer, 4);
    const fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    vi.stubGlobal('fetch', fetch);
    await expect(loader.hdri('sky/a_1k.hdr')).rejects.toBeInstanceOf(AssetLoadError);
    await expect(loader.hdri('sky/a_1k.hdr')).rejects.toBeInstanceOf(AssetLoadError);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reports an image that will not decode as AssetLoadError', async () => {
    const loader = new AssetLoader(renderer, 4);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })));
    vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.reject(new DOMException('The source image could not be decoded.', 'InvalidStateError'))));
    await expect(loader.texture('sky/a_4k.jpg')).rejects.toBeInstanceOf(AssetLoadError);
  });
});
