/**
 * Posing hair beyond skinning, once per frame, from the bones as the view left them.
 *
 * Hang: tails (ponytail, braids, long hair) turn back toward plumb about their pivot by aHair.y of
 * the head's tilt, so a bowed head lets them fall instead of sticking out like a handle.
 * Collision: capsules on the neck, upper back, shoulders, and upper arms, measured on this body in
 * bind space and posed from the bones, push hair (by aHair.z) out of the body.
 *
 * Both run in the hair's vertex shader (hair-material.ts); this only fills its uniforms, before the
 * shadow pass and before the color pass.
 */
import * as THREE from 'three';
import { MAX_CAPSULES, type HairUniforms } from './hair-material';
import type { PartContext } from './types';

interface Capsule {
  a: string;
  b: string;
  /** End offsets along the bone, in bone lengths: a moves by ta from a, b by tb past b. */
  ta: number;
  tb: number;
  r: number;
  /**
   * Instead of a and b: fixed bind-space ends carried by a blend of two bones (the skin there is
   * weighted the same way), for a shape no bone runs along, such as a shoulder blade.
   */
  fixed?: { pa: THREE.Vector3; pb: THREE.Vector3; bones: [string, string]; w: number };
}

/**
 * A shoulder blade as a capsule just under the back's skin, plus room for a shirt: from the top of
 * the blade to its lower angle, a little in from the shoulder joint.
 */
function shoulderBlade(ctx: PartContext, S: 'R' | 'L'): Capsule {
  const { pos, nBody } = ctx.body;
  const sh = new THREE.Vector3(...ctx.rig.bind[ctx.boneIndex(`upperarm_${S}`)]);
  const k = ctx.rig.H / 1.8;
  const r = 0.035 * k;
  const cloth = 0.004;
  const backAt = (x: number, y: number) => {
    let z = -Infinity;
    for (let v = 0; v < nBody; v++) {
      if (Math.abs(pos[v * 3] - x) < 0.02 * k && Math.abs(pos[v * 3 + 1] - y) < 0.02 * k) z = Math.max(z, pos[v * 3 + 2]);
    }
    return z;
  };
  const end = (dy: number, fx: number) => {
    const x = sh.x * fx, y = sh.y + dy * k;
    return new THREE.Vector3(x, y, backAt(x, y) - r + cloth);
  };
  return {
    a: '', b: '', ta: 0, tb: 0, r,
    fixed: { pa: end(-0.015, 0.62), pb: end(-0.12, 0.55), bones: [`clavicle_${S}`, 'spine3'], w: 0.6 },
  };
}

/** Distance from p to segment ab. */
function segDist(px: number, py: number, pz: number, a: THREE.Vector3, b: THREE.Vector3): number {
  const bx = b.x - a.x, by = b.y - a.y, bz = b.z - a.z;
  const qx = px - a.x, qy = py - a.y, qz = pz - a.z;
  const t = Math.max(0, Math.min(1, (qx * bx + qy * by + qz * bz) / (bx * bx + by * by + bz * bz || 1)));
  return Math.hypot(qx - bx * t, qy - by * t, qz - bz * t);
}

/** A radius that sits on the skin: the given percentile of distances from the bone's own vertices. */
function measure(ctx: PartContext, bones: string[], a: THREE.Vector3, b: THREE.Vector3, pct: number, side?: (x: number, y: number, z: number) => boolean): number {
  const { pos, nBody } = ctx.body;
  const ids = bones.map((n) => ctx.boneIndex(n));
  const ds: number[] = [];
  for (let v = 0; v < nBody; v++) {
    if (ctx.boneWeight(v, ids) < 0.6) continue;
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (side && !side(x, y, z)) continue;
    ds.push(segDist(x, y, z, a, b));
  }
  if (!ds.length) return 0.04;
  ds.sort((p, q) => p - q);
  return ds[Math.min(ds.length - 1, Math.floor(ds.length * pct))];
}

const DOWN = new THREE.Vector3(0, -1, 0);

