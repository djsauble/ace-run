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
import type { TimedSwingInput } from './swing';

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

  pressed(a: InputAction): boolean { return this.track.pressed[ACTION_INDEX.get(a)!] === 1; }
  held(a: InputAction): boolean { return this.track.held[ACTION_INDEX.get(a)!] === 1; }
  released(a: InputAction): boolean { return this.track.released[ACTION_INDEX.get(a)!] === 1; }
  repeat(a: InputAction): boolean { return this.track.repeat[ACTION_INDEX.get(a)!] === 1; }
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
  }
}

/* ───────────────────────────────── Gamepads ───────────────────────────────── */

const MAX_BUTTONS = 17;

class PadDevice extends BaseDevice {
  readonly kind = 'gamepad' as const;
  label = 'No controller';
  connected = false;
  family: PadFamily = 'xbox';
  gamepad: Gamepad | null = null;
  btn = new Uint8Array(MAX_BUTTONS);
  prevBtn = new Uint8Array(MAX_BUTTONS);
  heldS = new Float64Array(MAX_BUTTONS);
  /** Held time at the moment of release, for taps. */
  releasedHeldS = new Float64Array(MAX_BUTTONS);
  spoiled = new Uint8Array(MAX_BUTTONS);
  raw = new Float64Array(4);
  dz = new Float64Array(4);

  // Between frames: the state at the last sample, and the first down edge per button since the last
  // frame with the best known time for it (performance.now() ms).
  private sampBtn = new Uint8Array(MAX_BUTTONS);
  private sampVal = new Float64Array(MAX_BUTTONS);
  private sampAxes = new Float64Array(4);
  private sampAt = -1;
  private sampStamp = NaN;
  latchDown = new Uint8Array(MAX_BUTTONS);
  latchAt = new Float64Array(MAX_BUTTONS);
  /** The pad's timestamp moved while nothing changed: it marks polls, not changes, so it cannot date an edge. */
  private stampIsPollClock = false;

  constructor(readonly id: DeviceId) {
    super();
  }

  /** Read the pad between frames (and at the top of each frame), latching down edges with their time. */
  sample(gp: Gamepad, now: number): void {
    const stamp = typeof gp.timestamp === 'number' ? gp.timestamp : NaN;
    let changed = false;
    let edgeAt = NaN;
    for (let i = 0; i < MAX_BUTTONS; i++) {
      const b = gp.buttons[i];
      const v = b ? b.value : 0;
      let down = false;
      if (b) {
        const trigger = i === PAD.LT || i === PAD.RT;
        down = trigger ? b.value > INPUT_CONFIG.triggerButton || (b.pressed && b.value === 0) : b.pressed || b.value > 0.5;
      }
      if (v !== this.sampVal[i] || (down ? 1 : 0) !== this.sampBtn[i]) changed = true;
      if (down && !this.sampBtn[i] && !this.latchDown[i]) {
        if (Number.isNaN(edgeAt)) edgeAt = this.edgeTime(now, stamp);
        this.latchDown[i] = 1;
        this.latchAt[i] = edgeAt;
      }
      this.sampBtn[i] = down ? 1 : 0;
      this.sampVal[i] = v;
    }
    for (let i = 0; i < 4; i++) {
      const v = gp.axes[i] ?? 0;
      if (v !== this.sampAxes[i]) changed = true;
      this.sampAxes[i] = v;
    }
    // Only a forward tick counts: a clock that restarts (a reconnect) says nothing about polls.
    if (!changed && Number.isFinite(stamp) && Number.isFinite(this.sampStamp) && stamp > this.sampStamp) this.stampIsPollClock = true;
    this.sampAt = now;
    this.sampStamp = stamp;
  }

  /** When an edge first seen at `now` happened: the pad's own change time if it has one, else mid-gap. */
  private edgeTime(now: number, stamp: number): number {
    const prev = this.sampAt;
    if (prev < 0) return now;
    if (!this.stampIsPollClock && Number.isFinite(stamp) && stamp !== this.sampStamp && stamp > prev && stamp <= now) return stamp;
    return (prev + now) / 2;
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
      const v = gp.axes[i] ?? 0;
      if (Math.abs(v) > INPUT_CONFIG.stickButton && Math.abs(this.raw[i]) <= INPUT_CONFIG.stickButton) active = true;
      this.raw[i] = Number.isFinite(v) ? v : 0;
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
    this.sampVal.fill(0);
    this.sampAxes.fill(0);
    this.latchDown.fill(0);
    this.sampAt = -1;
    this.sampStamp = NaN;
    this.stampIsPollClock = false;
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
    const x = e.clientX;
    const y = e.clientY;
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

  return {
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
          pad.connected = true;
          pad.label = shortPadLabel(gp.id);
          pad.family = padFamily(gp.id);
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
}
