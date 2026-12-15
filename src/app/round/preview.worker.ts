/**
 * Preview flights off the main thread. A long roller can take 20 ms or more to simulate, and aim
 * input must never wait on that. Hole worlds and wind fields are deterministic, so this worker
 * builds its own copies from ids and seeds. The power tick for a setup the caddie did not pick is
 * solved here too, before its preview flies. Real throws run here as well, so the release frame
 * does not pay 3-5 ms and several megabytes of garbage for them; the same code on the same inputs
 * gives the same flight as the main thread.
 */
/// <reference lib="webworker" />
import type { FlightPrediction, HoleWorld, WindField } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { discById, golferById } from '../../data';
import { createWindField, predictFlight } from '../../physics';
import { RangeSearch } from '../../physics/solvePower';
import { STILL_AIR } from '../../physics/wind';
import { holePieces, holePiecesTransfer } from '../../render/holePieces';
import { groundData, groundTransfer } from '../../render/terrain/groundData';
import { splatData } from '../../render/terrain/splatData';
import { horizonData } from '../../render/terrain/horizon';
import { loadAi, warmCaddieFor } from './caddie';
import { planTurn } from './plan';
import type { PreviewReply, PreviewRequest, WindSpec } from './previewProtocol';
import { simulateThrowJob, tickSearch } from './throwJob';

declare const self: DedicatedWorkerGlobalScope;

let worldKey = '';
let world: HoleWorld | null = null;
const winds = new Map<string, WindField>();

function worldFor(courseId: string, hole: number): HoleWorld {
  const key = `${courseId}#${hole}`;
  if (key !== worldKey || !world) {
    world = buildHoleWorld(courseById(courseId), hole);
    worldKey = key;
    winds.clear();
  }
  return world;
}

function windKey(s: WindSpec): string {
  return `${s.seed}|${s.scale}|${s.state.heading}|${s.state.speed}|${s.state.gust}`;
}

function windFor(w: HoleWorld, s: WindSpec | null): WindField | null {
  if (!s) return null;
  const k = windKey(s);
  let f = winds.get(k);
  if (!f) {
    f = createWindField(s.state, w, s.seed, s.scale);
    winds.set(k, f);
  }
  return f;
}

function post(msg: PreviewReply, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

// The caddie and the bots load once; plans wait for them, and every message after keeps its order.
const ai = loadAi();
let queue: Promise<void> = Promise.resolve();

self.onmessage = (ev: MessageEvent<PreviewRequest>) => {
  const m = ev.data;
  if (m.kind === 'plan' || m.kind === 'warm') {
    queue = queue.then(() => ai).then(() => handle(m));
    return;
  }
  queue = queue.then(() => handle(m));
};

function handle(m: PreviewRequest): void {
  try {
    const w = worldFor(m.courseId, m.hole);
    if (m.kind === 'hole') {
      post({ kind: 'ready', courseId: m.courseId, hole: m.hole });
      return;
    }
    if (m.kind === 'warm') {
      warmCaddieFor(golferById(m.golferId), m.bag.map(discById));
      return;
    }
    if (m.kind === 'horizon') {
      const t0 = performance.now();
      const data = horizonData(w);
      post({ kind: 'horizon', id: m.id, data, ms: performance.now() - t0 }, [data.half.buffer]);
      return;
    }
    if (m.kind === 'ground') {
      const t0 = performance.now();
      const data = groundData(w);
      const splat = splatData(w);
      data.splat = splat?.data ?? null;
      post({ kind: 'ground', id: m.id, data, ms: performance.now() - t0 }, [...groundTransfer(data), ...(splat?.transfer ?? [])]);
      return;
    }
    if (m.kind === 'pieces') {
      const t0 = performance.now();
      const data = holePieces(w, m.farBudget);
      post({ kind: 'pieces', id: m.id, data, ms: performance.now() - t0 }, holePiecesTransfer(data));
      return;
    }
    if (m.kind === 'plan') {
      const t0 = performance.now();
      const plan = planTurn(
        w, windFor(w, m.wind) ?? STILL_AIR, golferById(m.golferId), m.bag.map(discById), m.lie, m.difficulty, m.bot,
        m.putter ? discById(m.putter) : undefined,
      );
      post({ kind: 'plan', id: m.id, plan, ms: performance.now() - t0 });
      return;
    }
    if (m.kind === 'throw') {
      const t0 = performance.now();
      const result = simulateThrowJob(w, m);
      post({ kind: 'thrown', id: m.id, result, ms: performance.now() - t0 }, [result.samples.buffer]);
      return;
    }
    const t0 = performance.now();
    const wind = windFor(w, m.wind);
    const golfer = golferById(m.golferId);
    const disc = discById(m.setup.discId);
    let power = m.power;
    let solveMs: number | undefined;
    let sims: number | undefined;
    let p: FlightPrediction | null = null;
    if (m.solve) {
      const sw = windFor(w, m.solve.wind) ?? STILL_AIR;
      const search = tickSearch(w, sw, golfer, disc, m.setup, m.lie, m.solve);
      while (!search.done) search.step();
      power = search.power;
      sims = search.sims;
      solveMs = performance.now() - t0;
      // In the same wind the search already flew the preview.
      if (search instanceof RangeSearch && m.wind && windKey(m.wind) === windKey(m.solve.wind)) p = search.result()?.prediction ?? null;
    }
    p ??= predictFlight(w, wind, golfer, disc, m.setup, power, m.lie);
    post(
      { kind: 'prediction', id: m.id, prediction: p, ms: performance.now() - t0, power, solved: !!m.solve, solveMs, sims },
      [p.points.buffer],
    );
  } catch (err) {
    post({ kind: 'error', id: m.kind === 'hole' || m.kind === 'warm' ? -1 : m.id, message: err instanceof Error ? err.message : String(err) });
  }
}