/** The upper torso's ellipsoid in bind space: center and radii, sized on the torso's own skin. */
function torsoEllipsoid(ctx: PartContext): { c: THREE.Vector3; r: THREE.Vector3 } {
  const { pos, nBody, arm, leg, head } = ctx.body;
  const m = ctx.marks;
  const yLo = m.waistY, yHi = m.shoulder.y;
  let xMax = 0, zMin = Infinity, zMax = -Infinity;
  for (let v = 0; v < nBody; v++) {
    if (arm[v] > 0.15 || leg[v] > 0.15 || head[v] > 0.15) continue;
    const y = pos[v * 3 + 1];
    if (y < yLo || y > yHi) continue;
    xMax = Math.max(xMax, Math.abs(pos[v * 3]));
    zMin = Math.min(zMin, pos[v * 3 + 2]);
    zMax = Math.max(zMax, pos[v * 3 + 2]);
  }
  // A little inside the skin: hair rests on the back, and the ellipsoid's round ends stay clear of
  // the armpits and the base of the neck.
  return {
    c: new THREE.Vector3(0, (yLo + yHi) / 2 + 0.01 * m.H, (zMin + zMax) / 2),
    r: new THREE.Vector3(xMax * 0.92, (yHi - yLo) * 0.62, ((zMax - zMin) / 2) * 1.04),
  };
}

export interface HairRig {
  dispose(): void;
}

