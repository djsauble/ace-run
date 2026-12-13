import { describe, expect, it } from 'vitest';
import { ADAPTIVE, PROBE, ProbePacer, ResolutionGovernor } from '../adaptive';
import { adaptivePixelRatio, aoScale, bloomScale, QUALITY } from '../quality';

const VSYNC = 1000 / 60;

/** A GPU-bound frame: fixed cost plus pixel cost, which goes with the square of the scale. */
interface Machine {
  fixedMs: number;
  pixelMs: number;
  vsync: boolean;
  /** When render() is called wanders by up to this much (ms) around the refresh, as on a real 60 Hz display. */
  callJitterMs?: number;
  /** The GPU's time for each frame is reported (EXT_disjoint_timer_query), times this factor (a timer that misreports). */
  gpuTimer?: number;
  /** Frames are probed, paced as the renderer paces them: CPU issue (ms) plus the GPU work, timed to done. */
  probeIssueMs?: number;
  /** A probe also waits this long (ms) for other work queued on a shared GPU. */
  probeQueueMs?: number;
}

function interval(m: Machine, scale: number, jitter: number): number {
  const cost = (m.fixedMs + m.pixelMs * scale * scale) * (1 + jitter);
  return m.vsync ? Math.ceil(cost / VSYNC - 1e-9) * VSYNC : cost;
}

/** Each governor's probe pacer and clock, kept across runs as the renderer keeps them. */
const sims = new WeakMap<ResolutionGovernor, { pacer: ProbePacer; clock: number }>();
function sim(g: ResolutionGovernor) {
  let s = sims.get(g);
  if (!s) sims.set(g, (s = { pacer: new ProbePacer(), clock: 0 }));
  return s;
}

/**
 * Runs the governor for `seconds` of frames, or until `until` says stop. `hold(t)` says when timing
 * matters. Returns scales over time, when it stopped, and when probes ran (all from this run's start).
 */
function run(
  g: ResolutionGovernor,
  m: Machine,
  seconds: number,
  hold: (tMs: number) => boolean = () => false,
  until: (g: ResolutionGovernor) => boolean = () => false,
) {
  const s = sim(g);
  const start = s.clock;
  let t = 0;
  let seed = 7;
  let late = 0;
  const trace: { t: number; scale: number }[] = [];
  const changesWhileHeld: number[] = [];
  const probes: number[] = [];
  const result = (stoppedAt: number) => {
    s.clock = start + t;
    return { trace, changesWhileHeld, probes, stoppedAt };
  };
  while (t < seconds * 1000) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u = seed / 2 ** 32;
    const dt = interval(m, g.scale, (u - 0.5) * 0.06);
    t += dt;
    // A call that comes late lengthens this interval and shortens the next.
    const wander = ((u * 7919) % 1) * (m.callJitterMs ?? 0);
    const seen = dt + wander - late;
    late = wander;
    const h = hold(t);
    const before = g.scale;
    s.pacer.setHold(h, start + t);
    const fromHold = g.setHold(h);
    const next = g.frame(seen);
    if (m.gpuTimer) g.frameWork((m.fixedMs + m.pixelMs * g.scale * g.scale) * m.gpuTimer, g.epoch);
    if (m.probeIssueMs !== undefined && g.wantsProbe && s.pacer.due(start + t)) {
      const ms = m.probeIssueMs + (m.probeQueueMs ?? 0) + m.fixedMs + m.pixelMs * g.scale * g.scale;
      g.frameProbe(ms, g.epoch);
      s.pacer.probed(start + t, ms, seen);
      probes.push(t);
    }
    if (h && next !== null && next !== before) changesWhileHeld.push(t);
    if (fromHold !== null || next !== null) trace.push({ t, scale: g.scale });
    if (until(g)) return result(t);
  }
  return result(Infinity);
}

/** Seconds of frames until the scale first reaches 1, or Infinity. */
function secondsToFull(g: ResolutionGovernor, m: Machine, limit: number): number {
  return run(g, m, limit, undefined, (x) => x.scale === 1).stoppedAt / 1000;
}

/** Steps down under a 4K-sized load on a vsync display, as when a big window shrinks or another job lets go of the GPU. */
function loaded(measure: Pick<Machine, 'gpuTimer' | 'probeIssueMs'> = {}): ResolutionGovernor {
  const g = new ResolutionGovernor();
  run(g, { fixedMs: 4.2, pixelMs: 30, vsync: true, callJitterMs: 3, ...measure }, 20);
  expect(g.scale).toBeLessThan(0.75);
  return g;
}

