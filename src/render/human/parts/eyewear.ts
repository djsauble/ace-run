/**
 * Eyewear (appearance.eyewear: none, glasses, sunglasses; color; frame full, thin, or halfRim).
 *
 * The first renderer's frames (character/accessories.ts buildEyewear), fitted to this golfer's own
 * face (face-measure.ts): the lenses center on the eyeballs, the bridge rests on the nose, and the
 * temples run along the side of the head, over the root of each ear, and hook down behind it.
 * Built in a head space of uniform scale (lenses stay round), ridden rigidly on the head bone.
 */
import * as THREE from 'three';
import { buildEyewear as buildFrames, type EyewearFit } from '../../character/accessories';
import { headShape, type HeadShape } from './face-measure';
import type { PartContext, PartResult } from './types';

/** Temple radius: the arm lies this far off the skin. */
const ARM = 0.0016;

export interface EyewearPlacement {
  /** Bind-space origin and uniform scale of the frames' canonical space. */
  origin: THREE.Vector3;
  scale: number;
  eyeX: number;
  fit: EyewearFit;
}

/** Where a pair of frames sits on this head. */
export function placeEyewear(ctx: PartContext, sun: boolean): EyewearPlacement {
  const h = headShape(ctx);
  // Lenses scale with the face's width, so wide faces get wide frames, as people choose them.
  const halfW = (h.ringRadius(h.eye.y + 0.028 * h.k, Math.PI / 2) + h.ringRadius(h.eye.y + 0.028 * h.k, -Math.PI / 2)) / 2;
  const s = Math.max(0.9, Math.min(1.12, halfW / 0.075));
  // Canonical eyes sit 0.073 in front of the head origin.
  const origin = new THREE.Vector3(h.eye.x, h.eye.y, h.eye.z + 0.073 * s);
  const toC = (p: THREE.Vector3): [number, number, number] => [(p.x - origin.x) / s, (p.y - origin.y) / s, (p.z - origin.z) / s];
  const eyeX = Math.abs(h.eyeR.x - h.eyeL.x) / 2 / s;

  // The bridge rides on the nose a little above the eye line, just off the skin.
  const noseAt = (y: number) => midlineZ(ctx, h, y);
  const lift = 0.004;
  const bridgeY = h.eye.y + 0.009 * s;
  let lensZb = noseAt(bridgeY) - 0.0018 + lift * s;
  // Clear the lashes: the cornea is about 12 mm in front of the eyeball's center.
  lensZb = Math.min(lensZb, h.eye.z - 0.0125 - 0.0095);
  // Sunglasses wrap closer and sit a touch further out on the nose.
  if (sun) lensZb -= 0.002;
  const lensZ = (lensZb - origin.z) / s;

  // Temples: along the side of the head to the ear's root, over it, and down behind it.
  const side = (y: number, z: number, out = ARM) => {
    const p = sidePoint(h, y, z);
    p.x += out;
    return p;
  };
  const top = h.ear.top, front = h.ear.front, back = h.ear.back;
  const yRoot = Math.max(h.eye.y + 0.002, top.y - 0.004 * h.k);
  const temple = [
    side(h.eye.y + 0.006 * s, h.eye.z + 0.035 * s, ARM + 0.003),
    side(yRoot + 0.001, front.z - 0.006),
    side(yRoot + 0.0015, (front.z + top.z) / 2 + 0.004),
    side(yRoot - 0.006, back.z + 0.002, ARM + 0.0005),
    side(yRoot - 0.024, back.z - 0.002, ARM + 0.0005),
  ].map(toC);
  return { origin, scale: s, eyeX, fit: { lensZ, temple, bridgeLift: lift } };
}

/** z of the face's front surface on the midline at height y (the nose's ridge near the eyes). */
function midlineZ(ctx: PartContext, h: HeadShape, y: number): number {
  const { pos } = ctx.body;
  let best = Infinity;
  for (const v of h.headVerts) {
    if (Math.abs(pos[v * 3] - h.eye.x) > 0.004 || Math.abs(pos[v * 3 + 1] - y) > 0.004) continue;
    best = Math.min(best, pos[v * 3 + 2]);
  }
  return Number.isFinite(best) ? best : h.bridge.z;
}

/** The skull's surface on the golfer's right at height y and depth z (ears left out). */
function sidePoint(h: HeadShape, y: number, z: number): THREE.Vector3 {
  // Walk the ring at this height from the front round to the back until it reaches depth z.
  let lo = 0.05, hi = Math.PI - 0.05;
  const at = (th: number) => {
    const r = h.ringRadius(y, th);
    return new THREE.Vector3(h.center.x + Math.sin(th) * r, y, h.center.z - Math.cos(th) * r);
  };
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (at(m).z < z) lo = m;
    else hi = m;
  }
  return at((lo + hi) / 2);
}

export function buildEyewear(ctx: PartContext): PartResult {
  const ew = ctx.app.eyewear;
  if (ew.style === 'none') return { dispose() {} };
  const place = placeEyewear(ctx, ew.style === 'sunglasses');
  const frames = buildFrames(ew, place.eyeX, place.fit);
  const space = new THREE.Group();
  space.name = `eyewear:${ew.style}`;
  space.position.copy(place.origin);
  space.scale.setScalar(place.scale);
  space.add(frames.group);
  return {
    rigid: [{ bone: 'head', object: space }],
    dispose() {
      for (const g of frames.geometries) g.dispose();
      for (const m of frames.materials) m.dispose();
    },
  };
}
