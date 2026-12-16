/**
 * Ponds, creek reaches, and the sea (DESIGN §11, Ground: water).
 *
 * Every body is a flat polygon at its own level, merged into one mesh. The shader reads the
 * ground height under each pixel, so depth drives the tint, the opacity, and a soft fade where
 * water meets the bank: no hard line and no z-fighting at the shore. Ripple normals scroll with
 * the wind. Reflections are a planar mirror of the scene (High, Ultra) at the level of the body
 * nearest the camera, or (Low, Medium) the sky over a precomputed horizon of banks, trunks, and
 * crowns around each pond and creek (reflectField.ts), two texture reads a pixel. The sea
 * runs out to 3 km and on, in a band under the camera's own horizon, so from any height it meets
 * the sky instead of fading into a strip of haze.
 */
import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  DataArrayTexture,
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Plane,
  RGBAFormat,
  RepeatWrapping,
  ShapeUtils,
  Vector2,
  Vector3,
  UnsignedByteType,
  Vector4,
  WebGLRenderTarget,
  type Camera,
  type IUniform,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';
import type { HoleWorld, Vec2, WaterBody, WindState } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { THEME_GROUND } from './layers';
import { pointInPoly } from './backdropForms';
import { horizonData, takeHorizon } from './horizon';
import { AZIMUTH_SAMPLES, azimuthNoise } from './reflectField';
import { meshHeightAt, type SplatData } from './splat';

const SEA_REACH = 3000;
/**
 * The sea's distance curtain (m, horizontal from the camera): fog thickens to total over this span.
 * The sea runs to the horizon short of it; it only meets the camera's far plane. Landforms standing
 * in the sea (backdrop.ts) take the same haze, so their waterline agrees with the water around them.
 */
export const SEA_CURTAIN: readonly [number, number] = [3800, 4000];
/** Where the sea's far rim is drawn from the camera (m): just inside the camera's far plane. */
const HORIZON_R = 3900;
/** How far below level the far rim is seen (radians): under a pixel, so it reaches the horizon. */
const HORIZON_DIP = 2e-4;
/** While timing is critical (the swing), the mirror refreshes on one frame in this many. */
export const MIRROR_EVERY_CRITICAL = 3;
const KIND = { pond: 0, creek: 1, sea: 2 } as const;
/**
 * The sky path's land (crowns, trunks, banks, haze) is toned as a share of the sky behind it, which
 * holds while that sky is about as bright as the whole sky's light on the land. Toward a low sun it
 * is glare, several times brighter, and a far tree line came out as pale as the sky: a flat bright
 * sheet. Land is never lit by more than this multiple of the sky's mean.
 */
const LAND_LIT_MAX = 1.25;
/** The haze (1/m) the sky path's distance curves were tuned in: the forest's morning mist. */
const HAZE_TUNED = 0.0022;

/** Directions round the compass the far bank is measured in (farBank). */
export const BANK_DIRS = 64;
/**
 * The far bank's dip below the eye (tangent) up to which the far scenery is raised over it in full.
 * Past it the raise fades, to nothing at BANK_DIP_END: from high up, or with the far bank near, the
 * mirror is the plain one.
 */
export const BANK_DIP_MAX = 0.04;
export const BANK_DIP_END = 0.07;

/**
 * What the mirror's pass tells the far scenery (backdrop.ts). The town stands a little way behind a
 * pond's far bank, and the mirrored eye is lower than the real one by twice its height over the
 * water, so the bank hides the lawn, most of the park's tree line, and the town's feet: the houses
 * reflect as if they stood at the waterline. In the mirror the far scenery is raised by what the
 * bank hides, so the reflection keeps the view's order: the trees at the waterline, the town over them.
 * Ponds only: a creek or a canal is narrow, its far bank is near, and the town raised over it took
 * the sky out of the water.
 */
export interface FarMirror {
  /** The eye's height over the mirror's water (0 outside the mirror's pass), and that water's level. */
  eye: IUniform<Vector2>;
  /** One over the distance (m) from the eye to the ponds' far bank, by heading (BANK_DIRS of them). */
  bank: IUniform<Float32Array>;
}

export function createFarMirror(): FarMirror {
  return { eye: { value: new Vector2() }, bank: { value: new Float32Array(BANK_DIRS) } };
}

/** At most this many outline points a body are read for the far bank: it is wanted to a few meters. */
const BANK_OUTLINE = 64;

/**
 * One over the distance from (cx, cz) to the farthest waterline along each heading (k of BANK_DIRS
 * round the compass, 0 at north, as headings run). A heading that crosses no water takes its
 * nearest neighbor's, and the whole is smoothed, so the far scenery is not sheared at a pond's end.
 */
export function farBank(bodies: readonly { polygon: Vec2[] }[], cx: number, cz: number, out: Float32Array): Float32Array {
  const n = out.length;
  out.fill(0);
  for (const b of bodies) {
    const poly = b.polygon;
    const step = Math.max(1, Math.ceil(poly.length / BANK_OUTLINE));
    let px = poly[0].x - cx;
    let pz = poly[0].z - cz;
    for (let i = step; ; i += step) {
      const last = i >= poly.length;
      const q = poly[last ? 0 : i];
      const qx = q.x - cx;
      const qz = q.z - cz;
      // The headings this edge spans, and where each one's ray meets it.
      const vx = qx - px;
      const vz = qz - pz;
      const a0 = Math.atan2(px, -pz);
      let da = Math.atan2(qx, -qz) - a0;
      if (da > Math.PI) da -= 2 * Math.PI;
      else if (da < -Math.PI) da += 2 * Math.PI;
      const lo = Math.min(a0, a0 + da);
      const hi = Math.max(a0, a0 + da);
      const cross = px * vz - pz * vx;
      for (let k = Math.ceil((lo / (2 * Math.PI)) * n); k <= Math.floor((hi / (2 * Math.PI)) * n); k++) {
        const az = (k / n) * 2 * Math.PI;
        const dx = Math.sin(az);
        const dz = -Math.cos(az);
        const denom = dx * vz - dz * vx;
        if (Math.abs(denom) < 1e-9) continue;
        const t = cross / denom;
        const slot = ((k % n) + n) % n;
        // The farthest crossing is the far bank.
        if (t > 1 && (out[slot] === 0 || 1 / t < out[slot])) out[slot] = 1 / t;
      }
      if (last) break;
      px = qx;
      pz = qz;
    }
  }
  // Fill the headings without water from the nearest with, then smooth.
  let any = false;
  for (let k = 0; k < n; k++) any ||= out[k] > 0;
  if (!any) return out;
  const src = Float32Array.from(out);
  for (let k = 0; k < n; k++) {
    if (src[k] > 0) continue;
    for (let d = 1; d <= n / 2; d++) {
      const a = src[(k + d) % n];
      const b = src[(k - d + n) % n];
      if (a > 0 || b > 0) {
        out[k] = Math.max(a, b);
        break;
      }
    }
  }
  src.set(out);
  for (let k = 0; k < n; k++) out[k] = 0.25 * src[(k - 1 + n) % n] + 0.5 * src[k] + 0.25 * src[(k + 1) % n];
  return out;
}

