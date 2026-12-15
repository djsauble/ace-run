/**
 * The director's side of the preview worker. One request in flight at a time; while it runs, only
 * the newest setup waits, so a turning aim never queues stale work. A request may carry a power
 * tick to solve first. If the worker cannot start or keeps failing, `async` goes false and the
 * director previews (and solves) on the main thread instead.
 */
import type { ThrowResult } from '../../core/types';
import type { HolePieces } from '../../render/holePieces';
import type { GroundData } from '../../render/terrain/groundData';
import type { HorizonData } from '../../render/terrain/horizon';
import type { TurnPlan } from './plan';
import type { GroundJob, HorizonJob, PiecesJob, PlanJob, PredictJob, PredictionReply, PreviewReply, PreviewRequest, ThrowJob, WarmJob } from './previewProtocol';

type Predict = PredictJob;

/** Errors in a row before the worker is given up on. */
const MAX_ERRORS = 3;

export class PreviewClient {
  private worker: Worker | null = null;
  private inFlight: number | null = null;
  private queued: Predict | null = null;
  private nextId = 1;
  private errors = 0;
  private failed = false;
  /** Work asked of the worker for a hole being built (horizon map, ground, pieces), by id: null when it failed. */
  private readonly horizons = new Map<number, (d: HorizonData | GroundData | HolePieces | null) => void>();
  /** Called with each finished preview, in request order. */
  onResult: ((reply: PredictionReply) => void) | null = null;
  /** Called once if the worker is given up on, so a waiting preview can be run another way. */
  onFail: (() => void) | null = null;
  /** Called with each simulated throw. */
  onThrow: ((id: number, result: ThrowResult, ms: number) => void) | null = null;
  /** Called with each turn's plan. */
  onPlan: ((id: number, plan: TurnPlan, ms: number) => void) | null = null;
  /** Called with each request the worker failed, so whatever waits on that id can stop waiting. */
  onError: ((id: number, message: string) => void) | null = null;

  constructor() {
    if (typeof Worker === 'undefined') {
      this.failed = true;
      return;
    }
    try {
      this.worker = new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module', name: 'ace-preview' });
      this.worker.onmessage = (ev: MessageEvent<PreviewReply>) => this.receive(ev.data);
      this.worker.onerror = (ev) => {
        console.warn('Preview worker failed; previews run on the main thread.', ev.message);
        this.giveUp();
      };
    } catch (err) {
      console.warn('Preview worker unavailable; previews run on the main thread.', err);
      this.giveUp();
    }
  }

  get async(): boolean {
    return this.worker !== null && !this.failed;
  }

  /** The id the next request will get. Results below a turn's floor belong to an earlier turn. */
  get peekId(): number {
    return this.nextId;
  }

  /** Build the hole's world in the worker ahead of the first request. */
  setHole(courseId: string, hole: number): void {
    if (!this.async) return;
    this.worker!.postMessage({ kind: 'hole', courseId, hole } satisfies PreviewRequest);
  }

  request(r: Omit<Predict, 'kind' | 'id'>): number {
    const id = this.nextId++;
    const msg: Predict = { kind: 'predict', id, ...r };
    if (this.inFlight === null) this.send(msg);
    else this.queued = msg;
    return id;
  }

  /**
   * Simulate a real throw in the worker, posted at once, ahead of any preview waiting its turn.
   * Returns its id, or -1 without a worker; the caller runs it itself then, or whenever the answer
   * is late.
   */
  simulate(job: Omit<ThrowJob, 'kind' | 'id'>): number {
    if (!this.async) return -1;
    const id = this.nextId++;
    this.worker!.postMessage({ kind: 'throw', id, ...job } satisfies ThrowJob);
    return id;
  }

  /** Plan a turn in the worker, posted at once. Returns its id, or -1 without a worker (plan it here then). */
  plan(job: Omit<PlanJob, 'kind' | 'id'>): number {
    if (!this.async) return -1;
    const id = this.nextId++;
    this.worker!.postMessage({ kind: 'plan', id, ...job } satisfies PlanJob);
    return id;
  }

  /**
   * The water's horizon map for a hole, made in the worker. Resolves with null without a worker or
   * when it fails, so the caller makes it itself.
   */
  horizon(courseId: string, hole: number): Promise<HorizonData | null> {
    if (!this.async) return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.horizons.set(id, resolve as (d: HorizonData | GroundData | HolePieces | null) => void);
      this.worker!.postMessage({ kind: 'horizon', id, courseId, hole } satisfies HorizonJob);
    });
  }

  /**
   * The ground's grid and skirt geometry for a hole, made in the worker. Resolves with null without a
   * worker or when it fails, so the terrain builds its own.
   */
  ground(courseId: string, hole: number): Promise<GroundData | null> {
    if (!this.async) return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.horizons.set(id, resolve as (d: HorizonData | GroundData | HolePieces | null) => void);
      this.worker!.postMessage({ kind: 'ground', id, courseId, hole } satisfies GroundJob);
    });
  }

  /**
   * A hole view's plain-data pieces (render/holePieces.ts), made in the worker. Resolves with null
   * without a worker or when it fails, so the view makes them itself.
   */
  pieces(courseId: string, hole: number, farBudget: number): Promise<HolePieces | null> {
    if (!this.async) return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.horizons.set(id, resolve as (d: HorizonData | GroundData | HolePieces | null) => void);
      this.worker!.postMessage({ kind: 'pieces', id, courseId, hole, farBudget } satisfies PiecesJob);
    });
  }

  /** Warm the worker's caddie for a golfer and bag. */
  warm(job: Omit<WarmJob, 'kind'>): void {
    if (this.async) this.worker!.postMessage({ kind: 'warm', ...job } satisfies WarmJob);
  }

  private dropHorizons(): void {
    for (const h of this.horizons.values()) h(null);
    this.horizons.clear();
  }

  dispose(): void {
    this.dropHorizons();
    this.onPlan = null;
    this.onResult = null;
    this.onFail = null;
    this.onThrow = null;
    this.onError = null;
    this.failed = true;
    this.worker?.terminate();
    this.worker = null;
  }

  private send(msg: Predict): void {
    this.inFlight = msg.id;
    this.worker!.postMessage(msg);
  }

  private receive(m: PreviewReply): void {
    if (m.kind === 'ready') return;
    if (m.id === this.inFlight) {
      this.inFlight = null;
      const q = this.queued;
      this.queued = null;
      if (q && this.async) this.send(q);
    }
    if (m.kind === 'prediction') {
      this.errors = 0;
      this.onResult?.(m);
    } else if (m.kind === 'thrown') {
      this.errors = 0;
      this.onThrow?.(m.id, m.result, m.ms);
    } else if (m.kind === 'plan') {
      this.errors = 0;
      this.onPlan?.(m.id, m.plan, m.ms);
    } else if (m.kind === 'horizon' || m.kind === 'ground' || m.kind === 'pieces') {
      this.horizons.get(m.id)?.(m.data);
      this.horizons.delete(m.id);
    } else {
      const h = this.horizons.get(m.id);
      if (h) {
        this.horizons.delete(m.id);
        h(null);
      }
      console.warn('Preview worker error:', m.message);
      this.onError?.(m.id, m.message);
      if (++this.errors >= MAX_ERRORS) this.giveUp();
    }
  }

  private giveUp(): void {
    if (this.failed) return;
    this.failed = true;
    this.worker?.terminate();
    this.worker = null;
    this.inFlight = null;
    this.queued = null;
    this.dropHorizons();
    this.onFail?.();
  }
}
