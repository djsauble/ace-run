/**
 * Named main-thread jobs for tools/hitch.mjs: performance.measure entries, written only when the
 * page's URL carries `hitch=1`, so the tool can say which job each long frame belongs to. Off, each
 * call is one branch and allocates nothing. Workers never see the flag.
 */
export const JOBS_ON: boolean =
  typeof location !== 'undefined' && typeof performance !== 'undefined' && typeof performance.measure === 'function'
  && /[?&]hitch=1(&|$)/.test(location.search);

/**
 * The tool's hook (tools/hitch.mjs) that waits until the GPU process has run every command sent so
 * far. Called before each job, so a job's time is its own and not the backlog of earlier frames,
 * which the first call that must answer (a program's info log, a uniform's location) waits out.
 */
function drain(): void {
  (globalThis as { __hitchDrain?: () => void }).__hitchDrain?.();
}

/** A start time for jobEnd, or 0 when off. */
export function jobStart(): number {
  if (!JOBS_ON) return 0;
  drain();
  return performance.now();
}

export function jobEnd(name: string, start: number): void {
  if (JOBS_ON) performance.measure(name, { start, end: performance.now() });
}

/** Runs fn as one named job. */
export function job<T>(name: string, fn: () => T): T {
  if (!JOBS_ON) return fn();
  drain();
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    performance.measure(name, { start: t0, end: performance.now() });
  }
}

/** A point in time, such as a stage change. */
export function jobMark(name: string): void {
  if (JOBS_ON) performance.mark(name);
}
