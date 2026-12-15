/**
 * Reeds, rushes, and sedges along ponds and creeks (DESIGN §11, Ground: water).
 *
 * A pond or burn sunk most of a meter below its banks cannot be seen from a tee: at a grazing
 * angle the near bank hides the surface, and what shows of it is under a pixel tall. On a real
 * course what gives the water away is what grows at its edge. Clumps stand along every pond and
 * creek outline (never the sea, never across the seam between two creek reaches), from a little
 * inside the water to a meter up the bank, with open runs between stands. They sway with the
 * ground's wind and widen with distance, so a far stand still reads as a band, not shimmer. They
 * are drawn on every tier: they are how a player sees a hazard, not decoration. Physics ignores
 * them, like the grass.
 */
import {
  BufferAttribute,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshStandardMaterial,
  Sphere,
  Vector2,
  Vector3,
  type IUniform,
} from 'three';
import { createRng, hashSeed } from '../../core/rng';
import type { HoleWorld, Vec2, WaterBody } from '../../core/types';
import { THEME_GROUND, type ReedLook } from './layers';
import { placeMarshTufts, type MarshField } from './marsh';
import { meshHeightAt } from './splat';

const STEMS = 12;
/** Where half of each clump's stems have folded away (m): from the first distance to the second. */
export const REED_FOLD: readonly [number, number] = [45, 80];
const SEGMENTS = 5;
/** Floats per clump: x, root y, z, height above the root; yaw, random, water depth at the root, 0. */
export const REED_STRIDE = 8;
/** No stands on or right beside a tee pad (m). */
const TEE_CLEAR = 4.5;
/** Stands reach this far past the hole's bounds (m), where the skirt is still in view. */
const PAST_BOUNDS = 50;
/** Length of the open and grown runs along a shore (m). */
const GAP_CELL = 3.2;
/** The least share of a shore left open between stands. */
const MIN_GAPS = 0.3;

interface Outline {
  body: WaterBody;
  poly: Vec2[];
  box: { minX: number; maxX: number; minZ: number; maxZ: number };
}

function outlineOf(body: WaterBody): Outline {
  const poly: Vec2[] = [];
  for (const p of body.polygon) {
    const q = poly[poly.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 1e-3) poly.push(p);
  }
  while (poly.length > 2 && Math.hypot(poly[0].x - poly[poly.length - 1].x, poly[0].z - poly[poly.length - 1].z) <= 1e-3) poly.pop();
  const box = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const p of poly) {
    box.minX = Math.min(box.minX, p.x);
    box.maxX = Math.max(box.maxX, p.x);
    box.minZ = Math.min(box.minZ, p.z);
    box.maxZ = Math.max(box.maxZ, p.z);
  }
  return { body, poly, box };
}

