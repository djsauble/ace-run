/** Control glyphs for hints, and the binding table for the Controls screen (DESIGN §15). */
import type { DeviceId, InputAction, InputManager } from '../core/types';
import { h } from './dom';

export type GlyphKind = 'kbm' | 'gamepad';

/** Used when the input module cannot answer. Matches DESIGN §15. */
const KBM: Record<InputAction, string> = {
  confirm: 'Enter', back: 'Esc', pause: 'Esc',
  menuUp: '↑', menuDown: '↓', menuLeft: '←', menuRight: '→', tabPrev: 'Q', tabNext: 'E',
  swing: 'Space', discNext: 'E', discPrev: 'Q', styleCycle: 'F', shotCycle: 'T',
  hyzerMore: ']', hyzerLess: '[', launchUp: '↑', launchDown: '↓', noseUp: '.', noseDown: ',',
  targetView: 'V', mapView: 'M', scorecard: 'Tab', resetAim: 'C', skip: 'Enter', retry: 'R', fine: 'Shift',
};

const PAD: Record<InputAction, string> = {
  confirm: 'A', back: 'B', pause: 'Menu',
  menuUp: 'D-pad ↑', menuDown: 'D-pad ↓', menuLeft: 'D-pad ←', menuRight: 'D-pad →', tabPrev: 'LB', tabNext: 'RB',
  swing: 'A', discNext: 'RB', discPrev: 'LB', styleCycle: 'X', shotCycle: 'Y',
  hyzerMore: 'D-pad →', hyzerLess: 'D-pad ←', launchUp: 'D-pad ↑', launchDown: 'D-pad ↓',
  noseUp: 'LT + ↑', noseDown: 'LT + ↓',
  targetView: 'RT', mapView: 'View', scorecard: 'LS', resetAim: 'RS', skip: 'B', retry: 'View', fine: 'LT',
};

export function deviceKind(input: InputManager, id: DeviceId): GlyphKind {
  if (id !== 'kbm') return 'gamepad';
  try {
    return input.device(id).kind === 'gamepad' ? 'gamepad' : 'kbm';
  } catch {
    return 'kbm';
  }
}

export function activeKind(input: InputManager): { id: DeviceId; kind: GlyphKind } {
  let id: DeviceId = 'kbm';
  try {
    id = input.lastActive();
  } catch {
    // Fall through to the keyboard.
  }
  return { id, kind: deviceKind(input, id) };
}

/** Same as activeKind(...).kind without the allocation, for the per-frame check. */
export function activeGlyphKind(input: InputManager): GlyphKind {
  let id: DeviceId = 'kbm';
  try {
    id = input.lastActive();
  } catch {
    return 'kbm';
  }
  return deviceKind(input, id);
}

export function glyphLabel(input: InputManager, action: InputAction, id: DeviceId): string {
  const kind = deviceKind(input, id);
  try {
    const g = input.glyph(action, id);
    if (g) return g;
  } catch {
    // Use the table.
  }
  return kind === 'gamepad' ? PAD[action] : KBM[action];
}

// Xbox, Nintendo, and PlayStation face buttons all get the round cap.
const FACE = new Set(['A', 'B', 'X', 'Y', '\u2715', '\u25cb', '\u25a1', '\u25b3']);

/** A key cap for keyboards; a round button for face buttons; a pill for the rest of a pad. */
export function glyphEl(label: string, kind: GlyphKind): HTMLElement {
  const el = h('span', 'glyph', label);
  if (kind === 'gamepad') el.classList.add(FACE.has(label) ? 'glyph--face' : 'glyph--pad');
  else el.classList.add('glyph--key');
  return el;
}

/** A row of glyph-and-label pairs. */
export function hintRow(input: InputManager, items: { action: InputAction | InputAction[]; label: string }[]): HTMLElement {
  const { id, kind } = activeKind(input);
  const row = h('div', 'hints');
  for (const it of items) {
    const acts = Array.isArray(it.action) ? it.action : [it.action];
    const hint = h('span', 'hint');
    if (kind === 'gamepad' && acts.length > 1 && acts.every((a) => a.startsWith('menu'))) {
      const vertical = acts.includes('menuUp') || acts.includes('menuDown');
      hint.append(glyphEl(vertical ? 'D\u2191\u2193' : 'D\u2190\u2192', kind));
    } else {
      for (const a of acts) hint.append(glyphEl(glyphLabel(input, a, id), kind));
    }
    hint.append(h('span', 'hint__label', it.label));
    row.append(hint);
  }
  return row;
}

/**
 * Rows for the Controls screen, as in DESIGN §15. Non-breaking spaces keep a pair of arrows
 * together, so a narrow column never leaves one alone on a line.
 */
export const CONTROL_ROWS: { action: string; kbm: string; pad: string }[] = [
  { action: 'Aim left and right', kbm: 'A and D, or ←\u00a0and\u00a0→', pad: 'Left stick' },
  { action: 'Fine adjust', kbm: 'Hold Shift', pad: 'Hold LT' },
  { action: 'Look around', kbm: 'Right-drag', pad: 'Right stick with LB held' },
  { action: 'Next and previous disc', kbm: 'E and Q, or the wheel', pad: 'RB and LB, tapped' },
  { action: 'Throw style', kbm: 'F', pad: 'X' },
  { action: 'Shot type', kbm: 'T', pad: 'Y' },
  { action: 'Hyzer more and less', kbm: '] and [', pad: 'D-pad → and ←' },
  { action: 'Launch up and down', kbm: '↑ and ↓', pad: 'D-pad ↑ and ↓' },
  { action: 'Nose up and down', kbm: '. and ,', pad: 'LT with D-pad ↑\u00a0and\u00a0↓' },
  { action: 'Target view, held', kbm: 'V', pad: 'RT' },
  { action: 'Hole map', kbm: 'M', pad: 'View' },
  { action: 'Scorecard, held', kbm: 'Tab', pad: 'Left stick click' },
  { action: 'Caddie reset', kbm: 'C', pad: 'Right stick click' },
  { action: 'Swing, 3-click', kbm: 'Space or left click', pad: 'A' },
  { action: 'Swing, analog', kbm: 'Left-drag down, flick up', pad: 'Right stick down, then up' },
  { action: 'Next or skip; hold to hurry', kbm: 'Enter, or click Next', pad: 'B' },
  { action: 'Retry, in practice', kbm: 'R', pad: 'View, held' },
  { action: 'Pause', kbm: 'Esc', pad: 'Menu' },
  { action: 'Menus', kbm: 'Arrows or WASD, Enter, Esc', pad: 'D-pad or left stick, A, B' },
];
