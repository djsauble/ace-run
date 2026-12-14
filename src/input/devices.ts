/**
 * Keyboard, mouse, and up to four gamepads behind one action layer (DESIGN §15).
 *
 * Good-citizen rules: only keys the game binds are swallowed; nothing with Ctrl, Alt, or Meta is
 * touched, so browser shortcuts work; keys typed into text fields are ignored; held state clears
 * when the window loses focus.
 */
import type {
  DeviceId, DeviceState, InputAction, InputAxis, InputManager, PointerState, SwingInput,
} from '../core/types';
import { TUNING } from '../tuning';
import {
  ACTIONS, AXES, BOUND_CODES, INPUT_CONFIG, KBM_AXES, KBM_BINDINGS, PAD, PAD_AXES, PAD_BINDINGS,
  actionGlyphs, padFamily, type PadFamily,
} from './bindings';
import { PadClock, type PadDating } from './padClock';
import type { DragSample, StickSample, TimedSwingInput } from './swing';

const PAD_IDS = ['pad0', 'pad1', 'pad2', 'pad3'] as const;
/**
 * Pads are polled, so a press is only known to lie between two samples. Sampling between frames
 * narrows that gap from a frame to a few ms and catches taps shorter than a frame.
 */
const PAD_SAMPLE_MS = 4;
/** A press dated further back than this came from a clock we cannot trust; treat it as now. */
const MAX_PRESS_AGO_S = 1;
const N = ACTIONS.length;
const ACTION_INDEX = new Map<InputAction, number>(ACTIONS.map((a, i) => [a, i]));
const AXIS_INDEX = new Map<InputAxis, number>(AXES.map((a, i) => [a, i]));
const SWING = ACTION_INDEX.get('swing')!;

/** Per-action edges, holds, and key repeat for one device. */
class ActionTrack {
  held = new Uint8Array(N);
  pressed = new Uint8Array(N);
  released = new Uint8Array(N);
  repeat = new Uint8Array(N);
  private repeatT = new Float64Array(N);

  /** rawDown: a fresh down edge arrived since the last frame (it may already be up again). */
  commit(dt: number, rawHeld: (i: number) => boolean, rawDown: (i: number) => boolean): void {
    for (let i = 0; i < N; i++) {
      const was = this.held[i] === 1;
      const now = rawHeld(i);
      const edge = rawDown(i);
      const pressed = edge || (now && !was);
      this.pressed[i] = pressed ? 1 : 0;
      this.released[i] = (was && !now) || (edge && !now) ? 1 : 0;
      this.held[i] = now ? 1 : 0;
      let rep = pressed;
      if (pressed) {
        this.repeatT[i] = INPUT_CONFIG.repeatDelayS;
      } else if (now) {
        this.repeatT[i] -= dt;
        if (this.repeatT[i] <= 0) {
          rep = true;
          // One repeat per frame at most; carry the remainder so the rate holds at any fps.
          this.repeatT[i] = Math.max(this.repeatT[i] + INPUT_CONFIG.repeatIntervalS, 0.25 * INPUT_CONFIG.repeatIntervalS);
        }
      }
      this.repeat[i] = rep ? 1 : 0;
    }
  }

  clear(): void {
    this.held.fill(0);
    this.pressed.fill(0);
    this.released.fill(0);
    this.repeat.fill(0);
  }
}

abstract class BaseDevice implements DeviceState {
  abstract readonly id: DeviceId;
  abstract readonly kind: 'kbm' | 'gamepad';
  abstract readonly label: string;
  abstract readonly connected: boolean;
  pointer: PointerState | null = null;
  readonly track = new ActionTrack();
  readonly axes = new Float64Array(AXES.length);
  protected readonly swing: TimedSwingInput = {
    press: false, held: false, stickX: 0, stickY: 0, dragX: 0, dragY: 0, pressAgoS: 0, pressAtMs: 0, atMs: 0,
  };

  /** Stamp this frame's swing input: sampled at `now`, pressed at `pressAt` (both performance.now() ms). */
  protected stampSwing(now: number, pressAt: number): void {
    const s = this.swing;
    s.atMs = now;
    const ago = (now - pressAt) / 1000;
    const ok = s.press && Number.isFinite(ago) && ago >= 0 && ago <= MAX_PRESS_AGO_S;
    s.pressAtMs = s.press ? (ok ? pressAt : now) : 0;
    s.pressAgoS = ok ? ago : 0;
  }

  // Hold-off (holdOffPresses): presses are swallowed until `holdUntil`, which each new press pushes
  // out, never past `holdCap`.
  private holdUntil = 0;
  private holdCap = 0;
  private lastPressAt = -Infinity;
  private holding = false;

  /** After each commit: note presses, and run the hold-off on the same clock. */
  protected settle(now: number): void {
    const any = this.track.pressed.includes(1);
    if (any) this.lastPressAt = now;
    if (this.holdUntil <= 0) return;
    if (any) this.holdUntil = Math.max(this.holdUntil, Math.min(this.holdCap, now + INPUT_CONFIG.holdOffQuietS * 1000));
    this.holding = now < this.holdUntil;
    if (!this.holding) this.holdUntil = this.holdCap = 0;
  }

