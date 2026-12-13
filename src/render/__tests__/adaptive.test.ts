import { describe, expect, it } from 'vitest';
import { ADAPTIVE, ResolutionGovernor } from '../adaptive';
import { adaptivePixelRatio, aoScale, bloomScale, QUALITY } from '../quality';

const VSYNC = 1000 / 60;

/** A GPU-bound frame: fixed cost plus pixel cost, which goes with the square of the scale. */
interface Machine {
  fixedMs: number;
  pixelMs: number;
  vsync: boolean;
}

function interval(m: Machine, scale: number, jitter: number): number {
  const cost = (m.fixedMs + m.pixelMs * scale * scale) * (1 + jitter);
  return m.vsync ? Math.ceil(cost / VSYNC - 1e-9) * VSYNC : cost;
}

/** Runs the governor for `seconds` of frames. `hold(t)` says when timing matters. Returns scales over time. */
function run(g: ResolutionGovernor, m: Machine, seconds: number, hold: (tMs: number) => boolean = () => false) {
  let t = 0;
  let seed = 7;
  const trace: { t: number; scale: number }[] = [];
  const changesWhileHeld: number[] = [];
  while (t < seconds * 1000) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const jitter = ((seed / 2 ** 32) - 0.5) * 0.06;
    const dt = interval(m, g.scale, jitter);
    t += dt;
    const h = hold(t);
    const before = g.scale;
    const fromHold = g.setHold(h);
    const next = g.frame(dt);
    if (h && next !== null && next !== before) changesWhileHeld.push(t);
    if (fromHold !== null || next !== null) trace.push({ t, scale: g.scale });
  }
  return { trace, changesWhileHeld };
}

describe('ResolutionGovernor', () => {
  it('steps down until a GPU-bound 4K frame fits, then holds', () => {
    // About the forest hole at 4K on High: 4.2 ms fixed, 21.7 ms of pixels at full scale.
    const g = new ResolutionGovernor();
    const m = { fixedMs: 4.2, pixelMs: 21.7, vsync: false };
    const { trace } = run(g, m, 60);
    expect(g.scale).toBeLessThan(0.82);
    expect(g.scale).toBeGreaterThan(0.6);
    expect(interval(m, g.scale, 0)).toBeLessThan(ADAPTIVE.budgetMs * ADAPTIVE.overFactor);
    // Settled within ten seconds, and few changes after.
    const late = trace.filter((c) => c.t > 10000);
    expect(late.length).toBeLessThanOrEqual(4);
  });

  it('settles on a vsync display with rare probes', () => {
    const g = new ResolutionGovernor();
    const m = { fixedMs: 4.2, pixelMs: 21.7, vsync: true };
    const { trace } = run(g, m, 180);
    expect(interval(m, g.scale, 0)).toBeLessThanOrEqual(VSYNC + 1e-6);
    // Failed probes back off: each costs about a second and a half, and they come further and further apart.
    const late = trace.filter((c) => c.t > 10000);
    expect(late.length).toBeLessThanOrEqual(12);
    const probes = late.filter((c, i) => i > 0 && c.scale > late[i - 1].scale);
    const gaps = probes.slice(1).map((p, i) => p.t - probes[i].t);
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThan(gaps[i - 1]);
    expect(gaps[gaps.length - 1]).toBeGreaterThan(60000);
  });

  it('leaves a frame that fits alone', () => {
    const g = new ResolutionGovernor();
    const { trace } = run(g, { fixedMs: 4, pixelMs: 6, vsync: true }, 30);
    expect(trace).toEqual([]);
    expect(g.scale).toBe(1);
  });

  it('undoes a step that buys nothing on a CPU-bound frame and stays at full scale', () => {
    const g = new ResolutionGovernor();
    // 22 ms of CPU, almost nothing on pixels.
    const { trace } = run(g, { fixedMs: 22, pixelMs: 0.3, vsync: false }, 60);
    expect(g.scale).toBe(1);
    // Two steps and their undo, then a wait twice as long before each next try.
    expect(trace.length).toBeLessThanOrEqual(6);
    expect(trace.filter((c) => c.t > 40000).length).toBe(0);
  });

  it('keeps stepping down on a vsync display when the first step does not cross a refresh', () => {
    // 30 ms at full scale and 24 ms after one step: both take two refreshes.
    const g = new ResolutionGovernor();
    const m = { fixedMs: 6, pixelMs: 24, vsync: true };
    run(g, m, 30);
    expect(interval(m, g.scale, 0)).toBeLessThanOrEqual(VSYNC + 1e-6);
    expect(g.scale).toBeLessThan(0.8);
  });

  it('never changes while held, and applies the decision when the hold ends', () => {
    const g = new ResolutionGovernor();
    const m = { fixedMs: 4.2, pixelMs: 21.7, vsync: false };
    // Held for the first 6 s: the change waits.
    const { trace, changesWhileHeld } = run(g, m, 10, (t) => t < 6000);
    expect(changesWhileHeld).toEqual([]);
    expect(trace.length).toBeGreaterThan(0);
    expect(trace[0].t).toBeGreaterThanOrEqual(6000);
  });

  it('raises again when the load drops', () => {
    const g = new ResolutionGovernor();
    run(g, { fixedMs: 4.2, pixelMs: 21.7, vsync: false }, 20);
    const low = g.scale;
    expect(low).toBeLessThan(1);
    run(g, { fixedMs: 2, pixelMs: 5, vsync: true }, 60);
    expect(g.scale).toBe(1);
  });

  it('respects the floor', () => {
    const g = new ResolutionGovernor();
    g.setFloor(0.8);
    run(g, { fixedMs: 4, pixelMs: 60, vsync: false }, 30);
    expect(g.scale).toBe(0.8);
  });

  it('skips stalls and loading frames', () => {
    const g = new ResolutionGovernor();
    for (let i = 0; i < 200; i++) expect(g.frame(i % 10 === 0 ? 400 : 10)).toBeNull();
    for (let i = 0; i < 200; i++) expect(g.frame(i % 2 === 0 ? 150 : 10)).toBeNull();
    expect(g.scale).toBe(1);
  });

  it('undoes a failing probe when a hold starts', () => {
    const g = new ResolutionGovernor();
    const m = { fixedMs: 4.2, pixelMs: 21.7, vsync: true };
    run(g, m, 30);
    // Force a probe: wait in budget at the settled scale until it raises.
    let t = 0;
    const settled = g.scale;
    while (g.scale === settled && t < 200000) {
      const dt = interval(m, g.scale, 0);
      t += dt;
      g.frame(dt);
    }
    const probed = g.scale;
    expect(probed).toBeGreaterThan(settled);
    // Missed vsyncs at the probe (past the settling time, short of a full window), then the swing starts.
    for (let i = 0; i < 30; i++) expect(g.frame(2 * VSYNC)).toBeNull();
    expect(g.setHold(true)).toBe(settled);
    expect(g.scale).toBe(settled);
  });
});

