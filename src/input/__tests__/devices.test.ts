import { describe, expect, it, vi } from 'vitest';
import type { DeviceId, InputAction, InputManager } from '../../core/types';
import { ACTIONS, AXES, INPUT_CONFIG, KBM_BINDINGS, PAD, PAD_BINDINGS, actionGlyphs, axisGlyph, createInput } from '..';
import type { TimedSwingInput } from '../swing';

/* ── A window just big enough for createInput, so the tests run in plain Node. ── */

type Listener = (e: unknown) => void;

class FakeTarget {
  listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, e: object) {
    for (const fn of this.listeners.get(type) ?? []) fn(e);
  }
  count(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
}

interface FakePad {
  id: string;
  index: number;
  connected: boolean;
  mapping: string;
  buttons: { pressed: boolean; value: number }[];
  axes: number[];
  vibrationActuator?: { playEffect: (...args: unknown[]) => Promise<unknown> };
}

function makePad(index: number, id = 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e)'): FakePad {
  return {
    id, index, connected: true, mapping: 'standard',
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    axes: [0, 0, 0, 0],
  };
}

class FakeWindow extends FakeTarget {
  clock = 1000;
  pads: (FakePad | null)[] = [null, null, null, null];
  document = Object.assign(new FakeTarget(), { visibilityState: 'visible' });
  navigator = { getGamepads: () => this.pads };
  performance = { now: () => this.clock };

  key(type: 'keydown' | 'keyup', code: string, extra: Record<string, unknown> = {}) {
    const e = { code, timeStamp: this.clock, repeat: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, target: null, preventDefault: vi.fn(), ...extra };
    this.dispatch(type, e);
    return e;
  }
  pointer(type: string, extra: Record<string, unknown> = {}) {
    const e = { button: 0, clientX: 100, clientY: 100, timeStamp: this.clock, target: null, preventDefault: vi.fn(), ...extra };
    this.dispatch(type, e);
    return e;
  }
}

function setup(): { win: FakeWindow; input: InputManager; frame: (dt?: number) => void } {
  const win = new FakeWindow();
  const input = createInput(win as unknown as Window);
  const frame = (dt = 1 / 60) => {
    win.clock += dt * 1000;
    input.update(dt);
  };
  return { win, input, frame };
}

function setButton(pad: FakePad, i: number, down: boolean) {
  pad.buttons[i] = { pressed: down, value: down ? 1 : 0 };
}