  /** Start a hold-off at `now` if this device is mid-mash: it pressed something just now, or holds something. */
  holdOff(now: number): boolean {
    if (!this.connected) return false;
    const recent = now - this.lastPressAt <= INPUT_CONFIG.holdOffRecentS * 1000;
    if (!recent && !this.track.held.includes(1)) return false;
    this.holdUntil = Math.max(this.holdUntil, now + INPUT_CONFIG.holdOffMinS * 1000);
    this.holdCap = Math.max(this.holdCap, now + INPUT_CONFIG.holdOffMaxS * 1000);
    this.holding = true;
    return true;
  }

  /** True while a hold-off swallows this device's presses. */
  get heldOff(): boolean {
    return this.holding;
  }

  pressed(a: InputAction): boolean { return !this.holding && this.track.pressed[ACTION_INDEX.get(a)!] === 1; }
  held(a: InputAction): boolean { return this.track.held[ACTION_INDEX.get(a)!] === 1; }
  released(a: InputAction): boolean { return this.track.released[ACTION_INDEX.get(a)!] === 1; }
  repeat(a: InputAction): boolean { return !this.holding && this.track.repeat[ACTION_INDEX.get(a)!] === 1; }
  axis(a: InputAxis): number { return this.axes[AXIS_INDEX.get(a)!]; }
  /** A fresh object is not made per call; read it before the next update. */
  swingInput(): SwingInput { return this.swing; }
}

/* ───────────────────────────── Keyboard and mouse ───────────────────────────── */

class KbmDevice extends BaseDevice {
  readonly id: DeviceId = 'kbm';
  readonly kind = 'kbm' as const;
  readonly label = 'Keyboard and mouse';
  readonly connected = true;
  override pointer: PointerState = { x: 0, y: 0, dx: 0, dy: 0, left: false, right: false, wheel: 0 };

  // Raw state written by events, read once per frame.
  keysDown = new Set<string>();
  keyEdges = new Set<string>();
  edgeTime = new Map<string, number>();
  mouseDown = [false, false, false];
  mouseEdge = [false, false, false];
  mouseEdgeTime = [0, 0, 0];
  wheelPx = 0;
  wheelSteps = 0;
  px = 0;
  py = 0;
  hasPos = false;
  accDx = 0;
  accDy = 0;
  drag = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
  /** The left drag since the last frame, one entry per pointer event, in the swing's axes (+y up). */
  dragIn: DragSample[] = [];
  private dragOut: DragSample[] = [];

  private keyHeld = (code: string) => this.keysDown.has(code);

  commit(dt: number, now: number): void {
    const wheel = this.wheelSteps;
    this.track.commit(
      dt,
      (i) => {
        for (const b of KBM_BINDINGS[ACTIONS[i]]) {
          if ('key' in b ? this.keysDown.has(b.key) : 'mouse' in b ? this.mouseDown[b.mouse] : false) return true;
        }
        return false;
      },
      (i) => {
        for (const b of KBM_BINDINGS[ACTIONS[i]]) {
          if ('key' in b ? this.keyEdges.has(b.key) : 'mouse' in b ? this.mouseEdge[b.mouse] : wheel !== 0 && Math.sign(wheel) === b.wheel) return true;
        }
        return false;
      },
    );
    this.settle(now);

    const p = this.pointer;
    p.x = this.px;
    p.y = this.py;
    p.dx = this.accDx;
    p.dy = this.accDy;
    p.left = this.mouseDown[0];
    p.right = this.mouseDown[2];
    p.wheel = wheel;

    const rate = dt > 0 ? 1 / (dt * INPUT_CONFIG.dragPxPerS) : 0;
    for (let i = 0; i < AXES.length; i++) {
      const b = KBM_AXES[AXES[i]];
      if ('neg' in b) {
        this.axes[i] = (b.pos.some(this.keyHeld) ? 1 : 0) - (b.neg.some(this.keyHeld) ? 1 : 0);
      } else {
        const d = this.drag[b.drag];
        // Screen y grows downward; the game's +y is up.
        const v = b.dim === 'x' ? d.x : -d.y;
        this.axes[i] = Math.max(-1, Math.min(1, v * rate));
      }
    }

    const s = this.swing;
    s.press = this.track.pressed[SWING] === 1;
    s.held = this.track.held[SWING] === 1;
    s.stickX = 0;
    s.stickY = 0;
    s.dragX = this.drag[0].x;
    s.dragY = -this.drag[0].y;
    // Handed over by reference; the list handed over last frame is free again and collects the next.
    const spare = this.dragOut;
    this.dragOut = this.dragIn;
    s.drags = this.dragOut;
    this.dragIn = spare;
    this.dragIn.length = 0;
    // The event's own timestamp, not the frame: a stall between the press and this read moves nothing.
    this.stampSwing(now, s.press ? this.swingEdgeTime(now) : now);

    this.keyEdges.clear();
    this.mouseEdge.fill(false);
    this.wheelSteps = 0;
    this.accDx = this.accDy = 0;
    for (const d of this.drag) d.x = d.y = 0;
  }

