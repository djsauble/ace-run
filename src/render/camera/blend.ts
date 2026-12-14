/**
 * Shot blending by inertialization: when the wanted shot changes, the camera keeps the offset
 * between where it was and where the new shot wants it, then decays that offset to zero over a
 * fixed time with a quintic that ends with zero velocity and acceleration. The decay is a closed
 * form in elapsed time, so a blend follows the same path at any frame rate, and the new shot can
 * move freely underneath it without lag.
 */
import { Vector3 } from 'three';

/** Remaining offset magnitude t seconds into a decay from x0 with rate v0 over T seconds. */
export function quinticDecay(x0: number, v0: number, T: number, t: number): number {
  if (x0 <= 0 || T <= 0 || t >= T) return 0;
  // Moving away from zero would overshoot; drop it. Moving toward zero fast shortens the blend.
  const v = v0 > 0 ? 0 : v0;
  let dur = T;
  if (v < 0) dur = Math.min(T, (-5 * x0) / v);
  if (t >= dur) return 0;
  const T2 = dur * dur;
  const a0 = Math.max(0, (-8 * v * dur - 20 * x0) / T2);
  const A = -(a0 * T2 + 6 * v * dur + 12 * x0) / (2 * T2 * T2 * dur);
  const B = (3 * a0 * T2 + 16 * v * dur + 30 * x0) / (2 * T2 * T2);
  const C = -(3 * a0 * T2 + 12 * v * dur + 20 * x0) / (2 * T2 * dur);
  const t2 = t * t;
  const t3 = t2 * t;
  const x = A * t3 * t2 + B * t2 * t2 + C * t3 + 0.5 * a0 * t2 + v * t + x0;
  return Math.max(0, x);
}

/** A decaying 3D offset. */
export class VecOffset {
  private readonly dir = new Vector3();
  private x0 = 0;
  private v0 = 0;
  private T = 0;
  private t = 0;

  /** Start a decay from `offset`, with `velocity` the current rate of change of the offset. */
  start(offset: Vector3, velocity: Vector3, duration: number): void {
    this.x0 = offset.length();
    this.t = 0;
    this.T = duration;
    if (this.x0 < 1e-6) {
      this.x0 = 0;
      return;
    }
    this.dir.copy(offset).divideScalar(this.x0);
    this.v0 = velocity.dot(this.dir);
  }

  clear(): void {
    this.x0 = 0;
  }

  advance(dt: number): void {
    this.t += dt;
  }

  value(out: Vector3): Vector3 {
    return this.valueAt(0, out);
  }

  /** The offset `ahead` seconds from now. */
  valueAt(ahead: number, out: Vector3): Vector3 {
    const m = quinticDecay(this.x0, this.v0, this.T, this.t + ahead);
    return m === 0 ? out.set(0, 0, 0) : out.copy(this.dir).multiplyScalar(m);
  }

  active(): boolean {
    return this.x0 > 0 && this.t < this.T;
  }
}

/** A decaying signed scalar that starts with a rate of change, like VecOffset in one dimension. */
export class SignedOffset {
  private sign = 1;
  private x0 = 0;
  private v0 = 0;
  private T = 0;
  private t = 0;

  /** Start from `offset`, changing at `rate` per second. */
  start(offset: number, rate: number, duration: number): void {
    this.sign = offset < 0 ? -1 : 1;
    this.x0 = Math.abs(offset);
    this.v0 = rate * this.sign;
    this.T = duration;
    this.t = 0;
  }

  clear(): void {
    this.x0 = 0;
  }

  advance(dt: number): void {
    this.t += dt;
  }

  value(): number {
    return this.valueAt(0);
  }

  /** The offset `ahead` seconds from now. */
  valueAt(ahead: number): number {
    return this.sign * quinticDecay(this.x0, this.v0, this.T, this.t + ahead);
  }

  active(): boolean {
    return this.x0 > 0 && this.t < this.T;
  }
}

/** A decaying scalar offset (field of view, heading). */
export class ScalarOffset {
  private sign = 1;
  private x0 = 0;
  private T = 0;
  private t = 0;

  start(offset: number, duration: number): void {
    this.sign = offset < 0 ? -1 : 1;
    this.x0 = Math.abs(offset);
    this.T = duration;
    this.t = 0;
  }

  clear(): void {
    this.x0 = 0;
  }

  advance(dt: number): void {
    this.t += dt;
  }

  value(): number {
    return this.sign * quinticDecay(this.x0, 0, this.T, this.t);
  }
}

/** Exponential approach factor for a time step: frame-rate independent for a held target. */
export function approach(dt: number, tau: number): number {
  return tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
}

export function smootherstep(x: number): number {
  const t = x <= 0 ? 0 : x >= 1 ? 1 : x;
  return t * t * t * (t * (t * 6 - 15) + 10);
}