describe('bindings', () => {
  it('every action has a keyboard-and-mouse binding, a gamepad binding, and glyphs for both', () => {
    for (const a of ACTIONS) {
      expect(KBM_BINDINGS[a].length, a).toBeGreaterThan(0);
      expect(PAD_BINDINGS[a].length, a).toBeGreaterThan(0);
      for (const kind of ['kbm', 'gamepad'] as const) {
        for (const g of actionGlyphs(a, kind)) expect(g.length, `${a} ${kind}`).toBeGreaterThan(0);
      }
      for (const family of ['playstation', 'nintendo'] as const) expect(actionGlyphs(a, 'gamepad', family)[0]).toBeTruthy();
    }
    for (const ax of AXES) {
      expect(axisGlyph(ax, 'kbm')).toBeTruthy();
      expect(axisGlyph(ax, 'gamepad')).toBeTruthy();
    }
  });

  it('glyph() answers for every action on every device', () => {
    const { input } = setup();
    for (const id of ['kbm', 'pad0', 'pad1', 'pad2', 'pad3'] as DeviceId[]) {
      for (const a of ACTIONS) expect(input.glyph(a, id), `${a} ${id}`).toBeTruthy();
    }
    expect(input.glyph('swing', 'kbm')).toBe('Space');
    expect(input.glyph('discNext', 'pad0')).toBe('RB');
    expect(input.glyph('noseUp', 'pad0')).toBe('LT+D↑');
    expect(input.glyph('retry', 'pad0')).toBe('Hold View');
    expect(input.glyph('skip', 'kbm')).toBe('Enter');
    expect(input.glyph('skip', 'pad0')).toBe('B');
  });

  it('next and skip never share a control with the swing', () => {
    expect(actionGlyphs('skip', 'kbm')).toEqual(['Enter']);
    expect(actionGlyphs('skip', 'gamepad')).toEqual(['B']);
    const swingKeys = KBM_BINDINGS.swing.map((b) => JSON.stringify(b));
    for (const b of KBM_BINDINGS.skip) expect(swingKeys).not.toContain(JSON.stringify(b));
    const swingButtons = PAD_BINDINGS.swing.flatMap((b) => ('button' in b ? [b.button] : []));
    for (const b of PAD_BINDINGS.skip) expect('button' in b && swingButtons.includes(b.button)).toBe(false);
  });

  it('a pad press of A swings and confirms but does not skip; B skips', () => {
    const { win, input, frame } = setup();
    const pad = makePad(0);
    win.pads[0] = pad;
    frame();
    setButton(pad, PAD.A, true);
    frame();
    const d = input.device('pad0');
    expect([d.pressed('swing'), d.pressed('confirm'), d.pressed('skip')]).toEqual([true, true, false]);
    setButton(pad, PAD.A, false);
    setButton(pad, PAD.B, true);
    frame();
    expect([d.pressed('swing'), d.pressed('skip'), d.pressed('back')]).toEqual([false, true, true]);
  });

  it('the glyphs follow the pad family', () => {
    const { win, input, frame } = setup();
    win.pads[1] = makePad(1, 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)');
    frame();
    expect(input.glyph('confirm', 'pad1')).toBe('✕');
    expect(input.glyph('discPrev', 'pad1')).toBe('L1');
  });

  it('every action is reachable on keyboard and mouse', () => {
    for (const a of ACTIONS) {
      const { win, input, frame } = setup();
      const b = KBM_BINDINGS[a][0];
      if ('key' in b) win.key('keydown', b.key);
      else if ('mouse' in b) win.pointer('pointerdown', { button: b.mouse });
      else win.dispatch('wheel', { deltaY: 120 * b.wheel, deltaMode: 0, ctrlKey: false, target: null });
      frame();
      expect(input.device('kbm').pressed(a), a).toBe(true);
      expect(input.any().pressed(a), a).toBe(true);
    }
  });

  it('every action is reachable on a gamepad', () => {
    for (const a of ACTIONS) {
      const { win, input, frame } = setup();
      const pad = makePad(0);
      win.pads[0] = pad;
      frame();
      const b = PAD_BINDINGS[a][0];
      let fired = false;
      const check = () => {
        if (input.device('pad0').pressed(a)) fired = true;
      };
      if ('axis' in b) {
        pad.axes[b.axis] = b.dir;
        frame();
        check();
      } else {
        if (b.with !== undefined) setButton(pad, b.with, true);
        setButton(pad, b.button, true);
        frame();
        check();
        if (b.holdS !== undefined) {
          for (let t = 0; t < b.holdS + 0.1; t += 1 / 60) {
            frame();
            check();
          }
        }
        if (b.tap) {
          setButton(pad, b.button, false);
          frame();
          check();
        }
      }
      expect(fired, a).toBe(true);
    }
  });
});

