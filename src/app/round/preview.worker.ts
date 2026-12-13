/**
 * Preview flights off the main thread. A long roller can take 20 ms or more to simulate, and aim
 * input must never wait on that. Hole worlds and wind fields are deterministic, so this worker
 * builds its own copies from ids and seeds. Real throws run here too, so the release frame does
 * not pay 3-5 ms and several megabytes of garbage for them; the same code on the same inputs gives
 * the same flight as the main thread.
 */
/// <reference lib="webworker" />
import type { HoleWorld, WindField } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { discById, golferById } from '../../data';
import { createWindField, predictFlight } from '../../physics';
import type { PreviewReply, PreviewRequest } from './previewProtocol';
import { simulateThrowJob } from './throwJob';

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

function post(msg: PreviewReply, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

self.onmessage = (ev: MessageEvent<PreviewRequest>) => {
  const m = ev.data;
  try {
    const w = worldFor(m.courseId, m.hole);
    if (m.kind === 'hole') {
      post({ kind: 'ready', courseId: m.courseId, hole: m.hole });
      return;
    }
    if (m.kind === 'throw') {
      const t0 = performance.now();
      const result = simulateThrowJob(w, m);
      post({ kind: 'thrown', id: m.id, result, ms: performance.now() - t0 }, [result.samples.buffer]);
      return;
    }
    let wind: WindField | null = null;
    if (m.wind) {
      const k = `${m.wind.seed}|${m.wind.scale}|${m.wind.state.heading}|${m.wind.state.speed}|${m.wind.state.gust}`;
      wind = winds.get(k) ?? null;
      if (!wind) {
        wind = createWindField(m.wind.state, w, m.wind.seed, m.wind.scale);
        winds.set(k, wind);
      }
    }
    const t0 = performance.now();
    const p = predictFlight(w, wind, golferById(m.golferId), discById(m.setup.discId), m.setup, m.power, m.lie);
    post({ kind: 'prediction', id: m.id, prediction: p, ms: performance.now() - t0 }, [p.points.buffer]);
  } catch (err) {
    post({ kind: 'error', id: m.kind === 'hole' ? -1 : m.id, message: err instanceof Error ? err.message : String(err) });
  }
};