function insidePolygon(poly: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function inOutline(o: Outline, x: number, z: number): boolean {
  return x >= o.box.minX && x <= o.box.maxX && z >= o.box.minZ && z <= o.box.maxZ && insidePolygon(o.poly, x, z);
}

function smooth01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Where the stands grow: REED_STRIDE floats per clump. Deterministic per hole. Exported for tests
 * and for anything else that must keep clear of them.
 */
export function placeReeds(world: HoleWorld, look: ReedLook = THEME_GROUND[world.theme].reeds): Float32Array {
  const all = world.water.filter((w) => w.polygon.length >= 3).map(outlineOf);
  const shores = all.filter((o) => o.body.kind !== 'sea' && o.poly.length >= 3);
  if (!shores.length) return new Float32Array(0);
  const rng = createRng(hashSeed('ace-reeds', world.courseId, world.number));
  const anyWater = (x: number, z: number) => all.some((o) => inOutline(o, x, z));
  const b = world.bounds;
  const tees = [world.tees.pro, world.tees.am];
  const greenClear = world.greenRadius + 1.5;
  const out: number[] = [];
  const [h0, h1] = look.height;
  const [reachIn, reachOut] = look.reach;

  shores.forEach((o, bi) => {
    const { poly, body } = o;
    // Winding decides which side of an edge is dry.
    let area2 = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) area2 += poly[j].x * poly[i].z - poly[i].x * poly[j].z;
    const sign = area2 > 0 ? 1 : -1;
    const bodySeed = hashSeed('ace-reeds-gaps', world.courseId, world.number, bi);
    const cell = (i: number) => hashSeed(bodySeed, i) / 4294967296;
    const noise = (s: number, size: number, salt: number) => {
      const f = s / size;
      const i = Math.floor(f);
      return cell(i * 7 + salt) + (cell(i * 7 + 7 + salt) - cell(i * 7 + salt)) * smooth01(f - i);
    };
    // Stands come and go at two scales, so the shore is clumps with bare mud between and long open
    // reaches here and there, never a fence; each stand rises taller or lower as a whole.
    const grown = (s: number) => 0.65 * noise(s, GAP_CELL, 0) + 0.35 * noise(s, GAP_CELL * 3.7, 3);
    const stand = (s: number) => noise(s, GAP_CELL * 1.6, 5);
    const gaps = Math.max(look.gaps, MIN_GAPS);
    let along = 0;
    let carry = rng.next() * look.spacing;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const c = poly[(i + 1) % poly.length];
      const ex = c.x - a.x;
      const ez = c.z - a.z;
      const L = Math.hypot(ex, ez);
      if (L < 1e-6) continue;
      const dx = ex / L;
      const dz = ez / L;
      const nx = dz * sign;
      const nz = -dx * sign;
      let d = carry;
      for (; d < L; d += look.spacing) {
        const g = grown(along + d);
        const yaw = rng.next() * Math.PI * 2;
        const rnd = rng.next();
        const u = -reachIn + (reachIn + reachOut) * rng.next();
        const j = (rng.next() - 0.5) * look.spacing * 0.9;
        const hr = rng.next();
        if (g < gaps) continue;
        const px = a.x + dx * d;
        const pz = a.z + dz * d;
        // A seam between two reaches of one creek has water on both sides: no shore there.
        if (anyWater(px + nx * 1.2, pz + nz * 1.2)) continue;
        const x = px + nx * u + dx * j;
        const z = pz + nz * u + dz * j;
        if (x < b.minX - PAST_BOUNDS || x > b.maxX + PAST_BOUNDS || z < b.minZ - PAST_BOUNDS || z > b.maxZ + PAST_BOUNDS) continue;
        if (Math.hypot(x - world.basket.x, z - world.basket.z) < greenClear) continue;
        if (tees.some((t) => Math.hypot(x - t.x, z - t.z) < TEE_CLEAR)) continue;
        const ground = meshHeightAt(world, x, z);
        // Reeds keep to the waterline: none up a high, dry bank.
        if (ground - body.level > 1.1) continue;
        const depth = Math.max(0, body.level - ground);
        if (depth > 0.9) continue;
        // Stands thin out toward the ends of a run.
        const H = (h0 + (h1 - h0) * (0.4 * hr + 0.6 * stand(along + d))) * (0.55 + 0.45 * smooth01((g - gaps) / 0.18));
        out.push(x, ground, z, H + depth, yaw, rnd, depth, 0);
      }
      carry = d - L;
      along += L;
    }
  });
  return Float32Array.from(out);
}

const REED_VERTEX_PARS = /* glsl */ `
attribute vec4 aStem;    // dx, dz in the clump, yaw, random
attribute vec4 aClump;   // x, root y, z, height
attribute vec4 aClump2;  // yaw, random, water depth at the root, 0
uniform vec4 uWindG;     // the ground's wind: dir x, dir z, strength 0..1, time
uniform vec4 uReed;      // leaf width, plume (0 spike, 1 plume), head share, dead share
uniform vec3 uReedBase;
uniform vec3 uReedTip;
uniform vec3 uReedHead;
uniform vec2 uReedArch;  // how far stems lean out of the clump: least, and spread above it
uniform vec2 uReedFold;  // distances (m) over which half the stems fold away
varying vec3 vReedColor;
`;