/** The sea outline with its far vertices pushed out toward the horizon. The skirt uses it too. */
export function seaOutline(world: HoleWorld): { level: number; polygon: Vec2[]; coarse: Vec2[] } | null {
  const sea = world.water.find((w) => w.kind === 'sea');
  if (!sea) return null;
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const m = 300;
  const polygon = sea.polygon.map((p) => {
    const beyond = Math.max(b.minX - m - p.x, p.x - b.maxX - m, b.minZ - m - p.z, p.z - b.maxZ - m);
    if (beyond <= 0) return { x: p.x, z: p.z };
    const dx = p.x - cx;
    const dz = p.z - cz;
    const d = Math.hypot(dx, dz) || 1;
    const k = d < SEA_REACH ? SEA_REACH / d : 1;
    return { x: cx + dx * k, z: cz + dz * k };
  });
  // Far tests only need the coast's shape to a few meters.
  const coarse = polygon.filter((_, i) => i % 4 === 0);
  return { level: sea.level, polygon, coarse: coarse.length >= 3 ? coarse : polygon };
}

/** How far up its banks a creek is drawn far off (share of the bank's height); see creekRise. */
export const CREEK_FULL = 0.85;
/** The share of that drawn near the camera, and the distances (m) over which it grows to all of it. */
export const CREEK_NEAR: readonly [number, number, number] = [0.25, 15, 55];

/**
 * A creek lies most of a meter down a channel a few meters wide. From a tee or a lie the near bank
 * hides that surface, and what shows of it mirrors the far bank: an empty trench. The water is drawn
 * fuller than it lies, as a creek after rain: each vertex keeps how far up its banks it may be drawn
 * (lift, m), and the outline moves out along the channel's width to where the banks reach that height,
 * so the raised surface meets the bank instead of floating over it. Only the drawing changes; the
 * vertex shader raises it a little near the camera, where a disc on the bank must not look wet, and
 * most of the way far off. Null where the outline is not a strip of pairs across the channel.
 */
export function creekRise(poly: Vec2[], level: (i: number) => number, heightAt: (x: number, z: number) => number): { x: number[]; z: number[]; lift: number[] } | null {
  const n = poly.length;
  if (n < 4 || n % 2) return null;
  const width: number[] = [];
  for (let i = 0; i < n / 2; i++) width.push(Math.hypot(poly[i].x - poly[n - 1 - i].x, poly[i].z - poly[n - 1 - i].z));
  const mid = [...width].sort((a, b) => a - b)[width.length >> 1];
  if (!(mid > 0.3) || width.some((w) => w < mid * 0.5 || w > mid * 2)) return null;
  const x: number[] = [];
  const z: number[] = [];
  const lift: number[] = [];
  const STEP = 0.1;
  const REACH = 2;
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    const q = poly[n - 1 - i];
    const L = Math.hypot(p.x - q.x, p.z - q.z);
    const ox = (p.x - q.x) / L;
    const oz = (p.z - q.z) / L;
    const y0 = level(i);
    // The bank's profile outward from the waterline; its shoulder is its height.
    const rise: number[] = [];
    let rim = 0;
    for (let k = 1; k * STEP <= REACH + 1e-6; k++) {
      const r = heightAt(p.x + ox * k * STEP, p.z + oz * k * STEP) - y0;
      rise.push(r);
      if (k * STEP >= 0.9) rim = Math.max(rim, r);
    }
    let top = Math.min(0.8, CREEK_FULL * rim);
    let e = rise.findIndex((r) => r >= top);
    if (e < 0) {
      // A low bank (where the creek runs into a pond, or the ground falls away): stay under it.
      top = Math.max(0, Math.min(top, Math.max(...rise) - 0.05));
      e = Math.max(0, rise.findIndex((r) => r >= top));
    }
    // A little past where the bank reaches it, so the shore's fade falls on the ground, not the edge.
    const out = top > 0.02 ? (e + 1) * STEP + 0.15 : 0;
    x.push(p.x + ox * out);
    z.push(p.z + oz * out);
    lift.push(top);
  }
  return { x, z, lift };
}

function* bodyGeometry(
  bodies: { kind: WaterBody['kind']; level: number; polygon: Vec2[] }[], center: Vec2, seaCoarse?: Vec2[], heightAt?: (x: number, z: number) => number,
): Generator<void, BufferGeometry, void> {
  const pos: number[] = [];
  const kind: number[] = [];
  const far: number[] = [];
  const lifts: number[] = [];
  const joins = creekJoins(bodies);
  for (let bi = 0; bi < bodies.length; bi++) {
    if (bi > 0) yield;
    const body = bodies[bi];
    const outline = dedupe(body.polygon);
    if (outline.length < 3) continue;
    const yAt = (i: number) => {
      const v = outline[i];
      return body.kind === 'creek' ? Math.min(body.level, joins.get(joinKey(v.x, v.z)) ?? Infinity) : body.level;
    };
    const rise = body.kind === 'creek' && heightAt ? creekRise(outline, yAt, heightAt) : null;
    const contour = outline.map((p, i) => (rise ? new Vector2(rise.x[i], rise.z[i]) : new Vector2(p.x, p.z)));
    const tris = ShapeUtils.triangulateShape(contour, []);
    for (const t of tris) {
      const ia = t[0];
      let ib = t[1];
      let ic = t[2];
      const a = contour[ia];
      const b = contour[ib];
      const c = contour[ic];
      // Face up: (b - a) x (c - a) must point to +y, i.e. a clockwise turn in (x, z).
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (cross > 0) [ib, ic] = [ic, ib];
      for (const i of [ia, ib, ic]) {
        const v = contour[i];
        pos.push(v.x, yAt(i), v.y);
        kind.push(KIND[body.kind]);
        far.push(0);
        lifts.push(rise ? rise.lift[i] : 0);
      }
    }
    if (body.kind === 'sea') {
      yield;
      seaRim(seaCoarse ?? body.polygon, body.level, center, pos, kind, far);
    }
    // The sea's rim adds vertices without a lift.
    while (lifts.length < kind.length) lifts.push(0);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const nrm = new Float32Array(pos.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  geo.setAttribute('normal', new BufferAttribute(nrm, 3));
  geo.setAttribute('aKind', new BufferAttribute(new Float32Array(kind), 1));
  geo.setAttribute('aFar', new BufferAttribute(new Float32Array(far), 1));
  geo.setAttribute('aLift', new BufferAttribute(new Float32Array(lifts), 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

/**
 * Past the sea's far rim, a band out to the horizon: its outer edge (aFar > 0) is placed by the
 * vertex shader just under the camera's own horizon, so from any height the water runs on to meet
 * the sky instead of ending in a strip of haze. The outline's far side is the coast folded onto a
 * circle, so the band follows the circle instead, wherever the sea is open there, starting a little
 * inside it: the overlap is deep, opaque water drawn twice alike. Stored outer positions only bound it.
 */
function seaRim(polygon: Vec2[], level: number, center: Vec2, pos: number[], kind: number[], far: number[]): void {
  const STEPS = 720;
  const r0 = SEA_REACH * 0.85;
  const r1 = SEA_REACH + HORIZON_R;
  const at = (k: number, r: number): [number, number] => {
    const a = (k / STEPS) * Math.PI * 2;
    return [center.x + Math.sin(a) * r, center.z - Math.cos(a) * r];
  };
  const open: boolean[] = [];
  for (let k = 0; k < STEPS; k++) {
    const [x0, z0] = at(k, r0);
    const [x1, z1] = at(k, SEA_REACH - 1);
    open.push(pointInPoly(x0, z0, polygon) && pointInPoly(x1, z1, polygon));
  }
  // Face up, as bodyGeometry's triangles do: a clockwise turn in (x, z).
  const tri = (v: [number, number, number][]) => {
    const [p, q, r] = v;
    const cross = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    for (const t of cross > 0 ? [p, r, q] : v) {
      pos.push(t[0], level, t[1]);
      kind.push(KIND.sea);
      far.push(t[2]);
    }
  };
  // Toward either end of an open stretch the outer edge comes down to the water, and into haze
  // (vSeaEnd), over 10 degrees: a full-height end stood as a dark step against the land's haze.
  const RAMP = 20;
  const lift = new Float32Array(STEPS);
  for (let k = 0; k < STEPS; k++) {
    if (!open[k]) continue;
    let e = 0;
    while (e < RAMP && open[(k + e + 1) % STEPS] && open[(k - e - 1 + STEPS) % STEPS]) e++;
    const t = e / RAMP;
    lift[k] = Math.max(1e-3, t * t * (3 - 2 * t));
  }
  for (let k = 0; k < STEPS; k++) {
    const k1 = (k + 1) % STEPS;
    if (!open[k] || !open[k1]) continue;
    const [ax, az] = at(k, r0);
    const [bx, bz] = at(k + 1, r0);
    const [cx, cz] = at(k, r1);
    const [dx, dz] = at(k + 1, r1);
    tri([[ax, az, 0], [cx, cz, lift[k]], [bx, bz, 0]]);
    tri([[bx, bz, 0], [cx, cz, lift[k]], [dx, dz, lift[k1]]]);
  }
}

function joinKey(x: number, z: number): string {
  return `${Math.round(x * 100)},${Math.round(z * 100)}`;
}

/**
 * Creek reaches step down where they meet, and share the cross-section there. Each shared vertex
 * takes the lower reach's level, so the upper reach runs down into the next as a riffle instead of
 * ending in a ledge with the bed showing under it.
 */
export function creekJoins(bodies: { kind: WaterBody['kind']; level: number; polygon: Vec2[] }[]): Map<string, number> {
  const low = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const b of bodies) {
    if (b.kind !== 'creek') continue;
    for (const p of dedupe(b.polygon)) {
      const k = joinKey(p.x, p.z);
      seen.set(k, (seen.get(k) ?? 0) + 1);
      low.set(k, Math.min(low.get(k) ?? Infinity, b.level));
    }
  }
  for (const k of [...low.keys()]) if ((seen.get(k) ?? 0) < 2) low.delete(k);
  return low;
}

function dedupe(poly: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of poly) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 1e-4) out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].z - out[out.length - 1].z) <= 1e-4) out.pop();
  return out;
}

