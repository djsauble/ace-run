/**
 * Boulders: displaced, chipped icospheres, instanced per variant and level of detail. A rock is
 * scaled to its RockInstance (radius sideways, squash × radius above the ground; the rest is buried),
 * the shape physics collides with, and textured in world space so stretching never shows.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Frustum,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  type PerspectiveCamera,
  Quaternion,
  Sphere,
  Vector3,
} from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng, hashSeed } from '../../core/rng';
import type { RockInstance, ThemeId } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { ownShadowDepth } from './shadowDepth';
import { acquireSet, trySet, type SetRef } from './textures';

const VARIANTS = 4;
const DETAIL = [3, 1];

export interface RockSystem {
  readonly object: Group;
  update(camera: PerspectiveCamera): void;
  dispose(): void;
}

/** Smooth 3D value noise, -1..1. */
function makeNoise3(seed: number): (x: number, y: number, z: number) => number {
  const h = (i: number, j: number, k: number) => {
    let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1274126177) ^ seed;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const s = (t: number) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const k = Math.floor(z);
    const fx = s(x - i);
    const fy = s(y - j);
    const fz = s(z - k);
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    const v = l(
      l(l(h(i, j, k), h(i + 1, j, k), fx), l(h(i, j + 1, k), h(i + 1, j + 1, k), fx), fy),
      l(l(h(i, j, k + 1), h(i + 1, j, k + 1), fx), l(h(i, j + 1, k + 1), h(i + 1, j + 1, k + 1), fx), fy),
      fz,
    );
    return v * 2 - 1;
  };
}

/** A unit boulder: lumpy, with flat chipped faces. Stays within about +14% / -24% of the unit sphere. */
export function rockGeometry(variant: number, detail: number): BufferGeometry {
  const ico = new IcosahedronGeometry(1, detail);
  ico.deleteAttribute('uv');
  ico.deleteAttribute('normal');
  const g = mergeVertices(ico);
  ico.dispose();
  const rng = createRng(hashSeed('rock', variant));
  const n1 = makeNoise3(hashSeed('rock-n1', variant));
  const n2 = makeNoise3(hashSeed('rock-n2', variant));
  const planes: { n: Vector3; d: number }[] = [];
  const count = 7 + rng.int(5);
  for (let i = 0; i < count; i++) {
    const n = new Vector3(rng.gauss(), rng.gauss() * 0.7 + 0.25, rng.gauss()).normalize();
    planes.push({ n, d: rng.range(0.76, 0.92) });
  }
  const pos = g.getAttribute('position') as BufferAttribute;
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).normalize();
    const r = 1 + 0.1 * n1(p.x * 1.6 + 3, p.y * 1.6, p.z * 1.6) + 0.04 * n2(p.x * 4.5, p.y * 4.5 + 7, p.z * 4.5);
    p.multiplyScalar(r);
    for (const pl of planes) {
      const d = p.dot(pl.n);
      if (d > pl.d) p.addScaledVector(pl.n, pl.d - d);
    }
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  g.computeVertexNormals();
  // The material maps texture in world space; three still wants a uv for its map defines.
  g.setAttribute('uv', new BufferAttribute(new Float32Array(pos.count * 2), 2));
  g.computeBoundingSphere();
  return g;
}