describe('keyboard and mouse', () => {
  it('press, hold, release, and a tap inside one frame', () => {
    const { win, input, frame } = setup();
    const kbm = input.device('kbm');
    win.key('keydown', 'KeyF');
    frame();
    expect(kbm.pressed('styleCycle')).toBe(true);
    expect(kbm.held('styleCycle')).toBe(true);
    frame();
    expect(kbm.pressed('styleCycle')).toBe(false);
    expect(kbm.held('styleCycle')).toBe(true);
    win.key('keyup', 'KeyF');
    frame();
    expect(kbm.released('styleCycle')).toBe(true);
    expect(kbm.held('styleCycle')).toBe(false);

    win.key('keydown', 'KeyT');
    win.key('keyup', 'KeyT');
    frame();
    expect(kbm.pressed('shotCycle')).toBe(true);
    expect(kbm.released('shotCycle')).toBe(true);
    expect(kbm.held('shotCycle')).toBe(false);
  });

  it('OS key repeat does not re-press; repeat() runs on its own clock at any frame rate', () => {
    const counts: number[] = [];
    for (const hz of [30, 144]) {
      const { win, input, frame } = setup();
      win.key('keydown', 'ArrowUp');
      let n = 0;
      let presses = 0;
      for (let t = 0; t < 1.0; t += 1 / hz) {
        win.key('keydown', 'ArrowUp', { repeat: true });
        frame(1 / hz);
        if (input.device('kbm').repeat('menuUp')) n++;
        if (input.device('kbm').pressed('menuUp')) presses++;
      }
      expect(presses).toBe(1);
      counts.push(n);
    }
    // 1 on press, then one per 80 ms after 350 ms: about 9 in a second.
    for (const n of counts) expect(n).toBeGreaterThanOrEqual(8);
    for (const n of counts) expect(n).toBeLessThanOrEqual(10);
  });

  it('swallows only bound keys, never shortcuts, and ignores text fields', () => {
    const { win, input, frame } = setup();
    expect(win.key('keydown', 'Space').preventDefault).toHaveBeenCalled();
    expect(win.key('keydown', 'KeyZ').preventDefault).not.toHaveBeenCalled();
    expect(win.key('keydown', 'F5').preventDefault).not.toHaveBeenCalled();
    const reload = win.key('keydown', 'KeyR', { metaKey: true });
    expect(reload.preventDefault).not.toHaveBeenCalled();
    win.key('keydown', 'KeyC', { ctrlKey: true });
    const typed = win.key('keydown', 'KeyE', { target: { tagName: 'INPUT', type: 'text' } });
    expect(typed.preventDefault).not.toHaveBeenCalled();
    frame();
    const kbm = input.device('kbm');
    expect(kbm.pressed('swing')).toBe(true);
    expect(kbm.pressed('retry')).toBe(false);
    expect(kbm.pressed('resetAim')).toBe(false);
    expect(kbm.pressed('discNext')).toBe(false);
    win.key('keydown', 'KeyE', { target: { tagName: 'DIV', isContentEditable: true } });
    frame();
    expect(kbm.pressed('discNext')).toBe(false);
  });

  it('clears held state on blur and when hidden', () => {
    const { win, input, frame } = setup();
    win.key('keydown', 'ShiftLeft');
    win.pointer('pointerdown', { button: 0 });
    frame();
    expect(input.device('kbm').held('fine')).toBe(true);
    expect(input.device('kbm').held('swing')).toBe(true);
    win.dispatch('blur', {});
    frame();
    expect(input.device('kbm').held('fine')).toBe(false);
    expect(input.device('kbm').held('swing')).toBe(false);
    win.key('keydown', 'KeyV');
    frame();
    win.document.visibilityState = 'hidden';
    win.document.dispatch('visibilitychange', {});
    frame();
    expect(input.device('kbm').held('targetView')).toBe(false);
  });

  it('aim keys and drags drive the axes', () => {
    const { win, input, frame } = setup();
    const kbm = input.device('kbm');
    win.key('keydown', 'KeyD');
    frame();
    expect(kbm.axis('aimX')).toBe(1);
    win.key('keydown', 'ArrowLeft');
    frame();
    expect(kbm.axis('aimX')).toBe(0);
    win.key('keyup', 'KeyD');
    frame();
    expect(kbm.axis('aimX')).toBe(-1);

    win.pointer('pointermove', { clientX: 100, clientY: 100 });
    win.pointer('pointerdown', { button: 2, clientX: 100, clientY: 100 });
    win.pointer('pointermove', { clientX: 106, clientY: 103 });
    frame(1 / 60);
    // 6 px in a 60 Hz frame is 360 px/s.
    expect(kbm.axis('lookX')).toBeCloseTo(360 / INPUT_CONFIG.dragPxPerS, 9);
    expect(kbm.axis('lookY')).toBeCloseTo(-180 / INPUT_CONFIG.dragPxPerS, 9);
    expect(kbm.axis('swingX')).toBe(0);
    expect(kbm.pointer).toMatchObject({ x: 106, y: 103, dx: 6, dy: 3, right: true, left: false });
  });

  it('a right click on the game canvas does not open the browser menu; elsewhere it does', () => {
    const { win } = setup();
    expect(win.pointer('contextmenu', { target: { tagName: 'CANVAS' } }).preventDefault).toHaveBeenCalled();
    expect(win.pointer('contextmenu', { target: { tagName: 'P' } }).preventDefault).not.toHaveBeenCalled();
  });

  it('the wheel steps discs', () => {
    const { win, input, frame } = setup();
    win.dispatch('wheel', { deltaY: 40, deltaMode: 0, ctrlKey: false, target: null });
    frame();
    expect(input.device('kbm').pressed('discNext')).toBe(false);
    win.dispatch('wheel', { deltaY: 20, deltaMode: 0, ctrlKey: false, target: null });
    frame();
    expect(input.device('kbm').pressed('discNext')).toBe(true);
    expect(input.device('kbm').pointer!.wheel).toBe(1);
    win.dispatch('wheel', { deltaY: -3, deltaMode: 1, ctrlKey: false, target: null });
    frame();
    expect(input.device('kbm').pressed('discPrev')).toBe(true);
  });

  it('swingInput carries the press time inside the frame and the left drag', () => {
    const { win, input, frame } = setup();
    win.clock += 6;
    win.key('keydown', 'Space');
    win.clock += 10;
    input.update(0.016);
    const s = input.device('kbm').swingInput() as TimedSwingInput;
    expect(s.press).toBe(true);
    expect(s.pressAgoS).toBeCloseTo(0.01, 9);
    win.key('keyup', 'Space');
    frame();

    win.pointer('pointermove', { clientX: 200, clientY: 300 });
    win.pointer('pointerdown', { button: 0, clientX: 200, clientY: 300 });
    frame();
    win.pointer('pointermove', { clientX: 204, clientY: 280 });
    frame();
    const d = input.device('kbm').swingInput();
    expect(d.held).toBe(true);
    expect(d.dragX).toBe(4);
    expect(d.dragY).toBe(20);
    expect(d.stickY).toBe(0);
  });
});