const WATER_VERTEX_PARS = /* glsl */ `
attribute float aKind;
attribute float aFar;
attribute float aLift;
uniform mat4 uReflectMatrix;
varying vec3 vWaterWorld;
varying float vWaterKind;
varying float vSeaEnd;
varying vec4 vReflectUv;
varying float vLift;
`;

/** The sea's far rim, out to just under the horizon (seaRim), aFar of the way up; the mesh is never moved. */
const WATER_BEGIN = /* glsl */ `
#include <begin_vertex>
if ( aFar > 0.0 ) {
	vec2 away = normalize( transformed.xz - cameraPosition.xz );
	transformed.xz = cameraPosition.xz + away * ${HORIZON_R.toFixed(1)};
	transformed.y = mix( transformed.y, max( transformed.y, cameraPosition.y - ${(HORIZON_R * HORIZON_DIP).toFixed(3)} ), aFar );
}
// A creek drawn fuller than it lies (creekRise): a little near the camera, most of the way far off.
vLift = aLift * mix( ${CREEK_NEAR[0].toFixed(3)}, 1.0, smoothstep( ${CREEK_NEAR[1].toFixed(1)}, ${CREEK_NEAR[2].toFixed(1)}, length( transformed - cameraPosition ) ) );
transformed.y += vLift;
`;

const WATER_VERTEX = /* glsl */ `
vWaterWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vWaterKind = aKind;
// How near the end of an open stretch the band's outer edge comes down (seaRim): 0 elsewhere.
vSeaEnd = aFar > 0.0 ? 1.0 - aFar : 0.0;
vReflectUv = uReflectMatrix * vec4( vWaterWorld, 1.0 );
`;

