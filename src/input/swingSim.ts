/**
 * Drive a real swing controller with synthetic input. Bots and tests use these, so playtests
 * measure the same state machines a person plays.
 */
import type { SwingContext, SwingMechanic, SwingResult, SwingState } from '../core/types';
import { TUNING } from '../tuning';
import {
  createSwingController, flickSpeedForMs, powerAt, releaseRunS, tempoMsFor, timeToPower, timingMsFor,
  type TimedSwingInput,
} from './swing';

/** Physical input over time. Every function is sampled at frame ends. */
export interface SwingTimeline {
  /** Seconds at which the swing button goes down. */
  presses?: number[];
  /** Whether the swing button is held at time t. Default false. */
  held?: (t: number) => boolean;
  /** Swing stick at time t, −1..1, +y forward. Default centered. */
  stick?: (t: number) => { x: number; y: number };
  /** Mouse position at time t in px, +y toward the top of the screen. Drags count only while held. */
  mouse?: (t: number) => { x: number; y: number };
  /** Give up after this many seconds. Default 8. */
  maxS?: number;
}

export interface SwingSimResult {
  /** Null when the swing was cancelled or never finished. */
  result: SwingResult | null;
  state: SwingState;
  frames: number;
}

/**
 * Run a controller at a fixed frame rate. Presses carry their sub-frame offset, as the real
 * keyboard path does, so results do not depend on `hz`.
 */
export function simulateSwing(mechanic: SwingMechanic, ctx: SwingContext, timeline: SwingTimeline, hz = 1000): SwingSimResult {
  const ctl = createSwingController(mechanic);
  ctl.start(ctx);
  const presses = [...(timeline.presses ?? [])].sort((a, b) => a - b);
  const maxS = timeline.maxS ?? 8;
  const input: TimedSwingInput = { press: false, held: false, stickX: 0, stickY: 0, dragX: 0, dragY: 0, pressAgoS: 0 };
  let next = 0;
  let prevMouse = timeline.mouse ? timeline.mouse(0) : { x: 0, y: 0 };
  let frames = 0;
  for (let k = 1; k / hz <= maxS; k++) {
    const tPrev = (k - 1) / hz;
    const t = k / hz;
    const dt = t - tPrev;
    input.press = false;
    input.pressAgoS = 0;
    if (next < presses.length && presses[next] < t) {
      input.press = true;
      input.pressAgoS = Math.min(dt, t - Math.max(presses[next], tPrev));
      next++;
    }
    input.held = timeline.held ? timeline.held(t) : false;
    const st = timeline.stick ? timeline.stick(t) : null;
    input.stickX = st ? st.x : 0;
    input.stickY = st ? st.y : 0;
    if (timeline.mouse) {
      const m = timeline.mouse(t);
      input.dragX = input.held ? m.x - prevMouse.x : 0;
      input.dragY = input.held ? m.y - prevMouse.y : 0;
      prevMouse = m;
    }
    const state = ctl.update(dt, input);
    frames = k;
    if (state.phase === 'done' || state.phase === 'cancelled') break;
  }
  const state = ctl.state;
  return { result: state.phase === 'done' ? state.result : null, state, frames };
}

/** A three-click swing as a person would play it. */
export interface ThreeClickPlan {
  /** Power to lock at, 0..1.1. Above 1 is overswing. */
  power: number;
  /** Third press relative to the release line (ms). Positive is late. Null never presses: a shank. */
  timingMs: number | null;
}

/** An analog swing as a person would play it. */
export interface AnalogPlan {
  /** Power to lock at, 0..1.1. */
  power: number;
  /** Sideways stick drift held through the push, in stick units. path = drift / TUNING.swing.pathScale. */
  drift: number;
  /** Follow-through time from the lock to the finish line (ms). Null never finishes: a weak throw. */
  followMs: number | null;
  /** 'stick' (default) pushes the right stick. 'mouse' drags; the same plan reads the same. */
  device?: 'stick' | 'mouse';
}

/**
 * Three-click: first press at t = 0, second when the marker reaches `plan.power`, third
 * `plan.timingMs` after the release line. Steps at 1 ms by default.
 *
 * Example: runThreeClick(ctx, { power: 0.85, timingMs: 12 }) → timing 12 / goodMs.
 */
export function runThreeClick(ctx: SwingContext, plan: ThreeClickPlan, hz = 1000): SwingResult {
  const lockS = Math.max(1e-4, timeToPower(ctx, plan.power));
  const presses = [0, lockS];
  if (plan.timingMs !== null) {
    const runS = releaseRunS(ctx, powerAt(ctx, lockS));
    presses.push(lockS + Math.max(1e-4, runS + plan.timingMs / 1000));
  }
  const { result } = simulateSwing('threeClick', ctx, { presses }, hz);
  return result ?? fallback('threeClick', plan.power);
}