  /** Timestamp of the earliest swing press this frame, in the performance.now() clock. */
  private swingEdgeTime(now: number): number {
    let t = Infinity;
    for (const b of KBM_BINDINGS.swing) {
      if ('key' in b && this.keyEdges.has(b.key)) t = Math.min(t, this.edgeTime.get(b.key) ?? now);
      if ('mouse' in b && this.mouseEdge[b.mouse]) t = Math.min(t, this.mouseEdgeTime[b.mouse]);
    }
    return Number.isFinite(t) && t > 0 ? t : now;
  }

  releaseAll(): void {
    this.keysDown.clear();
    this.mouseDown.fill(false);
    this.dragIn.length = 0;
  }
}

/* ───────────────────────────────── Gamepads ───────────────────────────────── */

const MAX_BUTTONS = 17;
/** How much of a raw read is compared to tell whether it held anything new. */
const RAW_BUTTONS = 32;
const RAW_AXES = 16;
/** Stick samples kept between two frames, if frames stop coming (a hidden tab still samples slowly). */
const MAX_STICK_SAMPLES = 512;
/**
 * A non-standard pad on Chrome for Windows lists its axes by HID usage: X, Y, Z, Rx, Ry, Rz, then
 * slider, dial, wheel, and the hat at 9. Most such pads put the right stick on Z and Rz.
 */
const HAT_AXIS = 9;

/** Whether standard-layout button i is down in this read, whatever the pad's own layout. */
function buttonDown(gp: Gamepad, i: number, standard: boolean, hat: number): boolean {
  if (!standard && i >= PAD.UP && i <= PAD.RIGHT && hatDir(hat, i)) return true;
  const b = gp.buttons[i];
  if (!b) return false;
  // Triggers report travel; face buttons on some pads report a pressure value without `pressed`.
  if (i === PAD.LT || i === PAD.RT) return b.value > INPUT_CONFIG.triggerButton || (b.pressed && b.value === 0);
  return b.pressed || b.value > 0.5;
}

/** A HID hat on one axis: −1 is up, then each eighth turn clockwise adds 2/7; rest is outside ±1. */
function hatDir(hat: number, button: number): boolean {
  if (!Number.isFinite(hat) || Math.abs(hat) > 1.01) return false;
  const k = Math.round(((hat + 1) * 7) / 2) & 7;
  switch (button) {
    case PAD.UP: return k === 7 || k === 0 || k === 1;
    case PAD.RIGHT: return k >= 1 && k <= 3;
    case PAD.DOWN: return k >= 3 && k <= 5;
    default: return k >= 5 && k <= 7;
  }
}

/** The last press a pad saw, for the input tester. */
export interface PadPressInfo {
  /** Its estimated time (performance.now() ms). */
  atMs: number;
  /** How long before the read that first saw it that it is thought to have happened (ms). */
  ageMs: number;
  /** ± how sure that is (ms). */
  spreadMs: number;
  /** Dated at the pad's stamp, or at the middle of our two reads around it. */
  by: PadDating;
  /** Standard-mapping button index. */
  button: number;
}

class PadDevice extends BaseDevice {
  readonly kind = 'gamepad' as const;
  label = 'No controller';
  connected = false;
  family: PadFamily = 'xbox';
  /** The browser lays this pad out as the W3C standard mapping. If not, the layout is a guess. */
  standard = true;
  mapping = '';
  gamepad: Gamepad | null = null;
  btn = new Uint8Array(MAX_BUTTONS);
  prevBtn = new Uint8Array(MAX_BUTTONS);
  heldS = new Float64Array(MAX_BUTTONS);
  /** Held time at the moment of release, for taps. */
  releasedHeldS = new Float64Array(MAX_BUTTONS);
  spoiled = new Uint8Array(MAX_BUTTONS);
  raw = new Float64Array(4);
  dz = new Float64Array(4);
  readonly clock = new PadClock();
  lastPress: PadPressInfo | null = null;

  // Between frames: the state at the last sample, and the first down edge per button since the last
  // frame with the best known time for it (performance.now() ms).
  private sampBtn = new Uint8Array(MAX_BUTTONS);
  private sampAxes = new Float64Array(4);
  /** Which raw axes are the standard four; −1 for none. */
  private axisMap = [0, 1, 2, 3];
  private rawPrev = new Float64Array(RAW_BUTTONS * 2 + RAW_AXES).fill(NaN);
  /** What the game reads of the pad, as of the last read: button values, and the four stick axes as read. */
  private shownVal = new Float64Array(MAX_BUTTONS);
  private shownAxes = new Float64Array(4);
  /** This read's buttons, before they become the sample. */
  private downNow = new Uint8Array(MAX_BUTTONS);
  latchDown = new Uint8Array(MAX_BUTTONS);
  latchAt = new Float64Array(MAX_BUTTONS);
  /** Right-stick swing samples since the last frame, each at the moment its data describes. */
  private stickIn: StickSample[] = [];
  private stickOut: StickSample[] = [];
  private lastStickAt = -Infinity;
  private tmpDz = new Float64Array(4);

