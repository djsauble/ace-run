/**
 * Bindings are data (DESIGN §15). Keyboard keys are KeyboardEvent.code values, so they follow
 * physical keys on any layout. Gamepads use the W3C standard mapping.
 */
import type { DeviceId, InputAction, InputAxis } from '../core/types';

export const ACTIONS: readonly InputAction[] = [
  'confirm', 'back', 'pause',
  'menuUp', 'menuDown', 'menuLeft', 'menuRight', 'tabPrev', 'tabNext',
  'swing',
  'discNext', 'discPrev', 'styleCycle', 'shotCycle',
  'hyzerMore', 'hyzerLess', 'launchUp', 'launchDown', 'noseUp', 'noseDown',
  'targetView', 'mapView', 'scorecard', 'resetAim', 'skip', 'retry', 'fine',
];

export const AXES: readonly InputAxis[] = ['aimX', 'aimY', 'lookX', 'lookY', 'swingX', 'swingY'];

export type KbmBinding =
  | { key: string }
  /** 0 left, 1 middle, 2 right. */
  | { mouse: 0 | 1 | 2 }
  /** 1 is a wheel step down (toward the player), -1 up. */
  | { wheel: 1 | -1 };

export type PadBinding =
  | {
      button: number;
      /** Only while this button is also held (a chord). */
      with?: number;
      /** Only while this button is not held. */
      without?: number;
      /** Fires on release, if released within INPUT_CONFIG.tapS and no spoil axis moved. */
      tap?: boolean;
      spoilAxes?: number[];
      /** Fires once the button has been held this long (s). */
      holdS?: number;
    }
  /** A stick direction used as a button. dir is the raw axis sign. */
  | { axis: number; dir: 1 | -1 };

export type KbmAxisBinding =
  | { neg: string[]; pos: string[] }
  /** Mouse drag with a button held. +x right, +y toward the top of the screen. */
  | { drag: 0 | 2; dim: 'x' | 'y' };

export interface PadAxisBinding {
  axis: number;
  /** Standard-mapping Y axes are +down; the game wants +up/forward. */
  invert?: boolean;
  whileButton?: number;
  unlessButton?: number;
}

/** Standard-mapping button indices. */
export const PAD = {
  A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9, LS: 10, RS: 11,
  UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, HOME: 16,
} as const;

/** Standard-mapping axis indices. */
export const PAD_AXIS = { LX: 0, LY: 1, RX: 2, RY: 3 } as const;

export const KBM_BINDINGS: Record<InputAction, KbmBinding[]> = {
  confirm: [{ key: 'Enter' }, { key: 'NumpadEnter' }],
  back: [{ key: 'Escape' }, { key: 'Backspace' }],
  pause: [{ key: 'Escape' }],
  menuUp: [{ key: 'ArrowUp' }, { key: 'KeyW' }],
  menuDown: [{ key: 'ArrowDown' }, { key: 'KeyS' }],
  menuLeft: [{ key: 'ArrowLeft' }, { key: 'KeyA' }],
  menuRight: [{ key: 'ArrowRight' }, { key: 'KeyD' }],
  tabPrev: [{ key: 'KeyQ' }],
  tabNext: [{ key: 'KeyE' }],
  swing: [{ key: 'Space' }, { mouse: 0 }],
  discNext: [{ key: 'KeyE' }, { wheel: 1 }],
  discPrev: [{ key: 'KeyQ' }, { wheel: -1 }],
  styleCycle: [{ key: 'KeyF' }],
  shotCycle: [{ key: 'KeyT' }],
  hyzerMore: [{ key: 'BracketRight' }],
  hyzerLess: [{ key: 'BracketLeft' }],
  launchUp: [{ key: 'ArrowUp' }],
  launchDown: [{ key: 'ArrowDown' }],
  noseUp: [{ key: 'Period' }],
  noseDown: [{ key: 'Comma' }],
  targetView: [{ key: 'KeyV' }],
  mapView: [{ key: 'KeyM' }],
  scorecard: [{ key: 'Tab' }],
  resetAim: [{ key: 'KeyC' }],
  // Never the swing button: a press meant for a menu or the next screen must not start a throw.
  skip: [{ key: 'Enter' }, { key: 'NumpadEnter' }],
  retry: [{ key: 'KeyR' }],
  fine: [{ key: 'ShiftLeft' }, { key: 'ShiftRight' }],
};