const WATER_FRAGMENT_PARS = /* glsl */ `
varying vec3 vWaterWorld;
varying float vWaterKind;
varying float vSeaEnd;
varying vec4 vReflectUv;
varying float vLift;
uniform sampler2D tWaterNormals;
uniform highp sampler2D tHeight;
uniform sampler2D tReflect;
uniform vec4 uGrid;
uniform vec2 uGridCell;
uniform vec4 uGridSize;
uniform vec4 uWaterWind;   // dir x, dir z, strength, time
uniform vec3 uScatter[ 3 ];
uniform float uAbsorb[ 3 ];
uniform vec4 uWaterLook;   // planar on, sea curtain start, sea curtain end, sine of the sea's skyline
uniform vec2 uSeaLook;     // haze scale over the sea, surf strength
uniform highp sampler2DArray tHorizon; // per direction: bank, first crown's underside, tree line, distance
uniform vec4 uHorizon;     // origin x, origin z, node spacing (m), directions
uniform vec2 uHorizonSize; // nodes across, down
uniform sampler2D tAzimuth;  // around the compass: crown top, crown shade, near and far trunks
uniform vec3 uReflCanopy;  // a reflected crown, relative to the sky behind it
uniform vec3 uReflBank;    // a reflected bank, likewise
uniform vec3 uReflTrunk;   // a reflected trunk, likewise
uniform vec3 uReflHaze;    // the haze deep under the canopy and far off, likewise
float aceWaterDepth;
float aceWaterA;
vec3 aceWaterN;
float aceFoam;
float aceFar;
// The sky's own light along the water's normal, before anything is mirrored in it: the waterline's sheen.
vec3 aceSkyRad = vec3( 0.0 );
// What the sky path (no mirror) shows on the water here, sky or bank: its waterline glint takes this.
vec3 aceReflRad = vec3( 0.0 );
// How close the first crowns stand in the last direction aceReflectHorizon read: 1 under the trees.
float aceHzNear;
// The bank's rise in that direction (tangent): low where the channel runs on that way.
float aceHzBank;
// What stands over the bank there, and how far the rippled ray (lift) clears the bank's top.
vec3 aceHzAbove;
float aceHzClear;
// The bank's own tone there: lit where no crowns stand near (lit, see the caller).
vec3 aceHzBankC;
// The reflected land's light as a share of the sky behind it: under 1 where that sky is glare (LAND_LIT_MAX).
float aceHzLit = 1.0;
// The day's haze at the water: as a share of the haze the distance curves were tuned in, and per meter.
vec2 aceHzAir = vec2( 1.0, 0.0 );

float aceWHash( vec2 p ) {
	return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
}
float aceWNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( aceWHash( i ), aceWHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( aceWHash( i + vec2( 0.0, 1.0 ) ), aceWHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}

float aceGroundBilinear( vec2 xz ) {
	vec2 f0 = ( xz - uGrid.xy ) / uGridCell.x;
	// Past the grid the bed keeps falling away from its edge, as the skirt's seabed does, so depth
	// (and the water's opacity) runs on without a seam at the bounds.
	vec2 f = clamp( f0, vec2( 0.0 ), uGridSize.xy - 1.0 );
	float past = length( f0 - f ) * uGridCell.x;
	vec2 c = clamp( floor( f ), vec2( 0.0 ), uGridSize.xy - 2.0 );
	vec2 t = f - c;
	ivec2 ic = ivec2( c );
	float a = texelFetch( tHeight, ic, 0 ).r;
	float b = texelFetch( tHeight, ic + ivec2( 1, 0 ), 0 ).r;
	float d = texelFetch( tHeight, ic + ivec2( 0, 1 ), 0 ).r;
	float e = texelFetch( tHeight, ic + ivec2( 1, 1 ), 0 ).r;
	return mix( mix( a, b, t.x ), mix( d, e, t.x ), t.y ) - past * 0.04;
}

// The sky path's reflection, relative to the sky behind it (1 is open sky): the bank, the forest
// floor under the nearest crowns with trunks standing in it, the crowns, then sky, each read off the
// horizon map (reflectField.ts) in the reflected ray's direction from where this pixel is.
vec3 aceReflectHorizon( vec2 xz, vec3 r, float soft, inout float lift, float over, float lit ) {
	float lh = max( length( r.xz ), 1e-3 );
	// Tangent of the ray's elevation, as the map stores.
	float s = r.y / lh;
	float u = ( atan( r.z, r.x ) + PI ) / PI2 * uHorizon.w;
	float k0 = floor( u );
	vec2 uv = ( ( xz - uHorizon.xy ) / uHorizon.z + 0.5 ) / uHorizonSize;
	vec4 h0 = texture( tHorizon, vec3( uv, mod( k0, uHorizon.w ) ) );
	vec4 h1 = texture( tHorizon, vec3( uv, mod( k0 + 1.0, uHorizon.w ) ) );
	vec4 h = mix( h0, h1, u - k0 );
	float D = max( h.a, 4.0 );
	aceHzNear = 1.0 - smoothstep( 25.0, 80.0, D );
	aceHzBank = h.r;
	// Edges a pixel or so soft, and softer seen from above, where the map's coarse directions show.
	float e = 0.01 + 0.1 * s + 0.7 * fwidth( s );
	// What varies around the compass (crown tops and shades, trunks) depends on the direction
	// alone, so trunks stand upright and keep their place as the view turns. One read.
	vec4 az = texture( tAzimuth, vec2( u / uHorizon.w, 0.5 ) );
	vec3 canopy = uReflCanopy * aceHzLit;
	vec3 hazeC = uReflHaze * aceHzLit;
	// Crowns: an uneven top, each a little different in shade, fading to haze far off.
	float top = h.b * ( 0.86 + 0.24 * az.r );
	// Lit boughs and dark hollows through each crown, changing up the crown too.
	float leaf = az.g * ( 0.8 + 0.2 * sin( s * 30.0 + az.b * 6.0 ) );
	vec3 crown = canopy * ( 0.55 + 0.9 * leaf );
	// Sky through the thinner boughs, in flecks up the crown, over as much of it as the mirror shows:
	// a tree line without them is a solid wall, and the water under it a green sheet.
	crown = mix( crown, vec3( 1.0 ), 0.9 * smoothstep( 0.4, 0.3, leaf ) * smoothstep( 0.25, 0.6, sin( s * 70.0 + az.b * 9.0 + az.r * 5.0 ) ) );
	// Haze is the day's air: the tuned curve in its share of the mist it was tuned in, and never less
	// than that air over the way there. In mist near crowns pale too; on a clear evening a far tree
	// line stays dark.
	crown = mix( crown, hazeC, max( 0.75 * smoothstep( 40.0, 180.0, D ) * aceHzAir.x, 1.0 - exp( - aceHzAir.y * ( D + 30.0 ) ) ) );
	// Under the crowns: low down, the wood's dim interior where it stands near, haze where the eye
	// sees far between the trunks; the dark of the canopy's underside above, and trunks standing
	// through both: near ones, and thinner, paler ones farther back between them.
	float up = clamp( ( s - h.r ) / max( h.g - h.r, 1e-3 ), 0.0, 1.0 );
	// The eye looks on into a wood well past its first crowns: that much more of the day's air.
	float deep = max( 0.05 + 0.35 * smoothstep( 40.0, 200.0, D ) * aceHzAir.x, 1.0 - exp( - aceHzAir.y * ( D + 80.0 ) ) );
	vec3 floorC = mix( mix( canopy * 0.9, hazeC, deep ), canopy * 0.7, smoothstep( 0.2, 1.0, up ) );
	float trunk = max( az.b, az.a );
	trunk *= ( 1.0 - 0.6 * smoothstep( 60.0, 160.0, D ) ) * ( 1.0 - 0.45 * up );
	// Between the trunks, low under the crowns, the open sky past the wood shows through in gaps: a
	// still pond in a forest shines there, which more than anything tells it from a lawn.
	// Not one tall window a gap: broken up its height, as the mirror shows the sky through a wood, and
	// from a wood standing a little nearer than before.
	float gap = smoothstep( 0.5, 0.6, az.g ) * ( 1.0 - smoothstep( 0.35, 0.9, up ) ) * smoothstep( 15.0, 45.0, D );
	gap *= 0.35 + 0.65 * smoothstep( - 0.3, 0.4, sin( up * 9.0 + az.r * 31.0 ) );
	floorC = mix( floorC, vec3( 1.0 ), gap );
	floorC = mix( floorC, uReflTrunk * aceHzLit, trunk );
	vec3 c = mix( crown, floorC, 1.0 - smoothstep( h.g - e, h.g + e, s ) );
	// soft: a share of the crowns' height over which they thin to sky (see the caller).
	float et = e + soft * top;
	float thin = smoothstep( top - et, top + 0.4 * et, s );
	aceHzAbove = mix( c, vec3( 1.0 ), thin );
	// Under the trees the reflection stays calm; out in the open ripples catch the sky over the bank.
	// A surface drawn fuller than it lies (over) sees over its banks wherever it is: damped with the
	// ripples under the trees, it mirrored only bank there and lay as dark as its own mud.
	lift = lift * ( 1.0 - aceHzNear ) + over;
	float eb = e + 0.7 * fwidth( lift );
	aceHzClear = smoothstep( h.r - eb, h.r + eb, s + lift );
	aceHzBankC = uReflBank * aceHzLit * ( 1.0 + lit * ( 1.0 - aceHzNear ) );
	c = mix( c, aceHzBankC, 1.0 - aceHzClear );
	return mix( c, vec3( 1.0 ), thin );
}
`;