  constructor(readonly id: DeviceId) {
    super();
  }

  /** How its presses are dated, in words, for overlays that ask any device. */
  get dating(): string {
    if (!this.connected) return '';
    return this.clock.stampMovesAlone ? 'read times' : 'pad stamps';
  }

  connect(gp: Gamepad): void {
    this.connected = true;
    // Fakes and old browsers leave mapping out; they mean the standard one.
    this.mapping = typeof gp.mapping === 'string' ? gp.mapping : 'standard';
    this.standard = this.mapping === 'standard';
    const name = shortPadLabel(gp.id);
    this.label = this.standard ? name : `${name} (non-standard)`;
    this.family = this.standard ? padFamily(gp.id) : 'generic';
    const n = gp.axes.length;
    // The right stick of a non-standard pad: Z and Rz when there are that many axes. An axis that
    // rests far off center is a trigger, not a stick, so it is left out rather than read as held.
    const rest = (i: number) => i < n && Math.abs(gp.axes[i] ?? 0) <= 0.5;
    this.axisMap = this.standard ? [0, 1, 2, 3] : [0, 1, rest(2) ? 2 : -1, n >= 6 ? (rest(5) ? 5 : -1) : rest(3) ? 3 : -1];
    this.clock.reset();
    this.rawPrev.fill(NaN);
    this.lastStickAt = -Infinity;
  }

  /** True if anything in this raw read differs from the last one. Remembers this one. */
  private rawChanged(gp: Gamepad): boolean {
    const p = this.rawPrev;
    let changed = false;
    for (let i = 0; i < RAW_BUTTONS; i++) {
      const b = gp.buttons[i];
      const v = b ? b.value : NaN;
      const d = b ? (b.pressed ? 1 : 0) : NaN;
      if (!Object.is(v, p[2 * i]) || !Object.is(d, p[2 * i + 1])) changed = true;
      p[2 * i] = v;
      p[2 * i + 1] = d;
    }
    for (let i = 0; i < RAW_AXES; i++) {
      const v = i < gp.axes.length ? gp.axes[i] : NaN;
      if (!Object.is(v, p[2 * RAW_BUTTONS + i])) changed = true;
      p[2 * RAW_BUTTONS + i] = v;
    }
    return changed;
  }

  /**
   * Fills downNow, and says whether any of the buttons (value or down) or the four stick axes the game
   * reads differ from the last read. Remembers this one.
   */
  private shownChanged(gp: Gamepad, hat: number): boolean {
    let changed = false;
    for (let i = 0; i < MAX_BUTTONS; i++) {
      const b = gp.buttons[i];
      const v = b ? b.value : 0;
      const down = buttonDown(gp, i, this.standard, hat) ? 1 : 0;
      if (v !== this.shownVal[i] || down !== this.sampBtn[i]) changed = true;
      this.shownVal[i] = v;
      this.downNow[i] = down;
    }
    for (let i = 0; i < 4; i++) {
      const k = this.axisMap[i];
      const v = k >= 0 ? gp.axes[k] ?? 0 : 0;
      if (v !== this.shownAxes[i]) changed = true;
      this.shownAxes[i] = v;
    }
    return changed;
  }

  /** Read the pad between frames (and at the top of each frame), latching down edges with their time. */
  sample(gp: Gamepad, now: number): void {
    const stamp = typeof gp.timestamp === 'number' ? gp.timestamp : NaN;
    const hat = this.standard ? NaN : gp.axes[HAT_AXIS] ?? NaN;
    const c = this.clock;
    c.read(now, stamp, this.rawChanged(gp), this.shownChanged(gp, hat));
    for (let i = 0; i < MAX_BUTTONS; i++) {
      const down = this.downNow[i] === 1;
      if (down && !this.sampBtn[i] && !this.latchDown[i]) {
        this.latchDown[i] = 1;
        this.latchAt[i] = c.edgeAt;
        this.lastPress = { atMs: c.edgeAt, ageMs: now - c.edgeAt, spreadMs: c.edgeSpread, by: c.edgeBy, button: i };
      }
      this.sampBtn[i] = down ? 1 : 0;
    }
    for (let i = 0; i < 4; i++) {
      const k = this.axisMap[i];
      const v = k >= 0 ? gp.axes[k] ?? 0 : 0;
      this.sampAxes[i] = Number.isFinite(v) ? v : 0;
    }
    const at = this.clock.dataAt;
    if (Number.isFinite(at)) this.pushStick(at);
  }

