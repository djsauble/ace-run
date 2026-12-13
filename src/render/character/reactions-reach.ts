/**
 * Hands that reach for the golfer's own body: a hat brim, the top of the hat or hair, the brow, the
 * lips, the chest, a hip, a knee. Keys cannot know where those are (a sun hat's brim is 4 cm further
 * out than a cap's, an afro stands 8 cm taller than a buzz cut, a bowing chest moves half a meter),
 * so a clip keys the wrist roughly and a reach pulls the hand's contact point onto an anchor on this
 * golfer, by a keyed weight.
 *
 * Head anchors are in canonical head space (accessories.ts): meters for an average head, origin at
 * mid-eye level in the skull, -Z forward, +X the golfer's right. Both renderers carry their own head
 * frame in rig.headOrigin and rig.headScale, so the same anchor lands on either body's hat. Body
 * anchors ride a bone of the solved pose. Anchors are given for the right hand and mirrored for the left.
 */
import * as THREE from 'three';
import type { GolferAppearance, HairStyle, Headwear } from '../../core/types';
import type { MotionPost } from './motion';
import { createSolved, type PoseSolver, type PoseSpec, type Solved } from './pose';
import { bi, type Rig, type V3 } from './rig';

export type HeadAnchor = 'brim' | 'crown' | 'brow' | 'mouth' | 'temple';
export type BodyAnchor = 'heart' | 'belly' | 'hip' | 'knee';
export type Anchor = HeadAnchor | BodyAnchor;

export interface Reach {
  side: 'R' | 'L';
  anchor: Anchor;
  /** The point on the hand that touches: along the hand, out of the palm, toward the thumb, in hand lengths from the wrist. */
  on: V3;
  /** Added to the anchor (m; canonical head space for head anchors, the bone's axes for body anchors). x is mirrored for the left hand. */
  off?: V3;
  /** Keyed offset [u, offset], added to `off`, smoothstepped between keys: a wipe across the brow, a wiggle of the brim. */
  offK?: [number, V3][];
  /** [u, weight] keys: 0 leaves the keyed wrist, 1 puts the contact point on the anchor. Smoothstepped between keys. */
  w: [number, number][];
}

/** Where a brimmed hat's front edge is pinched (canonical head space). */
const BRIM: Partial<Record<Headwear, V3>> = {
  cap: [0, 0.03, -0.163],
  visor: [0, 0.026, -0.158],
  bucket: [0, 0.026, -0.168],
  flatCap: [0, 0.028, -0.146],
  fedora: [0, 0.036, -0.15],
  sunHat: [0, 0.018, -0.185],
};

/**
 * Height of the top of a hat's crown (canonical head space). The new renderer fits hats down onto its
 * measured skull, 2 to 4 cm lower than the first renderer draws them; these sit between the two, and
 * hands meet them on the upper sides of the head, where a centimeter either way still reads as contact.
 */
const HAT_TOP: Partial<Record<Headwear, number>> = {
  cap: 0.122, capBackward: 0.122, beanie: 0.13, bucket: 0.132, flatCap: 0.115, fedora: 0.134, sunHat: 0.138,
};

/** Height of the top of the hair with no hat, or under an open-topped one (as for hats, between the two renderers). */
const HAIR_TOP: Record<HairStyle, number> = {
  bald: 0.108, buzz: 0.112, short: 0.118, medium: 0.122, long: 0.122, ponytail: 0.12, bun: 0.124,
  curly: 0.132, afro: 0.165, braids: 0.12,
};

const OPEN_TOP: ReadonlySet<Headwear> = new Set(['none', 'visor', 'headband']);

/** True when the golfer wears a hat with a brim in front to hold. */
export function hasBrim(app: GolferAppearance): boolean {
  return BRIM[app.headwear.style] !== undefined;
}