describe('gamepads', () => {
  it('a stubbed pad connects, drives actions and axes, and disconnects', () => {
    const { win, input, frame } = setup();
    const changed = vi.fn();
    input.onDevicesChanged(changed);
    frame();
    expect(input.devices().map((d) => d.id)).toEqual(['kbm']);
    expect(input.device('pad0').connected).toBe(false);

    const pad = makePad(0);
    win.pads[0] = pad;
    frame();
    expect(changed).toHaveBeenCalledTimes(1);
    const p0 = input.device('pad0');
    expect(p0.connected).toBe(true);
    expect(p0.kind).toBe('gamepad');
    expect(p0.label).toBe('Xbox Wireless Controller');
    expect(input.devices().map((d) => d.id)).toEqual(['kbm', 'pad0']);

    setButton(pad, PAD.A, true);
    frame();
    expect(p0.pressed('confirm')).toBe(true);
    expect(p0.pressed('swing')).toBe(true);
    expect((p0.swingInput() as TimedSwingInput).press).toBe(true);
    expect(input.lastActive()).toBe('pad0');
    expect(input.any().pressed('confirm')).toBe(true);
    expect(input.any().id).toBe('pad0');
    setButton(pad, PAD.A, false);
    frame();
    expect(p0.released('swing')).toBe(true);

    // Dead zone 0.15, rescaled so the rim still reads 1.
    pad.axes[0] = 0.1;
    frame();
    expect(p0.axis('aimX')).toBe(0);
    pad.axes[0] = 0.6;
    frame();
    expect(p0.axis('aimX')).toBeCloseTo((0.6 - 0.15) / 0.85, 9);
    pad.axes[0] = 1;
    frame();
    expect(p0.axis('aimX')).toBeCloseTo(1, 9);
    pad.axes[0] = 0;

    // Right stick pulled toward the player reads −1 on the swing axis; Y is flipped to +forward.
    pad.axes[3] = 1;
    frame();
    expect(p0.axis('swingY')).toBeCloseTo(-1, 9);
    expect(p0.swingInput().stickY).toBeCloseTo(-1, 9);
    expect(p0.axis('lookY')).toBe(0);

    // With LB held the right stick looks around instead.
    setButton(pad, PAD.LB, true);
    pad.axes[2] = 1;
    pad.axes[3] = 0;
    frame();
    expect(p0.axis('lookX')).toBeCloseTo(1, 9);
    expect(p0.axis('swingX')).toBe(0);
    setButton(pad, PAD.LB, false);
    pad.axes[2] = 0;
    frame();
    // That LB hold was spent looking, so it is not a disc change.
    expect(p0.pressed('discPrev')).toBe(false);

    // Disconnect while holding things: state clears, listeners hear it, kbm takes over.
    setButton(pad, PAD.RT, true);
    frame();
    expect(p0.held('targetView')).toBe(true);
    win.pads[0] = null;
    win.dispatch('gamepaddisconnected', {});
    frame();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(p0.connected).toBe(false);
    expect(p0.held('targetView')).toBe(false);
    expect(p0.axis('aimX')).toBe(0);
    expect(input.devices().map((d) => d.id)).toEqual(['kbm']);
    expect(input.lastActive()).toBe('kbm');
    expect(input.any().held('targetView')).toBe(false);
  });

  it('LB taps change disc; LT turns the D-pad to nose', () => {
    const { win, input, frame } = setup();
    const pad = makePad(0);
    win.pads[0] = pad;
    frame();
    const p0 = input.device('pad0');

    setButton(pad, PAD.LB, true);
    frame();
    expect(p0.pressed('tabPrev')).toBe(true);
    expect(p0.pressed('discPrev')).toBe(false);
    setButton(pad, PAD.LB, false);
    frame();
    expect(p0.pressed('discPrev')).toBe(true);

    setButton(pad, PAD.UP, true);
    frame();
    expect(p0.pressed('launchUp')).toBe(true);
    expect(p0.pressed('noseUp')).toBe(false);
    setButton(pad, PAD.UP, false);
    frame();
    pad.buttons[PAD.LT] = { pressed: true, value: 0.9 };
    setButton(pad, PAD.UP, true);
    frame();
    expect(p0.pressed('noseUp')).toBe(true);
    expect(p0.held('launchUp')).toBe(false);
    expect(p0.held('fine')).toBe(true);
  });

  it('View taps for the map and holds for retry', () => {
    const { win, input, frame } = setup();
    const pad = makePad(0);
    win.pads[0] = pad;
    frame();
    const p0 = input.device('pad0');
    setButton(pad, PAD.VIEW, true);
    frame();
    setButton(pad, PAD.VIEW, false);
    frame();
    expect(p0.pressed('mapView')).toBe(true);

    setButton(pad, PAD.VIEW, true);
    let retry = 0;
    let map = 0;
    for (let i = 0; i < 60; i++) {
      frame();
      if (p0.pressed('retry')) retry++;
    }
    setButton(pad, PAD.VIEW, false);
    frame();
    if (p0.pressed('mapView')) map++;
    expect(retry).toBe(1);
    expect(map).toBe(0);
  });

  it('four pads at once, each its own device', () => {
    const { win, input, frame } = setup();
    for (let i = 0; i < 4; i++) win.pads[i] = makePad(i);
    frame();
    expect(input.devices()).toHaveLength(5);
    setButton(win.pads[2]!, PAD.B, true);
    frame();
    expect(input.device('pad2').pressed('back')).toBe(true);
    expect(input.device('pad1').pressed('back')).toBe(false);
    expect(input.lastActive()).toBe('pad2');
  });

  it('rumble is guarded', async () => {
    const { win, input, frame } = setup();
    const play = vi.fn(() => Promise.resolve('complete'));
    const pad = makePad(0);
    pad.vibrationActuator = { playEffect: play };
    win.pads[0] = pad;
    const quiet = makePad(1);
    win.pads[1] = quiet;
    const angry = makePad(2);
    angry.vibrationActuator = { playEffect: () => Promise.reject(new Error('NotAllowed')) };
    win.pads[2] = angry;
    frame();
    input.rumble('pad0', 0.7, 120);
    expect(play).toHaveBeenCalledWith('dual-rumble', expect.objectContaining({ duration: 120, strongMagnitude: 0.7 }));
    expect(() => input.rumble('pad1', 1, 100)).not.toThrow();
    expect(() => input.rumble('pad2', 1, 100)).not.toThrow();
    expect(() => input.rumble('pad3', 1, 100)).not.toThrow();
    expect(() => input.rumble('kbm', 1, 100)).not.toThrow();
    await Promise.resolve();
  });

  it('a page without the Gamepad API still works', () => {
    const win = new FakeWindow();
    (win as unknown as { navigator: object }).navigator = {};
    const input = createInput(win as unknown as Window);
    expect(() => input.update(0.016)).not.toThrow();
    expect(input.devices()).toHaveLength(1);
  });
});

