/**
 * The hole view's pieces asked of the preview worker: answered, failed, or never answered before
 * the round ends, the promise settles, with null whenever the view must make them itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HolePieces } from '../../../render/holePieces';
import { PreviewClient } from '../preview';
import type { PreviewReply } from '../previewProtocol';

class FakeWorker {
  static last: FakeWorker | null = null;
  readonly posted: { kind: string; id?: number; farBudget?: number }[] = [];
  onmessage: ((ev: { data: PreviewReply }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(msg: { kind: string; id?: number }): void {
    this.posted.push(msg);
  }
  terminate(): void {}
  reply(data: PreviewReply): void {
    this.onmessage?.({ data });
  }
}

describe('PreviewClient pieces', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeWorker.last = null;
  });

  it('asks for a hole at a budget and resolves with the reply', async () => {
    const c = new PreviewClient();
    const w = FakeWorker.last!;
    const p = c.pieces('cedar-hollow', 8, 1);
    const sent = w.posted.at(-1)!;
    expect(sent).toMatchObject({ kind: 'pieces', courseId: 'cedar-hollow', hole: 8, farBudget: 1 });
    const data = { sign: null, far: null } as unknown as HolePieces;
    w.reply({ kind: 'pieces', id: sent.id!, data, ms: 1 });
    await expect(p).resolves.toBe(data);
  });

  it('resolves with null when the worker fails it, or the round ends first', async () => {
    const c = new PreviewClient();
    const w = FakeWorker.last!;
    const failed = c.pieces('cedar-hollow', 8, 1);
    w.reply({ kind: 'error', id: w.posted.at(-1)!.id!, message: 'boom' });
    await expect(failed).resolves.toBeNull();
    const waiting = c.pieces('cedar-hollow', 9, 1);
    c.dispose();
    await expect(waiting).resolves.toBeNull();
    await expect(c.pieces('cedar-hollow', 10, 1)).resolves.toBeNull();
  });

  it('resolves with null without a worker', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('Worker', undefined);
    const c = new PreviewClient();
    expect(c.async).toBe(false);
    await expect(c.pieces('cedar-hollow', 8, 1)).resolves.toBeNull();
  });
});
