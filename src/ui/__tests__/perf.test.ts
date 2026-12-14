import { describe, expect, it } from 'vitest';
import { PERF_LINES, perfLines, perfReport, shortGpu, summarizeFrames, type PerfSample } from '../perf';

function ringOf(values: number[], size = 240): { ring: Float64Array; count: number; next: number } {
  const ring = new Float64Array(size);
  let next = 0;
  let count = 0;
  for (const v of values) {
    ring[next] = v;
    next = (next + 1) % size;
    count = Math.min(size, count + 1);
  }
  return { ring, count, next };
}

const scratch = new Float64Array(240);

describe('performance overlay: frame figures', () => {
  it('reads 60 fps and 16.7 ms from steady 60 Hz frames', () => {
    const { ring, count, next } = ringOf(Array(120).fill(1000 / 60));
    const f = summarizeFrames(ring, count, next, 1000, scratch);
    expect(f.n).toBe(60);
    expect(f.fps).toBeCloseTo(60, 5);
    expect(f.p50).toBeCloseTo(16.67, 2);
    expect(f.p95).toBeCloseTo(16.67, 2);
  });

  it('covers only the last second, newest first, across the ring’s wrap', () => {
    // Two seconds of 30 Hz, then a second of 60 Hz: only the 60 Hz frames count.
    const { ring, count, next } = ringOf([...Array(60).fill(1000 / 30), ...Array(60).fill(1000 / 60)], 100);
    const f = summarizeFrames(ring, count, next, 1000, scratch);
    expect(f.n).toBe(60);
    expect(f.fps).toBeCloseTo(60, 5);
  });

  it('puts a few long frames in p95 but not p50', () => {
    const iv = Array(57).fill(16).concat([40, 40, 40]);
    const { ring, count, next } = ringOf(iv);
    const f = summarizeFrames(ring, count, next, 1000, scratch);
    expect(f.p50).toBe(16);
    expect(f.p95).toBe(40);
  });

  it('says nothing from an empty ring', () => {
    expect(summarizeFrames(new Float64Array(8), 0, 0, 1000, scratch)).toEqual({ fps: 0, p50: 0, p95: 0, n: 0 });
  });
});

const SAMPLE: PerfSample = {
  frames: { fps: 59.8, p50: 16.6, p95: 18.4, n: 60 },
  render: { w: 2496, h: 1404, maxW: 3840, maxH: 2160, scale: 0.65, adaptive: true },
  quality: 'high',
  halfRate: false,
  gpuMs: { p50: 8.1, p95: 12.04 },
  drawCalls: 302,
  triangles: 1234567,
  gpu: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)',
  window: { w: 1920, h: 1080, dpr: 2, screenW: 3840, screenH: 2160 },
  input: { name: 'Controller 1', label: 'Xbox Wireless Controller', dating: 'poll times' },
  pad: { stampMovesAlone: false, last: 'stamp', intervalMs: 4 },
};

describe('performance overlay: text', () => {
  it('shows every figure the owner asked for, in fixed lines', () => {
    const lines = perfLines(SAMPLE);
    expect(lines).toHaveLength(PERF_LINES);
    expect(lines).toEqual([
      '60 fps · 16.6 ms p50 · 18.4 ms p95',
      'GPU work 8.1 ms p50 · 12.0 ms p95',
      'Render 2496×1404 of 3840×2160, 65%',
      'High · adaptive on · half rate off',
      '302 draw calls · 1.2M triangles',
      'GPU NVIDIA GeForce RTX 3070 Direct3D11',
      'Window 1920×1080 at 2× pixels',
      'Controller 1, Xbox · poll times',
      'Pad press at its stamp, polls 4.0 ms',
    ]);
  });

  it('says what a pad press is dated by and how often the pad polls, and nothing for the keyboard', () => {
    const line = (pad: PerfSample['pad']) => perfLines({ ...SAMPLE, pad })[8];
    expect(line({ stampMovesAlone: false, last: null, intervalMs: NaN })).toBe('Pad press at its stamp, polls unknown');
    expect(line({ stampMovesAlone: true, last: 'reads', intervalMs: 4 })).toBe('Pad press between reads (stamp moves without input), polls 4.0 ms');
    // Not marked, but its last press had no usable stamp.
    expect(line({ stampMovesAlone: false, last: 'reads', intervalMs: NaN })).toBe('Pad press between reads, polls unknown');
    expect(line(null)).toBe('');
    const copy = (pad: PerfSample['pad']) => perfReport({ ...SAMPLE, pad }, 'UA', 'now').split('\n').find((l) => l.startsWith('Pad timing:'));
    expect(copy({ stampMovesAlone: true, last: null, intervalMs: NaN })).toBe('Pad timing: press dated between reads (stamp moves without input), polling interval unknown');
    expect(copy(null)).toBe('Pad timing: no pad');
  });

  it('keeps each line in its place when the renderer has not started', () => {
    const lines = perfLines({ ...SAMPLE, render: null, halfRate: null, gpuMs: null, drawCalls: null, triangles: null, gpu: null });
    expect(lines).toHaveLength(PERF_LINES);
    expect(lines[1]).toBe('');
    expect(lines[2]).toBe('Renderer not started.');
    expect(lines[3]).toBe('High · adaptive unknown · half rate unknown');
    expect(lines[4]).toBe('');
    // The GPU's name stays sixth, where the stylesheet gives it two lines.
    expect(lines[5]).toBe('GPU not known yet');
  });

  it('cuts ANGLE’s wrapper from the GPU name on screen', () => {
    expect(shortGpu('ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(
      'NVIDIA GeForce RTX 3070 Direct3D11',
    );
    expect(shortGpu('ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(
      'Intel(R) UHD Graphics 620 Direct3D11',
    );
    expect(shortGpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)')).toBe('Apple M4 Pro');
    expect(shortGpu('Mali-G78')).toBe('Mali-G78');
  });

  it('copies a few plain lines with the full GPU name and the browser', () => {
    const text = perfReport(SAMPLE, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131', '2026-12-12T00:00:00.000Z');
    const lines = text.split('\n');
    expect(lines.length).toBe(10);
    expect(text).toContain('59.8 fps, p50 16.6 ms, p95 18.4 ms');
    expect(text).toContain('GPU work: p50 8.1 ms, p95 12.0 ms');
    expect(text).toContain('2496x1404 of 3840x2160, scale 0.65, adaptive on, half rate off');
    expect(text).toContain('302 draw calls, 1234567 triangles');
    expect(text).toContain('GPU: ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)');
    expect(text).toContain('device pixel ratio 2, screen 3840x2160');
    expect(text).toContain('Controller 1 (Xbox Wireless Controller), presses dated by poll times');
    expect(text).toContain('Pad timing: press dated at its stamp, polling interval 4.0 ms');
    expect(lines[9]).toBe('Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131');
  });
});
