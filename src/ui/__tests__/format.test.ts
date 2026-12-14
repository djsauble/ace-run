import { describe, expect, it } from 'vitest';
import { M_TO_FT } from '../../core/units';
import type { Standing } from '../../core/types';
import { CALLOUT_TEXT, gimmeLabel, holeOfText, winnerLine } from '../format';
import { GIMMES } from '../setupModel';

/** A standing as the round engine makes it in skins: ranked by skins, detail "N skins". */
function skins(name: string, n: number, rank: number, thru: number): Standing {
  return { playerIndex: rank, name, color: '#000000', toPar: 0, total: 3 * thru, thru, rank, detail: `${n} ${n === 1 ? 'skin' : 'skins'}` };
}

describe('skins winner line', () => {
  it('says nobody won when every hole tied, not that two players split nothing', () => {
    // The repro: one hole, both players on 3, the skin carried off the end.
    expect(winnerLine('skins', [skins('A', 0, 1, 1), skins('B', 0, 1, 1)], 1)).toBe('No skins won. One skin went unclaimed.');
    expect(winnerLine('skins', [skins('A', 0, 1, 2), skins('B', 0, 1, 2), skins('C', 0, 1, 2)], 2)).toBe('No skins won. Two skins went unclaimed.');
  });

  it('counts a pot still carried after the last hole as unclaimed', () => {
    // Nine holes: A won 5, B won 2, and the last two tied.
    const line = winnerLine('skins', [skins('A', 5, 1, 9), skins('B', 2, 2, 9)], 9);
    expect(line).toBe('A takes the most skins: 5 skins. Two skins went unclaimed.');
  });

  it('reads an ordinary win and a true split as before, with nothing unclaimed', () => {
    expect(winnerLine('skins', [skins('A', 3, 1, 4), skins('B', 1, 2, 4)], 4)).toBe('A takes the most skins: 3 skins.');
    expect(winnerLine('skins', [skins('A', 2, 1, 4), skins('B', 2, 1, 4)], 4)).toBe('A and B split the skins.');
  });

  it('does not call it a split when a third player holds skins too', () => {
    const line = winnerLine('skins', [skins('A', 2, 1, 5), skins('B', 2, 1, 5), skins('C', 1, 3, 5)], 5);
    expect(line).toBe('A and B tie for the most skins, with two each.');
  });

  it('falls back to the standings for the hole count', () => {
    expect(winnerLine('skins', [skins('A', 1, 1, 3), skins('B', 0, 2, 3)])).toBe('A takes the most skins: 1 skin. Two skins went unclaimed.');
  });
});

describe('scorecard position', () => {
  it('never shows a hole number larger than the count', () => {
    const back = Array.from({ length: 9 }, (_, i) => i + 10);
    expect(holeOfText({ holeNumbers: back, currentHole: 0 })).toBe('Hole 10, 1 of 9');
    expect(holeOfText({ holeNumbers: back, currentHole: 8 })).toBe('Hole 18, 9 of 9');
    expect(holeOfText({ holeNumbers: [5, 6, 7], currentHole: 1 })).toBe('Hole 6, 2 of 3');
    for (const [nums, at] of [[back, 4], [[5, 6, 7], 2], [[12], 0]] as const) {
      const m = /(\d+) of (\d+)$/.exec(holeOfText({ holeNumbers: [...nums], currentHole: at }))!;
      expect(Number(m[1])).toBeLessThanOrEqual(Number(m[2]));
    }
  });

  it('reads as before on a full round or a front nine', () => {
    const all = Array.from({ length: 18 }, (_, i) => i + 1);
    expect(holeOfText({ holeNumbers: all, currentHole: 0 })).toBe('Hole 1 of 18');
    expect(holeOfText({ holeNumbers: all, currentHole: 17 })).toBe('Hole 18 of 18');
    expect(holeOfText({ holeNumbers: all.slice(0, 9), currentHole: 3 })).toBe('Hole 4 of 9');
    // Past the end, as at the close of a round, it stays on the last hole.
    expect(holeOfText({ holeNumbers: all, currentHole: 18 })).toBe('Hole 18 of 18');
  });
});

describe('callout text', () => {
  it('says Tap-in. plainly for a disc against the basket', () => {
    expect(CALLOUT_TEXT.tapIn).toEqual({ text: 'Tap-in.', tone: 'neutral' });
    expect(CALLOUT_TEXT.gimme).toEqual({ text: 'Gimme.', tone: 'neutral' });
  });

  it('keeps every line short and plain: a capital, a full stop, no exclamation', () => {
    for (const [c, t] of Object.entries(CALLOUT_TEXT)) {
      expect(t.text, c).toMatch(/^[A-Z].*\.$/);
      expect(t.text, c).not.toContain('!');
    }
  });
});

describe('gimme label', () => {
  it('never promises more feet than the rule gives', () => {
    for (const m of GIMMES) {
      if (m === 0) {
        expect(gimmeLabel(m, 'ft')).toBe('Off');
        continue;
      }
      const ft = Number(/^(\d+) ft$/.exec(gimmeLabel(m, 'ft'))![1]);
      expect(ft).toBeLessThanOrEqual(m * M_TO_FT);
      // And not by a whole foot or more.
      expect(m * M_TO_FT - ft).toBeLessThan(1);
    }
    expect(gimmeLabel(3, 'ft')).toBe('9 ft');
    expect(gimmeLabel(2, 'ft')).toBe('6 ft');
    expect(gimmeLabel(5, 'ft')).toBe('16 ft');
    expect(gimmeLabel(3, 'm')).toBe('3 m');
  });
});
