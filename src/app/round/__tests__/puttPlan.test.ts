import { describe, expect, it } from 'vitest';
import { puttAfterPlan, puttAsk } from '../puttPlan';

describe('a putter changed during a putt turn', () => {
  it('waits for the turn\'s plan while it is out, else solves in the worker or here', () => {
    expect(puttAsk(true, true)).toBe('after-plan');
    expect(puttAsk(true, false)).toBe('after-plan');
    expect(puttAsk(false, true)).toBe('worker');
    expect(puttAsk(false, false)).toBe('here');
  });

  it('solves the putter picked while the plan was out once the plan lands', () => {
    expect(puttAfterPlan('wisp', { discId: 'wisp', shot: 'putt' }, true)).toBe('wisp');
  });

  it('solves only the last of two quick picks', () => {
    // The director keeps only the last pick; the setup in hand carries it.
    expect(puttAfterPlan('anchor', { discId: 'anchor', shot: 'putt' }, true)).toBe('anchor');
    expect(puttAfterPlan('wisp', { discId: 'anchor', shot: 'putt' }, true)).toBeNull();
  });

  it('solves nothing when no putter was picked, the shot is no longer a putt, or the lie is no putt', () => {
    expect(puttAfterPlan(null, { discId: 'wisp', shot: 'putt' }, true)).toBeNull();
    expect(puttAfterPlan('wisp', { discId: 'wisp', shot: 'drive' }, true)).toBeNull();
    expect(puttAfterPlan('wisp', { discId: 'wisp', shot: 'putt' }, false)).toBeNull();
    expect(puttAfterPlan('wisp', null, true)).toBeNull();
  });
});
