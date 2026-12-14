/**
 * One kind of animal as one instanced mesh: the rig's geometry, its materials, and per-instance
 * pose attributes. Callers write instances into slots each frame and commit the count, so the
 * whole kind is one draw call (plus one per shadow cascade).
 */
import { BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Sphere } from 'three';
import { createAnimalMaterials, type AnimalMaterials, type RigKind } from './material';
import { buildRig, type RigGeometry } from './rig';
import type { Spec } from './shapes';

export interface AnimalBatch {
  readonly mesh: InstancedMesh;
  readonly rig: RigGeometry;
  readonly capacity: number;
  /**
   * Writes one instance. Forward and up need not be unit or exactly perpendicular; the frame is
   * rebuilt from them. `pose` holds 12 numbers (iPoseA, iPoseB, iPoseC) starting at `at`.
   * `variant` shows the kind's optional part (a buck's antlers).
   */
  set(slot: number, px: number, py: number, pz: number, fx: number, fy: number, fz: number, ux: number, uy: number, uz: number, scale: number, pose: Float32Array, at: number, shade?: number, variant?: boolean): void;
  commit(count: number): void;
  dispose(): void;
}

const geometryCache = new Map<Spec, RigGeometry>();
const farCache = new Map<Spec, RigGeometry>();

/** Built once per page and shared by every hole: the meshes are small and never change. `far` is the cheap shape. */
export function rigFor(spec: Spec, far = false): RigGeometry {
  const cache = far ? farCache : geometryCache;
  let r = cache.get(spec);
  if (!r) {
    r = buildRig(spec, far);
    cache.set(spec, r);
  }
  return r;
}

/** The shader variant for a spec: deer walk and stot on two-jointed legs with a long neck. */
export function rigKind(spec: Spec): RigKind {
  return spec.rig === 'mammal' && spec.gait === 'walk' ? 'deer' : spec.rig;
}

function flush(attr: InstancedBufferAttribute, count: number): void {
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, count * 4);
  attr.needsUpdate = true;
}

export function createAnimalBatch(spec: Spec, capacity: number, name: string, far = false): AnimalBatch {
  const rig = rigFor(spec, far);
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
  const S = new InstancedBufferAttribute(new Float32Array(cap), 1);
  S.setUsage(DynamicDrawUsage);
  geo.setAttribute('iShade', S);
  const mats: AnimalMaterials = createAnimalMaterials(rigKind(spec), rig.pivots, spec.rig === 'lizard' ? 0.6 : 0.88);
  const mesh = new InstancedMesh(geo, mats.material, cap);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.customDepthMaterial = mats.depth;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // Animals are culled one by one before packing; the batch's sphere (fitted in commit around what
  // was written) lets three skip shadow cascades that cannot see any of them.
  mesh.boundingSphere = new Sphere();
  mesh.frustumCulled = true;
  mesh.count = 0;
  mesh.visible = false;
  const M = mesh.instanceMatrix.array as Float32Array;
  const a = A.array as Float32Array;
  const b = B.array as Float32Array;
  const c = C.array as Float32Array;
  const sh = S.array as Float32Array;
  // Bounds of what was written since the last commit, for the batch's culling sphere.
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, smax = 0;

  return {
    mesh,
    rig,
    capacity: cap,
    set(slot, px, py, pz, fx, fy, fz, ux, uy, uz, s, pose, at, shade = 0, variant = false) {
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
      sh[slot] = variant ? shade + 2 : shade;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      if (pz < z0) z0 = pz;
      if (pz > z1) z1 = pz;
      if (s > smax) smax = s;
    },
    commit(count) {
      mesh.count = count;
      mesh.visible = count > 0;
      if (count > 0) {
        const bs = mesh.boundingSphere!;
        bs.center.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
        bs.radius = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2) / 2 + rig.radius * smax * 1.2;
      }
      x0 = y0 = z0 = Infinity;
      x1 = y1 = z1 = -Infinity;
      smax = 0;
      if (count === 0) return;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, count * 16);
      mesh.instanceMatrix.needsUpdate = true;
      flush(A, count);
      flush(B, count);
      flush(C, count);
      S.clearUpdateRanges();
      S.addUpdateRange(0, count);
      S.needsUpdate = true;
    },
    dispose() {
      mesh.removeFromParent();
      mesh.dispose();
      // three frees GPU buffers per attribute, not per geometry: disposing a geometry that still
      // holds the rig's shared vertex arrays would pull them from under every other batch of this
      // kind (the next hole's, a prebuilt one). Detach them first so only this batch's own go.
      for (const key of Object.keys(rig.geometry.attributes)) geo.deleteAttribute(key);
      geo.setIndex(null);
      geo.dispose();
      mats.dispose();
    },
  };
}
