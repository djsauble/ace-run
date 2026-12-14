import { describe, expect, it } from 'vitest';
import type { Callout, InputAction, SwingResult, ThrowOutcome } from '../../../core/types';
import type { ObstacleRelief, RuledOutcome } from '../../../game';
import { HINTS, RELIEF_TEXT, missLine, outcomeBeat } from '../voice';

function outcome(o: Partial<RuledOutcome>): ThrowOutcome {
  return {
    holed: false, penalty: 0, reason: null, newLie: null, gimme: false, pickedUp: false,
    distanceThrownM: 90, distanceLeftM: 12, callouts: [], holeScore: null, relief: null, ...o,
  } as RuledOutcome;
}

const glyphOf = (hints: { action: InputAction; glyph?: string }[], action: InputAction) => hints.find((h) => h.action === action)?.glyph;

describe('control hints', () => {
  it('names the right stick or the mouse drag for the analog swing, in aim and in the swing', () => {
    expect(glyphOf(HINTS.aim('analog', true), 'swing')).toBe('RS');
    expect(glyphOf(HINTS.aim('analog', false), 'swing')).toBe('Drag');
    expect(glyphOf(HINTS.swing('analog', 'backswing', true), 'swing')).toBe('RS');
    expect(glyphOf(HINTS.swing('analog', 'forward', false), 'swing')).toBe('Drag');
  });

  it('leaves the 3-click swing to its own button', () => {
    for (const pad of [true, false]) {
      expect(glyphOf(HINTS.aim('threeClick', pad), 'swing')).toBeUndefined();
      for (const phase of ['ready', 'backswing', 'forward']) expect(glyphOf(HINTS.swing('threeClick', phase, pad), 'swing')).toBeUndefined();
    }
  });

  it('shows Backspace for cancel on a keyboard, where Esc pauses, and B on a pad', () => {
    expect(glyphOf(HINTS.swing('threeClick', 'backswing', false), 'back')).toBe('Bksp');
    expect(glyphOf(HINTS.swing('analog', 'backswing', false), 'back')).toBe('Bksp');
    expect(glyphOf(HINTS.swing('threeClick', 'backswing', true), 'back')).toBeUndefined();
    expect(glyphOf(HINTS.swing('analog', 'backswing', true), 'back')).toBeUndefined();
  });

  it('hands the HUD the same list every frame, so it touches no DOM', () => {
    expect(HINTS.aim('analog', true)).toBe(HINTS.aim('analog', true));
    expect(HINTS.swing('threeClick', 'backswing', false)).toBe(HINTS.swing('threeClick', 'backswing', false));
  });
});

describe('relief line', () => {
  const relief = (obstacle: ObstacleRelief['obstacle']): ObstacleRelief => ({
    from: { x: 0, y: 0, z: 0 }, to: { x: 0, z: 2 }, movedM: 2, obstacle, tier: 'playable',
  });

  it('says where it lay and that relief is free, between the headline and the distances', () => {
    const b = outcomeBeat(outcome({ callouts: ['treeHit'], relief: relief('shrub') }), 'm');
    expect(b.lines.map((l) => l.text)).toEqual(['Wood.', 'In the brush. Free relief.', '90 m. 12 m left.']);
    expect(b.reaction).toBe('shrug');
  });

  it('speaks in the house voice for every obstacle', () => {
    for (const text of Object.values(RELIEF_TEXT)) {
      expect(text).toMatch(/^[A-Z][a-z ]+\. Free relief\.$/);
      expect(text).not.toContain('!');
    }
  });

  it('shrugs off a wall hit as it does a tree hit', () => {
    for (const c of ['treeHit', 'brickHit', 'stoneHit', 'ironHit'] as Callout[]) {
      expect(outcomeBeat(outcome({ callouts: [c] }), 'm').reaction, c).toBe('shrug');
    }
    expect(outcomeBeat(outcome({ callouts: ['fairway'] }), 'm').reaction).toBeNull();
  });

  it('says nothing about relief when there was none', () => {
    const b = outcomeBeat(outcome({ callouts: ['fairway'] }), 'm');
    expect(b.lines.map((l) => l.text)).toEqual(['Fairway.', '90 m. 12 m left.']);
  });
});

/** Every subset of `opt`, in order. */
function subsets<T>(opt: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let m = 0; m < 1 << opt.length; m++) out.push(opt.filter((_, i) => m & (1 << i)));
  return out;
}

