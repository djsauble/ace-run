/** Small spatial helpers for the director: tee fronts, test lies, panning, travel directions. */
import type { PerspectiveCamera } from 'three';
import { dist2D, dirToHeading } from '../../core/math';
import type { GolferDef, HoleWorld, LieInfo, TeePlacement, ThrowResult, Vec2, Vec3 } from '../../core/types';
import { makeLie } from '../../game';

/** Tee pads stand this far proud of the ground (render-props tee kit). */
export const TEE_PAD_TOP_M = 0.035;
/** Release from just short of the pad's front edge so the plant foot stays on the concrete. */
export const TEE_FRONT_MARGIN_M = 0.35;

/**
 * Physics releases over the lie, and on the tee the lie must be the front of the pad. The engine
 * keeps the pad center, so the director throws from a copy moved forward.
 */
export function throwLieFor(lie: LieInfo, tee: TeePlacement | null): LieInfo {
  if (!lie.onTee || !tee) return lie;
  const d = Math.max(0, tee.length / 2 - TEE_FRONT_MARGIN_M);
  return {
    ...lie,
    position: {
      x: tee.x + Math.sin(tee.heading) * d,
      y: tee.y + TEE_PAD_TOP_M,
      z: tee.z - Math.cos(tee.heading) * d,
    },
  };
}

/** The point on the fairway path, walking back from the basket, that lies `d` meters from it. */
export function pathPointFromBasket(world: HoleWorld, d: number): Vec2 {
  const b = world.basket;
  const p = world.path;
  for (let i = p.length - 1; i > 0; i--) {
    const d0 = dist2D(p[i].x, p[i].z, b.x, b.z);
    const d1 = dist2D(p[i - 1].x, p[i - 1].z, b.x, b.z);
    if (d1 >= d && d0 <= d) {
      const f = d1 > d0 ? (d - d0) / (d1 - d0) : 0;
      return { x: p[i].x + (p[i - 1].x - p[i].x) * f, z: p[i].z + (p[i - 1].z - p[i].z) * f };
    }
  }
  return { x: p[0].x, z: p[0].z };
}

/** Testing aid: a fairway lie this far from the basket. */
export function lieAtDistance(world: HoleWorld, d: number, golfer: GolferDef): LieInfo {
  const pt = pathPointFromBasket(world, Math.max(0.5, d));
  return makeLie(world, pt.x, pt.z, false, golfer);
}

/** The path point about `ahead` meters past the lie along the fairway, clamped to the basket. */
export function pathPointAhead(world: HoleWorld, from: Vec3, ahead: number): Vec3 {
  const info = world.pathInfo(from.x, from.z);
  const want = info.along + ahead;
  const p = world.path;
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    const seg = dist2D(p[i - 1].x, p[i - 1].z, p[i].x, p[i].z);
    if (acc + seg >= want) {
      const f = seg > 0 ? (want - acc) / seg : 0;
      return {
        x: p[i - 1].x + (p[i].x - p[i - 1].x) * f,
        y: p[i - 1].y + (p[i].y - p[i - 1].y) * f,
        z: p[i - 1].z + (p[i].z - p[i - 1].z) * f,
      };
    }
    acc += seg;
  }
  return { ...world.basket };
}

export function headingTo(from: Vec3, to: { x: number; z: number }): number {
  return dirToHeading(to.x - from.x, to.z - from.z);
}

/** Stereo pan of a world point for the current camera, -1 left .. 1 right. */
export function panOf(camera: PerspectiveCamera, x: number, y: number, z: number): number {
  const e = camera.matrixWorld.elements;
  const dx = x - camera.position.x;
  const dy = y - camera.position.y;
  const dz = z - camera.position.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-3) return 0;
  const p = (e[0] * dx + e[1] * dy + e[2] * dz) / len;
  return p < -1 ? -1 : p > 1 ? 1 : p;
}

/** Loudness falls off with distance from the camera; the audio engine leaves that to the caller. */
export function distanceGain(camera: PerspectiveCamera, x: number, y: number, z: number): number {
  const d = Math.hypot(x - camera.position.x, y - camera.position.y, z - camera.position.z);
  return Math.max(0.2, Math.min(1, 1 - (d - 12) / 140));
}

/** Ground-plane travel direction of the disc around time t, unit length. */
export function travelAt(result: ThrowResult, t: number, out: Vec2): Vec2 {
  const s = result.samples;
  const i = Math.max(0, Math.min(result.count - 1, Math.floor(t * result.sampleHz)));
  const a = Math.max(0, i - 2);
  const b = Math.min(result.count - 1, i + 1);
  let dx = s[b * 7] - s[a * 7];
  let dz = s[b * 7 + 2] - s[a * 7 + 2];
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) {
    dx = 0;
    dz = -1;
  } else {
    dx /= len;
    dz /= len;
  }
  out.x = dx;
  out.z = dz;
  return out;
}

/** Disc speed (m/s) at time t from the samples. */
export function speedAt(result: ThrowResult, t: number): number {
  const s = result.samples;
  const hz = result.sampleHz;
  const i = Math.max(0, Math.min(result.count - 2, Math.floor(t * hz)));
  const j = i + 1;
  const dx = s[j * 7] - s[i * 7];
  const dy = s[j * 7 + 1] - s[i * 7 + 1];
  const dz = s[j * 7 + 2] - s[i * 7 + 2];
  return Math.hypot(dx, dy, dz) * hz;
}

/** Interpolated disc position at time t. */
export function positionAt(result: ThrowResult, t: number, out: Vec3): Vec3 {
  const s = result.samples;
  const f = Math.max(0, Math.min(result.count - 1, t * result.sampleHz));
  const i = Math.floor(f);
  const j = Math.min(result.count - 1, i + 1);
  const w = f - i;
  out.x = s[i * 7] + (s[j * 7] - s[i * 7]) * w;
  out.y = s[i * 7 + 1] + (s[j * 7 + 1] - s[i * 7 + 1]) * w;
  out.z = s[i * 7 + 2] + (s[j * 7 + 2] - s[i * 7 + 2]) * w;
  return out;
}

/** Seconds of samples in a throw. */
export function throwDuration(result: ThrowResult): number {
  return Math.max(0, (result.count - 1) / result.sampleHz);
}