const REED_VERTEX = /* glsl */ `
vec3 aceReedPos;
{
	float t = position.y;
	float cy = cos( aClump2.x );
	float sy = sin( aClump2.x );
	vec2 off = mat2( cy, sy, - sy, cy ) * aStem.xy;
	vec2 bp = aClump.xz + off;
	float H = aClump.w * ( 0.72 + 0.28 * fract( aStem.w * 7.31 + aClump2.y * 3.1 ) );
	float depth = aClump2.z;
	float dist = length( vec3( bp.x, aClump.y + 0.5 * H, bp.y ) - cameraPosition );
	// Far away half the stems fold away (zero-area triangles draw nothing) and the rest widen to
	// cover for them: the band reads the same for half the fill.
	float far = smoothstep( uReedFold.x, uReedFold.y, dist );
	H *= step( 0.5 * far, fract( aStem.w * 3.3 + aClump2.y * 1.7 ) );
	float yaw = aStem.z + aClump2.x;
	vec2 face = vec2( cos( yaw ), sin( yaw ) );
	vec2 outv = length( off ) > 1e-4 ? normalize( off ) : face;
	// Only the part above the water arches and sways.
	float te = clamp( ( t * H - depth ) / max( H - depth, 1e-3 ), 0.0, 1.0 );
	float lean = uReedArch.x + uReedArch.y * fract( aStem.w * 3.7 + aClump2.y );
	// Looked down on from high overhead (the map) an upright stem is a dot: the clump splays open,
	// so the ring of reeds round a pond still shows.
	float over = cameraPosition.y - aClump.y;
	lean += 0.9 * smoothstep( 40.0, 100.0, over ) * smoothstep( 0.6, 0.9, over / max( dist, 1e-3 ) );
	float gust = 0.55 + 0.45 * sin( uWindG.w * 1.3 + dot( bp, vec2( 0.21, 0.17 ) ) );
	float sway = uWindG.z * 0.32 * gust + 0.035 * sin( uWindG.w * 2.1 + aStem.w * 6.28 + aClump2.y * 6.28 );
	vec2 bend = ( outv * lean + uWindG.xy * sway ) * te * te;
	float bl = length( bend );
	if ( bl > 0.7 ) bend *= 0.7 / bl;
	float head = step( fract( aStem.w * 11.3 + aClump2.y * 5.7 ), uReed.z );
	float hz = head * smoothstep( 0.7, 0.8, t );
	// Leaves taper to a point; a head swells near the top, a plume looser and wider than a spike.
	float taper = mix( 1.0 - 0.85 * t, mix( 2.6, 2.0, uReed.y ), hz );
	// Wider far away: a distant stand stays a solid band instead of sub-pixel shimmer.
	float w = uReed.x * ( 1.0 + dist * 0.045 ) * ( 1.0 + 0.7 * far ) * ( 0.7 + 0.6 * fract( aStem.w * 5.3 ) ) * step( 1e-4, H );
	vec2 across = vec2( - face.y, face.x );
	aceReedPos = vec3( bp.x, aClump.y, bp.y )
		+ vec3( across.x, 0.0, across.y ) * position.x * w * taper
		+ vec3( bend.x, sqrt( 1.0 - dot( bend, bend ) ), bend.y ) * t * H;
	objectNormal = normalize( mix( vec3( face.x, 0.0, face.y ), vec3( 0.0, 1.0, 0.0 ), 0.6 ) );
	// Last year's stems stand dead and straw-pale among the green.
	float dead = step( 1.0 - uReed.w, fract( aStem.w * 17.3 + aClump2.y * 5.1 ) );
	vec3 tip = mix( uReedTip, vec3( dot( uReedTip, vec3( 0.5, 0.4, 0.1 ) ) ) * vec3( 1.45, 1.1, 0.6 ), dead * 0.8 );
	vReedColor = mix( uReedBase, tip, t ) * mix( 0.55, 1.0, te ) * ( 0.85 + 0.3 * fract( aClump2.y * 9.1 ) );
	vReedColor = mix( vReedColor, uReedHead, hz );
}
`;

export interface ReedsView {
  mesh: Mesh | null;
  /** Clumps placed. */
  count: number;
  /** Stems drawn per clump, up to the clump's own (Low draws fewer). */
  setStems?(n: number): void;
  /** Distances (m) over which half of each clump's stems fold away (Low folds nearer). */
  setFold?(near: number, far: number): void;
  /** Whether stems take the sun's shadow maps (Low's marsh tussocks do not). */
  setShadowed?(on: boolean): void;
  dispose(): void;
}

function stemGeometry(seed: number, stems: number, segments: number, spread: number): InstancedBufferGeometry {
  const rng = createRng(seed);
  const vertsPerStem = segments * 2 + 1;
  const pos = new Float32Array(stems * vertsPerStem * 3);
  const stem = new Float32Array(stems * vertsPerStem * 4);
  const idx: number[] = [];
  for (let s = 0; s < stems; s++) {
    const a = rng.next() * Math.PI * 2;
    const r = Math.sqrt(rng.next()) * spread;
    const vals = [Math.cos(a) * r, Math.sin(a) * r, rng.next() * Math.PI * 2, rng.next()];
    const base = s * vertsPerStem;
    for (let k = 0; k <= segments; k++) {
      const t = k / segments;
      const sides = k === segments ? [0] : [-0.5, 0.5];
      sides.forEach((side, m) => {
        const v = base + (k === segments ? segments * 2 : k * 2 + m);
        pos[v * 3] = side;
        pos[v * 3 + 1] = t;
        stem.set(vals, v * 4);
      });
    }
    for (let k = 0; k < segments; k++) {
      const a0 = base + k * 2;
      if (k === segments - 1) idx.push(a0, a0 + 1, base + segments * 2);
      else idx.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2);
    }
  }
  const geo = new InstancedBufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(new Float32Array(pos.length), 3));
  geo.setAttribute('aStem', new BufferAttribute(stem, 4));
  geo.setIndex(idx);
  return geo;
}

/** `placed`: the clumps placed ahead (placeReeds, the worker's); else placed here. */
export function createReeds(world: HoleWorld, shared: Record<string, IUniform>, placed?: Float32Array): ReedsView {
  const look = THEME_GROUND[world.theme].reeds;
  return reedMesh('ace-reeds', placed ?? placeReeds(world, look), look, stemGeometry(hashSeed('ace-reed-stems', world.theme), STEMS, SEGMENTS, 0.24), 0.022, [0.06, 0.2], shared);
}