  /** The swing axes as poll() derives them, at the moment the read's data describes. */
  private pushStick(at: number): void {
    const bx = PAD_AXES.swingX;
    const by = PAD_AXES.swingY;
    deadZone(this.sampAxes, bx.axis & ~1, this.tmpDz);
    const gate = (b: typeof bx) =>
      (b.whileButton !== undefined && !this.sampBtn[b.whileButton]) || (b.unlessButton !== undefined && this.sampBtn[b.unlessButton]);
    const gx = gate(bx);
    const gy = gate(by);
    const sx = bx.invert ? -1 : 1;
    const sy = by.invert ? -1 : 1;
    // A change seen late can carry a stamp older than a read already passed on: keep them in order.
    const t = Math.max(at, this.lastStickAt);
    this.lastStickAt = t;
    if (this.stickIn.length >= MAX_STICK_SAMPLES) this.stickIn.splice(0, MAX_STICK_SAMPLES / 2);
    this.stickIn.push({
      atMs: t,
      x: gx ? 0 : this.tmpDz[bx.axis] * sx,
      y: gy ? 0 : this.tmpDz[by.axis] * sy,
      rx: gx ? 0 : Math.max(-1, Math.min(1, this.sampAxes[bx.axis])) * sx,
      ry: gy ? 0 : Math.max(-1, Math.min(1, this.sampAxes[by.axis])) * sy,
    });
  }

  /** A plain button binding of action i went down since the last frame, even if it is already up. */
  private latchedEdge(i: number): boolean {
    for (const b of PAD_BINDINGS[ACTIONS[i]]) {
      if ('axis' in b || b.tap || b.holdS !== undefined) continue;
      if (!this.latchDown[b.button]) continue;
      if (b.with !== undefined && !this.btn[b.with]) continue;
      if (b.without !== undefined && this.btn[b.without]) continue;
      return true;
    }
    return false;
  }

  /** Earliest latched down edge among the swing's buttons, or `now`. */
  private swingPressAt(now: number): number {
    let t = Infinity;
    for (const b of PAD_BINDINGS.swing) {
      if ('axis' in b || !this.latchDown[b.button]) continue;
      t = Math.min(t, this.latchAt[b.button]);
    }
    return Number.isFinite(t) ? t : now;
  }

  /** Returns true if any button or stick did something new this frame. */
  poll(gp: Gamepad, dt: number, now: number): boolean {
    this.gamepad = gp;
    this.sample(gp, now);
    let active = false;
    this.prevBtn.set(this.btn);
    for (let i = 0; i < MAX_BUTTONS; i++) {
      const down = this.sampBtn[i] === 1;
      this.btn[i] = down ? 1 : 0;
      if (down && !this.prevBtn[i]) {
        this.heldS[i] = 0;
        this.spoiled[i] = 0;
        active = true;
      } else if (down) {
        this.heldS[i] += dt;
      } else if (this.prevBtn[i]) {
        this.releasedHeldS[i] = this.heldS[i] + dt;
        this.heldS[i] = 0;
      }
    }
    for (let i = 0; i < 4; i++) {
      const v = this.sampAxes[i];
      if (Math.abs(v) > INPUT_CONFIG.stickButton && Math.abs(this.raw[i]) <= INPUT_CONFIG.stickButton) active = true;
      this.raw[i] = v;
    }
    deadZone(this.raw, 0, this.dz);
    deadZone(this.raw, 2, this.dz);
    for (let i = 0; i < MAX_BUTTONS; i++) {
      if (!this.btn[i]) continue;
      for (const a of [2, 3]) if (Math.abs(this.raw[a]) > INPUT_CONFIG.stickButton) this.spoiled[i] = 1;
    }

    // A tap that went down and up between frames still counts.
    for (let i = 0; i < MAX_BUTTONS; i++) if (this.latchDown[i] && !this.prevBtn[i] && !this.btn[i]) active = true;
    this.track.commit(dt, (i) => this.rawHeld(i), (i) => this.tapEdge(i) || this.latchedEdge(i));
    this.settle(now);

    for (let i = 0; i < AXES.length; i++) {
      const b = PAD_AXES[AXES[i]];
      let v = this.dz[b.axis] * (b.invert ? -1 : 1);
      if (b.whileButton !== undefined && !this.btn[b.whileButton]) v = 0;
      if (b.unlessButton !== undefined && this.btn[b.unlessButton]) v = 0;
      this.axes[i] = v;
    }

    const s = this.swing;
    s.press = this.track.pressed[SWING] === 1;
    s.held = this.track.held[SWING] === 1;
    s.stickX = this.axes[AXIS_INDEX.get('swingX')!];
    s.stickY = this.axes[AXIS_INDEX.get('swingY')!];
    s.dragX = 0;
    s.dragY = 0;
    // Handed over by reference, as the mouse's drags are.
    const spare = this.stickOut;
    this.stickOut = this.stickIn;
    s.sticks = this.stickOut;
    this.stickIn = spare;
    this.stickIn.length = 0;
    this.stampSwing(now, s.press ? this.swingPressAt(now) : now);
    this.latchDown.fill(0);
    return active;
  }

  private rawHeld(i: number): boolean {
    for (const b of PAD_BINDINGS[ACTIONS[i]]) {
      if ('axis' in b) {
        if (this.raw[b.axis] * b.dir > INPUT_CONFIG.stickButton) return true;
        continue;
      }
      if (b.tap) continue;
      if (!this.btn[b.button]) continue;
      if (b.with !== undefined && !this.btn[b.with]) continue;
      if (b.without !== undefined && this.btn[b.without]) continue;
      if (b.holdS !== undefined && this.heldS[b.button] < b.holdS) continue;
      return true;
    }
    return false;
  }