export const PAD_BINDINGS: Record<InputAction, PadBinding[]> = {
  confirm: [{ button: PAD.A }],
  back: [{ button: PAD.B }],
  pause: [{ button: PAD.MENU }],
  menuUp: [{ button: PAD.UP }, { axis: PAD_AXIS.LY, dir: -1 }],
  menuDown: [{ button: PAD.DOWN }, { axis: PAD_AXIS.LY, dir: 1 }],
  menuLeft: [{ button: PAD.LEFT }, { axis: PAD_AXIS.LX, dir: -1 }],
  menuRight: [{ button: PAD.RIGHT }, { axis: PAD_AXIS.LX, dir: 1 }],
  tabPrev: [{ button: PAD.LB }],
  tabNext: [{ button: PAD.RB }],
  swing: [{ button: PAD.A }],
  discNext: [{ button: PAD.RB }],
  // LB doubles as the look modifier, so a disc change waits for a clean tap.
  discPrev: [{ button: PAD.LB, tap: true, spoilAxes: [PAD_AXIS.RX, PAD_AXIS.RY] }],
  styleCycle: [{ button: PAD.X }],
  shotCycle: [{ button: PAD.Y }],
  hyzerMore: [{ button: PAD.RIGHT }],
  hyzerLess: [{ button: PAD.LEFT }],
  launchUp: [{ button: PAD.UP, without: PAD.LT }],
  launchDown: [{ button: PAD.DOWN, without: PAD.LT }],
  noseUp: [{ button: PAD.UP, with: PAD.LT }],
  noseDown: [{ button: PAD.DOWN, with: PAD.LT }],
  targetView: [{ button: PAD.RT }],
  // View is the map on a tap and retry on a hold.
  mapView: [{ button: PAD.VIEW, tap: true }],
  scorecard: [{ button: PAD.LS }],
  resetAim: [{ button: PAD.RS }],
  // B, not A: A swings, so a second player's Next could start a throw. In a swing, B still cancels.
  skip: [{ button: PAD.B }],
  retry: [{ button: PAD.VIEW, holdS: 0.6 }],
  fine: [{ button: PAD.LT }],
};

export const KBM_AXES: Record<InputAxis, KbmAxisBinding> = {
  aimX: { neg: ['KeyA', 'ArrowLeft'], pos: ['KeyD', 'ArrowRight'] },
  aimY: { neg: ['KeyS'], pos: ['KeyW'] },
  lookX: { drag: 2, dim: 'x' },
  lookY: { drag: 2, dim: 'y' },
  swingX: { drag: 0, dim: 'x' },
  swingY: { drag: 0, dim: 'y' },
};

export const PAD_AXES: Record<InputAxis, PadAxisBinding> = {
  aimX: { axis: PAD_AXIS.LX },
  aimY: { axis: PAD_AXIS.LY, invert: true },
  lookX: { axis: PAD_AXIS.RX, whileButton: PAD.LB },
  lookY: { axis: PAD_AXIS.RY, invert: true, whileButton: PAD.LB },
  swingX: { axis: PAD_AXIS.RX, unlessButton: PAD.LB },
  swingY: { axis: PAD_AXIS.RY, invert: true, unlessButton: PAD.LB },
};

/** Device feel. The stick dead zone lives in TUNING.swing.deadZone. */
export const INPUT_CONFIG = {
  /** A stick past this reads as a held direction for menus. */
  stickButton: 0.5,
  /** Trigger travel that counts as held. */
  triggerButton: 0.4,
  /** repeat(): first repeat after this delay, then one per interval (s). */
  repeatDelayS: 0.35,
  repeatIntervalS: 0.08,
  /** Longest press that still counts as a tap (s). */
  tapS: 0.3,
  /** Mouse drag speed that reads as a full look or swing axis (px/s). */
  dragPxPerS: 900,
  /** Pixel wheels: this many px make one step. Line and page wheels step once per event. */
  wheelStepPx: 50,
  /** Pointer travel in one frame that marks the mouse as the active device (px). */
  pointerActivePx: 3,
  /**
   * holdOffPresses(): a device that pressed within this long before a change of stage is mid-mash
   * (s). Its presses are ignored until it has been quiet for holdOffQuietS, for at least holdOffMinS
   * and at most holdOffMaxS. Two players mashing at 6 to 10 presses a second keep it held until
   * they stop, and a reaction to the new screen takes about a quarter second.
   */
  holdOffRecentS: 0.5,
  holdOffQuietS: 0.25,
  holdOffMinS: 0.4,
  holdOffMaxS: 1.5,
};

/** 'generic' is a pad the browser does not lay out as the standard mapping: buttons go by number. */
export type PadFamily = 'xbox' | 'playstation' | 'nintendo' | 'generic';