/** A head anchor for this golfer, canonical head space, right side. */
export function headAnchor(app: GolferAppearance, anchor: HeadAnchor, out: V3 = [0, 0, 0]): V3 {
  const hw = app.headwear.style;
  const set = (x: number, y: number, z: number) => { out[0] = x; out[1] = y; out[2] = z; return out; };
  switch (anchor) {
    case 'brim': {
      const b = BRIM[hw];
      // No brim: fingers to the brow, where a brim would be.
      return b ? set(b[0], b[1], b[2]) : set(0.02, 0.045, -0.112);
    }
    case 'crown': {
      const hair = OPEN_TOP.has(hw) ? HAIR_TOP[app.hair.style] : 0;
      return set(0, Math.max(hair, HAT_TOP[hw] ?? 0), 0.005);
    }
    case 'brow':
      // A brim shades the brow: wipe just under it.
      return set(0, BRIM[hw] ? 0.012 : 0.048, -0.104);
    case 'mouth':
      return set(0, -0.072, -0.106);
    case 'temple':
      return set(0.084, 0.03, -0.05);
  }
}

const BODY_BONE: Record<BodyAnchor, string> = { heart: 'spine3', belly: 'spine1', hip: 'pelvis', knee: 'shin' };

/** A body anchor in bind space for this rig, right side (mirror x for the left). */
export function bodyAnchor(rig: Rig, anchor: BodyAnchor, out: THREE.Vector3): THREE.Vector3 {
  const app = rig.app;
  const s = rig.H / 1.8;
  const b = (n: string) => rig.bind[bi(n)];
  switch (anchor) {
    case 'heart': {
      const p = b('spine3');
      return out.set(0.07 * s, p[1] - 0.035 * s, p[2] - (0.112 + 0.05 * app.chest + 0.035 * app.build) * s);
    }
    case 'belly': {
      const p = b('spine1');
      return out.set(0.0, p[1] - 0.01 * s, p[2] - (0.098 + 0.07 * app.build) * s);
    }
    case 'hip': {
      const p = b('pelvis');
      return out.set((0.158 + 0.03 * app.hips + 0.035 * app.build) * s, p[1] + 0.01 * s, p[2] + 0.005 * s);
    }
    case 'knee': {
      const p = b('shin_R');
      return out.set(p[0], p[1] + 0.03 * s, p[2] - 0.062 * s);
    }
  }
}

function smoothAt<T extends number | V3>(keys: [number, T][], u: number, lerp: (a: T, b: T, t: number) => T): T {
  if (u <= keys[0][0]) return keys[0][1];
  for (let i = 0; i < keys.length - 1; i++) {
    const [u0, a] = keys[i], [u1, b] = keys[i + 1];
    if (u <= u1) {
      const t = (u - u0) / Math.max(1e-6, u1 - u0);
      return lerp(a, b, t * t * (3 - 2 * t));
    }
  }
  return keys[keys.length - 1][1];
}

const lerpN = (a: number, b: number, t: number) => a + (b - a) * t;
const _o: V3 = [0, 0, 0];
const lerpV = (a: V3, b: V3, t: number): V3 => {
  _o[0] = a[0] + (b[0] - a[0]) * t; _o[1] = a[1] + (b[1] - a[1]) * t; _o[2] = a[2] + (b[2] - a[2]) * t;
  return _o;
};

export function reachWeight(r: Reach, u: number): number {
  return r.w.length ? smoothAt(r.w, u, lerpN) : 0;
}

const _sol = createSolved();
const _p = new THREE.Vector3(), _c = new THREE.Vector3(), _t = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _a: V3 = [0, 0, 0];

/** The bone an anchor rides, for a side. */
function anchorBone(anchor: Anchor, side: 'R' | 'L'): number {
  if (anchor === 'heart' || anchor === 'belly' || anchor === 'hip' || anchor === 'knee') {
    const name = BODY_BONE[anchor];
    return bi(anchor === 'knee' ? `${name}_${side}` : name);
  }
  return bi('head');
}

/**
 * Anchors whose bone carries the hand's turn too: a hand on a brim nods with the head, a hand on the
 * belly bows with it. Hands on hips and knees keep their keyed turn; legs and pelvis turn under them.
 */