/** Replaces <map_fragment>: depth, body color, and the ripple normal. */
const WATER_FRAGMENT_MAIN = /* glsl */ `
{
	int kind = int( vWaterKind + 0.5 );
	vec2 xz = vWaterWorld.xz;
	float ground = aceGroundBilinear( xz );
	aceWaterDepth = max( 0.0, vWaterWorld.y - ground );
	float absorb = uAbsorb[ kind ];
	aceWaterA = 1.0 - exp( - aceWaterDepth * absorb );
	diffuseColor.rgb = uScatter[ kind ];

	// Two ripple layers drifting with the wind; creeks run faster and finer, ponds calmer.
	float t = uWaterWind.w;
	vec2 wdir = uWaterWind.xy;
	vec2 wside = vec2( - wdir.y, wdir.x );
	float sc = kind == 1 ? 1.6 : kind == 2 ? 0.55 : 1.0;
	float spd = kind == 1 ? 1.8 : 1.0;
	vec2 uv1 = xz * ( 0.11 * sc ) + wdir * t * 0.028 * spd;
	vec2 uv2 = vec2( dot( xz, wside ), dot( xz, wdir ) ) * ( 0.37 * sc ) - vec2( 0.3, 1.0 ) * t * 0.055 * spd;
	vec3 n1 = texture2D( tWaterNormals, uv1 ).xyz * 2.0 - 1.0;
	vec3 n2 = texture2D( tWaterNormals, uv2 ).xyz * 2.0 - 1.0;
	n2.xy = n2.x * wside + n2.y * wdir;
	float strength = ( kind == 2 ? 0.5 : kind == 1 ? 0.35 : 0.16 ) * ( 0.35 + uWaterWind.z );
	vec2 slope = ( n1.xy + n2.xy * 0.6 ) * strength;
	// Far water flattens so ripples do not alias into noise.
	float dist = length( vWaterWorld - cameraPosition );
	slope *= 1.0 / ( 1.0 + dist * 0.012 );
	// Ripples die out in the shallows at the shore.
	slope *= smoothstep( 0.0, 0.25, aceWaterDepth );
	aceWaterN = normalize( vec3( - slope.x, 1.0, - slope.y ) );

	aceFoam = 0.0;
	aceFar = 0.0;
	if ( kind == 2 ) {
		// Open water: past the near shore, waves too small to draw still tilt toward the eye, so the
		// sea reflects sky well above the horizon and reads deep blue, not as a mirror of the haze.
		aceFar = smoothstep( 40.0, 260.0, dist );
		vec3 toEye = cameraPosition - vWaterWorld;
		vec2 eh = normalize( toEye.xz + 1e-4 );
		// Toward the horizon the look grazes the swell, whose back slopes hide and whose faces mirror the
		// low, pale sky; so the sea lightens to meet the sky there instead of ending in a navy band.
		float grazing = 1.0 - smoothstep( 0.003, 0.03, toEye.y / max( length( toEye.xz ), 1e-3 ) );
		aceWaterN = normalize( aceWaterN + vec3( eh.x, 0.0, eh.y ) * ( 0.1 + 0.16 * aceFar ) * ( 1.0 - 0.85 * grazing ) );
		// Surf: swells shoal and break in lines parallel to the shore, run in, and leave lace behind.
		// Deep and far water skips it; whole regions branch together, so the skip is cheap.
		float d = aceWaterDepth;
		if ( d < 1.4 && aceFar < 0.999 ) {
			float brk = smoothstep( 0.04, 0.12, d ) * ( 1.0 - smoothstep( 0.5, 1.3, d ) );
			float ph = d * 11.0 + t * 0.85 + ( aceWNoise( xz * 0.045 ) - 0.5 ) * 3.0 + ( aceWNoise( xz * 0.21 ) - 0.5 ) * 1.2;
			float s = fract( ph / 6.2831853 );
			float lace = aceWNoise( xz * 1.3 + vec2( t * 0.05, - t * 0.04 ) ) * aceWNoise( xz * 3.1 - vec2( t * 0.07, 0.0 ) );
			// A thin breaking crest, wider and narrower along its length with the lace.
			float line = smoothstep( 0.8 + 0.08 * lace, 0.93, s + 0.1 * lace ) * ( 1.0 - smoothstep( 0.94, 0.99, s ) );
			// Each line breaks here and there along its length, not all at once.
			float broken = smoothstep( 0.3, 0.7, aceWNoise( xz * vec2( 0.07, 0.11 ) + vec2( t * 0.03, floor( ph / 6.2831853 ) * 3.7 ) ) );
			float trail = smoothstep( 0.0, 0.74, s ) * ( 1.0 - smoothstep( 0.74, 0.8, s ) ) * smoothstep( 0.35, 0.75, lace ) * 0.4 * broken;
			aceFoam = ( line * broken * ( 0.25 + 0.75 * smoothstep( 0.25, 0.7, lace ) ) + trail ) * brk;
			// The swash: a lacy fringe right at the waterline.
			float swash = ( 1.0 - smoothstep( 0.0, 0.07, d - 0.02 * sin( t * 0.7 + xz.x * 0.05 ) ) ) * smoothstep( 0.0, 0.012, d );
			aceFoam = max( aceFoam, swash * smoothstep( 0.2, 0.6, lace + 0.25 ) );
			aceFoam = clamp( aceFoam * uSeaLook.y * ( 1.0 - aceFar ), 0.0, 1.0 );
			diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.78, 0.8, 0.8 ), aceFoam );
			aceWaterN = normalize( mix( aceWaterN, vec3( 0.0, 1.0, 0.0 ), aceFoam ) );
		}
	}
}
`;

const WATER_NORMAL = /* glsl */ `
normal = normalize( ( viewMatrix * vec4( aceWaterN, 0.0 ) ).xyz );
`;

