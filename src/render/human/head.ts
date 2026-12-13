/**
 * The canonical head frame, calibrated to the MakeHuman skull.
 *
 * The first renderer (src/render/character) builds hats, glasses, hoods, and hair in a canonical
 * head space: meters for an average head, origin at mid-eye level inside the skull, -Z forward, +X
 * the golfer's right. Its skull is an ellipsoid whose crown is 0.119 above the origin, whose back is
 * 0.107 behind it, whose forehead is 0.094 in front, and whose half width above the ears is 0.075
 * (body.ts head prims). Here we measure the same four extents on the morphed MakeHuman head and fit
 * a scale per axis, so anything built for that space sits on this skull.
 */
import * as THREE from 'three';

/** Canonical skull extents (first renderer, scale 1). */
export const CANON_SKULL = {
  crownY: 0.119,
  backZ: 0.107,
  foreheadZ: -0.094,
  halfWidth: 0.075,
  /** Eyeball centers. */
  eyeX: 0.031,
  eyeZ: -0.073,
  chinY: -0.118,
};

export interface HeadFrame {
  /** Bind-space point that canonical (0, 0, 0) maps to. */
  origin: THREE.Vector3;
  /** Canonical-to-bind scale per axis, and their mean (rig.headScale holds the mean). */
  scale3: THREE.Vector3;
  scale: number;
  /** Measured on the morphed, re-posed mesh (bind space, meters). */
  eyeL: THREE.Vector3;
  eyeR: THREE.Vector3;
  crownY: number;
  backZ: number;
  foreheadZ: number;
  /** Skull half width just above the ears. */
  halfWidth: number;
  chinY: number;
  /** Canonical head-space point to bind space. */
  toBind(x: number, y: number, z: number, out?: THREE.Vector3): THREE.Vector3;
  /** Bind-space point to canonical head space. */
  toCanonical(p: THREE.Vector3, out?: THREE.Vector3): THREE.Vector3;
}

/**
 * Fit the frame. `isHead(v)` picks body vertices that belong to the head (not the neck). Positions
 * are in bind space, `eyeL`/`eyeR` the eyeball centers, `chinY` the measured chin.
 */
export function measureHead(pos: Float32Array, nBody: number, isHead: (v: number) => boolean, eyeL: THREE.Vector3, eyeR: THREE.Vector3, chinY: number): HeadFrame {
  const eye = eyeL.clone().add(eyeR).multiplyScalar(0.5);
  let crownY = -Infinity;
  for (let v = 0; v < nBody; v++) if (isHead(v)) crownY = Math.max(crownY, pos[v * 3 + 1]);
  // A first guess of vertical scale picks the bands the other extents are read in.
  const s0 = (crownY - eye.y) / CANON_SKULL.crownY;
  let backZ = -Infinity, foreheadZ = Infinity, halfWidth = 0;
  for (let v = 0; v < nBody; v++) {
    if (!isHead(v)) continue;
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const u = (y - eye.y) / s0;
    if (u > 0) backZ = Math.max(backZ, z);
    // Above the brow ridge, near the midline: the forehead.
    if (u > 0.03 && u < 0.05 && Math.abs(x - eye.x) < 0.02 * s0) foreheadZ = Math.min(foreheadZ, z);
    // Above the ears (canonical ears end near 0.017) and below the dome's widest band's top.
    if (u > 0.022 && u < 0.034) halfWidth = Math.max(halfWidth, Math.abs(x - eye.x));
  }
  const scale3 = new THREE.Vector3(
    halfWidth / CANON_SKULL.halfWidth,
    (crownY - eye.y) / CANON_SKULL.crownY,
    (backZ - foreheadZ) / (CANON_SKULL.backZ - CANON_SKULL.foreheadZ),
  );
  const scale = (scale3.x + scale3.y + scale3.z) / 3;
  // Center the skull front to back; keep the eye line at canonical y = 0.
  const midC = (CANON_SKULL.backZ + CANON_SKULL.foreheadZ) / 2;
  const origin = new THREE.Vector3(eye.x, eye.y, (backZ + foreheadZ) / 2 - midC * scale3.z);
  return {
    origin, scale3, scale,
    eyeL: eyeL.clone(), eyeR: eyeR.clone(),
    crownY, backZ, foreheadZ, halfWidth, chinY,
    toBind(x, y, z, out = new THREE.Vector3()) {
      return out.set(origin.x + x * scale3.x, origin.y + y * scale3.y, origin.z + z * scale3.z);
    },
    toCanonical(p, out = new THREE.Vector3()) {
      return out.set((p.x - origin.x) / scale3.x, (p.y - origin.y) / scale3.y, (p.z - origin.z) / scale3.z);
    },
  };
}
