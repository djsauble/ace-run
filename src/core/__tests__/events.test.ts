import { describe, expect, it } from 'vitest';
import { createEmitter } from '../events';

describe('emitter', () => {
  it('delivers typed payloads and unsubscribes', () => {
    const e = createEmitter<{ hit: number; done: undefined }>();
    const got: number[] = [];
    const off = e.on('hit', (n) => got.push(n));
    e.emit('hit', 1);
    off();
    e.emit('hit', 2);
    expect(got).toEqual([1]);
  });
  it('lets a listener remove itself mid-emit', () => {
    const e = createEmitter<{ x: string }>();
    const calls: string[] = [];
    const a = (s: string) => { calls.push('a' + s); e.off('x', a); };
    e.on('x', a);
    e.on('x', (s) => calls.push('b' + s));
    e.emit('x', '1');
    e.emit('x', '2');
    expect(calls).toEqual(['a1', 'b1', 'b2']);
  });
});
