/**
 * Sword ferns on the forest floor: cosmetic ground cover, so physics never sees them. Each fern is
 * a ring of arching frond strips, instanced, and only drawn near the camera.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Frustum,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  type PerspectiveCamera,
  Quaternion,
  Sphere,
  Vector3,
} from 'three';
import { SURFACE_TYPES } from '../../core/constants';
import { createRng, hashSeed, type Rng } from '../../core/rng';
import type { HoleWorld, TreeInstance } from '../../core/types';
import { fernMips, mipTexture } from './foliage';
import type { WindUniforms } from './treeMaterials';

const VARIANTS = 3;
const DRAW_M = 55;
const FOREST_FLOOR = SURFACE_TYPES.indexOf('forestFloor');
const ROUGH = SURFACE_TYPES.indexOf('rough');

export interface FernLayer {
  readonly object: Group;
  readonly count: number;
  update(camera: PerspectiveCamera): void;
  dispose(): void;
}

/** One fern of radius about 1 m: fronds arching out from the crown. */
function fernGeometry(rng: Rng): BufferGeometry {
  const fronds = 8 + rng.int(4);
  const SEG = 5;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const h: number[] = [];
  const idx: number[] = [];
  for (let f = 0; f < fronds; f++) {
    const az = (f / fronds) * Math.PI * 2 + rng.range(-0.25, 0.25);
    const L = rng.range(0.75, 1.05);
    const lift = rng.range(0.9, 1.25);
    const twist = rng.range(-0.35, 0.35);
    const ca = Math.cos(az);
    const sa = Math.sin(az);
    const base = pos.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG;
      // Up steeply, then over and down toward the tip.
      const el = lift * (1 - t) - 0.35 * t;
      const r = L * t * (0.55 + 0.45 * Math.cos(el));
      const y = L * 0.62 * Math.sin(Math.PI * t * 0.85) * lift * (1 - 0.25 * t);
      const cx = ca * r;
      const cz = sa * r;
      const w = 0.27 * L;
      // Width across the frond, tipped so the frond shows its face to the sky.
      const tx = -sa * Math.cos(twist);
      const tz = ca * Math.cos(twist);
      const ty = Math.sin(twist);
      for (const side of [-1, 1]) {
        pos.push(cx + tx * w * side, y + ty * w * side, cz + tz * w * side);
        nor.push(ca * 0.3, 0.95, sa * 0.3);
        uv.push(side < 0 ? 0 : 1, t);
        h.push(t);
      }
    }
    for (let s = 0; s < SEG; s++) {
      const a = base + s * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aTip', new BufferAttribute(new Float32Array(h), 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

const FERN_WIND = /* glsl */ `
attribute float aTip;
uniform float uAceTime;
uniform vec4 uAceWind;
`;
const FERN_SWAY = /* glsl */ `
vec3 transformed = vec3( position );
{
  #ifdef USE_INSTANCING
    float ph = dot( vec2( instanceMatrix[3][0], instanceMatrix[3][2] ), vec2( 0.37, 0.29 ) );
  #else
    float ph = 0.0;
  #endif
  float s = uAceWind.z;
  float sway = sin( uAceTime * 2.2 + ph + position.x * 2.0 ) * 0.5 + sin( uAceTime * 3.7 + ph * 1.7 ) * 0.3;
  transformed.xz += vec2( uAceWind.x, uAceWind.y ) * aTip * aTip * ( 0.05 + 0.06 * sway ) * s;
  transformed.y -= aTip * aTip * 0.03 * s * ( 1.0 + sway );
}
`;

export function createFernLayer(world: HoleWorld, wind: WindUniforms, anisotropy: number): FernLayer {
  const root = new Group();
  root.name = 'ace-ferns';
  const rng = createRng(hashSeed('ferns', world.courseId, world.number));
  const g = world.grid;
  const spots: number[] = [];
  const near: TreeInstance[] = [];
  const STEP = 2;
  if (world.theme === 'forest') {
    for (let r = 0; r < g.rows; r += STEP) {
      for (let c = 0; c < g.cols; c += STEP) {
        const surf = g.surface[r * g.cols + c];
        if (surf !== FOREST_FLOOR && surf !== ROUGH) continue;
        // The rough under the trees' edge gets ferns too, thinner, and never on the fairway's lip.
        if (rng.next() > (surf === ROUGH ? 0.3 : 0.45)) continue;
        const x = g.originX + (c + rng.range(-0.9, 0.9)) * g.cell;
        const z = g.originZ + (r + rng.range(-0.9, 0.9)) * g.cell;
        const at = world.surfaceAt(x, z);
        if (at !== 'forestFloor' && at !== 'rough') continue;
        if (at === 'rough') {
          const p = world.pathInfo(x, z);
          if (Math.abs(p.offset) - p.halfWidth < 1.2) continue;
        }
        if (Math.hypot(x - world.basket.x, z - world.basket.z) < 4) continue;
        // Not on a trunk.
        world.treesNear(x, z, 0.6, near);
        if (near.some((t) => t.archetype !== 'shrub' && Math.hypot(t.x - x, t.z - z) < t.trunkRadius + 0.5)) continue;
        spots.push(x, world.heightAt(x, z), z, rng.range(0, Math.PI * 2), rng.range(0.7, 1.4), rng.int(VARIANTS));
      }
    }
  }
  const count = spots.length / 6;
  if (count === 0) {
    return { object: root, count: 0, update() {}, dispose: () => root.removeFromParent() };
  }
  const tex = mipTexture(fernMips(), anisotropy);
  const material = new MeshStandardMaterial({ name: 'ace-fern', map: tex, alphaTest: 0.5, side: DoubleSide, roughness: 0.85, color: '#a8b890' });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uAceTime = wind.uAceTime;
    shader.uniforms.uAceWind = wind.uAceWind;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${FERN_WIND}`)
      .replace('#include <begin_vertex>', FERN_SWAY);
    // Fronds seen edge-on would mirror the sky and turn silver.
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectSpecular *= 0.25;');
  };
  material.customProgramCacheKey = () => 'ace-fern';
  const geos: BufferGeometry[] = [];
  const meshes: InstancedMesh[] = [];
  const mats = new Float32Array(count * 16);
  const m4 = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const v = new Vector3();
  const sc = new Vector3();
  for (let i = 0; i < count; i++) {
    q.setFromAxisAngle(up, spots[i * 6 + 3]);
    const k = spots[i * 6 + 4];
    m4.compose(v.set(spots[i * 6], spots[i * 6 + 1] - 0.05, spots[i * 6 + 2]), q, sc.set(k, k, k));
    m4.toArray(mats, i * 16);
  }
  for (let vi = 0; vi < VARIANTS; vi++) {
    const geo = fernGeometry(createRng(hashSeed('fern-geo', vi)));
    geos.push(geo);
    const cap = Math.max(1, spots.filter((_, j) => j % 6 === 5 && spots[j] === vi).length);
    const mesh = new InstancedMesh(geo, material, cap);
    mesh.count = 0;
    mesh.visible = false;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.boundingSphere = new Sphere();
    mesh.name = `ace-fern-${vi}`;
    meshes.push(mesh);
    root.add(mesh);
  }

  const frustum = new Frustum();
  const pv = new Matrix4();
  const sphere = new Sphere();
  const last = new Vector3(Infinity, 0, 0);
  const lastDir = new Vector3();
  const dir = new Vector3();
  const counts = new Int32Array(VARIANTS);
  let disposed = false;
  return {
    object: root,
    count,
    update(camera) {
      if (disposed || count === 0) return;
      camera.getWorldDirection(dir);
      if (camera.position.distanceToSquared(last) < 0.25 && dir.dot(lastDir) > 0.9995) return;
      last.copy(camera.position);
      lastDir.copy(dir);
      camera.updateMatrixWorld();
      pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(pv);
      counts.fill(0);
      const cp = camera.position;
      for (let i = 0; i < count; i++) {
        const x = spots[i * 6];
        const y = spots[i * 6 + 1];
        const z = spots[i * 6 + 2];
        const dx = x - cp.x;
        const dz = z - cp.z;
        if (dx * dx + dz * dz > DRAW_M * DRAW_M) continue;
        sphere.center.set(x, y + 0.4, z);
        sphere.radius = 1.4;
        if (!frustum.intersectsSphere(sphere)) continue;
        const vi = spots[i * 6 + 5];
        const mesh = meshes[vi];
        (mesh.instanceMatrix.array as Float32Array).set(mats.subarray(i * 16, i * 16 + 16), counts[vi] * 16);
        counts[vi]++;
      }
      for (let vi = 0; vi < VARIANTS; vi++) {
        const mesh = meshes[vi];
        mesh.count = counts[vi];
        mesh.visible = counts[vi] > 0;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.boundingSphere!.center.copy(cp);
        mesh.boundingSphere!.radius = DRAW_M + 2;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      for (const m of meshes) m.dispose();
      for (const geo of geos) geo.dispose();
      material.dispose();
      tex.dispose();
    },
  };
}
