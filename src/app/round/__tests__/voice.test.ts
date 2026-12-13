import { describe, expect, it } from 'vitest';
import type { InputAction, ThrowOutcome } from '../../../core/types';
import type { ObstacleRelief, RuledOutcome } from '../../../game';
import { HINTS, RELIEF_TEXT, outcomeBeat } from '../voice';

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
    from: { x: 0, y: 0, z: 0 }, to: { x: 0, z: 2 }, movedM: 2, obstacle,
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

  it('says nothing about relief when there was none', () => {
    const b = outcomeBeat(outcome({ callouts: ['fairway'] }), 'm');
    expect(b.lines.map((l) => l.text)).toEqual(['Fairway.', '90 m. 12 m left.']);
  });
});
