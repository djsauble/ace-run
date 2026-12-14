import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import type { ThemeId } from '../../core/types';
import { BABBLE, babbleLimitCurve, slowedNoiseSd } from '../ambience';
import { makeNoiseBank, WIDE_NOISE_S } from '../dsp';
import { createAudioEngine, FLIGHT_HOLD_S } from '../engine';
import { asContext, FakeBufferSource, FakeContext, FakeOscillator, FakeParam } from './fakeContext';

const SR = 48000;

type Node = { outputs: unknown[] } & Record<string, unknown>;

/** Every node reachable from the sources started since `from`. */
function graph(ctx: FakeContext, from = 0): Set<Node> {
  const seen = new Set<Node>();
  const todo = ctx.started.slice(from) as unknown as Node[];
  while (todo.length) {
    const n = todo.pop() as Node;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const o of n.outputs) if (!(o instanceof FakeParam)) todo.push(o as Node);
  }
  return seen;
}

/** Nodes that connect straight into `p`. */
const feeding = (nodes: Set<Node>, p: unknown) => [...nodes].filter((n) => n.outputs.includes(p));

function bed(theme: ThemeId) {
  const ctx = new FakeContext(SR);
  const engine = createAudioEngine({ context: asContext(ctx), seed: 3, tracks: [] });
  engine.setVolumes(1, 1, 1, 0);
  engine.unlock();
  const from = ctx.started.length;
  engine.setAmbience(theme, 0.4);
  return { ctx, engine, nodes: graph(ctx, from), started: ctx.started.slice(from) };
}

describe('forest creek babble', () => {
  it('has no oscillator at a throb rate: the beds keep only slow gusts', () => {
    for (const theme of ['forest', 'links', 'desert'] as ThemeId[]) {
      const oscs = bed(theme).started.filter((s): s is FakeOscillator => s instanceof FakeOscillator);
      expect(oscs.length, theme).toBeGreaterThan(0);
      // The old babble swept on sines at 1.3, 4.1 and 6.7 Hz; the gusts are all under 0.25 Hz.
      for (const o of oscs) expect(o.frequency.value, theme).toBeLessThan(0.25);
    }
    // The newer beds gust on band-limited noise and run no oscillator at all.
    for (const theme of ['urban', 'highlands'] as ThemeId[]) {
      expect(bed(theme).started.filter((s) => s instanceof FakeOscillator), theme).toHaveLength(0);
    }
  });

  /** The babble's centre control, from the band-pass back to the noise loop. */
  function wanderChain() {
    const { nodes } = bed('forest');
    const babble = [...nodes].find((n) => n.type === 'bandpass' && (n.frequency as FakeParam).value === BABBLE.centerHz) as Node;
    expect(babble).toBeTruthy();
    const feeds = feeding(nodes, babble.frequency);
    expect(feeds).toHaveLength(1);
    const [out] = feeds;
    const [limit] = feeding(nodes, out);
    const [into] = feeding(nodes, limit);
    const [wander] = feeding(nodes, into);
    const [control] = feeding(nodes, wander) as unknown as FakeBufferSource[];
    return { out, limit, into, wander, control };
  }

  it('wanders its centre on band-limited noise, as far as the old sines did', () => {
    const { into, wander, control } = wanderChain();
    expect(wander.type).toBe('bandpass');
    expect((wander.frequency as FakeParam).value).toBe(BABBLE.wanderHz);
    expect(control).toBeInstanceOf(FakeBufferSource);
    expect(control.loop).toBe(true);
    expect(control.playbackRate.value).toBe(BABBLE.controlRate);
    // Before the limit, the centre's SD is that of sines peaking at 260, 150 and 90 Hz.
    const gain = (into.gain as FakeParam).value;
    const sd = gain * BABBLE.wanderSpanHz * slowedNoiseSd(BABBLE.controlRate, (Math.PI / 2) * (BABBLE.wanderHz / BABBLE.wanderQ));
    expect(sd).toBeCloseTo(BABBLE.wanderSdHz, 6);
    expect(BABBLE.wanderSdHz).toBeCloseTo(221.6, 1);
  });

  it('soft-limits the centre inside the old sines\' 250 to 1250 Hz, so the band never closes', () => {
    const { out, limit } = wanderChain();
    const curve = limit.curve as Float32Array;
    expect(curve).toBe(babbleLimitCurve());
    expect(limit.oversample).toBe('none');
    const hz = (out.gain as FakeParam).value;
    expect(hz).toBe(BABBLE.wanderLimitHz);
    // Odd length, centred on zero: no offset, and the curve's ends (held for any larger input) bound it.
    const n = curve.length;
    expect(n % 2).toBe(1);
    expect(curve[(n - 1) / 2]).toBe(0);
    let lo = Infinity, hi = -Infinity;
    for (const v of curve) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    expect(BABBLE.centerHz + hz * lo).toBeGreaterThanOrEqual(250);
    expect(BABBLE.centerHz + hz * hi).toBeLessThanOrEqual(1250);
    // Smooth and rising, and small moves pass at their size: slope 1 Hz per Hz at the centre.
    for (let i = 1; i < n; i++) expect(curve[i]).toBeGreaterThan(curve[i - 1]);
    const dHz = (2 * BABBLE.wanderSpanHz) / (n - 1);
    expect((hz * (curve[(n + 1) / 2] - curve[(n - 3) / 2])) / (2 * dHz)).toBeCloseTo(1, 3);
    // The input's full scale sits past seven SDs of the wander, so the held ends are never reached.
    expect(BABBLE.wanderSpanHz / BABBLE.wanderSdHz).toBeGreaterThan(7);
  });

  it('plays a bed-length noise loop whose rate drifts, so no pass repeats the last', () => {
    const { nodes } = bed('forest');
    const babble = [...nodes].find((n) => n.type === 'bandpass' && (n.frequency as FakeParam).value === BABBLE.centerHz) as Node;
    const [water] = feeding(nodes, babble) as unknown as FakeBufferSource[];
    expect(water).toBeInstanceOf(FakeBufferSource);
    expect(water.buffer?.duration).toBeCloseTo(WIDE_NOISE_S, 3);
    expect(water.playbackRate.value).toBe(1);
    const [drift] = feeding(nodes, water.playbackRate);
    expect(drift).toBeTruthy();
    const [lp] = feeding(nodes, drift);
    expect(lp.type).toBe('lowpass');
    expect((lp.frequency as FakeParam).value).toBe(BABBLE.driftHz);
  });

  it('takes no extra draws from the bed stream, so the birds keep their times', () => {
    const ctx = new FakeContext(SR);
    const engine = createAudioEngine({ context: asContext(ctx), seed: 3, tracks: [] });
    engine.setVolumes(1, 1, 1, 0);
    engine.unlock();
    const from = ctx.started.length;
    engine.setAmbience('forest', 0.4);
    engine.pump(60);
    const starts = (ctx.started.slice(from) as FakeBufferSource[]).filter((s) => s instanceof FakeBufferSource && !s.loop).map((s) => s.startedAt);
    // The bird calls this seed scheduled before the babble changed.
    const before = [2.901831, 12.325752, 19.715317, 23.918731, 32.966464, 42.268939, 48.404359, 55.407967, 59.497356];
    expect(starts.length).toBe(before.length);
    starts.forEach((t, i) => expect(t).toBeCloseTo(before[i], 5));
  });
});

