/**
 * Background builds (the next hole behind the summary or the loading screen) share a few
 * milliseconds of each frame. A build calls pace() between its pieces; once this frame's share is
 * spent, pace() waits for the next frame.
 */
import { job } from './jobs';

/** Main-thread time a frame gives to building in the background while the scene shows (ms). */
export const BUILD_BUDGET_MS = 4;

let budget = BUILD_BUDGET_MS;
let sliceAt = -Infinity;

/** This frame's share for background builds (ms). */
export function buildBudget(): number {
  return budget;
}

/**
 * Over a screen that hides the scene (the loading screen) nothing moves, and a build may take most
 * of each frame; back to BUILD_BUDGET_MS when the scene shows again.
 */
export function setBuildBudget(ms: number): void {
  budget = ms;
}

/** True once this frame's share is spent. */
export function paceDue(): boolean {
  return performance.now() - sliceAt >= budget;
}

export async function pace(): Promise<void> {
  if (!paceDue()) return;
  await nextFrame();
  sliceAt = performance.now();
}

/** The next animation frame, or a timer when frames have stopped (a hidden tab). */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      resolve();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
    setTimeout(go, 50);
  });
}

/**
 * Runs a stepped job (a generator that yields between pieces) to its end, a piece at a time under
 * pace(), each piece timed as the named job (jobs.ts) when hitch timing is on.
 */
export async function paced<T>(name: string, steps: Generator<void, T, void>): Promise<T> {
  for (;;) {
    const r = job(name, () => steps.next());
    if (r.done) return r.value;
    await pace();
  }
}