  private tapEdge(i: number): boolean {
    for (const b of PAD_BINDINGS[ACTIONS[i]]) {
      if ('axis' in b || !b.tap) continue;
      const k = b.button;
      if (this.prevBtn[k] && !this.btn[k] && this.releasedHeldS[k] < INPUT_CONFIG.tapS && !this.spoiled[k]) return true;
    }
    return false;
  }

  disconnect(): void {
    this.connected = false;
    this.gamepad = null;
    this.btn.fill(0);
    this.prevBtn.fill(0);
    this.raw.fill(0);
    this.dz.fill(0);
    this.axes.fill(0);
    this.track.clear();
    this.sampBtn.fill(0);
    this.sampAxes.fill(0);
    this.shownVal.fill(0);
    this.shownAxes.fill(0);
    this.latchDown.fill(0);
    this.clock.reset();
    this.rawPrev.fill(NaN);
    this.stickIn.length = 0;
    this.stickOut.length = 0;
    this.lastStickAt = -Infinity;
    this.lastPress = null;
    Object.assign(this.swing, { press: false, held: false, stickX: 0, stickY: 0, pressAgoS: 0, pressAtMs: 0 });
  }
}

/** Radial dead zone on one stick, rescaled so the edge still reads 1. */
function deadZone(raw: Float64Array, i: number, out: Float64Array): void {
  const dz = TUNING.swing.deadZone;
  const x = raw[i];
  const y = raw[i + 1];
  const m = Math.hypot(x, y);
  if (m <= dz) {
    out[i] = out[i + 1] = 0;
    return;
  }
  const k = Math.min(1, (m - dz) / (1 - dz)) / m;
  out[i] = Math.max(-1, Math.min(1, x * k));
  out[i + 1] = Math.max(-1, Math.min(1, y * k));
}

export function shortPadLabel(id: string): string {
  const name = id.replace(/\s*\(.*$/, '').replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, '').trim();
  const out = name || 'Controller';
  return out.length > 32 ? `${out.slice(0, 31)}…` : out;
}

/* ───────────────────────────────── Merged ───────────────────────────────── */

class AnyDevice implements DeviceState {
  readonly kind: 'kbm' | 'gamepad' = 'kbm';
  readonly label = 'Any device';
  readonly connected = true;
  constructor(private all: BaseDevice[], private last: () => BaseDevice) {}
  get id(): DeviceId { return this.last().id; }
  get pointer(): PointerState | null { return this.all[0].pointer; }
  pressed(a: InputAction): boolean { return this.all.some((d) => d.connected && d.pressed(a)); }
  held(a: InputAction): boolean { return this.all.some((d) => d.connected && d.held(a)); }
  released(a: InputAction): boolean { return this.all.some((d) => d.connected && d.released(a)); }
  repeat(a: InputAction): boolean { return this.all.some((d) => d.connected && d.repeat(a)); }
  axis(a: InputAxis): number {
    let best = 0;
    for (const d of this.all) {
      if (!d.connected) continue;
      const v = d.axis(a);
      if (Math.abs(v) > Math.abs(best)) best = v;
    }
    return best;
  }
  swingInput(): SwingInput { return this.last().swingInput(); }
}

/* ───────────────────────────────── Manager ───────────────────────────────── */

function isEditable(t: EventTarget | null): boolean {
  if (!t || typeof t !== 'object') return false;
  const el = t as { tagName?: string; type?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el.type ?? 'text').toLowerCase();
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'color', 'file'].includes(type);
  }
  return false;
}

function isCanvas(t: EventTarget | null): boolean {
  return !!t && (t as { tagName?: string }).tagName?.toUpperCase() === 'CANVAS';
}

