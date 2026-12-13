import type { Quat, Vec3 } from './types';

const TAU = Math.PI * 2;

/** Heading convention (DESIGN §2): direction = (sin h, 0, -cos h). */
export function headingToDir(h: number, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  out.x = Math.sin(h);
  out.y = 0;
  out.z = -Math.cos(h);
  return out;
}

/** In (-PI, PI], like wrapAngle. A zero vector has heading 0. */
export function dirToHeading(x: number, z: number): number {
  // atan2 gives PI for a zero vector and -PI for (-0, +z); neither is what callers expect.
  if (x === 0 && z === 0) return 0;
  const h = Math.atan2(x, -z);
  return h === -Math.PI ? Math.PI : h;
}

/** Wrap to (-PI, PI]. */
export function wrapAngle(a: number): number {
  let r = a % TAU;
  if (r <= -Math.PI) r += TAU;
  else if (r > Math.PI) r -= TAU;
  return r;
}

/** a - b, wrapped to (-PI, PI]. */
export function angleDiff(a: number, b: number): number {
  return wrapAngle(a - b);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function dist2D(ax: number, az: number, bx: number, bz: number): number {
  const dx = ax - bx;
  const dz = az - bz;
  return Math.sqrt(dx * dx + dz * dz);
}

export function degToRad(d: number): number {
  return (d * Math.PI) / 180;
}

export function radToDeg(r: number): number {
  return (r * 180) / Math.PI;
}

/* Quaternions on plain objects, so pure-logic modules never need three.js. Same layout and semantics as THREE.Quaternion. */

export function quatIdentity(out: Quat = { x: 0, y: 0, z: 0, w: 1 }): Quat {
  out.x = 0; out.y = 0; out.z = 0; out.w = 1;
  return out;
}

/** `axis` must be unit length. */
export function quatFromAxisAngle(axis: Vec3, angle: number, out: Quat = { x: 0, y: 0, z: 0, w: 1 }): Quat {
  const h = angle / 2;
  const s = Math.sin(h);
  out.x = axis.x * s;
  out.y = axis.y * s;
  out.z = axis.z * s;
  out.w = Math.cos(h);
  return out;
}

/** a * b: rotate by b first, then a. Safe when out aliases a or b. */
export function quatMultiply(a: Quat, b: Quat, out: Quat = { x: 0, y: 0, z: 0, w: 1 }): Quat {
  const ax = a.x, ay = a.y, az = a.z, aw = a.w;
  const bx = b.x, by = b.y, bz = b.z, bw = b.w;
  out.x = ax * bw + aw * bx + ay * bz - az * by;
  out.y = ay * bw + aw * by + az * bx - ax * bz;
  out.z = az * bw + aw * bz + ax * by - ay * bx;
  out.w = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

/** Rotate v by q. Safe when out aliases v. */
export function quatRotate(q: Quat, v: Vec3, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const vx = v.x, vy = v.y, vz = v.z;
  const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out.x = vx + qw * tx + qy * tz - qz * ty;
  out.y = vy + qw * ty + qz * tx - qx * tz;
  out.z = vz + qw * tz + qx * ty - qy * tx;
  return out;
}

/** Shortest-path slerp. Safe when out aliases a or b. */
export function quatSlerp(a: Quat, b: Quat, t: number, out: Quat = { x: 0, y: 0, z: 0, w: 1 }): Quat {
  let bx = b.x, by = b.y, bz = b.z, bw = b.w;
  let cos = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cos < 0) {
    cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  let s0: number;
  let s1: number;
  if (cos > 0.9995) {
    // Nearly parallel: lerp avoids dividing by a tiny sine.
    s0 = 1 - t;
    s1 = t;
  } else {
    const theta = Math.acos(cos);
    const sin = Math.sin(theta);
    s0 = Math.sin((1 - t) * theta) / sin;
    s1 = Math.sin(t * theta) / sin;
  }
  out.x = s0 * a.x + s1 * bx;
  out.y = s0 * a.y + s1 * by;
  out.z = s0 * a.z + s1 * bz;
  out.w = s0 * a.w + s1 * bw;
  return quatNormalize(out, out);
}

export function quatNormalize(q: Quat, out: Quat = { x: 0, y: 0, z: 0, w: 1 }): Quat {
  const len = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
  if (len === 0) return quatIdentity(out);
  const inv = 1 / len;
  out.x = q.x * inv;
  out.y = q.y * inv;
  out.z = q.z * inv;
  out.w = q.w * inv;
  return out;
}