const TRIPLANAR_PARS_V = /* glsl */ `
varying vec3 vAceWPos;
varying vec3 vAceWNormal;
`;
const TRIPLANAR_V = /* glsl */ `
{
  vec4 wp = vec4( transformed, 1.0 );
  vec3 wn = objectNormal;
  #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
    mat3 im = mat3( instanceMatrix );
    wn = im * ( wn / vec3( dot( im[0], im[0] ), dot( im[1], im[1] ), dot( im[2], im[2] ) ) );
  #endif
  vAceWPos = ( modelMatrix * wp ).xyz;
  vAceWNormal = normalize( mat3( modelMatrix ) * wn );
}
`;
const TRIPLANAR_PARS_F = /* glsl */ `
varying vec3 vAceWPos;
varying vec3 vAceWNormal;
uniform float uAceTile;
vec3 aceTriW( vec3 n ) {
  vec3 w = pow( abs( n ), vec3( 4.0 ) );
  return w / ( w.x + w.y + w.z );
}
`;
const TRIPLANAR_MAP = /* glsl */ `
vec3 aceW = aceTriW( vAceWNormal );
vec2 aceUvX = vAceWPos.zy * uAceTile;
vec2 aceUvY = vAceWPos.xz * uAceTile;
vec2 aceUvZ = vAceWPos.xy * uAceTile;
#ifdef USE_MAP
  vec4 aceTex = texture2D( map, aceUvX ) * aceW.x + texture2D( map, aceUvY ) * aceW.y + texture2D( map, aceUvZ ) * aceW.z;
  diffuseColor *= aceTex;
#endif
`;
const TRIPLANAR_ROUGH = /* glsl */ `
float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  roughnessFactor *= texture2D( roughnessMap, aceUvX ).g * aceW.x + texture2D( roughnessMap, aceUvY ).g * aceW.y + texture2D( roughnessMap, aceUvZ ).g * aceW.z;
#endif
`;
const TRIPLANAR_NORMAL = /* glsl */ `
#ifdef USE_NORMALMAP
{
  // Whiteout blend of three tangent-space normal maps, one per world axis.
  vec3 wn = normalize( vAceWNormal );
  vec3 tx = texture2D( normalMap, aceUvX ).xyz * 2.0 - 1.0;
  vec3 ty = texture2D( normalMap, aceUvY ).xyz * 2.0 - 1.0;
  vec3 tz = texture2D( normalMap, aceUvZ ).xyz * 2.0 - 1.0;
  tx.xy *= normalScale; ty.xy *= normalScale; tz.xy *= normalScale;
  tx = vec3( tx.xy + wn.zy, abs( tx.z ) * wn.x );
  ty = vec3( ty.xy + wn.xz, abs( ty.z ) * wn.y );
  tz = vec3( tz.xy + wn.xy, abs( tz.z ) * wn.z );
  vec3 n = normalize( tx.zyx * aceW.x + ty.xzy * aceW.y + tz.xyz * aceW.z );
  normal = normalize( ( viewMatrix * vec4( n, 0.0 ) ).xyz );
}
#endif
`;

const LICHEN_PARS = /* glsl */ `
uniform float uAceLichen;
float aceLHash( vec3 p ) {
  p = fract( p * 0.3183099 + 0.1 );
  p *= 17.0;
  return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
float aceLNoise( vec3 x ) {
  vec3 i = floor( x );
  vec3 f = fract( x );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( aceLHash( i ), aceLHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( aceLHash( i + vec3( 0, 1, 0 ) ), aceLHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( aceLHash( i + vec3( 0, 0, 1 ) ), aceLHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( aceLHash( i + vec3( 0, 1, 1 ) ), aceLHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
`;

/** Pale crustose lichen in patches, most on faces turned up and to the weather. */
const LICHEN_MAP = /* glsl */ `
{
  float aceL = aceLNoise( vAceWPos * 2.1 ) * 0.6 + aceLNoise( vAceWPos * 7.9 ) * 0.4;
  float aceUp = smoothstep( -0.3, 0.6, vAceWNormal.y );
  float aceLm = smoothstep( 0.52, 0.64, aceL ) * ( 0.45 + 0.55 * aceUp ) * uAceLichen;
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.36, 0.38, 0.32 ) * ( 0.8 + 0.4 * aceLNoise( vAceWPos * 31.0 ) ), aceLm * 0.7 );
  float aceX = smoothstep( 0.8, 0.86, aceLNoise( vAceWPos * 4.7 + 13.0 ) ) * uAceLichen;
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.4, 0.26, 0.07 ), aceX * 0.3 );
}
`;