/**
 * Sedge and rush tussocks across a marsh hazard (see marsh.ts): the reeds' shader on a clump with
 * fewer segments, since there are thousands of them and none stands tall. Narrow blades spring
 * from a tight crown and arch out, a fountain rather than a bundle of spikes.
 */
/** `placed`: the tussocks placed ahead (placeMarshTufts, the worker's); else placed here. */
export function createMarshTufts(world: HoleWorld, field: MarshField | null, shared: Record<string, IUniform>, placed?: Float32Array | null): ReedsView {
  if (!field) return { mesh: null, count: 0, dispose() {} };
  const look = THEME_GROUND[world.theme].marsh.tufts;
  const geo = stemGeometry(hashSeed('ace-marsh-stems', world.theme), TUFT_STEMS, TUFT_SEGMENTS, 0.14);
  const view = reedMesh('ace-marsh-tufts', placed ?? placeMarshTufts(world, field, look), look, geo, 0.02, [0.25, 0.4], shared);
  // Stems are laid out one after another in the index, so the first n of each clump are a range.
  const perStem = (TUFT_SEGMENTS - 1) * 6 + 3;
  view.setStems = (n) => geo.setDrawRange(0, Math.max(1, Math.min(TUFT_STEMS, n)) * perStem);
  return view;
}

/** Stems in a marsh tussock, and segments in each: there are thousands of tussocks. */
export const TUFT_STEMS = 12;
const TUFT_SEGMENTS = 3;

function reedMesh(name: string, data: Float32Array, look: ReedLook, geo: InstancedBufferGeometry, leaf: number, arch: [number, number], shared: Record<string, IUniform>): ReedsView {
  const count = data.length / REED_STRIDE;
  if (count === 0) {
    geo.dispose();
    return { mesh: null, count: 0, dispose() {} };
  }

  const a = new Float32Array(count * 4);
  const b = new Float32Array(count * 4);
  const lo = new Vector3(Infinity, Infinity, Infinity);
  const hi = new Vector3(-Infinity, -Infinity, -Infinity);
  const v = new Vector3();
  for (let i = 0; i < count; i++) {
    const o = i * REED_STRIDE;
    a.set([data[o], data[o + 1], data[o + 2], data[o + 3]], i * 4);
    b.set([data[o + 4], data[o + 5], data[o + 6], 0], i * 4);
    lo.min(v.set(data[o], data[o + 1], data[o + 2]));
    hi.max(v.set(data[o], data[o + 1] + data[o + 3], data[o + 2]));
  }
  geo.setAttribute('aClump', new InstancedBufferAttribute(a, 4));
  geo.setAttribute('aClump2', new InstancedBufferAttribute(b, 4));
  geo.instanceCount = count;
  // Stems are placed in the shader; the bounds of every clump keep frustum culling honest.
  const center = lo.clone().add(hi).multiplyScalar(0.5);
  geo.boundingSphere = new Sphere(center, lo.distanceTo(hi) / 2 + 1);

  const uniforms: Record<string, IUniform> = {
    uWindG: shared.uWindG,
    uReed: { value: { x: leaf, y: look.plume, z: look.headShare, w: look.dead } },
    uReedBase: { value: new Vector3(...look.base) },
    uReedTip: { value: new Vector3(...look.tip) },
    uReedHead: { value: new Vector3(...look.head) },
    uReedArch: { value: new Vector2(...arch) },
    uReedFold: { value: new Vector2(...REED_FOLD) },
  };
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0, side: DoubleSide });
  material.name = name;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${REED_VERTEX_PARS}`)
      .replace('#include <beginnormal_vertex>', `vec3 objectNormal = vec3( 0.0, 1.0, 0.0 );\n${REED_VERTEX}`)
      .replace('#include <begin_vertex>', 'vec3 transformed = aceReedPos;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vReedColor;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= vReedColor;')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.specularColor *= 0.5;\nmaterial.specularF90 = 0.3;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize( vNormal );\n#include <normal_fragment_maps>');
  };
  material.customProgramCacheKey = () => 'ace-reeds';
  const mesh = new Mesh(geo, material);
  mesh.name = name;
  // Shadows from thin stems would cost a cascade pass each for a few dark specks.
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return {
    mesh,
    count,
    setFold(near, far) {
      (uniforms.uReedFold.value as Vector2).set(near, far);
    },
    setShadowed(on) {
      if (mesh.receiveShadow === on) return;
      mesh.receiveShadow = on;
      material.needsUpdate = true;
    },
    dispose() {
      geo.dispose();
      material.dispose();
    },
  };
}