export function createInput(target: Window): InputManager {
  const kbm = new KbmDevice();
  const pads = PAD_IDS.map((id) => new PadDevice(id));
  const all: BaseDevice[] = [kbm, ...pads];
  let last: BaseDevice = kbm;
  const merged = new AnyDevice(all, () => last);
  const listeners: (() => void)[] = [];
  let changed = false;
  const now = () => target.performance?.now?.() ?? Date.now();

  const disposers: (() => void)[] = [];
  type Listenable = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  // Handlers take the concrete event type; the cast keeps each call site readable.
  const on = (el: Listenable | undefined, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions) => {
    if (!el) return;
    const h = fn as unknown as EventListener;
    el.addEventListener(type, h, opts);
    disposers.push(() => el.removeEventListener(type, h, opts));
  };

  on(target, 'keydown', (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (isEditable(e.target)) return;
    if (!BOUND_CODES.has(e.code)) return;
    e.preventDefault();
    last = kbm;
    if (e.repeat || kbm.keysDown.has(e.code)) return;
    kbm.keysDown.add(e.code);
    kbm.keyEdges.add(e.code);
    kbm.edgeTime.set(e.code, e.timeStamp);
  });
  // Always clear on key up, wherever focus went, so nothing sticks.
  on(target, 'keyup', (e: KeyboardEvent) => {
    kbm.keysDown.delete(e.code);
  });
  on(target, 'pointerdown', (e: PointerEvent) => {
    if (isEditable(e.target)) return;
    const b = e.button;
    if (b < 0 || b > 2) return;
    last = kbm;
    trackPos(e);
    if (!kbm.mouseDown[b]) {
      kbm.mouseEdge[b] = true;
      kbm.mouseEdgeTime[b] = e.timeStamp;
    }
    kbm.mouseDown[b] = true;
  });
  on(target, 'pointerup', (e: PointerEvent) => {
    if (e.button >= 0 && e.button <= 2) kbm.mouseDown[e.button] = false;
  });
  on(target, 'pointercancel', () => kbm.mouseDown.fill(false));
  on(target, 'pointermove', (e: PointerEvent) => trackPos(e));
  on(target, 'wheel', (e: WheelEvent) => {
    if (e.ctrlKey || isEditable(e.target)) return;
    last = kbm;
    if (e.deltaMode === 0) {
      kbm.wheelPx += e.deltaY;
      const steps = Math.trunc(kbm.wheelPx / INPUT_CONFIG.wheelStepPx);
      kbm.wheelPx -= steps * INPUT_CONFIG.wheelStepPx;
      kbm.wheelSteps += steps;
    } else if (e.deltaY !== 0) {
      kbm.wheelSteps += Math.sign(e.deltaY);
    }
  }, { passive: true });
  // Right-drag looks around, so the context menu stays off the game canvas only.
  on(target, 'contextmenu', (e: MouseEvent) => {
    if (isCanvas(e.target)) e.preventDefault();
  });
  on(target, 'blur', () => kbm.releaseAll());
  on(target.document, 'visibilitychange', () => {
    if (target.document?.visibilityState === 'hidden') kbm.releaseAll();
  });
  on(target, 'gamepadconnected', () => { changed = true; });
  on(target, 'gamepaddisconnected', () => { changed = true; });

  function trackPos(e: PointerEvent): void {
    // The browser folds a frame's moves into one event; the ones it folded keep their own times,
    // which time a mouse flick (TimedSwingInput.drags).
    const folded = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    if (folded && folded.length > 1) {
      for (const c of folded) movePos(c.clientX, c.clientY, c.timeStamp);
    } else {
      movePos(e.clientX, e.clientY, e.timeStamp);
    }
  }

  function movePos(x: number, y: number, at: number): void {
    if (kbm.hasPos) {
      const dx = x - kbm.px;
      const dy = y - kbm.py;
      kbm.accDx += dx;
      kbm.accDy += dy;
      for (const b of [0, 2]) {
        if (kbm.mouseDown[b]) {
          kbm.drag[b].x += dx;
          kbm.drag[b].y += dy;
        }
      }
      // Screen y grows downward; the swing's +y is up.
      if (kbm.mouseDown[0] && (dx !== 0 || dy !== 0)) kbm.dragIn.push({ atMs: at, dx, dy: -dy });
    }
    kbm.px = x;
    kbm.py = y;
    kbm.hasPos = true;
  }

  function readPads(): (Gamepad | null)[] {
    try {
      const nav = target.navigator as Navigator | undefined;
      return nav?.getGamepads ? Array.from(nav.getGamepads()) : [];
    } catch {
      // getGamepads throws in some sandboxed frames.
      return [];
    }
  }

  // Between frames, while a pad is connected. A GPU-bound frame leaves the main thread idle, and
  // that is when these run; a busy one delays them, and the frame's own sample covers the gap.
  let sampler: number | null = null;
  function samplePads(): void {
    // Timed after the read, so an edge it shows is never dated later than when it was seen.
    const list = readPads();
    const t = now();
    for (let i = 0; i < pads.length; i++) {
      const gp = list[i];
      if (pads[i].connected && gp && gp.connected !== false) pads[i].sample(gp, t);
    }
  }
  function syncSampler(): void {
    const want = pads.some((p) => p.connected) && typeof target.setInterval === 'function';
    if (want && sampler === null) sampler = target.setInterval(samplePads, PAD_SAMPLE_MS);
    else if (!want && sampler !== null) {
      target.clearInterval(sampler);
      sampler = null;
    }
  }

  const manager: InputManager = {
    update(dt: number): void {
      const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
      const t = now();
      kbm.commit(step, t);
      if (Math.abs(kbm.pointer.dx) + Math.abs(kbm.pointer.dy) >= INPUT_CONFIG.pointerActivePx) last = kbm;

      const list = readPads();
      const tp = now();
      for (let i = 0; i < pads.length; i++) {
        const pad = pads[i];
        const gp = list[i];
        const ok = !!gp && gp.connected !== false;
        if (ok && !pad.connected) {
          pad.connect(gp);
          changed = true;
        } else if (!ok && pad.connected) {
          pad.disconnect();
          if (last === pad) last = kbm;
          changed = true;
        }
        if (ok && pad.poll(gp, step, tp)) last = pad;
      }
      if (changed) {
        changed = false;
        syncSampler();
        for (const cb of listeners) cb();
      }
    },
    devices(): DeviceState[] {
      return all.filter((d) => d.connected);
    },
    device(id: DeviceId): DeviceState {
      return id === 'kbm' ? kbm : pads[PAD_IDS.indexOf(id)] ?? kbm;
    },
    any(): DeviceState {
      return merged;
    },
    lastActive(): DeviceId {
      return last.id;
    },
    onDevicesChanged(cb: () => void): void {
      listeners.push(cb);
    },
    rumble(id: DeviceId, strength: number, ms: number): void {
      if (id === 'kbm') return;
      const pad = pads[PAD_IDS.indexOf(id)];
      const gp = pad?.gamepad as (Gamepad & { hapticActuators?: { pulse?: (v: number, ms: number) => unknown }[] }) | null;
      if (!pad?.connected || !gp) return;
      const s = Math.max(0, Math.min(1, strength));
      const dur = Math.max(0, ms);
      try {
        const act = gp.vibrationActuator as { playEffect?: (t: string, p: object) => Promise<unknown> } | null | undefined;
        if (act?.playEffect) {
          act.playEffect('dual-rumble', { startDelay: 0, duration: dur, strongMagnitude: s, weakMagnitude: s }).catch(() => {});
        } else {
          gp.hapticActuators?.[0]?.pulse?.(s, dur);
        }
      } catch {
        // Rumble is a nicety; a pad that refuses it plays on.
      }
    },
    glyph(action: InputAction, id: DeviceId): string {
      if (id === 'kbm') return actionGlyphs(action, 'kbm')[0] ?? '';
      const pad = pads[PAD_IDS.indexOf(id)];
      return actionGlyphs(action, 'gamepad', pad?.family ?? 'xbox')[0] ?? '';
    },
    dispose(): void {
      for (const d of disposers) d();
      disposers.length = 0;
      listeners.length = 0;
      kbm.releaseAll();
      for (const p of pads) p.connected = false;
      syncSampler();
    },
  };
  EXTRAS.set(manager, {
    holdOff(): void {
      const t = now();
      for (const d of all) d.holdOff(t);
    },
    padInfo(id: DeviceId): PadInfo | null {
      const pad = id === 'kbm' ? undefined : pads[PAD_IDS.indexOf(id)];
      if (!pad?.connected) return null;
      const gp = pad.gamepad;
      return {
        id: pad.id,
        name: gp?.id ?? pad.label,
        label: pad.label,
        mapping: pad.mapping,
        standard: pad.standard,
        family: pad.family,
        buttons: gp?.buttons.length ?? 0,
        axes: gp?.axes.length ?? 0,
        stampMovesAlone: pad.clock.stampMovesAlone,
        readGapMs: pad.clock.readGapMs(),
        pollMs: pad.clock.pollMs(),
        intervalMs: pad.clock.intervalMs(),
        lagMs: pad.clock.lagMs(),
        lastPress: pad.lastPress ? { ...pad.lastPress } : null,
        heldOff: pad.heldOff,
      };
    },
  });
  return manager;
}