const FOLLOW: ReadonlySet<Anchor> = new Set(['brim', 'crown', 'brow', 'mouth', 'temple', 'heart', 'belly']);

/** A point given in a bone's bind space, carried into the solver's root space by the solved pose. */
function boneToRoot(rig: Rig, sol: Solved, bone: number, bindP: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const bb = rig.bind[bone];
  return out.set(bindP.x - bb[0], bindP.y - bb[1], bindP.z - bb[2]).applyQuaternion(sol.rot[bone]).add(sol.pos[bone]);
}

/** Where an anchor (plus offset) is in root space for a solved pose. */
export function anchorToRoot(rig: Rig, sol: Solved, anchor: Anchor, side: 'R' | 'L', off: V3 | null, out: THREE.Vector3): THREE.Vector3 {
  const sx = side === 'L' ? -1 : 1;
  if (anchor === 'heart' || anchor === 'belly' || anchor === 'hip' || anchor === 'knee') {
    bodyAnchor(rig, anchor, _t);
    if (off) _t.set(_t.x + off[0], _t.y + off[1], _t.z + off[2]);
    _t.x *= sx;
    return boneToRoot(rig, sol, anchorBone(anchor, side), _t, out);
  }
  headAnchor(rig.app, anchor, _a);
  if (off) { _a[0] += off[0]; _a[1] += off[1]; _a[2] += off[2]; }
  _t.set(
    rig.headOrigin[0] + _a[0] * sx * rig.headScale,
    rig.headOrigin[1] + _a[1] * rig.headScale,
    rig.headOrigin[2] + _a[2] * rig.headScale,
  );
  return boneToRoot(rig, sol, bi('head'), _t, out);
}

/** The contact point on a hand, from the wrist, in the hand's bind frame (physical directions, mirrored for the left). */
export function handContact(rig: Rig, side: 'R' | 'L', on: V3, out: THREE.Vector3): THREE.Vector3 {
  const L = rig.handLen;
  const sx = side === 'L' ? -1 : 1;
  return out.set(
    (rig.handA[0] * on[0] + rig.handP[0] * on[1] + rig.handT[0] * on[2]) * L * sx,
    (rig.handA[1] * on[0] + rig.handP[1] * on[1] + rig.handT[1] * on[2]) * L,
    (rig.handA[2] * on[0] + rig.handP[2] * on[1] + rig.handT[2] * on[2]) * L,
  );
}

const _off: V3 = [0, 0, 0];

/** A motion post-step that carries out the reaches. Reach times are stretched with the motion's (`tempo`). */
export function reachPost(reaches: Reach[], tempo = 1): MotionPost {
  return (spec: PoseSpec, u: number, _scale: number, solver: PoseSolver) => {
    const ut = u / tempo;
    let any = false;
    for (const r of reaches) if (reachWeight(r, ut) > 1e-4) any = true;
    if (!any) return;
    // Where the body is in this pose: the keys have set the spine, look, and feet.
    solver.solve(spec, _sol);
    const rig = solver.rig;
    for (const r of reaches) {
      const w = reachWeight(r, ut);
      if (w <= 1e-4) continue;
      _off[0] = r.off?.[0] ?? 0; _off[1] = r.off?.[1] ?? 0; _off[2] = r.off?.[2] ?? 0;
      if (r.offK?.length) {
        const k = smoothAt(r.offK, ut, lerpV);
        _off[0] += k[0]; _off[1] += k[1]; _off[2] += k[2];
      }
      anchorToRoot(rig, _sol, r.anchor, r.side, _off, _p);
      const hand = r.side === 'L' ? spec.handL : spec.handR;
      if (FOLLOW.has(r.anchor)) hand.q.slerp(_q.copy(_sol.rot[anchorBone(r.anchor, r.side)]).multiply(hand.q), w);
      handContact(rig, r.side, r.on, _c).applyQuaternion(hand.q);
      hand.p.lerp(_t.copy(_p).sub(_c), w);
    }
  };
}