/** After the image light: the planar mirror replaces the sky's radiance. */
const WATER_LIGHTS_MAPS = /* glsl */ `
#include <lights_fragment_maps>
#if defined( RE_IndirectSpecular )
aceSkyRad = radiance;
if ( uWaterLook.x > 0.5 ) {
	vec2 ruv = vReflectUv.xy / vReflectUv.w;
	ruv += aceWaterN.xz * 0.06;
	// Far open sea keeps the image light's sky, seen along the tilted wave normal.
	radiance = mix( texture2D( tReflect, ruv ).rgb, radiance, aceFar );
} else {
	// Sky only. Full ripples swing a grazing reflection between bank and sky from one pixel and one
	// frame to the next, which shimmers. A creek's fast, fine riffles do that most: like the planar
	// mirror (High), it bends what it shows by only a few hundredths of their tilt. A pond's slow
	// ripples keep a share, so its tree line still wobbles; the sea's waves less, so far off they
	// do not twinkle.
	bool seaPx = vWaterKind > 1.5;
	float rip = seaPx ? 0.07 : vWaterKind > 0.5 ? 0.03 : 0.35;
	vec3 calmN = normalize( mix( vec3( 0.0, 1.0, 0.0 ), aceWaterN, rip ) );
	vec3 rW = reflect( normalize( vWaterWorld - cameraPosition ), calmN );
	#if defined( USE_ENVMAP )
	// The sky's own gradient too: seen along the full ripple normal at a grazing angle it swings
	// between horizon and zenith every frame. Far open sea keeps the full wave normal, as the
	// mirror's tiers do.
	vec3 iblN = seaPx ? normalize( mix( calmN, aceWaterN, aceFar ) ) : calmN;
	radiance = getIBLRadiance( geometryViewDir, normalize( ( viewMatrix * vec4( iblN, 0.0 ) ).xyz ), material.roughness );
	#if defined( RE_IndirectDiffuse )
	// The whole sky's light on the land, over the sky behind it (LAND_LIT_MAX). The sea mirrors only sky.
	if ( ! seaPx ) aceHzLit = min( 1.0, ${LAND_LIT_MAX.toFixed(2)} * dot( iblIrradiance, vec3( 0.2126, 0.7152, 0.0722 ) ) / ( PI * max( dot( radiance, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 ) ) );
	#endif
	#endif
	#if defined( USE_FOG ) && defined( FOG_EXP2 )
	{
		float air = fogDensity * ( aceFogHeight.w > 0.0 ? exp( clamp( - aceFogHeight.x * ( vWaterWorld.y - aceFogHeight.y ), - 4.0, 4.0 ) ) : 1.0 );
		aceHzAir = vec2( min( 1.0, air / ${HAZE_TUNED} ), air );
	}
	#endif
	// The sea: haze along the horizon, open sky over it.
	vec3 refl = mix( uReflHaze, vec3( 1.0 ), smoothstep( 0.5 * uWaterLook.w, uWaterLook.w + 0.14, rW.y ) );
	// Branch only on the uniform and the kind, which is one per triangle, so no pixel quad splits and
	// the map's derivatives stay defined. The sea reflects its own sky: it skips the map's reads.
	if ( uHorizon.w > 0.5 && vWaterKind < 1.5 ) {
		bool creekPx = vWaterKind > 0.5;
		// What the full ripples add to the calm ray's rise, three times over: out in the open they
		// tip it over the bank to sky in patches, and under it on the bank's side, as the mirror's
		// ripples do. aceReflectHorizon damps it under the trees.
		float lift = 0.0;
		// The map's banks stand over the creek's own level; drawn fuller, it sees over them more.
		float over = creekPx ? vLift * 1.2 : 0.0;
		if ( creekPx ) {
			vec3 rR = reflect( normalize( vWaterWorld - cameraPosition ), aceWaterN );
			lift = ( rR.y / max( length( rR.xz ), 1e-3 ) - rW.y / max( length( rW.xz ), 1e-3 ) ) * 3.0;
		}
		// A creek's crowns thin to sky gradually: the map's straight edges between its nodes, close
		// under a near canopy, drew a ruled line across the channel. Its banks out in the open are
		// lit, twice the tone of the shaded ones a pond in the woods reflects.
		vec3 hz = aceReflectHorizon( vWaterWorld.xz, rW, creekPx ? 0.35 : 0.0, lift, over, creekPx ? 1.0 : 0.0 );
		// A creek runs in a channel whose walls fill more of what it reflects across it, at a grazing
		// look or under the trees, than the map's few directions catch: mostly bank. Not along the
		// channel, where the bank stays low and the water mirrors the wood and sky down its length,
		// and not looked steeply down into in the open (a links burn, a creek out of the woods).
		// Where a ripple tips the ray well clear of the bank, sky shows through that share too.
		float bankK = max( aceHzNear, 1.0 - smoothstep( 0.15, 0.6, rW.y / max( length( rW.xz ), 1e-3 ) ) ) * smoothstep( 0.01, 0.08, aceHzBank );
		bankK *= 1.0 - aceHzClear * smoothstep( 0.05, 0.1, lift );
		bankK *= 1.0 - 0.7 * smoothstep( 0.05, 0.3, vLift );
		// A pond in the open mirrors the land along the horizon past the hole, as the sea does: without
		// it the sky comes right down to its far bank and the pond is a bright, flat sheet.
		refl = creekPx ? mix( hz, aceHzBankC, 0.8 * bankK ) : min( hz, mix( uReflHaze * ( 0.7 * aceHzLit ), vec3( 1.0 ), smoothstep( 0.4 * uWaterLook.w, uWaterLook.w + 0.08, rW.y ) ) );
	}
	radiance *= refl;
	aceReflRad = radiance;
}
#endif
`;

/** Opacity from depth and Fresnel; written unpremultiplied so fog can mix, then premultiplied. */
const WATER_OUTPUT = /* glsl */ `
{
	vec3 dif = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
	vec3 spc = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
	// A wide fade hides the 1 m mesh's polygonal waterline.
	float shore = smoothstep( 0.0, 0.16, aceWaterDepth );
	float nv = saturate( dot( normal, normalize( vViewPosition ) ) );
	float F = 0.02 + 0.98 * pow( 1.0 - nv, 5.0 );
	// Light seen in still water crossed it on a slant: at a low look the refracted ray runs up to
	// half again as far through it as straight down, and the bed fades sooner. (The sea's shallows
	// keep their tuned clarity.)
	float slant = vWaterKind < 1.5 ? inversesqrt( max( 1.0 - ( 1.0 - nv * nv ) / 1.7689, 0.1 ) ) : 1.0;
	float a = max( ( 1.0 - pow( 1.0 - aceWaterA, slant ) ) * shore, aceFoam );
	float A = 1.0 - ( 1.0 - a ) * ( 1.0 - F * shore * ( 1.0 - aceFoam ) );
	vec3 premult = dif * a + spc * shore * ( 1.0 - aceFoam );
	// Seen from high overhead (the map) water shows its body more than the sky: dark at a steep look,
	// a pond would be a black hole. Lift it toward the sky's tint over its depth, as an aerial photo does.
	float aerial = smoothstep( 40.0, 120.0, cameraPosition.y - vWaterWorld.y ) * smoothstep( 0.5, 0.85, nv ) * shore * ( 1.0 - aceFoam );
	if ( aerial > 0.0 ) {
		// Deep water a slate blue under the sky's light, a little of the sky itself on top; the shallows
		// stay clear, so the bed lightens the edge.
		float sl = dot( aceSkyRad, vec3( 0.2126, 0.7152, 0.0722 ) );
		float k = 0.05 * aerial;
		premult += ( sl * vec3( 0.05, 0.085, 0.115 ) * a + aceSkyRad * 0.05 ) * aerial;
		A = 1.0 - ( 1.0 - A ) * ( 1.0 - k );
	}
	float fw = max( fwidth( aceWaterDepth ), 1e-4 );
	if ( vWaterKind > 0.5 && vWaterKind < 1.5 ) {
		float far = smoothstep( 15.0, 50.0, length( vWaterWorld - cameraPosition ) ) * ( 1.0 - aerial );
		if ( uWaterLook.x > 0.5 ) {
			// A creek's waterline catches the sky in a thin bright line, a pixel or two wide however far
			// off, so the channel reads as holding water. Not up close, where the bank itself shows.
			float edge = ( 1.0 - smoothstep( 0.4 * fw, 1.6 * fw, aceWaterDepth ) ) * far;
			// Broken along the bank: here a run of wet stone catching the light, there none.
			edge *= 0.35 * smoothstep( 0.25, 0.65, aceWNoise( vWaterWorld.xz * 0.35 ) );
			premult += aceSkyRad * edge;
			A = 1.0 - ( 1.0 - A ) * ( 1.0 - edge );
		} else if ( far > 0.0 ) {
			// Without the mirror's reflections round it, that line read as a painted lane marking. Here it
			// is a glint of the sky's haze and what the water mirrors there, no brighter than a ripple, feathered
			// over a few pixels, and broken in runs and flecks at two scales, never even dashes.
			float edge = 1.0 - smoothstep( 0.0, 2.5 * fw, aceWaterDepth );
			vec2 p = vWaterWorld.xz;
			float run = 0.6 * aceWNoise( p * 0.09 ) + 0.4 * aceWNoise( p * 0.43 + 7.3 );
			edge *= edge * smoothstep( 0.5, 0.75, run ) * ( 0.4 + 0.6 * aceWNoise( p * 1.7 + 3.1 ) ) * 0.5 * far;
			premult += mix( aceReflRad, aceSkyRad * uReflHaze, 0.6 ) * edge;
			A = 1.0 - ( 1.0 - A ) * ( 1.0 - 0.5 * edge );
		}
	}
	gl_FragColor = vec4( premult / max( A, 1e-3 ), A );
}
`;