const SCORES: Callout[] = ['albatross', 'eagle', 'birdie', 'par', 'bogey', 'doubleBogey', 'worse'];
const SCORE_TEXT: Record<string, string> = {
  ace: 'Ace.', albatross: 'Albatross.', eagle: 'Eagle.', birdie: 'Birdie.', par: 'Par.', bogey: 'Bogey.', doubleBogey: 'Double bogey.', worse: 'A long hole.',
};

describe('a hole-ending throw names its result first', () => {
  // The engine's order (game/round.ts resolveThrow): a make's result leads; a gimme's and a pickup's
  // come after everything the throw itself did.
  const THROW_BITS: Callout[] = ['parked', 'spitOut', 'fairway', 'bigDrive', 'treeHit', 'skip', 'roller'];

  it('leads a make with the score, or Ace, then one more line', () => {
    for (const score of SCORES) {
      for (const how of [[], ['throwIn'], ['longPutt']] as Callout[][]) {
        for (const tail of subsets<Callout>(['chains', 'skip', 'roller'])) {
          for (const ace of [false, true]) {
            const callouts: Callout[] = [...(ace ? ['ace' as Callout] : []), score, ...(ace ? [] : how), ...tail];
            const lines = outcomeBeat(outcome({ holed: true, distanceLeftM: 0, callouts }), 'ft').lines.map((l) => l.text);
            expect(lines[0], callouts.join()).toBe(ace ? 'Ace.' : SCORE_TEXT[score]);
            expect(lines.length, callouts.join()).toBeLessThanOrEqual(2);
            expect(lines.slice(1).some((t) => Object.values(SCORE_TEXT).includes(t)), callouts.join()).toBe(false);
          }
        }
      }
    }
  });

  it('says the score and Gimme. on every gimme, whatever the throw did', () => {
    for (const score of SCORES) {
      for (const reason of [[], ['ob'], ['hazard']] as Callout[][]) {
        for (const bits of subsets(THROW_BITS)) {
          const callouts: Callout[] = [...reason, ...bits, 'gimme', score];
          const o = outcome({ holed: true, gimme: true, distanceLeftM: 1.5, callouts });
          const lines = outcomeBeat(o, 'ft').lines.map((l) => l.text);
          expect(lines[0], callouts.join()).toBe(SCORE_TEXT[score]);
          expect(lines[1], callouts.join()).toBe('Gimme.');
          expect(lines.length, callouts.join()).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it('says the score and Tap-in. on every tap-in, and never Gimme.', () => {
    for (const score of SCORES) {
      for (const reason of [[], ['ob'], ['water'], ['hazard']] as Callout[][]) {
        for (const bits of subsets(THROW_BITS)) {
          const callouts: Callout[] = [...reason, ...bits, 'tapIn', score];
          const o = outcome({ holed: true, gimme: true, distanceLeftM: 0.13, callouts });
          const lines = outcomeBeat(o, 'ft').lines.map((l) => l.text);
          expect(lines[0], callouts.join()).toBe(SCORE_TEXT[score]);
          expect(lines[1], callouts.join()).toBe('Tap-in.');
          expect(lines.filter((t) => t === 'Tap-in.'), callouts.join()).toHaveLength(1);
          expect(lines, callouts.join()).not.toContain('Gimme.');
          expect(lines.length, callouts.join()).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it('reads Par. Tap-in. Spit out. for a putt that died against the pole', () => {
    const o = outcome({ holed: true, gimme: true, distanceLeftM: 0.13, callouts: ['spitOut', 'tapIn', 'par'] });
    const b = outcomeBeat(o, 'm');
    expect(b.lines.map((l) => l.text)).toEqual(['Par.', 'Tap-in.', 'Spit out.']);
    expect(b.lines[1].tone).toBe('neutral');
  });

  it('says Picked up. first on a pickup', () => {
    for (const reason of [[], ['ob'], ['water'], ['mando']] as Callout[][]) {
      for (const bits of subsets(THROW_BITS)) {
        const callouts: Callout[] = [...reason, ...bits, 'pickup'];
        const lines = outcomeBeat(outcome({ pickedUp: true, holeScore: 7, callouts }), 'ft').lines.map((l) => l.text);
        expect(lines[0], callouts.join()).toBe('Picked up.');
        expect(lines.filter((t) => t === 'Picked up.'), callouts.join()).toHaveLength(1);
        expect(lines.length, callouts.join()).toBeLessThanOrEqual(2);
      }
    }
  });

  it('reads Birdie. Gimme. Parked. for a parked tee shot given as a birdie', () => {
    const o = outcome({ holed: true, gimme: true, distanceLeftM: 1.2, callouts: ['parked', 'skip', 'gimme', 'birdie'] });
    const b = outcomeBeat(o, 'ft');
    expect(b.lines.map((l) => l.text)).toEqual(['Birdie.', 'Gimme.', 'Parked.']);
    expect(b.lines[0].tone).toBe('good');
  });

  it('keeps the sound and the reaction as they were', () => {
    const b = outcomeBeat(outcome({ holed: true, gimme: true, callouts: ['parked', 'gimme', 'birdie'] }), 'ft');
    expect(b.sfx?.id).toBe('clap');
    expect(b.reaction).toBe('fistPump');
  });
});

describe('a bad swing says what went wrong', () => {
  const click = (timing: number, quality: SwingResult['quality']): SwingResult => ({ mechanic: 'threeClick', power: 0.9, timing, path: 0, tempo: 0, quality });
  const stick = (tempo: number, path: number, quality: SwingResult['quality']): SwingResult => ({ mechanic: 'analog', power: 0.9, timing: 0, path, tempo, quality });
  const texts = (b: ReturnType<typeof outcomeBeat>) => b.lines.map((l) => l.text);

  it('names a 3-click miss by its timing: positive is late', () => {
    expect(missLine(click(1.5, 'shank'))).toBe('Late. Shanked.');
    expect(missLine(click(1.1, 'poor'))).toBe('Late.');
    expect(missLine(click(-1.1, 'poor'))).toBe('Early.');
    expect(missLine(click(-1.5, 'shank'))).toBe('Early. Shanked.');
  });

  it('names an analog miss by whichever of tempo and path missed more', () => {
    expect(missLine(stick(0.9, 0.2, 'poor'))).toBe('Rushed.');
    expect(missLine(stick(-1, 0, 'poor'))).toBe('Lazy.');
    expect(missLine(stick(0.1, -0.8, 'poor'))).toBe('Off line.');
    expect(missLine(stick(0.2, 0.9, 'shank'))).toBe('Off line. Shanked.');
  });

  it('says nothing more for a fair, good, or perfect swing', () => {
    for (const q of ['perfect', 'good', 'ok'] as const) {
      expect(missLine(click(0.5, q))).toBeNull();
      expect(missLine(stick(0.5, 0.1, q))).toBeNull();
      const b = outcomeBeat(outcome({ callouts: ['fairway'] }), 'm', click(0.5, q));
      expect(texts(b)).toEqual(['Fairway.', '90 m. 12 m left.']);
    }
  });

  it('reads Late. Shanked. and the distances for a two-click auto-shank on the fairway, not a green Fairway.', () => {
    const o = outcome({ callouts: ['fairway'], distanceThrownM: 63.7, distanceLeftM: 151.8 });
    const b = outcomeBeat(o, 'ft', click(1.5, 'shank'));
    expect(texts(b)).toEqual(['Late. Shanked.', '209 ft. 498 ft left.']);
    expect(b.lines[0].tone).toBe('bad');
    expect(b.lines.some((l) => l.tone === 'good')).toBe(false);
  });

  it('replaces a good headline and keeps a bad one, for both mechanics', () => {
    for (const s of [click(-1.2, 'poor'), stick(0.95, 0, 'poor')]) {
      const why = missLine(s)!;
      expect(texts(outcomeBeat(outcome({ callouts: ['bigDrive', 'treeHit'] }), 'm', s))).toEqual([why, '90 m. 12 m left.']);
      expect(texts(outcomeBeat(outcome({ callouts: ['ob'] }), 'm', s))).toEqual([why, 'Out of bounds. One stroke.', '90 m. 12 m left.']);
      expect(texts(outcomeBeat(outcome({ callouts: ['water'] }), 'm', s))).toEqual([why, 'In the water. One stroke.', '90 m. 12 m left.']);
      expect(texts(outcomeBeat(outcome({ callouts: ['treeHit'] }), 'm', s))).toEqual([why, 'Wood.', '90 m. 12 m left.']);
    }
  });

  it('leaves a hole-ending throw alone, however it was swung', () => {
    const shank = click(1.5, 'shank');
    expect(texts(outcomeBeat(outcome({ holed: true, distanceLeftM: 0, callouts: ['par', 'chains'] }), 'ft', shank))).toEqual(['Par.', 'Chains.']);
    expect(texts(outcomeBeat(outcome({ pickedUp: true, callouts: ['ob', 'pickup'] }), 'ft', shank))).toEqual(['Picked up.', 'Out of bounds. One stroke.']);
  });
});
