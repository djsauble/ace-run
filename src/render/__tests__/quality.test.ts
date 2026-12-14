import { describe, expect, it } from 'vitest';
import { QUALITY, QUALITY_ORDER } from '../quality';

describe('quality tiers: multisampling', () => {
  // Hair cards draw their soft edges by alpha to coverage, which needs a multisampled scene target
  // (4x: at 2x coverage stipples); without one the game falls back to a plain cutout.
  it('multisamples the scene 4x on High and Ultra, not below', () => {
    expect(QUALITY_ORDER.map((q) => QUALITY[q].msaa)).toEqual([0, 0, 4, 4]);
  });

  it('never lowers multisampling as the tier rises', () => {
    for (let i = 1; i < QUALITY_ORDER.length; i++) {
      expect(QUALITY[QUALITY_ORDER[i]].msaa).toBeGreaterThanOrEqual(QUALITY[QUALITY_ORDER[i - 1]].msaa);
    }
  });
});