/** The renderer's fog, with the sea's own, farther distance curtain. */
const WATER_FOG = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor;
		vec3 aceFogTint = fogColor;
		if ( aceFogHeight.w > 0.0 ) {
			vec3 aceRay = ( vec4( vFogViewPosition, 0.0 ) * viewMatrix ).xyz;
			float aceDist = length( aceRay );
			float aceRise = clamp( aceFogHeight.x * aceRay.y, - 30.0, 30.0 );
			float aceDepth = fogDensity * ( vWaterKind > 1.5 ? uSeaLook.x : 1.0 ) * aceDist * exp( clamp( - aceFogHeight.x * ( cameraPosition.y - aceFogHeight.y ), - 30.0, 30.0 ) );
			aceDepth *= abs( aceRise ) > 1e-4 ? ( 1.0 - exp( - aceRise ) ) / aceRise : 1.0;
			float aceFlat = length( aceRay.xz );
			vec2 curtain = vWaterKind > 1.5 ? uWaterLook.yz : aceFogHeight.zw;
			aceDepth += 4.0 * smoothstep( curtain.x, curtain.y, aceFlat );
			// The band fades into the land's haze where it comes down, rather than ending as a dark slab.
			aceDepth += 4.0 * vSeaEnd;
			fogFactor = 1.0 - exp( - aceDepth );
			// As in environment.ts: the sun glow lies along the horizon and fades as the ray tilts down,
			// or from overhead it fans out as a wedge.
			vec2 aceHz = aceRay.xz / max( aceDist, 1e-3 );
			aceFogTint += aceFogInscatter * pow( max( dot( aceHz, aceFogSun.xz ), 0.0 ), aceFogSun.w );
		} else {
			fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
		}
		gl_FragColor.rgb = mix( gl_FragColor.rgb, aceFogTint, fogFactor );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	#endif
#endif
`;

export interface WaterInputs {
  ace: AceRenderer;
  world: HoleWorld;
  splat: SplatData;
  normals: DataTexture;
  shared: Record<string, IUniform>;
  /** Objects to hide while the mirror renders (grass). */
  hideInReflection: Object3D[];
  /** The surface geometry made ahead (waterBodySteps, or the worker's); else made here. */
  body?: BufferGeometry | null;
  /** Where the mirror's pass tells the far scenery how to stand in it (the town); see FarMirror. */
  farMirror?: FarMirror | null;
}

export interface WaterView {
  mesh: Mesh | null;
  setReflection(mode: 'sky' | 'planar', size: number): void;
  update(dt: number, camera: Camera, wind: WindState): void;
  dispose(): void;
}

function runSteps<T>(steps: Generator<void, T, void>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The water bodies as drawn: the sea pushed out to the horizon. */
function drawnBodies(world: HoleWorld): { bodies: { kind: WaterBody['kind']; level: number; polygon: Vec2[] }[]; sea: ReturnType<typeof seaOutline> } {
  const sea = seaOutline(world);
  return { bodies: world.water.map((w) => (w.kind === 'sea' && sea ? { kind: w.kind, level: w.level, polygon: sea.polygon } : w)), sea };
}

/** The water's surface geometry for a world (null without water), a body per next(). */
export function* waterBodySteps(world: HoleWorld): Generator<void, BufferGeometry | null, void> {
  const { bodies, sea } = drawnBodies(world);
  if (bodies.length === 0) return null;
  const b = world.bounds;
  return yield* bodyGeometry(bodies, { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 }, sea?.coarse, (x, z) => meshHeightAt(world, x, z));
}

export function createWater(inp: WaterInputs): WaterView {
  const { ace, world, splat } = inp;
  const { bodies } = drawnBodies(world);
  if (bodies.length === 0) {
    inp.body?.dispose();
    return { mesh: null, setReflection() {}, update() {}, dispose() {} };
  }
  const look = THEME_GROUND[world.theme].water;
  const geo = inp.body ?? runSteps(waterBodySteps(world))!;
  const horizon = horizonTexture(world, look.mirror.wall);
  const azimuth = new DataTexture(azimuthNoise(), AZIMUTH_SAMPLES, 1, RGBAFormat, UnsignedByteType);
  azimuth.wrapS = RepeatWrapping;
  azimuth.minFilter = LinearFilter;
  azimuth.magFilter = LinearFilter;
  azimuth.generateMipmaps = false;
  azimuth.needsUpdate = true;
  azimuth.name = 'ace-water-azimuth';
  const wind = new Vector4(1, 0, 0.3, 0);
  const reflectMatrix = new Matrix4();
  const uniforms: Record<string, IUniform> = {
    tWaterNormals: { value: inp.normals },
    tHeight: { value: splat.height },
    tReflect: { value: null },
    uReflectMatrix: { value: reflectMatrix },
    uGrid: inp.shared.uGrid,
    uGridCell: inp.shared.uGridCell,
    uGridSize: { value: new Vector4(splat.cols, splat.rows, 0, 0) },
    uWaterWind: { value: wind },
    uScatter: { value: [look.pond, look.creek, look.sea].map((l) => new Vector3(...l.scatter)) },
    uAbsorb: { value: [look.pond.absorb, look.creek.absorb, look.sea.absorb] },
    uWaterLook: { value: new Vector4(0, SEA_CURTAIN[0], SEA_CURTAIN[1], look.mirror.skyline) },
    uSeaLook: { value: new Vector2(THEME_GROUND[world.theme].fogScale, 1) },
    tHorizon: { value: horizon.texture },
    uHorizon: { value: horizon.frame },
    uHorizonSize: { value: horizon.size },
    tAzimuth: { value: azimuth },
    uReflCanopy: { value: new Vector3(...look.mirror.canopy) },
    uReflBank: { value: new Vector3(...look.mirror.bank) },
    uReflTrunk: { value: new Vector3(...look.mirror.trunk) },
    uReflHaze: { value: new Vector3(...look.mirror.haze) },
  };
  // Depth is written so ambient occlusion sees the surface, not the bed under it.
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.05, metalness: 0, transparent: true, premultipliedAlpha: true, depthWrite: true });
  material.name = 'ace-water';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WATER_VERTEX_PARS}`)
      .replace('#include <begin_vertex>', WATER_BEGIN)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${WATER_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WATER_FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', WATER_FRAGMENT_MAIN)
      .replace('#include <normal_fragment_maps>', WATER_NORMAL)
      .replace('#include <lights_fragment_maps>', WATER_LIGHTS_MAPS)
      .replace('#include <opaque_fragment>', WATER_OUTPUT)
      .replace('#include <fog_fragment>', WATER_FOG);
  };
  material.customProgramCacheKey = () => 'ace-water';
  const mesh = new Mesh(geo, material);
  mesh.name = 'ace-water';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  // Water is drawn after the opaque world, then grass and props behind it show through.
  mesh.renderOrder = 2;

  const mirror = new PlanarMirror(ace, inp.hideInReflection, mesh);
  const ponds = bodies.filter((b) => b.kind === 'pond');
  let time = 0;
  let held: MirrorPass | null = null;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    const level = mirror.enabled ? nearestLevel(bodies, camera) : null;
    // Looking down from high over the hole (the map), the mirror would hold nothing but sky: skip it.
    const overhead = level !== null && camera.matrixWorld.elements[9] > 0.85 && camera.position.y - level > 40;
    if (level === null || overhead || !(camera as PerspectiveCamera).isPerspectiveCamera || camera === mirror.camera) {
      (uniforms.uWaterLook.value as Vector4).x = 0;
      held = null;
      return;
    }
    if (!mirrorDue(held, camera, level, ace.timingCritical())) {
      held!.age++;
      return;
    }
    const far = inp.farMirror;
    if (far) {
      farBank(ponds, camera.position.x, camera.position.z, far.bank.value);
      far.eye.value.set(Math.max(0, camera.position.y - level), level);
    }
    const ok = mirror.render(renderer, scene, camera as PerspectiveCamera, level, reflectMatrix);
    // The view's own pass draws the far scenery where it stands.
    if (far) far.eye.value.x = 0;
    (uniforms.uWaterLook.value as Vector4).x = ok ? 1 : 0;
    uniforms.tReflect.value = mirror.texture();
    held = ok ? { camera, level, age: 0 } : null;
  };

  return {
    mesh,
    setReflection(mode, size) {
      mirror.configure(mode === 'planar' && size > 0 ? size : 0);
      held = null;
    },
    update(dt, _camera, w) {
      time += dt;
      const s = Math.min(1, Math.max(0, w.speed) / 10);
      wind.set(Math.sin(w.heading), -Math.cos(w.heading), s, time);
    },
    dispose() {
      geo.dispose();
      material.dispose();
      mirror.dispose();
      horizon.texture.dispose();
      azimuth.dispose();
    },
  };
}