export function padFamily(gamepadId: string): PadFamily {
  if (/054c|playstation|dualsense|dualshock|sony/i.test(gamepadId)) return 'playstation';
  if (/057e|nintendo|switch|joy-con/i.test(gamepadId)) return 'nintendo';
  return 'xbox';
}

const PAD_BUTTON_GLYPHS: Record<PadFamily, string[]> = {
  xbox: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', 'D↑', 'D↓', 'D←', 'D→', 'Home'],
  playstation: ['✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→', 'PS'],
  // Standard mapping puts the bottom face button first, which Nintendo labels B.
  nintendo: ['B', 'A', 'Y', 'X', 'L', 'R', 'ZL', 'ZR', '−', '+', 'LS', 'RS', 'D↑', 'D↓', 'D←', 'D→', 'Home'],
  // Generic pads print numbers on their buttons, counted from 1. The D-pad is read from the hat.
  generic: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', 'D↑', 'D↓', 'D←', 'D→', '17'],
};

const STICK_NAMES = ['LS', 'LS', 'RS', 'RS'];

const KEY_GLYPHS: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Escape: 'Esc', Backspace: 'Bksp', Tab: 'Tab',
  ShiftLeft: 'Shift', ShiftRight: 'Shift', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  BracketLeft: '[', BracketRight: ']', Period: '.', Comma: ',',
};

export function keyGlyph(code: string): string {
  if (KEY_GLYPHS[code]) return KEY_GLYPHS[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}

export function kbmBindingGlyph(b: KbmBinding): string {
  if ('key' in b) return keyGlyph(b.key);
  if ('mouse' in b) return ['LMB', 'MMB', 'RMB'][b.mouse];
  return b.wheel > 0 ? 'Wheel ↓' : 'Wheel ↑';
}

export function padBindingGlyph(b: PadBinding, family: PadFamily): string {
  const names = PAD_BUTTON_GLYPHS[family];
  if ('axis' in b) {
    const vertical = b.axis % 2 === 1;
    const arrow = vertical ? (b.dir < 0 ? '↑' : '↓') : b.dir < 0 ? '←' : '→';
    return `${STICK_NAMES[b.axis] ?? `Axis ${b.axis}`} ${arrow}`;
  }
  let label = names[b.button] ?? `B${b.button}`;
  if (b.with !== undefined) label = `${names[b.with]}+${label}`;
  if (b.holdS !== undefined) label = `Hold ${label}`;
  return label;
}

/** Every label for an action, in binding order. For the controls screen. */
export function actionGlyphs(action: InputAction, kind: 'kbm' | 'gamepad', family: PadFamily = 'xbox'): string[] {
  const out: string[] = [];
  if (kind === 'kbm') {
    for (const b of KBM_BINDINGS[action]) {
      const g = kbmBindingGlyph(b);
      if (!out.includes(g)) out.push(g);
    }
  } else {
    for (const b of PAD_BINDINGS[action]) {
      const g = padBindingGlyph(b, family);
      if (!out.includes(g)) out.push(g);
    }
  }
  return out;
}

/** Short label for an axis: "A/D", "RMB drag", "LS", "LB+RS". */
export function axisGlyph(axis: InputAxis, kind: 'kbm' | 'gamepad', family: PadFamily = 'xbox'): string {
  if (kind === 'kbm') {
    const b = KBM_AXES[axis];
    if ('neg' in b) return `${keyGlyph(b.neg[0])}/${keyGlyph(b.pos[0])}`;
    return b.drag === 0 ? 'LMB drag' : 'RMB drag';
  }
  const b = PAD_AXES[axis];
  const stick = STICK_NAMES[b.axis] ?? `Axis ${b.axis}`;
  return b.whileButton !== undefined ? `${PAD_BUTTON_GLYPHS[family][b.whileButton]}+${stick}` : stick;
}

export function isPadId(id: DeviceId): id is 'pad0' | 'pad1' | 'pad2' | 'pad3' {
  return id !== 'kbm';
}

/** Every key code the game listens for. Only these are swallowed. */
export const BOUND_CODES: ReadonlySet<string> = (() => {
  const s = new Set<string>();
  for (const a of ACTIONS) for (const b of KBM_BINDINGS[a]) if ('key' in b) s.add(b.key);
  for (const ax of AXES) {
    const b = KBM_AXES[ax];
    if ('neg' in b) for (const k of [...b.neg, ...b.pos]) s.add(k);
  }
  return s;
})();
