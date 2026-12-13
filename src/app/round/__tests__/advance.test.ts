import { describe, expect, it } from 'vitest';
import type { DeviceState, InputAction, SwingInput } from '../../../core/types';
import { ACTIONS, KBM_BINDINGS, PAD, PAD_BINDINGS } from '../../../input';
import { TUNING } from '../../../tuning';
import { SWING_GUARD_S, SwingGuard, heldNext, pressedNext, swingBusy } from '../advance';
import { HINTS } from '../voice';

/** A device with one raw control down, read through the real bindings. */
function keyDown(code: string): Pick<DeviceState, 'pressed' | 'held'> {
  const on = (a: InputAction) => KBM_BINDINGS[a].some((b) => 'key' in b && b.key === code);
  return { pressed: on, held: on };
}
function mouseDown(button: 0 | 1 | 2): Pick<DeviceState, 'pressed' | 'held'> {
  const on = (a: InputAction) => KBM_BINDINGS[a].some((b) => 'mouse' in b && b.mouse === button);
  return { pressed: on, held: on };
}
function padDown(button: number): Pick<DeviceState, 'pressed' | 'held'> {
  const on = (a: InputAction) =>
    PAD_BINDINGS[a].some((b) => 'button' in b && b.button === button && !b.tap && b.holdS === undefined && b.with === undefined);
  return { pressed: on, held: on };
}

const idle: SwingInput = { press: false, held: false, stickX: 0, stickY: 0, dragX: 0, dragY: 0 };
const FRAME = 1 / 60;

describe('moving on', () => {
  it('B and Enter move on, and hold to fast-forward', () => {
    for (const dev of [padDown(PAD.B), keyDown('Enter'), keyDown('NumpadEnter')]) {
      expect(pressedNext(dev)).toBe(true);
      expect(heldNext(dev)).toBe(true);
    }
  });

  it('the swing button never moves on: A, Space, and left click', () => {
    for (const dev of [padDown(PAD.A), keyDown('Space'), mouseDown(0)]) {
      expect(dev.pressed('swing')).toBe(true);
      expect(pressedNext(dev)).toBe(false);
      expect(heldNext(dev)).toBe(false);
    }
  });

  it('confirm alone never moves on: a pad confirm is A', () => {
    const dev = padDown(PAD.A);
    expect(dev.pressed('confirm')).toBe(true);
    expect(pressedNext(dev)).toBe(false);
  });

  it('the next button does nothing in aim: it is bound to no aim or swing action', () => {
    const aimActions: InputAction[] = [
      'swing', 'discNext', 'discPrev', 'styleCycle', 'shotCycle', 'hyzerMore', 'hyzerLess', 'launchUp', 'launchDown',
      'noseUp', 'noseDown', 'targetView', 'mapView', 'scorecard', 'resetAim', 'retry', 'fine',
    ];
    for (const dev of [padDown(PAD.B), keyDown('Enter')]) {
      for (const a of aimActions) expect(dev.pressed(a), a).toBe(false);
    }
    expect(ACTIONS).toContain('skip');
  });

  it('every hint that moves on names skip, never swing or confirm', () => {
    for (const list of [HINTS.flight, HINTS.watch, HINTS.result(false), HINTS.result(true)]) {
      expect(list[0].action).toBe('skip');
      expect(list.some((h) => h.action === 'swing' || h.action === 'confirm')).toBe(false);
    }
    expect(HINTS.result(false)[0].label).toBe('Next');
  });
});

describe('the turn-start swing guard', () => {
  /** Frames until the guard lets the swing through, with the input idle throughout. */
  function framesShut(g: SwingGuard, dt = FRAME): number {
    let n = 0;
    while (g.blocks(dt, false)) n++;
    return n;
  }

  it('does nothing until armed', () => {
    const g = new SwingGuard();
    expect(g.blocks(FRAME, true)).toBe(false);
    expect(g.active).toBe(false);
  });

  it('shuts the swing for about a third of a second of aim, then opens and stays open', () => {
    const g = new SwingGuard();
    g.arm();
    const n = framesShut(g);
    expect(n * FRAME).toBeGreaterThanOrEqual(SWING_GUARD_S - 1e-9);
    expect(n * FRAME).toBeLessThan(SWING_GUARD_S + 2 * FRAME);
    expect(SWING_GUARD_S).toBeGreaterThan(0.25);
    expect(SWING_GUARD_S).toBeLessThan(0.5);
    expect(g.blocks(FRAME, true)).toBe(false);
    expect(g.active).toBe(false);
  });

  it('a press from the last screen still held keeps it shut until release, plus the beat', () => {
    const g = new SwingGuard();
    g.arm();
    for (let i = 0; i < 120; i++) expect(g.blocks(FRAME, true)).toBe(true);
    expect(framesShut(g) * FRAME).toBeGreaterThanOrEqual(SWING_GUARD_S - 1e-9);
  });

  it('a bounce right after the release starts the wait again', () => {
    const g = new SwingGuard();
    g.arm();
    expect(g.blocks(FRAME, true)).toBe(true);
    for (let i = 0; i < 5; i++) expect(g.blocks(FRAME, false)).toBe(true);
    expect(g.blocks(FRAME, true)).toBe(true);
    expect(framesShut(g) * FRAME).toBeGreaterThanOrEqual(SWING_GUARD_S - 1e-9);
  });

  it('a long frame cannot let through a press that lands in it', () => {
    const g = new SwingGuard();
    g.arm();
    expect(g.blocks(0.5, false)).toBe(true);
    expect(g.blocks(FRAME, true)).toBe(true);
  });

  it('arming again for the next turn shuts it again', () => {
    const g = new SwingGuard();
    g.arm();
    framesShut(g);
    g.arm();
    expect(g.blocks(FRAME, false)).toBe(true);
  });

  it('reads the button for the 3-click swing and the pull-back for the analog swing', () => {
    expect(swingBusy(idle, false)).toBe(false);
    expect(swingBusy({ ...idle, press: true }, false)).toBe(true);
    expect(swingBusy({ ...idle, held: true }, false)).toBe(true);
    // A mouse drag needs the left button, which is the swing button.
    expect(swingBusy({ ...idle, held: true, dragY: -40 }, true)).toBe(true);
    const start = TUNING.swing.analogStartY;
    expect(swingBusy({ ...idle, stickY: start - 0.1 }, true)).toBe(true);
    expect(swingBusy({ ...idle, stickY: start + 0.1 }, true)).toBe(false);
    // The 3-click swing does not care where the stick rests.
    expect(swingBusy({ ...idle, stickY: -1 }, false)).toBe(false);
  });
});