const PULL_S = 0.1;
const MOUSE_PULL_S = 0.06;
const MOUSE_PULL_PX = 60;

/** Timeline for an analog plan. Exposed so tests can replay it at other frame rates. */
export function analogTimeline(ctx: SwingContext, plan: AnalogPlan): SwingTimeline {
  const t = TUNING.swing;
  const follow = plan.followMs === null ? null : Math.max(1, plan.followMs) / 1000;
  if ((plan.device ?? 'stick') === 'stick') {
    // Pull to the rim, hold, then one straight push to +1 timed so the lock lands on the power.
    // The stick follows whichever of the pull and the push is higher. A push slower than the
    // meter allows sets a floor on power, as it would for a person.
    const F = follow ?? 0.125;
    const rate = 1 / F;
    const climb = timeToPower(ctx, plan.power);
    const pullS = Math.min(PULL_S, Math.max(0.02, 2 * (climb - (t.analogLockY + 1) * F)));
    const t0 = pullS * -t.analogStartY;
    const tLock = t0 + Math.max(climb, (t.analogLockY - t.analogStartY) * F + 0.04);
    const top = plan.followMs === null ? 0 : 1;
    return {
      stick: (s) => {
        const pull = -Math.min(1, s / pullS);
        const push = t.analogLockY + (s - tLock) * rate;
        return { x: plan.drift * Math.min(1, s / pullS), y: Math.min(top, Math.max(pull, push)) };
      },
      maxS: tLock + 1,
    };
  }
  // Mouse: drag down 60 px in 60 ms, hold, then flick up at a steady speed with proportional drift.
  const t0 = MOUSE_PULL_S * (t.analogStartDragPx / MOUSE_PULL_PX);
  const tLock = t0 + timeToPower(ctx, plan.power);
  const v = follow === null ? 0 : flickSpeedForMs(follow * 1000);
  const tB = v > 0 ? Math.max(MOUSE_PULL_S, tLock - t.analogLockDragPx / v) : tLock;
  const driftPx = (plan.drift / t.pathScale) * t.mousePathPx;
  const vx = v > 0 ? driftPx * (v / t.mouseFlickPx) : 0;
  // A null follow-through creeps just past the lock, then stops.
  const creep = t.analogLockDragPx + 5;
  return {
    held: (s) => s <= tLock + 0.8,
    mouse: (s) => {
      if (s < MOUSE_PULL_S) return { x: 0, y: (-MOUSE_PULL_PX * s) / MOUSE_PULL_S };
      if (s < tB || v === 0) {
        const y = v === 0 && s > tB ? -MOUSE_PULL_PX + Math.min(creep, (s - tB) * 400) : -MOUSE_PULL_PX;
        return { x: 0, y };
      }
      return { x: vx * (s - tB), y: -MOUSE_PULL_PX + v * (s - tB) };
    },
    maxS: tLock + 1,
  };
}

/**
 * Analog: pull back, push through the lock when the meter reaches `plan.power`, and finish the
 * follow-through `plan.followMs` later with `plan.drift` held sideways. Steps at 1 ms by default.
 *
 * Example: runAnalog(ctx, { power: 0.9, drift: 0.1, followMs: 125 }) → path 0.2, tempo 0.
 */
export function runAnalog(ctx: SwingContext, plan: AnalogPlan, hz = 1000): SwingResult {
  const { result } = simulateSwing('analog', ctx, analogTimeline(ctx, plan), hz);
  return result ?? fallback('analog', plan.power);
}

/** Turn wanted SwingResult numbers into an analog plan. */
export function analogPlanFor(ctx: SwingContext, want: { power: number; path: number; tempo: number }): AnalogPlan {
  return { power: want.power, drift: want.path * TUNING.swing.pathScale, followMs: tempoMsFor(ctx, want.tempo) };
}

/** Turn wanted SwingResult numbers into a three-click plan. */
export function threeClickPlanFor(ctx: SwingContext, want: { power: number; timing: number }): ThreeClickPlan {
  return { power: want.power, timingMs: timingMsFor(ctx, want.timing) };
}

// Only reached if a plan is so odd that the meter ran out. Bots still need a throw.
function fallback(mechanic: SwingMechanic, power: number): SwingResult {
  return { mechanic, power: Math.max(0, Math.min(1, power)) * 0.5, timing: TUNING.swing.timingClamp, path: 0, tempo: -1, quality: 'shank' };
}