export function createHairRig(ctx: PartContext, mesh: THREE.Mesh, u: HairUniforms, pivot: THREE.Vector3 | null, collide: boolean): HairRig {
  const bind = (n: string) => new THREE.Vector3(...ctx.rig.bind[ctx.boneIndex(n)]);
  if (pivot) u.hairPivot.value.copy(pivot);
  const caps: Capsule[] = [];
  if (collide) {
    const neck = bind('neck'), head = bind('head'), sp2 = bind('spine2');
    caps.push({ a: 'neck', b: 'head', ta: 0, tb: 0.2, r: measure(ctx, ['neck'], neck, head, 0.45) });
    // The upper back: from mid-chest to the base of the neck, sized on the back's own skin.
    caps.push({ a: 'spine2', b: 'neck', ta: 0, tb: -0.15, r: measure(ctx, ['spine2', 'spine3'], sp2, neck, 0.35, (_x, _y, z) => z > sp2.z) });
    // The lower back, which long hair reaches.
    const sp1 = bind('spine1');
    caps.push({ a: 'spine1', b: 'spine2', ta: -0.3, tb: 0.2, r: measure(ctx, ['spine1', 'pelvis'], sp1, sp2, 0.45, (_x, _y, z) => z > sp1.z) });
    for (const S of ['R', 'L'] as const) {
      const sh = bind(`upperarm_${S}`), el = bind(`forearm_${S}`);
      // Trapezius and shoulder blade to the point of the shoulder, then the upper arm.
      caps.push({ a: 'neck', b: `upperarm_${S}`, ta: -0.25, tb: 0.1, r: measure(ctx, [`clavicle_${S}`, `shoulderHelper_${S}`], neck, sh, 0.72) });
      caps.push({ a: `upperarm_${S}`, b: `forearm_${S}`, ta: 0, tb: 0, r: measure(ctx, [`upperarm_${S}`, `upperarmTwist1_${S}`, `upperarmTwist2_${S}`], sh, el, 0.6) });
      // The blade rides out with the arm in a throw, past the torso's ellipsoid: hair over it showed
      // the shirt through it in mid-swing.
      caps.push(shoulderBlade(ctx, S));
    }
  }
  u.hairCapCount.value = Math.min(MAX_CAPSULES, caps.length);
  // The upper torso as an ellipsoid riding spine2: the shoulder blades and the back's breadth,
  // which no capsule along the spine covers.
  const torso = collide ? torsoEllipsoid(ctx) : null;
  const sp2Bind = bind('spine2');
  const tLocal = new THREE.Matrix4(), tmpM = new THREE.Matrix4();
  const bones = ctx.bones;
  const head = ctx.head.bone;
  const inv = new THREE.Matrix4();
  const pa = new THREE.Vector3(), pb = new THREE.Vector3(), tmp = new THREE.Vector3();
  const qRoot = new THREE.Quaternion(), qHead = new THREE.Quaternion(), qHang = new THREE.Quaternion();
  const down = new THREE.Vector3();
  // Bone indices and bind offsets resolved once: update runs before every pass of every frame.
  const capIdx = caps.map((c) => c.fixed
    ? { a: ctx.boneIndex(c.fixed.bones[0]), b: ctx.boneIndex(c.fixed.bones[1]) }
    : { a: ctx.boneIndex(c.a), b: ctx.boneIndex(c.b) });
  const capLocal = caps.map((c, i) => c.fixed ? {
    pa: [c.fixed.pa.clone().sub(bind(c.fixed.bones[0])), c.fixed.pa.clone().sub(bind(c.fixed.bones[1]))],
    pb: [c.fixed.pb.clone().sub(bind(c.fixed.bones[0])), c.fixed.pb.clone().sub(bind(c.fixed.bones[1]))],
    w: c.fixed.w, ia: capIdx[i].a, ib: capIdx[i].b,
  } : null);
  const q1 = new THREE.Vector3(), q2 = new THREE.Vector3();
  const carried = (local: THREE.Vector3[], w: number, ia: number, ib: number, out: THREE.Vector3) => {
    q1.copy(local[0]).applyMatrix4(bones[ia].matrixWorld);
    q2.copy(local[1]).applyMatrix4(bones[ib].matrixWorld);
    return out.copy(q1).lerp(q2, 1 - w).applyMatrix4(inv);
  };
  const update = () => {
    inv.copy(mesh.matrixWorld).invert();
    mesh.getWorldQuaternion(qRoot);
    head.getWorldQuaternion(qHead);
    // Gravity undoes the head's tilt, not its turn: the rotation taking the head's own "down" back
    // to the golfer's, so a tail swings plumb yet stays behind a head that looks aside.
    qRoot.invert().multiply(qHead);
    down.set(0, -1, 0).applyQuaternion(qRoot);
    qHang.setFromUnitVectors(down, DOWN);
    u.hairHangQ.value.set(qHang.x, qHang.y, qHang.z, qHang.w);
    const n = Math.min(MAX_CAPSULES, caps.length);
    for (let i = 0; i < n; i++) {
      const c = caps[i], fx = capLocal[i];
      if (fx) {
        carried(fx.pa, fx.w, fx.ia, fx.ib, pa);
        carried(fx.pb, fx.w, fx.ia, fx.ib, pb);
      } else {
        pa.setFromMatrixPosition(bones[capIdx[i].a].matrixWorld).applyMatrix4(inv);
        pb.setFromMatrixPosition(bones[capIdx[i].b].matrixWorld).applyMatrix4(inv);
        // Ends move along the bone by ta (from a) and tb (past b), in bone lengths.
        tmp.subVectors(pb, pa);
        pa.addScaledVector(tmp, c.ta);
        pb.addScaledVector(tmp, c.tb);
      }
      u.hairCaps.value[i * 2].set(pa.x, pa.y, pa.z, c.r);
      u.hairCaps.value[i * 2 + 1].set(pb.x, pb.y, pb.z, 0);
    }
    if (torso) {
      // Mesh space <- spine2 (posed) <- ellipsoid frame (centered and scaled in bind space).
      tLocal.makeScale(torso.r.x, torso.r.y, torso.r.z).setPosition(torso.c.x - sp2Bind.x, torso.c.y - sp2Bind.y, torso.c.z - sp2Bind.z);
      tmpM.multiplyMatrices(inv, bones[ctx.boneIndex('spine2')].matrixWorld).multiply(tLocal);
      u.hairTorso.value.copy(tmpM);
      u.hairTorsoInv.value.copy(tmpM).invert();
      u.hairTorsoOn.value = 1;
    }
  };
  mesh.onBeforeRender = update;
  mesh.onBeforeShadow = update;
  return {
    dispose() {
      mesh.onBeforeRender = () => {};
      mesh.onBeforeShadow = () => {};
    },
  };
}
