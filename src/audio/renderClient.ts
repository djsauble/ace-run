/**
 * The page's side of render.worker.ts. A render comes back as samples, or null when there is no
 * worker or it failed; the caller then renders on the page as before.
 */
export type RenderJob =
  | { id: number; kind: 'sfx'; sound: string; seed: number; sr: number; intensity: number }
  | { id: number; kind: 'call'; call: string; seed: number; sr: number; scale: number };

export interface RenderReply {
  id: number;
  data: Float32Array | null;
  error?: string;
}

type Job = RenderJob extends infer J ? (J extends RenderJob ? Omit<J, 'id'> : never) : never;

let worker: Worker | null = null;
let failed = false;
let nextId = 1;
const waiting = new Map<number, (d: Float32Array | null) => void>();

function start(): Worker | null {
  if (worker || failed) return worker;
  if (typeof Worker === 'undefined') {
    failed = true;
    return null;
  }
  try {
    worker = new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module', name: 'ace-audio-render' });
    worker.onmessage = (ev: MessageEvent<RenderReply>) => {
      const cb = waiting.get(ev.data.id);
      waiting.delete(ev.data.id);
      cb?.(ev.data.data);
    };
    worker.onerror = () => {
      failed = true;
      worker?.terminate();
      worker = null;
      for (const cb of waiting.values()) cb(null);
      waiting.clear();
    };
  } catch {
    failed = true;
    worker = null;
  }
  return worker;
}

/** True when renders can go to the worker. Starts it on first ask. */
export function renderWorkerReady(): boolean {
  return start() !== null;
}

export function renderOffThread(job: Job): Promise<Float32Array | null> {
  const w = start();
  if (!w) return Promise.resolve(null);
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    w.postMessage({ ...job, id } as RenderJob);
  });
}