describe('lifecycle', () => {
  it('dispose removes every listener', () => {
    const { win, input } = setup();
    expect(win.count() + win.document.count()).toBeGreaterThan(0);
    input.dispose();
    expect(win.count() + win.document.count()).toBe(0);
  });

  it('every action name in the contract is covered', () => {
    const all: InputAction[] = [
      'confirm', 'back', 'pause', 'menuUp', 'menuDown', 'menuLeft', 'menuRight', 'tabPrev', 'tabNext', 'swing',
      'discNext', 'discPrev', 'styleCycle', 'shotCycle', 'hyzerMore', 'hyzerLess', 'launchUp', 'launchDown', 'noseUp',
      'noseDown', 'targetView', 'mapView', 'scorecard', 'resetAim', 'skip', 'retry', 'fine',
    ];
    expect([...ACTIONS].sort()).toEqual([...all].sort());
  });
});

describe('press times', () => {
  /** A window whose interval timer the test runs by hand, between frames. */
  class TimerWindow extends FakeWindow {
    tick: (() => void) | null = null;
    setInterval(fn: () => void): number {
      this.tick = fn;
      return 1;
    }
    clearInterval(): void {
      this.tick = null;
    }
  }

  function padSetup() {
    const win = new TimerWindow();
    const input = createInput(win as unknown as Window);
    const pad = { ...makePad(0), timestamp: 0 };
    win.pads[0] = pad;
    const at = (ms: number) => {
      win.clock = ms;
    };
    const frame = (ms: number) => {
      const dt = (ms - win.clock) / 1000;
      win.clock = ms;
      input.update(dt);
    };
    frame(1000);
    return { win, input, pad, at, frame };
  }

  it('keys and clicks carry their event time and the sample time, however late the frame reads them', () => {
    const { win, input } = setup();
    win.clock = 2000;
    win.key('keydown', 'Space');
    // A 150 ms stall before the frame got to it: the press is still dated by its event.
    win.clock = 2150;
    input.update(0.1);
    const s = input.device('kbm').swingInput() as TimedSwingInput;
    expect(s.press).toBe(true);
    expect(s.atMs).toBe(2150);
    expect(s.pressAtMs).toBe(2000);
    expect(s.pressAgoS).toBeCloseTo(0.15, 9);
  });

  it('a pad tap shorter than a frame still swings, dated by the pad when its clock marks changes', () => {
    const { win, input, pad, at, frame } = padSetup();
    expect(win.tick).not.toBeNull();
    // Down at 1006.5, up at 1011; samples at 1004, 1008, 1012; the frame reads at 1016.7.
    at(1004);
    win.tick!();
    setButton(pad, PAD.A, true);
    pad.timestamp = 1006.5;
    at(1008);
    win.tick!();
    setButton(pad, PAD.A, false);
    pad.timestamp = 1011;
    at(1012);
    win.tick!();
    frame(1016.7);
    const s = input.device('pad0').swingInput() as TimedSwingInput;
    expect(s.press).toBe(true);
    expect(s.pressAtMs).toBe(1006.5);
    expect(s.pressAgoS).toBeCloseTo(0.0102, 9);
    frame(1033.4);
    expect((input.device('pad0').swingInput() as TimedSwingInput).press).toBe(false);
  });

  it('a pad whose clock ticks without changes is dated mid-gap between samples', () => {
    const { win, input, pad, at, frame } = padSetup();
    // The timestamp moves with nothing new: it marks polls, so it cannot date an edge.
    at(1004);
    pad.timestamp = 1003;
    win.tick!();
    at(1008);
    pad.timestamp = 1007;
    win.tick!();
    setButton(pad, PAD.A, true);
    pad.timestamp = 1011;
    at(1012);
    win.tick!();
    frame(1016.7);
    const s = input.device('pad0').swingInput() as TimedSwingInput;
    expect(s.press).toBe(true);
    expect(s.pressAtMs).toBe(1010);
  });

  it('a pad clock that restarts is still trusted to date changes', () => {
    const { win, input, pad, at, frame } = padSetup();
    setButton(pad, PAD.B, true);
    pad.timestamp = 1002;
    at(1004);
    win.tick!();
    // Back to zero with nothing new, as after a reconnect: not a clock that ticks on its own.
    pad.timestamp = 0;
    at(1008);
    win.tick!();
    setButton(pad, PAD.A, true);
    pad.timestamp = 1009.5;
    at(1012);
    win.tick!();
    frame(1016.7);
    expect((input.device('pad0').swingInput() as TimedSwingInput).pressAtMs).toBe(1009.5);
  });

  it('without samples between frames, a pad press is dated mid-frame', () => {
    const { input, pad, frame } = padSetup();
    frame(1016);
    setButton(pad, PAD.A, true);
    frame(1048);
    const s = input.device('pad0').swingInput() as TimedSwingInput;
    expect(s.press).toBe(true);
    expect(s.pressAtMs).toBe(1032);
    expect(s.atMs).toBe(1048);
  });
});
