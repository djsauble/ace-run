/**
 * The preview client's queue (DESIGN §8): one request in flight, the newest waiting. A worker error
 * must reach the director with its id and free the queue, or a solve waits on it for ever.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LieInfo, ShotSetup } from '../../../core/types';
import { PreviewClient } from '../preview';
import type { PredictJob, PreviewReply } from '../previewProtocol';

class FakeWorker {
  static last: FakeWorker | null = null;
  readonly posted: { kind: string; id?: number }[] = [];
  onmessage: ((ev: { data: PreviewReply }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  terminated = false;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(msg: { kind: string; id?: number }): void {
    this.posted.push(msg);
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(data: PreviewReply): void {
    this.onmessage?.({ data });
  }
}

const job = (): Omit<PredictJob, 'kind' | 'id'> => ({
  courseId: 'cedar-hollow', hole: 1, golferId: 'bo', setup: {} as ShotSetup, power: 0.8, lie: {} as LieInfo, wind: null,
  solve: { mode: 'range', range: 80, wind: { state: { heading: 0, speed: 0, gust: 0 }, seed: 1, scale: 1 }, hint: null },
});

describe('PreviewClient', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeWorker.last = null;
  });

  it('reports a failed request by id and sends the one waiting behind it', () => {
    const c = new PreviewClient();
    const w = FakeWorker.last!;
    expect(c.async).toBe(true);
    const errors: [number, string][] = [];
    c.onError = (id, message) => errors.push([id, message]);
    const a = c.request(job());
    const b = c.request(job());
    expect(w.posted.map((m) => m.id)).toEqual([a]);
    w.reply({ kind: 'error', id: a, message: 'unknown disc' });
    expect(errors).toEqual([[a, 'unknown disc']]);
    // The queue moved on: the newest request went out, and the worker is still in use.
    expect(w.posted.map((m) => m.id)).toEqual([a, b]);
    expect(c.async).toBe(true);
    // Nothing is left in flight once that one answers too.
    w.reply({ kind: 'error', id: b, message: 'again' });
    const d = c.request(job());
    expect(w.posted.map((m) => m.id)).toEqual([a, b, d]);
    expect(errors.map((e) => e[0])).toEqual([a, b]);
  });

  it('gives the worker up after three errors in a row, reporting each', () => {
    const c = new PreviewClient();
    const w = FakeWorker.last!;
    const errors: number[] = [];
    let failed = 0;
    c.onError = (id) => errors.push(id);
    c.onFail = () => failed++;
    for (let i = 0; i < 3; i++) {
      const id = c.request(job());
      w.reply({ kind: 'error', id, message: 'boom' });
    }
    expect(errors).toHaveLength(3);
    expect(failed).toBe(1);
    expect(c.async).toBe(false);
    expect(w.terminated).toBe(true);
  });
});