/** A standard material that samples its maps in world space, `tileM` meters per repeat. */
export function triplanarMaterial(opts: { map: MeshStandardMaterial['map']; normalMap: MeshStandardMaterial['normalMap']; roughnessMap: MeshStandardMaterial['roughnessMap']; color: string; tileM: number; name: string; lichen?: number }): MeshStandardMaterial {
  const m = new MeshStandardMaterial({
    name: opts.name,
    map: opts.map,
    normalMap: opts.normalMap,
    roughnessMap: opts.roughnessMap,
    color: new Color(opts.color),
    roughness: 1,
    metalness: 0,
  });
  const tile = { value: 1 / opts.tileM };
  const lichen = opts.lichen ?? 0;
  const amount = { value: lichen };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uAceTile = tile;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TRIPLANAR_PARS_V}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${TRIPLANAR_V}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TRIPLANAR_PARS_F}`)
      .replace('#include <map_fragment>', lichen > 0 ? TRIPLANAR_MAP + LICHEN_MAP : TRIPLANAR_MAP)
      .replace('#include <roughnessmap_fragment>', TRIPLANAR_ROUGH)
      .replace('#include <normal_fragment_maps>', TRIPLANAR_NORMAL);
    if (lichen > 0) {
      shader.uniforms.uAceLichen = amount;
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${LICHEN_PARS}`);
    }
  };
  // Lichen changes the program, so rocks without it keep theirs exactly.
  m.customProgramCacheKey = () => (lichen > 0 ? 'ace-triplanar-lichen' : 'ace-triplanar');
  return m;
}

/** Tint over each set's photo. Highlands granite is the links boulder turned cool grey. */
const ROCK_COLOR: Record<ThemeId, string> = {
  forest: '#c8c8c0', links: '#d8d4cc', desert: '#e8d8c8', urban: '#c8c8c0', highlands: '#a4a8ac', savanna: '#c8c8c0',
};

/** Which theme's rock textures (props/rock/<theme>) each theme uses. The park has no scattered rocks; authored ones are forest stone. */
const ROCK_SET: Record<ThemeId, ThemeId> = {
  forest: 'forest', links: 'links', desert: 'desert', urban: 'forest', highlands: 'links', savanna: 'forest',
};

/** Pale lichen on boulders, by theme. Only the moor has it. */
const ROCK_LICHEN: Record<ThemeId, number> = { forest: 0, links: 0, desert: 0, urban: 0, highlands: 1, savanna: 0 };

export function rockSetFor(theme: ThemeId): ThemeId {
  return ROCK_SET[theme];
}

export function rockColorFor(theme: ThemeId): string {
  return ROCK_COLOR[theme];
}

