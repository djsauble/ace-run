/**
 * One kind of animal as one instanced mesh: the rig's geometry, its materials, and per-instance
 * pose attributes. Callers write instances into slots each frame and commit the count, so the
 * whole kind is one draw call (plus one per shadow cascade).
 */
import { BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh } from 'three';
import { createAnimalMaterials, type AnimalMaterials } from './material';
import { buildRig, type RigGeometry } from './rig';
import type { Spec } from './shapes';

export interface AnimalBatch {
  readonly mesh: InstancedMesh;
  readonly rig: RigGeometry;
  readonly capacity: number;
  /**
   * Writes one instance. Forward and up need not be unit or exactly perpendicular; the frame is
   * rebuilt from them. `pose` holds 12 numbers (iPoseA, iPoseB, iPoseC) starting at `at`.
   */
  set(slot: number, px: number, py: number, pz: number, fx: number, fy: number, fz: number, ux: number, uy: number, uz: number, scale: number, pose: Float32Array, at: number): void;
  commit(count: number): void;
  dispose(): void;
}

const geometryCache = new Map<Spec, RigGeometry>();

/** Built once per page and shared by every hole: the meshes are small and never change. */
export function rigFor(spec: Spec): RigGeometry {
  let r = geometryCache.get(spec);
  if (!r) {
    r = buildRig(spec);
    geometryCache.set(spec, r);
  }
  return r;
}

function flush(attr: InstancedBufferAttribute, count: number): void {
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, count * 4);
  attr.needsUpdate = true;
}

export function createAnimalBatch(spec: Spec, capacity: number, name: string): AnimalBatch {
  const rig = rigFor(spec);
  // Each batch gets its own geometry object over the shared vertex arrays, because the pose
  // attributes are per batch.
  const geo = new BufferGeometry();
  for (const key of Object.keys(rig.geometry.attributes)) geo.setAttribute(key, rig.geometry.attributes[key]);
  geo.setIndex(rig.geometry.index);
  geo.boundingSphere = rig.geometry.boundingSphere;
  const cap = Math.max(1, capacity);
  const mk = () => {
    const a = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    a.setUsage(DynamicDrawUsage);
    return a;
  };
  const A = mk();
  const B = mk();
  const C = mk();
  geo.setAttribute('iPoseA', A);
  geo.setAttribute('iPoseB', B);
  geo.setAttribute('iPoseC', C);
  const mats: AnimalMaterials = createAnimalMaterials(spec.rig, rig.pivots, spec.rig === 'lizard' ? 0.6 : 0.88);
  const mesh = new InstancedMesh(geo, mats.material, cap);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.customDepthMaterial = mats.depth;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // Culling is done per animal before packing, so three's whole-batch sphere would only cost time.
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.visible = false;
  const M = mesh.instanceMatrix.array as Float32Array;
  const a = A.array as Float32Array;
  const b = B.array as Float32Array;
  const c = C.array as Float32Array;

  return {
    mesh,
    rig,
    capacity: cap,
    set(slot, px, py, pz, fx, fy, fz, ux, uy, uz, s, pose, at) {
      // Forward, then left = up × forward, then up again from forward × left.
      let l = Math.hypot(fx, fy, fz) || 1;
      fx /= l;
      fy /= l;
      fz /= l;
      let lx = uy * fz - uz * fy;
      let ly = uz * fx - ux * fz;
      let lz = ux * fy - uy * fx;
      l = Math.hypot(lx, ly, lz);
      if (l < 1e-6) {
        lx = fz;
        ly = 0;
        lz = -fx;
        l = Math.hypot(lx, lz) || 1;
      }
      lx /= l;
      ly /= l;
      lz /= l;
      const vx = fy * lz - fz * ly;
      const vy = fz * lx - fx * lz;
      const vz = fx * ly - fy * lx;
      const o = slot * 16;
      M[o] = lx * s;
      M[o + 1] = ly * s;
      M[o + 2] = lz * s;
      M[o + 3] = 0;
      M[o + 4] = vx * s;
      M[o + 5] = vy * s;
      M[o + 6] = vz * s;
      M[o + 7] = 0;
      M[o + 8] = fx * s;
      M[o + 9] = fy * s;
      M[o + 10] = fz * s;
      M[o + 11] = 0;
      M[o + 12] = px;
      M[o + 13] = py;
      M[o + 14] = pz;
      M[o + 15] = 1;
      const q = slot * 4;
      a[q] = pose[at];
      a[q + 1] = pose[at + 1];
      a[q + 2] = pose[at + 2];
      a[q + 3] = pose[at + 3];
      b[q] = pose[at + 4];
      b[q + 1] = pose[at + 5];
      b[q + 2] = pose[at + 6];
      b[q + 3] = pose[at + 7];
      c[q] = pose[at + 8];
      c[q + 1] = pose[at + 9];
      c[q + 2] = pose[at + 10];
      c[q + 3] = pose[at + 11];
    },
    commit(count) {
      mesh.count = count;
      mesh.visible = count > 0;
      if (count === 0) return;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, count * 16);
      mesh.instanceMatrix.needsUpdate = true;
      flush(A, count);
      flush(B, count);
      flush(C, count);
    },
    dispose() {
      mesh.removeFromParent();
      mesh.dispose();
      // The vertex arrays are shared through the page-wide cache; only this batch's GPU copy goes.
      geo.dispose();
      mats.dispose();
    },
  };
}