/** The horizon map as a half-float array texture, one layer per direction; an empty one without. */
function horizonTexture(world: HoleWorld, wall: number): { texture: DataArrayTexture; frame: Vector4; size: Vector2 } {
  // Made in the preview worker while the hole built, when it was asked for; else made here.
  const d = takeHorizon(world, wall) ?? horizonData(world, wall);
  const { cols, rows, dirs, half } = d;
  const m = d.present ? d : null;
  const texture = new DataArrayTexture(half, cols, rows, dirs);
  texture.format = RGBAFormat;
  texture.type = HalfFloatType;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  texture.name = 'ace-water-horizon';
  // w = 0 tells the shader there is no map.
  const frame = new Vector4(m?.originX ?? 0, m?.originZ ?? 0, m?.cell ?? 1, m ? dirs : 0);
  return { texture, frame, size: new Vector2(cols, rows) };
}

/** The last mirror pass: which view it served, at what level, and how many frames ago. */
export interface MirrorPass {
  camera: object;
  level: number;
  age: number;
}

/**
 * Whether the mirror must render this frame. It is a second pass over the whole scene. While a
 * swing is being timed the frames must stay cheap, and the aim camera holds still, so the last
 * reflection (sampled with its own matrix) stays true for a few frames. The ripples keep moving
 * every frame; only what they reflect refreshes less often. A new view, a new level, or the end of
 * the swing renders at once, from the current camera, so nothing snaps when the full rate resumes.
 */
export function mirrorDue(last: MirrorPass | null, camera: object, level: number, critical: boolean): boolean {
  return !(critical && last && last.camera === camera && last.level === level && last.age < MIRROR_EVERY_CRITICAL - 1);
}

/** Level of the body nearest the camera, or null if none is within reach. */
function nearestLevel(bodies: { level: number; polygon: Vec2[] }[], camera: Camera): number | null {
  const p = camera.position;
  let best: number | null = null;
  let bd = 400;
  for (const b of bodies) {
    if (p.y < b.level) continue;
    let d = Infinity;
    for (let i = 0; i < b.polygon.length; i += Math.max(1, Math.floor(b.polygon.length / 64))) {
      const v = b.polygon[i];
      d = Math.min(d, Math.hypot(v.x - p.x, v.z - p.z));
    }
    if (d < bd) {
      bd = d;
      best = b.level;
    }
  }
  return best;
}

/** A mirror camera over a horizontal plane, rendering the scene into its own target. */
class PlanarMirror {
  readonly camera = new PerspectiveCamera();
  private target: WebGLRenderTarget | null = null;
  private size = 0;
  private readonly plane = new Plane();
  private readonly clip = new Vector4();
  private readonly q = new Vector4();
  private readonly v = new Vector3();
  private readonly look = new Vector3();
  private readonly rot = new Matrix4();
  /** What this pass hid of the scene's own children (userData.noMirror: aiming aids), to show again. */
  private readonly aids: Object3D[] = [];

  constructor(private readonly ace: AceRenderer, private readonly hide: Object3D[], private readonly self: Mesh) {
    this.camera.name = 'ace-water-mirror';
  }

  get enabled(): boolean {
    return this.size > 0;
  }

  configure(size: number): void {
    if (size === this.size) return;
    this.size = size;
    this.target?.dispose();
    this.target = null;
  }

  texture() {
    return this.target?.texture ?? null;
  }

  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, level: number, texMatrix: Matrix4): boolean {
    if (this.size <= 0) return false;
    const cam = camera;
    if (cam.position.y <= level + 0.02) return false;
    const aspect = cam.aspect || 1;
    const h = this.size;
    const w = Math.max(16, Math.round(this.size * Math.min(2.4, aspect)));
    if (!this.target || this.target.width !== w || this.target.height !== h) {
      this.target?.dispose();
      this.target = new WebGLRenderTarget(w, h, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: true });
      this.target.texture.name = 'ace-water-reflection';
      this.target.texture.generateMipmaps = false;
    }
    const rc = this.camera;
    rc.copy(cam, false);
    // Mirror the position and the view about y = level.
    rc.position.set(cam.position.x, 2 * level - cam.position.y, cam.position.z);
    this.rot.extractRotation(cam.matrixWorld);
    this.look.set(0, 0, -1).applyMatrix4(this.rot);
    this.look.y = -this.look.y;
    this.v.set(0, 1, 0).applyMatrix4(this.rot);
    this.v.y = -this.v.y;
    rc.up.copy(this.v);
    rc.lookAt(rc.position.x + this.look.x, rc.position.y + this.look.y, rc.position.z + this.look.z);
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(cam.projectionMatrix);
    rc.projectionMatrix.elements[8] *= -1;
    rc.projectionMatrix.elements[12] *= -1;

    texMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    texMatrix.multiply(rc.projectionMatrix);
    texMatrix.multiply(rc.matrixWorldInverse);

    // Oblique near plane on the water, so nothing under it reflects (Lengyel).
    this.plane.setFromNormalAndCoplanarPoint(this.v.set(0, 1, 0), this.look.set(0, level, 0));
    this.plane.applyMatrix4(rc.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const pm = rc.projectionMatrix.elements;
    this.q.set((Math.sign(this.clip.x) + pm[8]) / pm[0], (Math.sign(this.clip.y) + pm[9]) / pm[5], -1, (1 + pm[10]) / pm[14]);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    pm[2] = this.clip.x;
    pm[6] = this.clip.y;
    pm[10] = this.clip.z + 1;
    pm[14] = this.clip.w;
    rc.projectionMatrixInverse.copy(rc.projectionMatrix).invert();

    const prevTarget = renderer.getRenderTarget();
    const vis = this.hide.map((o) => o.visible);
    for (const o of this.hide) o.visible = false;
    // The preview arc, the landing ring, the trail: drawn over the world, never in it.
    for (const o of scene.children) {
      if (o.visible && o.userData.noMirror) {
        o.visible = false;
        this.aids.push(o);
      }
    }
    this.self.visible = false;
    renderer.setRenderTarget(this.target);
    renderer.state.buffers.depth.setMask(true);
    renderer.clear();
    renderer.render(scene, rc);
    renderer.setRenderTarget(prevTarget);
    this.self.visible = true;
    this.hide.forEach((o, i) => (o.visible = vis[i]));
    for (const o of this.aids) o.visible = true;
    this.aids.length = 0;
    void this.ace;
    return true;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
  }
}