export async function createRockSystem(ace: AceRenderer, rocks: RockInstance[], theme: ThemeId): Promise<RockSystem> {
  const root = new Group();
  root.name = 'ace-rocks';
  const ref: SetRef = acquireSet(ace, `props/rock/${ROCK_SET[theme]}`);
  const set = await trySet(ref);
  const material = triplanarMaterial({
    name: 'ace-rock',
    map: set?.albedo ?? null,
    normalMap: set?.normal ?? null,
    roughnessMap: set?.roughness ?? null,
    color: set ? ROCK_COLOR[theme] : theme === 'desert' ? '#9a6a4a' : '#8a8a84',
    tileM: 1.6,
    lichen: ROCK_LICHEN[theme],
  });

  const geos: BufferGeometry[][] = [];
  for (let v = 0; v < VARIANTS; v++) geos.push(DETAIL.map((d) => rockGeometry(v, d)));

  // Per rock: matrix, color, bounds.
  const n = rocks.length;
  const mats = new Float32Array(n * 16);
  const cols = new Float32Array(n * 3);
  const m4 = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const c = new Color();
  rocks.forEach((r, i) => {
    q.setFromAxisAngle(up, r.rotation);
    m4.compose(new Vector3(r.x, r.y, r.z), q, new Vector3(r.radius, r.radius * r.squash, r.radius));
    m4.toArray(mats, i * 16);
    const h = Math.abs(Math.sin(i * 12.9898 + r.x * 0.7) * 43758.5453) % 1;
    c.setRGB(0.92 + h * 0.16, 0.92 + h * 0.14, 0.92 + h * 0.1);
    cols.set([c.r, c.g, c.b], i * 3);
  });

  const meshes: InstancedMesh[][] = [];
  const counts: number[][] = [];
  for (let v = 0; v < VARIANTS; v++) {
    const cap = Math.max(1, rocks.filter((r) => Math.abs(r.variant) % VARIANTS === v).length);
    meshes.push([]);
    counts.push([]);
    for (let l = 0; l < DETAIL.length; l++) {
      const m = new InstancedMesh(geos[v][l], material, cap);
      m.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      m.castShadow = true;
      m.receiveShadow = true;
      m.count = 0;
      m.visible = false;
      m.boundingSphere = new Sphere();
      m.name = `ace-rock-${v}-lod${l}`;
      root.add(m);
      meshes[v].push(m);
      counts[v].push(0);
    }
  }

  const depth = ownShadowDepth(root);
  const frustum = new Frustum();
  const pv = new Matrix4();
  const sphere = new Sphere();
  const last = new Vector3(Infinity, 0, 0);
  const lastDir = new Vector3();
  const dir = new Vector3();
  const tmp = new Vector3();
  const lo: Vector3[][] = meshes.map((row) => row.map(() => new Vector3()));
  const hi: Vector3[][] = meshes.map((row) => row.map(() => new Vector3()));

  const rebin = (camera: PerspectiveCamera) => {
    camera.updateMatrixWorld();
    pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pv);
    for (let v = 0; v < VARIANTS; v++) {
      for (let l = 0; l < DETAIL.length; l++) {
        counts[v][l] = 0;
        lo[v][l].set(Infinity, Infinity, Infinity);
        hi[v][l].set(-Infinity, -Infinity, -Infinity);
      }
    }
    const cp = camera.position;
    const shadowReach = ace.quality().shadows.distance;
    for (let i = 0; i < n; i++) {
      const r = rocks[i];
      sphere.center.set(r.x, r.y, r.z);
      sphere.radius = r.radius * 1.2;
      const d = cp.distanceTo(sphere.center);
      // Off-screen rocks near the view still cast shadows into it.
      const pad = d < shadowReach ? r.radius * 3 : 0;
      sphere.radius += pad;
      if (!frustum.intersectsSphere(sphere)) continue;
      const v = Math.abs(r.variant) % VARIANTS;
      const l = d < 30 + r.radius * 40 ? 0 : 1;
      const m = meshes[v][l];
      const k = counts[v][l]++;
      (m.instanceMatrix.array as Float32Array).set(mats.subarray(i * 16, i * 16 + 16), k * 16);
      (m.instanceColor!.array as Float32Array).set(cols.subarray(i * 3, i * 3 + 3), k * 3);
      const rr = r.radius * 1.15;
      lo[v][l].min(tmp.set(r.x - rr, r.y - rr, r.z - rr));
      hi[v][l].max(tmp.set(r.x + rr, r.y + rr, r.z + rr));
    }
    for (let v = 0; v < VARIANTS; v++) {
      for (let l = 0; l < DETAIL.length; l++) {
        const m = meshes[v][l];
        const k = counts[v][l];
        m.count = k;
        m.visible = k > 0;
        if (k === 0) continue;
        m.instanceMatrix.needsUpdate = true;
        m.instanceColor!.needsUpdate = true;
        m.boundingSphere!.center.addVectors(lo[v][l], hi[v][l]).multiplyScalar(0.5);
        m.boundingSphere!.radius = lo[v][l].distanceTo(hi[v][l]) * 0.5;
      }
    }
    last.copy(cp);
    camera.getWorldDirection(lastDir);
  };

  let disposed = false;
  return {
    object: root,
    update(camera) {
      if (disposed || n === 0) return;
      camera.getWorldDirection(dir);
      if (camera.position.distanceToSquared(last) > 0.25 || dir.dot(lastDir) < 0.9995) rebin(camera);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      for (const row of meshes) for (const m of row) m.dispose();
      for (const row of geos) for (const g of row) g.dispose();
      material.dispose();
      depth.dispose();
      ref.release();
    },
  };
}