describe('looped bed noise', () => {
  it('comes round no sooner than every 15 s in any theme', () => {
    expect(WIDE_NOISE_S).toBeGreaterThanOrEqual(20);
    const bank = makeNoiseBank(asContext(new FakeContext(SR)), createRng(1));
    expect(bank.pinkWide.duration).toBeCloseTo(WIDE_NOISE_S, 3);
    expect(bank.brownWide.duration).toBeCloseTo(WIDE_NOISE_S, 3);
    expect(bank.whiteLong.duration).toBeCloseTo(WIDE_NOISE_S, 3);
    for (const theme of ['forest', 'links', 'desert', 'urban', 'highlands'] as ThemeId[]) {
      const loops = bed(theme).started.filter((s): s is FakeBufferSource => s instanceof FakeBufferSource && s.loop);
      for (const s of loops) {
        const period = (s.buffer?.duration ?? 0) / s.playbackRate.value;
        expect(period, `${theme} loop`).toBeGreaterThanOrEqual(15);
      }
    }
  });
});

describe('flight whir', () => {
  function flying() {
    const ctx = new FakeContext(SR);
    const engine = createAudioEngine({ context: asContext(ctx), seed: 3, tracks: [] });
    engine.setVolumes(1, 1, 1, 0);
    engine.unlock();
    const from = ctx.started.length;
    engine.setFlight(20, 0);
    const nodes = graph(ctx, from);
    const level = [...nodes].map((n) => n.gain as FakeParam | undefined).find((g) => g?.events.some((e) => e.type === 'target' && e.value === 0));
    return { ctx, engine, level: level as FakeParam };
  }
  const pendingFades = (p: FakeParam, now: number) => p.events.filter((e) => e.type === 'target' && e.value === 0 && e.time > now);

  it('leaves a fade waiting that each refresh pushes back', () => {
    const { ctx, engine, level } = flying();
    expect(level).toBeTruthy();
    expect(pendingFades(level, 0).map((e) => e.time)).toEqual([expect.closeTo(FLIGHT_HOLD_S, 6)]);
    ctx.currentTime = 0.1;
    engine.setFlight(22, 0);
    expect(pendingFades(level, 0.1).map((e) => e.time)).toEqual([expect.closeTo(0.1 + FLIGHT_HOLD_S, 6)]);
  });

  it('is torn down when nobody refreshes it, without a setFlight(0)', () => {
    const { ctx, engine } = flying();
    ctx.currentTime = FLIGHT_HOLD_S * 0.5;
    engine.update(0);
    expect(engine.stats().flight).toBe(true);
    ctx.currentTime = FLIGHT_HOLD_S + 1;
    engine.update(0);
    expect(engine.stats().flight).toBe(false);
  });
});

describe('debug hooks', () => {
  it('log calls, mute a layer, and solo a bus', () => {
    const { ctx, engine } = bed('forest');
    const log: string[] = [];
    engine.debug.onCall = (name, args) => log.push(`${name}:${String(args[0])}`);
    engine.play('uiMove');
    engine.setFlight(0, 0);
    engine.setAmbience('forest', 2);
    expect(log).toEqual(['play:uiMove', 'setFlight:0', 'setAmbience:forest']);
    const layers = engine.debug.layers();
    expect(Object.keys(layers)).toEqual(['wind', 'hiss', 'creekWash', 'creekBabble', 'calls']);
    engine.debug.muteLayer('creekBabble', true);
    expect((layers.creekBabble.gain as unknown as FakeParam).value).toBe(0);
    engine.debug.muted.add('uiMove');
    const n = ctx.started.length;
    engine.play('uiMove');
    expect(ctx.started.length).toBe(n);
    const buses = engine.debug.buses();
    expect(buses).not.toBeNull();
    engine.debug.solo('ambience');
    const last = (p: AudioParam) => (p as unknown as FakeParam).events.at(-1)?.value;
    expect(last((buses!.sfx as GainNode).gain)).toBe(0);
    expect(last((buses!.music as GainNode).gain)).toBe(0);
    expect(last((buses!.ambience as GainNode).gain)).toBeGreaterThan(0);
  });
});