/** The same scene with the load gone: about the forest hole at 1080p. */
const LIGHT = { fixedMs: 4.2, pixelMs: 5.4 };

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

  it('returns to full scale within seconds on a 60 Hz display whose frame intervals jitter', () => {
    // render() is called up to 3 ms off the refresh: a window's p90 reads 18-19 ms with plenty of room.
    const g = loaded();
    const m = { ...LIGHT, vsync: true, callJitterMs: 3 };
    run(g, m, 1.5);
    // What the old raise test (p90 within 1.05 budgets) never passed.
    expect(g.last!.p90).toBeGreaterThan(ADAPTIVE.budgetMs * ADAPTIVE.roomFactor);
    expect(secondsToFull(g, m, 30)).toBeLessThan(10);
  });

  it('returns sooner when the GPU times its own work', () => {
    const g = loaded({ gpuTimer: 1 });
    expect(secondsToFull(g, { ...LIGHT, vsync: true, callJitterMs: 3, gpuTimer: 1 }, 30)).toBeLessThan(4);
  });

  it('returns sooner when frames are not held to the display (frame-rate limit off)', () => {
    const g = loaded();
    expect(secondsToFull(g, { ...LIGHT, vsync: false }, 30)).toBeLessThan(4);
  });

  it('returns sooner with a timed probe where there is no GPU timer', () => {
    const g = loaded({ probeIssueMs: 2 });
    // A probe also pays the CPU's issue time: 2 ms.
    expect(secondsToFull(g, { ...LIGHT, vsync: true, callJitterMs: 3, probeIssueMs: 2 }, 30)).toBeLessThan(4);
  });

  it('settles as well with probes as without on a GPU-bound vsync display', () => {
    const m = { fixedMs: 4.2, pixelMs: 21.7, vsync: true, callJitterMs: 3, probeIssueMs: 2 };
    const g = new ResolutionGovernor();
    run(g, m, 30);
    expect(interval(m, g.scale, 0)).toBeLessThanOrEqual(VSYNC + 1e-6);
    const { trace } = run(g, m, 60);
    expect(trace.filter((c) => c.scale > g.scale).length).toBeLessThanOrEqual(3);
  });

  it('does not believe a GPU timer that reports more than the frames take', () => {
    // ANGLE on Metal reports queueing: two to three frames' worth.
    const g = loaded();
    const m = { ...LIGHT, vsync: true, gpuTimer: 3 };
    run(g, m, 3);
    expect(g.last!.work).toBeNull();
    // It falls back to probing, which still gets there.
    expect(secondsToFull(g, m, 30)).toBeLessThan(10);
  });

  it('does not raise into dropped frames on a 60 Hz display', () => {
    // 13.9 ms at 0.67; a step to 0.8 costs 18 ms and misses every other refresh.
    const g = new ResolutionGovernor();
    const m = { fixedMs: 4.2, pixelMs: 21.7, vsync: true, callJitterMs: 3 };
    run(g, m, 30);
    const settled = g.scale;
    expect(interval(m, settled, 0)).toBeLessThanOrEqual(VSYNC + 1e-6);
    // Over the next minute, at most three failed probes, each about a window long.
    const { trace } = run(g, m, 60);
    expect(trace.filter((c) => c.scale > settled).length).toBeLessThanOrEqual(3);
    expect(g.scale).toBe(settled);
  });

  it('never changes during a hold on the way back up', () => {
    const g = loaded();
    // Swings of 2.5 s every 6 s while the scale recovers.
    const { trace, changesWhileHeld } = run(g, { ...LIGHT, vsync: true, callJitterMs: 3 }, 40, (t) => t % 6000 > 3500);
    expect(changesWhileHeld).toEqual([]);
    expect(g.scale).toBe(1);
    for (const c of trace) expect(c.t % 6000 > 3500 && c.t % 6000 < 5990).toBe(false);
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

describe('ProbePacer', () => {
  const OVER = 40;
  const IN = 10;

  it('backs off over-budget probes, doubling to a minute', () => {
    const p = new ProbePacer();
    const at: number[] = [];
    for (let t = 0; t < 400000; t += VSYNC) {
      if (!p.due(t)) continue;
      at.push(t);
      p.probed(t, OVER, VSYNC);
    }
    const gaps = at.slice(1).map((x, i) => Math.round((x - at[i]) / 1000));
    expect(gaps.slice(0, 8)).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);
    // The old pacing stopped doubling at 4 s: about a hundred stalls in these 400 s.
    expect(at.length).toBeLessThanOrEqual(12);
  });

  it('starts the backoff over only after several probes in budget in a row', () => {
    const p = new ProbePacer();
    let t = 0;
    const probe = (ms: number) => {
      expect(p.due(t)).toBe(true);
      p.probed(t, ms, VSYNC);
    };
    for (let i = 0; i < 7; i++) {
      probe(OVER);
      t += p.backoff;
    }
    expect(p.backoff).toBe(PROBE.backoffMaxMs);
    // One in budget between bursts of other work changes nothing: the next over budget waits a minute.
    probe(IN);
    t += PROBE.everyMs;
    probe(OVER);
    expect(p.due(t + PROBE.backoffMaxMs - 1)).toBe(false);
    t += PROBE.backoffMaxMs;
    for (let i = 0; i < PROBE.resetAfter; i++) {
      probe(IN);
      t += PROBE.everyMs;
    }
    probe(OVER);
    expect(p.backoff).toBe(PROBE.backoffMs);
    expect(p.due(t + PROBE.backoffMs)).toBe(true);
    // New conditions (a resize, a new tier) start it over at once.
    p.reset();
    expect(p.due(t + PROBE.everyMs)).toBe(true);
  });

  it('keeps quiet for a while after a hold ends', () => {
    const p = new ProbePacer();
    expect(p.due(0)).toBe(true);
    p.setHold(true, 1000);
    expect(p.due(1500)).toBe(false);
    p.setHold(false, 3500);
    expect(p.due(3500 + PROBE.quietAfterHoldMs - 1)).toBe(false);
    // The director says "not held" every frame; that does not stretch the quiet.
    p.setHold(false, 5000);
    expect(p.due(3500 + PROBE.quietAfterHoldMs)).toBe(true);
  });

  it('keeps probes out of the flight and rare on a busy shared GPU', () => {
    // High at a large size, with other work queued on the GPU: a probe waits 25 ms on top of the frame.
    const m = { fixedMs: 4.2, pixelMs: 21.7, vsync: true, callJitterMs: 3, probeIssueMs: 2, probeQueueMs: 25 };
    // A throw every 25 s: aim, then held from the first press to half a second into a 7 s flight.
    const CYCLE = 25000;
    const PRESS = 15000;
    const FLIGHT = 17000;
    const RELEASE = FLIGHT + 500;
    const LANDS = FLIGHT + 7000;
    const g = new ResolutionGovernor();
    const { probes } = run(g, m, 600, (t) => t % CYCLE >= PRESS && t % CYCLE < RELEASE);
    expect(interval(m, g.scale, 0)).toBeLessThanOrEqual(VSYNC + 1e-6);
    expect(probes.length).toBeGreaterThan(0);
    for (const t of probes) {
      const c = t % CYCLE;
      expect(c >= FLIGHT && c < LANDS).toBe(false);
      // Nor in the quiet after the release, which runs on into the next aim.
      if (t < RELEASE) continue;
      const sinceRelease = c >= RELEASE ? c - RELEASE : c + CYCLE - RELEASE;
      expect(sinceRelease).toBeGreaterThanOrEqual(PROBE.quietAfterHoldMs);
    }
    // Ten minutes: the first few seconds of backoff, then about one a minute.
    expect(probes.length).toBeLessThanOrEqual(16);
  });

  it('still returns to full scale when a busy GPU frees up, without probes to say so', () => {
    const busy = { fixedMs: 4.2, pixelMs: 21.7, vsync: true, callJitterMs: 3, probeIssueMs: 2, probeQueueMs: 25 };
    const g = new ResolutionGovernor();
    run(g, busy, 120);
    expect(g.scale).toBeLessThan(0.75);
    expect(sim(g).pacer.backoff).toBe(PROBE.backoffMaxMs);
    // Probes wait out the backoff; raises go by the governor's own blind probes meanwhile.
    expect(secondsToFull(g, { ...LIGHT, vsync: true, callJitterMs: 3, probeIssueMs: 2 }, 60)).toBeLessThan(20);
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
