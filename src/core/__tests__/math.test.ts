import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  angleDiff, clamp, degToRad, dirToHeading, dist2D, headingToDir, lerp, quatFromAxisAngle,
  quatMultiply, quatNormalize, quatRotate, quatSlerp, radToDeg, smoothstep, wrapAngle,
} from '../math';
import type { Quat, Vec3 } from '../types';

const close = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('heading conventions', () => {
  it('heading 0 faces -Z', () => {
    const d = headingToDir(0);
    close(d.x, 0); close(d.y, 0); close(d.z, -1);
  });
  it('positive heading turns clockwise from above, toward +X', () => {
    const d = headingToDir(Math.PI / 2);
    close(d.x, 1); close(d.z, 0);
    const s = headingToDir(Math.PI);
    close(s.z, 1);
    const w = headingToDir(-Math.PI / 2);
    close(w.x, -1);
  });
  it('dirToHeading inverts headingToDir', () => {
    for (let h = -3.1; h < 3.1; h += 0.37) {
      const d = headingToDir(h);
      close(dirToHeading(d.x, d.z), h, 1e-12);
    }
  });
  it('dirToHeading stays in (-PI, PI] and calls a zero vector heading 0', () => {
    expect(dirToHeading(0, 1)).toBe(Math.PI);
    expect(dirToHeading(-0, 1)).toBe(Math.PI);
    expect(dirToHeading(0, 0)).toBe(0);
    expect(dirToHeading(-0, -0)).toBe(0);
    close(dirToHeading(1, 0), Math.PI / 2);
    close(dirToHeading(-1, 0), -Math.PI / 2);
    close(dirToHeading(3, -3), Math.PI / 4);
  });
  it('a heading is a right-handed rotation of -Z about +Y by minus the heading', () => {
    for (const h of [0.3, 1.2, -2.5, Math.PI]) {
      const r = quatRotate(quatFromAxisAngle({ x: 0, y: 1, z: 0 }, -h), { x: 0, y: 0, z: -1 });
      const d = headingToDir(h);
      close(r.x, d.x, 1e-12); close(r.y, 0, 1e-12); close(r.z, d.z, 1e-12);
    }
    // Right-handed: a positive turn about +Y takes +X to -Z, as in three.js.
    const r = quatRotate(quatFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2), { x: 1, y: 0, z: 0 });
    close(r.x, 0, 1e-12); close(r.z, -1, 1e-12);
  });
  it('writes into out', () => {
    const out: Vec3 = { x: 9, y: 9, z: 9 };
    expect(headingToDir(0.3, out)).toBe(out);
    close(out.y, 0);
  });
  it('wrapAngle lands in (-PI, PI]', () => {
    close(wrapAngle(Math.PI), Math.PI);
    close(wrapAngle(-Math.PI), Math.PI);
    close(wrapAngle(3 * Math.PI), Math.PI);
    close(wrapAngle(7), 7 - 2 * Math.PI);
    for (let a = -20; a < 20; a += 0.731) {
      const w = wrapAngle(a);
      expect(w).toBeGreaterThan(-Math.PI);
      expect(w).toBeLessThanOrEqual(Math.PI);
      close(Math.cos(w), Math.cos(a), 1e-12);
    }
  });
  it('angleDiff takes the short way round', () => {
    close(angleDiff(degToRad(170), degToRad(-170)), degToRad(-20), 1e-12);
    close(angleDiff(degToRad(-170), degToRad(170)), degToRad(20), 1e-12);
  });
});

describe('scalar helpers', () => {
  it('work', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(lerp(2, 4, 0.5)).toBe(3);
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(dist2D(0, 0, 3, 4)).toBe(5);
    close(radToDeg(degToRad(37)), 37);
  });
});

describe('quaternions match THREE.Quaternion', () => {
  const axes: Vec3[] = [
    { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 },
    (() => { const v = new THREE.Vector3(1, 2, -3).normalize(); return { x: v.x, y: v.y, z: v.z }; })(),
  ];
  const q3 = (q: Quat) => new THREE.Quaternion(q.x, q.y, q.z, q.w);
  const eqQ = (a: Quat, b: THREE.Quaternion) => { close(a.x, b.x, 1e-12); close(a.y, b.y, 1e-12); close(a.z, b.z, 1e-12); close(a.w, b.w, 1e-12); };

  it('fromAxisAngle', () => {
    for (const ax of axes) {
      for (const ang of [0.3, -1.2, 2.9]) {
        eqQ(quatFromAxisAngle(ax, ang), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(ax.x, ax.y, ax.z), ang));
      }
    }
  });
  it('multiply, including aliasing', () => {
    const a = quatFromAxisAngle(axes[2], 0.7);
    const b = quatFromAxisAngle(axes[0], -1.1);
    const expected = q3(a).multiply(q3(b));
    eqQ(quatMultiply(a, b), expected);
    const alias = { ...a };
    quatMultiply(alias, b, alias);
    eqQ(alias, expected);
  });
  it('rotate', () => {
    const q = quatFromAxisAngle(axes[2], 1.3);
    const v = { x: 0.4, y: -2, z: 5 };
    const r = quatRotate(q, v);
    const e = new THREE.Vector3(v.x, v.y, v.z).applyQuaternion(q3(q));
    close(r.x, e.x, 1e-12); close(r.y, e.y, 1e-12); close(r.z, e.z, 1e-12);
    const alias = { ...v };
    quatRotate(q, alias, alias);
    close(alias.x, e.x, 1e-12);
  });
  it('rotating +Y by a heading about Y keeps it up', () => {
    const q = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, 1);
    const r = quatRotate(q, { x: 0, y: 1, z: 0 });
    close(r.y, 1);
  });
  it('slerp', () => {
    const a = quatFromAxisAngle(axes[1], 0.2);
    const b = quatFromAxisAngle(axes[2], 2.4);
    for (const t of [0, 0.25, 0.5, 0.9, 1]) {
      const e = q3(a).slerp(q3(b), t);
      const r = quatSlerp(a, b, t);
      // q and -q are the same rotation.
      const sign = Math.sign(r.w * e.w + r.x * e.x + r.y * e.y + r.z * e.z) || 1;
      close(r.x, sign * e.x, 1e-9); close(r.y, sign * e.y, 1e-9); close(r.z, sign * e.z, 1e-9); close(r.w, sign * e.w, 1e-9);
    }
  });
  it('slerp takes the short path', () => {
    const a = quatFromAxisAngle(axes[1], 0.1);
    const b = quatFromAxisAngle(axes[1], 0.3);
    const negB = { x: -b.x, y: -b.y, z: -b.z, w: -b.w };
    const r = quatSlerp(a, negB, 0.5);
    const e = quatFromAxisAngle(axes[1], 0.2);
    const sign = Math.sign(r.w * e.w + r.y * e.y);
    close(r.y, sign * e.y, 1e-9);
  });
  it('normalize', () => {
    const r = quatNormalize({ x: 1, y: 2, z: 3, w: 4 });
    eqQ(r, new THREE.Quaternion(1, 2, 3, 4).normalize());
    expect(quatNormalize({ x: 0, y: 0, z: 0, w: 0 })).toEqual({ x: 0, y: 0, z: 0, w: 1 });
  });
});