describe('adaptivePixelRatio', () => {
  it('scales the capped ratio and never drops below half the device pixels', () => {
    expect(adaptivePixelRatio(1, 'high', 1, 1)).toBe(1);
    expect(adaptivePixelRatio(1, 'high', 1, 0.7)).toBeCloseTo(0.7);
    expect(adaptivePixelRatio(1, 'high', 1, 0.2)).toBe(0.5);
    // Retina on High: the cap is 1.5; half the device pixels is 1.
    expect(adaptivePixelRatio(2, 'high', 1, 1)).toBe(1.5);
    expect(adaptivePixelRatio(2, 'high', 1, 0.5)).toBe(1);
    // The user's own scale is the ceiling; the floor never rises above it.
    expect(adaptivePixelRatio(2, 'low', 0.5, 1)).toBe(0.5);
    expect(adaptivePixelRatio(2, 'low', 0.5, 0.5)).toBe(0.5);
  });
});

describe('post pixel budgets', () => {
  it('keeps High at half-resolution AO up to 1440p and holds 4K to the same budget', () => {
    expect(aoScale(QUALITY.high, 1920, 1080)).toBe(0.5);
    expect(aoScale(QUALITY.high, 2560, 1440)).toBe(0.5);
    const s = aoScale(QUALITY.high, 3840, 2160);
    expect(3840 * s * 2160 * s).toBeCloseTo(QUALITY.high.aoMaxPixels, -3);
  });
  it('gives bloom the same first mip at 1080p and 4K', () => {
    expect(bloomScale(QUALITY.high, 1920, 1080)).toBe(1);
    const k = bloomScale(QUALITY.high, 3840, 2160);
    expect(((3840 * k) / 2) * ((2160 * k) / 2)).toBeCloseTo(QUALITY.high.bloomMaxPixels, -3);
  });
});