/* ───────────────────────── Beyond the InputManager contract ───────────────────────── */

/** What the input tester shows for one pad, so a real controller can be checked by eye. */
export interface PadInfo {
  id: DeviceId;
  /** Gamepad.id as the browser reports it. */
  name: string;
  label: string;
  /** Gamepad.mapping: 'standard', or '' when the browser does not know the pad's layout. */
  mapping: string;
  standard: boolean;
  family: PadFamily;
  buttons: number;
  axes: number;
  /**
   * The pad's stamp has moved with nothing new, so it is not a record of changes: its presses are
   * dated between our reads until it disconnects (see padClock.ts). Otherwise at its stamp.
   */
  stampMovesAlone: boolean;
  /** Median gap between our reads of the pad (ms). */
  readGapMs: number;
  /** The pad's own polling interval, from timestamp steps with nothing new (ms). NaN if it has none. */
  pollMs: number;
  /** The browser's polling interval as the stamps show it, in either mode (ms). NaN until known. For reports only. */
  intervalMs: number;
  /** Median of our read time minus the pad's timestamp when it moved (ms). */
  lagMs: number;
  lastPress: PadPressInfo | null;
  heldOff: boolean;
}

interface Extras {
  holdOff(): void;
  padInfo(id: DeviceId): PadInfo | null;
}

const EXTRAS = new WeakMap<InputManager, Extras>();

/**
 * Call on a change of stage or screen that a stray press could skip through, such as a hole
 * summary appearing under players who are still mashing Next. Any device that pressed something in
 * the last INPUT_CONFIG.holdOffRecentS, or is holding something, has its presses ignored until it
 * has been quiet for holdOffQuietS: at least holdOffMinS and at most holdOffMaxS. A device that was
 * not pressing is not affected, so a deliberate press after a beat always works. held() and
 * swingInput() are unchanged. Does nothing for an InputManager not made by createInput.
 */
export function holdOffPresses(input: InputManager): void {
  EXTRAS.get(input)?.holdOff();
}

/** Diagnostics for one connected pad, or null. For the input tester. */
export function padInfo(input: InputManager, id: DeviceId): PadInfo | null {
  return EXTRAS.get(input)?.padInfo(id) ?? null;
}
