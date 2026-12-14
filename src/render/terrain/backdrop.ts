/**
 * Far scenery past the fog curtain (DESIGN §11, Ground: backdrop): forested ridges and a tree
 * line, low dunes with headlands and islands out to sea, or mesas and buttes in red-rock country.
 *
 * Most layers are a band of silhouette around the camera, drawn at infinity (it moves with the
 * camera, like the sky) and just in front of the sky's depth, so any real geometry hides it. Its
 * color is the haze's own color toward that direction, darkened by how much ridge shows through,
 * so it sits in the same air as the fogged terrain in front of it.
 *
 * Headlands and islands are different: they stand in the sea at a real distance and write depth,
 * so they meet the water at a waterline from any camera height, the water in front of them covers
 * their foot, and they hide the water behind them. Their haze is the sea's own at that distance.
 *
 * Rock layers (mesas, headland cliffs) are shaded as landforms: talus under cliffs under a
 * caprock, benches of softer beds between cliffs, sandstone beds that tilt with the caprock,
 * fluted walls, and facets and side walls lit or shadowed by where the sun is.
 */
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, NoBlending, ShaderMaterial, UniformsLib, Vector2, Vector3, Vector4, type IUniform } from 'three';
import { createNoise2D } from '../../core/noise';
import { createRng, hashSeed } from '../../core/rng';
import type { HoleWorld, ThemeId, Vec2 } from '../../core/types';
import type { AceRenderer } from '../renderer';
import {
  DEG, carryOn, coastTurns, fbm, formChanged, headlandAt, islandAt, makeMesas, mesaColumn, pointInPoly, ringNoise,
  type Column, type Headland, type Island,
} from './backdropForms';
import { THEME_GROUND } from './layers';
// The sea's distance curtain, as the water draws it: landforms in the sea take the same haze.
import { SEA_CURTAIN } from './water';

/** A layer at infinity, profiled around the whole horizon. */
interface RingLayer {
  segments: number;
  /** The layer's shape by azimuth (radians, heading convention). */
  profile: (a: number) => Column;
  /** 0 clear .. 1 fully hazed. */
  haze: number;
  tint: [number, number, number];
  /** 0 plain silhouette, 1 rock landforms (mesas, sea cliffs). */
  mode?: 0 | 1;
  /** Rock layers: caprock and talus albedo (linear). The tint is the cliff. */
  cap?: [number, number, number];
  talus?: [number, number, number];
  /** Rock layers: how strongly the beds show, 0..1 (sandstone 1, a turfed headland's cliff less). */
  beds?: number;
  /** Rock layers: the height nine beds span (degrees, or meters for world layers). */
  bedRef?: number;
}

/** One landform standing in the world: an arc of columns at a distance from the course's center. */
interface Strip {
  r: number;
  a0: number;
  a1: number;
  col: (a: number) => Column | null;
}

/** Rock standing in the sea at real distances, shaded like a rock layer. */
interface WorldLayer extends Omit<RingLayer, 'segments' | 'profile' | 'haze'> {
  strips: Strip[];
  /** Center of the ring, and the sea level the forms stand in. */
  cx: number;
  cz: number;
  sea: number;
}

type LayerDef = ({ kind: 'ring' } & RingLayer) | ({ kind: 'world' } & WorldLayer);

/** Ring radius (m from the course's center) where coast turns are found; headlands stand near it. */
const COAST_R = 1700;
/** Column spacing along a world landform (degrees). */
const STRIP_STEP = 0.04;

/** The sea's outline; `coarse` (every few vertices) is plenty for tests a kilometer or more out. */
export interface BackdropSea {
  level: number;
  polygon: Vec2[];
  coarse?: Vec2[];
}

function layersFor(theme: ThemeId, world: HoleWorld, sea: BackdropSea | null): LayerDef[] {
  const seed = hashSeed(world.courseId, world.number, 'backdrop');
  const n1 = ringNoise(hashSeed(seed, 1));
  const n2 = ringNoise(hashSeed(seed, 2));
  const n3 = ringNoise(hashSeed(seed, 3));
  const n4 = ringNoise(hashSeed(seed, 4));
  if (theme === 'forest') {
    return [
      { kind: 'ring', segments: 512, haze: 0.8, tint: [0.07, 0.09, 0.08], profile: (a) => ({ el: 4.2 + 2.6 * fbm(n1, a, 2.2, 4) }) },
      { kind: 'ring', segments: 768, haze: 0.64, tint: [0.05, 0.07, 0.05], profile: (a) => ({ el: 2.6 + 1.9 * fbm(n2, a, 3.1, 4) }) },
      {
        kind: 'ring', segments: 6144, haze: 0.46, tint: [0.035, 0.055, 0.035],
        profile: (a) => {
          const ridge = 1.0 + 0.9 * fbm(n3, a, 4.5, 3);
          // Conifer crowns along the near ridge: spires of uneven height in uneven stands.
          const x = a * 140;
          const cell = Math.floor(x);
          const f = x - cell;
          const rnd = 0.5 + 0.5 * n4(cell * 0.71, 2.1);
          const stand = Math.max(0, 0.35 + fbm(n4, a, 14, 2));
          const spire = Math.max(0, 1 - Math.abs(f - 0.5) * 2.4);
          return { el: ridge + spire * (0.15 + 0.7 * rnd) * Math.min(1, stand * 1.6) };
        },
      },
    ];
  }
  if (theme === 'desert') {
    // Course-wide, so the skyline is the same landmark from every hole: one rng per course,
    // turned a little per hole so each tee frames it differently.
    const rng = createRng(hashSeed(world.courseId, 'mesas'));
    const turn = (createRng(hashSeed(seed, 'turn')).next() - 0.5) * 0.9;
    const far = makeMesas(rng.fork('far'), 7, { hMin: 1.1, hMax: 2.4, wMin: 2.5, wMax: 10, buttes: 0.2, spires: 0.35, idBase: 0 });
    const mid = makeMesas(rng.fork('mid'), 7, { hMin: 2.2, hMax: 3.8, wMin: 1.5, wMax: 6.5, buttes: 0.35, spires: 0.5, focus: turn, spread: 0.5, idBase: 100 });
    const near = makeMesas(rng.fork('near'), 3, { hMin: 4.2, hMax: 7.2, wMin: 2.5, wMax: 8, buttes: 0.3, spires: 0.6, focus: -turn * 0.7 + 0.35, spread: 0.45, idBase: 200 });
    const rough = (s: number) => {
      const n = createNoise2D(hashSeed(world.courseId, 'mesa-rough', s));
      return (u: number) => 0.65 * n(u, 1.3) + 0.35 * n(u * 2.7, 5.9);
    };
    const rFar = rough(1);
    const rMid = rough(2);
    const rNear = rough(3);
    return [
      // A distant range under the haze, blue with distance.
      { kind: 'ring', segments: 1024, haze: 0.72, tint: [0.2, 0.13, 0.12], profile: (a) => ({ el: 0.5 + 1.3 * Math.max(0, fbm(n1, a, 2.5, 5) + 0.35) }) },
      {
        kind: 'ring', segments: 4096, haze: 0.5, tint: [0.36, 0.15, 0.08], mode: 1, bedRef: 2, cap: [0.42, 0.3, 0.2], talus: [0.28, 0.14, 0.09],
        profile: (a) => {
          const c = mesaColumn(far, a, rFar);
          return c.el > 0 ? c : { el: 0.15 + 0.25 * (0.5 + 0.5 * fbm(n2, a, 6, 3)) };
        },
      },
      {
        kind: 'ring', segments: 6144, haze: 0.32, tint: [0.42, 0.14, 0.06], mode: 1, bedRef: 3.1, cap: [0.48, 0.32, 0.19], talus: [0.29, 0.14, 0.1],
        profile: (a) => {
          const c = mesaColumn(mid, a, rMid);
          return c.el > 0 ? c : { el: -0.5 };
        },
      },
      {
        kind: 'ring', segments: 6144, haze: 0.2, tint: [0.44, 0.14, 0.055], mode: 1, bedRef: 5.8, cap: [0.52, 0.34, 0.2], talus: [0.3, 0.14, 0.1],
        profile: (a) => {
          const c = mesaColumn(near, a, rNear);
          return c.el > 0 ? c : { el: -0.5 };
        },
      },
    ];
  }
  // Links: low dunes inland; headlands and islands out to sea.
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const ring = (poly: Vec2[] | undefined) => (r: number) => (a: number) => !!poly && pointInPoly(cx + Math.sin(a) * r, cz - Math.cos(a) * r, poly);
  // Thousands of tests at load: the coarse outline for finding the coast, the full one only where
  // a headland's cliff must stand exactly at the water's edge.
  const inSea = ring(sea?.coarse ?? sea?.polygon);
  const inSeaFine = ring(sea?.polygon);
  const seaAt = (a: number) => {
    if (!sea) return 0;
    let hits = 0;
    for (const r of [900, 1600, 2400]) if (inSea(r)(a)) hits++;
    return hits / 3;
  };
  const SEA_STEPS = 360;
  const seaMask = Array.from({ length: SEA_STEPS }, (_, i) => seaAt((i / SEA_STEPS) * Math.PI * 2));
  const seaSmooth = (a: number) => {
    const f = (((a / (Math.PI * 2)) % 1) + 1) % 1 * SEA_STEPS;
    let s = 0;
    let w = 0;
    for (let k = -8; k <= 8; k++) {
      const wk = 1 - Math.abs(k) / 9;
      s += seaMask[(Math.floor(f) + k + SEA_STEPS) % SEA_STEPS] * wk;
      w += wk;
    }
    return s / w;
  };
  const layers: LayerDef[] = [
    {
      kind: 'ring', segments: 1024, haze: 0.74, tint: [0.1, 0.11, 0.07],
      profile: (a) => {
        const s = seaSmooth(a);
        const land = 0.9 + 0.8 * fbm(n1, a, 3, 4);
        return { el: land * (1 - s) - 0.4 * s };
      },
    },
    {
      kind: 'ring', segments: 1024, haze: 0.55, tint: [0.12, 0.12, 0.07],
      profile: (a) => {
        const s = seaSmooth(a);
        // Low dunes inland, dropping away where the sea opens.
        const dunes = 0.35 + 0.35 * fbm(n3, a, 6, 3);
        return { el: dunes * (1 - s) - 0.4 * s };
      },
    },
  ];
  if (!sea) return layers;
  const rng = createRng(hashSeed(seed, 'headlands'));
  const strips: Strip[] = [];
  const jag = (a: number) => fbm(n3, a, 40, 3);
  // Where the coast runs off to the horizon, a headland ends the land in a sea cliff.
  for (const t of coastTurns(inSea(COAST_R))) {
    const r = COAST_R * rng.range(0.85, 1.15);
    // Find the same turn at this headland's own distance, so its cliff stands in the water.
    const at = refineTurn(inSeaFine(r), t.at, t.sea) ?? t.at;
    const hd: Headland = { at, sea: t.sea, r, h: rng.range(38, 78), top: rng.range(2, 5), slope: rng.range(6, 11), out: rng.range(0.6, 2) };
    const lo = -hd.top - hd.slope + hd.out;
    const hi = (hd.h / r / DEG) * 0.45 + hd.out;
    strips.push({ r, a0: at + Math.min(lo * hd.sea, hi * hd.sea) * DEG, a1: at + Math.max(lo * hd.sea, hi * hd.sea) * DEG, col: (a) => headlandAt(hd, a, jag) });
  }
  // Out in open water, a few islands and sea stacks.
  const want = rng.int(4);
  for (let tries = 0, made = 0; tries < 40 && made < want; tries++) {
    const stack = rng.next() < 0.35;
    const r = rng.range(1400, 2300);
    const h = stack ? rng.range(14, 32) : rng.range(8, 30);
    const widthM = stack ? h * rng.range(0.4, 0.8) : rng.range(90, 420);
    const is: Island = { at: rng.next() * Math.PI * 2, r, h, w: widthM / 2 / r / DEG, crown: rng.range(-1, 1), stack };
    const margin = is.w + 1.5;
    let open = true;
    for (let k = -4; k <= 4 && open; k++) {
      const a = is.at + ((k / 4) * margin) * DEG;
      if (!inSea(r - 200)(a) || !inSea(r)(a) || !inSea(r + 200)(a)) open = false;
    }
    if (!open) continue;
    made++;
    strips.push({ r, a0: is.at - is.w * DEG, a1: is.at + is.w * DEG, col: (a) => islandAt(is, a, jag) });
  }
  if (strips.length) {
    layers.push({
      kind: 'world', strips, cx, cz, sea: sea.level, mode: 1,
      tint: [0.26, 0.24, 0.2], cap: [0.075, 0.088, 0.05], talus: [0.09, 0.1, 0.055], beds: 0.35, bedRef: 60,
    });
  }
  return layers;
}

/** The azimuth near `near` where this ring crosses from land to sea on the given side, if any. */
function refineTurn(inSea: (a: number) => boolean, near: number, seaSide: number): number | null {
  const step = 0.1 * DEG;
  for (let k = 0; k <= 80; k++) {
    for (const s of k === 0 ? [1] : [1, -1]) {
      const a = near + s * k * step;
      const s0 = inSea(a - step / 2);
      const s1 = inSea(a + step / 2);
      if (s0 !== s1 && (s1 ? 1 : -1) === seaSide) return a;
    }
  }
  return null;
}

const VERTEX = /* glsl */ `
attribute vec2 aDir;   // azimuth (heading), elevation (radians); world layers use position
attribute float aTop;  // 1 on the ridgeline, 0 at the base
attribute vec4 aForm;  // landform top, cliff fraction, facing, cap line
attribute vec4 aForm2; // bench band low and high (fractions), degrees along the landform, front form's top
attribute vec4 aForm3; // the same two for a lower form standing in front
attribute vec4 aForm4; // the front form's bench band and degrees; w: the wall's facing below a bench, or a coast form's mist
attribute float aFrontLo; // the front form's own facing below its bench
uniform float uDepth;
varying vec3 vDir;
varying float vTop;
varying vec4 vForm;
varying vec4 vForm2;
varying vec4 vForm3;
varying vec4 vForm4;
varying float vFrontLo;
varying float vY;
void main() {
	vTop = aTop;
	vForm = aForm;
	vForm2 = aForm2;
	vForm3 = aForm3;
	vForm4 = aForm4;
	vFrontLo = aFrontLo;
#ifdef WORLD
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	// Not normalized: the fragment needs the distance for the haze.
	vDir = wp.xyz - cameraPosition;
	vY = wp.y;
	gl_Position = projectionMatrix * viewMatrix * wp;
#else
	float c = cos( aDir.y );
	vec3 d = vec3( sin( aDir.x ) * c, sin( aDir.y ), - cos( aDir.x ) * c );
	vDir = d;
	vY = 0.0;
	vec4 p = projectionMatrix * viewMatrix * vec4( cameraPosition + d * 1000.0, 1.0 );
	// At infinity, just in front of the sky dome's depth; nearer layers a few depth steps nearer.
	p.z = p.w * uDepth;
	gl_Position = p;
#endif
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uFogColor;
uniform vec3 uInscatter;
uniform vec4 uSun;      // horizontal sun direction x, z, inscatter exponent, sun up 0..1
uniform vec3 uSunDir;   // unit vector toward the sun
uniform vec3 uTint;     // albedo of the far slopes (rock layers: the cliff)
uniform vec3 uCap;
uniform vec3 uTalus;
uniform vec3 uSunIrr;   // sun color times irradiance
uniform float uHaze;
uniform float uMode;
uniform vec4 uFloor;    // rock layers: albedo of the plain below the horizon, and its haze
uniform float uBeds;    // contrast of the sandstone beds, 0..1
uniform float uSea;     // world layers: sea level
uniform vec4 uFogK;     // world layers: haze density (sea scale), height falloff, base height, 1 for height fog
uniform vec2 uCurtain;  // world layers: the sea's distance curtain
varying vec3 vDir;
varying float vTop;
varying vec4 vForm;
varying vec4 vForm2;
varying vec4 vForm3;
varying vec4 vForm4;
varying float vFrontLo;
varying float vY;
uniform float uBedRef;  // height the beds are counted against: one sequence of beds for the layer

float aceHash( float x ) {
	return fract( sin( x * 127.1 + 3.7 ) * 43758.5453 );
}
float aceNoise1( float x ) {
	float i = floor( x );
	float f = fract( x );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( aceHash( i ), aceHash( i + 1.0 ), f );
}
float aceNoise2( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	float a = aceHash( i.x + i.y * 57.0 );
	float b = aceHash( i.x + 1.0 + i.y * 57.0 );
	float c = aceHash( i.x + ( i.y + 1.0 ) * 57.0 );
	float d = aceHash( i.x + 1.0 + ( i.y + 1.0 ) * 57.0 );
	return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}

void main() {
#ifdef WORLD
	vec3 dir = normalize( vDir );
#else
	vec3 dir = vDir;
#endif
	vec2 hz = normalize( dir.xz + 1e-6 );
	vec3 fogC = uFogColor + uInscatter * pow( max( dot( hz, uSun.xy ), 0.0 ), uSun.z );
	float sunUp = clamp( uSun.w, 0.0, 1.0 );
	vec3 c;
#ifndef WORLD
	if ( uMode < 0.5 ) {
		// Haze is total at and below the horizon, where the fogged terrain meets it.
		float haze = mix( 1.0, uHaze, smoothstep( -0.002, 0.02, vDir.y ) * smoothstep( 0.0, 0.5, vTop ) );
		// Lit like distant ground: a share of the sun plus sky light about as bright as the horizon.
		vec3 lightIn = uSunIrr * ( 0.25 + 0.35 * max( dot( hz, uSun.xy ), 0.0 ) ) * sunUp + uFogColor * 2.2;
		c = mix( uTint * lightIn * 0.3183, fogC, haze );
		gl_FragColor = vec4( c, 1.0 );
		return;
	}
	// Below the horizon the plain runs on past the end of the ground mesh, in the same haze.
	vec3 floorC = mix( uFloor.rgb * ( uSunIrr * max( uSunDir.y, 0.0 ) * sunUp + uFogColor * 1.7 ) * 0.3183, fogC, uFloor.w );
	if ( vDir.y < -0.0012 ) {
		gl_FragColor = vec4( floorC, 1.0 );
		return;
	}
	float el = asin( clamp( vDir.y, -1.0, 1.0 ) );
	float haze = uHaze;
#else
	// Meters above the sea, and the sea's own haze at this distance, as the water computes it.
	float el = vY - uSea;
	float dist = length( vDir );
	float depth;
	if ( uFogK.w > 0.5 ) {
		float rise = clamp( uFogK.y * vDir.y, - 30.0, 30.0 );
		depth = uFogK.x * dist * exp( clamp( - uFogK.y * ( cameraPosition.y - uFogK.z ), - 30.0, 30.0 ) );
		depth *= abs( rise ) > 1e-4 ? ( 1.0 - exp( - rise ) ) / rise : 1.0;
		depth += 4.0 * smoothstep( uCurtain.x, uCurtain.y, length( vDir.xz ) );
	} else {
		depth = uFogK.x * uFogK.x * dist * dist;
	}
	float haze = 1.0 - exp( - depth );
#endif
	// Below the top of a lower form standing in front, the face is that form's.
	float lower = step( el / max( vForm.x, 1e-4 ), vForm2.w );
	vec4 formA = mix( vForm, vForm3, lower );
	vec3 formB = mix( vForm2.xyz, vForm4.xyz, lower );
	float top = max( formA.x, 1e-4 );
	float f = el / top;
	float cliffAt = formA.y;
	float capAt = formA.w;
	float u = formB.z;
	bool benched = formB.y > formB.x + 0.002;
#ifdef WORLD
	float faceK = formA.z;
#else
	// Below a bench the lower wall keeps its own facing: a shoulder faces front even where the
	// upper cliff above it turns to its end.
	// A front form keeps its own: its face jumps where its upper wall gives way to its bench, and
	// that jump drawn below the bench as well was a one-pixel stripe down the rock.
	float faceK = benched ? mix( mix( vForm4.w, vFrontLo, lower ), formA.z, smoothstep( formB.y - 0.01, formB.y + 0.04, f ) ) : formA.z;
#endif
	// Texture runs along the landform, so it stays on the rock as the camera moves.
	float az = u * 0.017453;
	vec2 tang = vec2( - hz.y, hz.x );
	// A bench: softer beds between two cliffs weather back to a slope, lit from above like talus.
	// Its edges wander a little and are soft, so it never draws a ruled line across the wall.
	float bw = ( aceNoise1( az * 40.0 + 13.0 ) - 0.5 ) * 0.03;
	float benchK = benched
		? smoothstep( formB.x - 0.035, formB.x + 0.02, f + bw ) * ( 1.0 - smoothstep( formB.y - 0.025, formB.y + 0.02, f + bw ) )
		: 0.0;
	// The wall turns gently toward or away from the sun over broad faces that break up with
	// height, not in broad full-height stripes (corrugated sheet) or blotches (camouflage).
	// (Joints narrower than a pixel at this distance are left out: they only alias to dots.)
	float turn = ( aceNoise2( vec2( az * 20.0 + 4.0, f * 1.2 ) ) - 0.5 ) * 0.6;
	// The cliff's foot is buried unevenly in its talus, not cut along a level line.
	float footAt = cliffAt + ( aceNoise1( az * 25.0 + 7.0 ) - 0.5 ) * 0.08 * step( 0.001, cliffAt );
	float cliffK = smoothstep( footAt - 0.03, footAt + 0.06, f );
	float wallK = cliffK * ( 1.0 - benchK );
	// Flutes: shallow grooves run down from the rim, each its own length, so a wall reads as carved.
	float fu = u * 4.0;
	float flute = aceNoise1( fu + 0.3 ) - aceNoise1( fu - 0.3 );
	float fl = 0.08 + 0.35 * aceHash( floor( fu ) + 17.0 );
	float fluteK = smoothstep( capAt - fl - 0.12, capAt - 0.02, f ) * wallK;
	// Buttresses wander and taper with height, so where a face turns out of the sun the shadow's
	// edge runs ragged down the wall instead of as one straight vertical line.
	float wander = ( aceNoise2( vec2( u * 0.9 + 3.0, f * 3.5 ) ) - 0.5 ) * 0.9;
	// Bounded, so no one face turns fully edge-on and fills tens of pixels with flat shadow.
	float slant = clamp( faceK * 2.2 + ( turn * 0.6 + wander ) * cliffK + flute * 0.5 * fluteK, - 2.4, 2.4 );
	vec2 nH = normalize( - hz + tang * slant );
	float talusK = 1.0 - wallK;
	// Talus fans out in ribs and gullies that run down from the cliff's foot.
	vec2 nT = normalize( nH + tang * ( aceNoise1( u * 2.4 + 40.0 ) - 0.5 ) * 0.6 );
	nH = normalize( mix( nH, nT, talusK ) );
	vec3 n = normalize( mix( vec3( nH.x, 0.0, nH.y ), vec3( nH.x * 0.55, 0.85, nH.y * 0.55 ), talusK ) );
#ifdef WORLD
	float lambert = max( dot( n, uSunDir ), 0.0 );
#else
	// A far wall is many unresolved facets, so its light falls off softly toward the terminator
	// instead of switching where its mean facing turns from the sun.
	float lambert = max( dot( n, uSunDir ) + 0.3, 0.0 ) / 1.3;
	lambert *= lambert;
#endif
	float recess = 1.0 - 0.1 * smoothstep( 0.35, 0.1, aceNoise1( az * 90.0 ) ) * cliffK;
	// Grooves hold shadow at their bottoms.
	recess *= 1.0 - 0.12 * fluteK * smoothstep( 0.1, 0.35, - flute * sign( dot( tang, uSunDir.xz ) + 1e-4 ) );
	// Beds: horizontal layers of uneven thickness that wander a little in height, each a little
	// redder, paler, or darker, some the pale sandstone of the caprock, with a recessed parting
	// between them. They, not the buttresses, should carry the wall's pattern.
	// Beds run level across the whole layer, so neighboring buttes show the same strata.
	float fw = el / uBedRef + ( aceNoise1( az * 9.0 ) - 0.5 ) * 0.03;
	float fb = fw * 9.0 + 0.8 * sin( fw * 17.0 + 1.3 );
	float bi = floor( fb );
	float bh = aceHash( bi + 31.0 );
	float parting = 1.0 - 0.1 * uBeds * ( 1.0 - smoothstep( 0.0, 0.08 + fwidth( fb ), fract( fb ) ) );
	// A bed's color comes and goes along the wall, as lenses of sandstone do, not as a painted band.
	float lens = 0.55 + 0.45 * aceNoise2( vec2( az * 7.0, bi * 1.7 ) );
	// The upper cliff is massive sandstone; the banded beds show most in the slopes and benches.
	lens *= formB.y > formB.x + 0.002 ? mix( 1.0, 0.45, smoothstep( formB.y, formB.y + 0.05, f ) ) : 1.0;
	vec3 wall = uTint * mix( vec3( 1.0 ), mix( vec3( 0.74, 0.77, 0.84 ), vec3( 1.15, 1.06, 0.95 ), bh ), uBeds * lens );
	wall = mix( wall, uCap, step( 0.8, aceHash( bi + 7.0 ) ) * 0.45 * uBeds * lens );
	// Walls darken toward their foot; varnish streaks run down from the rim here and there.
	wall *= 0.82 + 0.22 * smoothstep( cliffAt, 1.0, f );
	float streak = smoothstep( 0.62, 0.92, aceNoise1( az * 120.0 ) ) * smoothstep( cliffAt, 1.0, f );
	wall *= 1.0 - 0.1 * streak;
	vec3 alb = mix( wall, uCap * ( 0.92 + 0.16 * bh ), smoothstep( capAt - 0.02, capAt + 0.02, f ) );
	vec3 talusC = uTalus * mix( vec3( 1.0 ), mix( vec3( 0.85, 0.85, 0.95 ), vec3( 1.15, 1.08, 1.0 ), aceHash( floor( f * 16.0 ) + 5.0 ) ), uBeds );
	// The bench's slope keeps a trace of its beds' color under the scree.
	talusC = mix( talusC, mix( uTalus, wall, 0.45 ) * 1.1, benchK );
	alb = mix( alb, talusC, talusK ) * parting * recess;
#ifdef WORLD
	// Over the land the foot runs into the plain's own color, so where the near ground's far edge
	// hides it the join is soft, not a ruled line under a cut-out.
	alb = mix( alb, uFloor.rgb, vForm4.w * ( 1.0 - smoothstep( 0.0, max( vForm.x, 1.0 ) * 0.45, el ) ) );
	// The waterline: rock dark and wet a little above the sea, with a trace of surf at its foot.
	alb *= 1.0 - 0.4 * ( 1.0 - smoothstep( 0.0, 2.5, el ) );
	alb = mix( alb, vec3( 0.55, 0.58, 0.58 ), 0.4 * ( 1.0 - smoothstep( 0.2, 1.4, el ) ) * smoothstep( -0.6, 0.1, el ) );
#endif
#ifdef WORLD
	// Sky light falls off on walls that face away from the open sky.
	vec3 lightIn = uSunIrr * lambert * sunUp + uFogColor * ( 1.0 + 0.7 * n.y );
#else
	// Shade on red rock is lit by the open sky and by the sunlit plain below it, so a wall turned
	// from the sun stays warm and lifted, never black.
	vec3 bounce = uFloor.rgb * uSunIrr * ( max( uSunDir.y, 0.0 ) * sunUp * 0.6 * ( 1.0 - n.y ) );
	vec3 lightIn = uSunIrr * lambert * sunUp + uFogColor * ( 2.2 + 0.5 * n.y ) + bounce;
#endif
	c = mix( alb * lightIn * 0.3183, fogC, haze );
#ifndef WORLD
	c = mix( floorC, c, smoothstep( -0.0012, 0.0012, vDir.y ) );
#endif
	gl_FragColor = vec4( c, 1.0 );
}
`;

export interface BackdropView {
  object: Mesh[];
  update(): void;
  dispose(): void;
}

/**
 * Per-vertex form data for column i, written to its base and top vertex alike: the winning form's
 * set, then the set of the form standing in front. Written in place: a hole load builds tens of
 * thousands of these.
 */
function writeForm(f: Float32Array[], i: number, col: Column, scale: number, world: boolean): void {
  const lo = f[4];
  lo[i * 2] = lo[i * 2 + 1] = col.front ? col.front.faceLo ?? col.front.face ?? 0 : 0;
  const fr = col.front ?? col;
  const split = col.front && col.top ? col.front.el / col.top : 0;
  const o = i * 8;
  put(f[0], o, (col.top ?? col.el) * scale, col.cliff ?? 0, col.face ?? 0, col.cap ?? 0.88);
  put(f[1], o, col.benchLo ?? 0, col.benchHi ?? 0, col.u ?? 0, split);
  put(f[2], o, (fr.top ?? fr.el) * scale, fr.cliff ?? 0, fr.face ?? 0, fr.cap ?? 0.88);
  put(f[3], o, fr.benchLo ?? 0, fr.benchHi ?? 0, fr.u ?? 0, world ? col.mist ?? 0 : col.faceLo ?? col.face ?? 0);
}

/** The same four values at o and o + 4 (a column's base and top vertex). */
function put(a: Float32Array, o: number, x: number, y: number, z: number, w: number): void {
  a[o] = a[o + 4] = x;
  a[o + 1] = a[o + 5] = y;
  a[o + 2] = a[o + 6] = z;
  a[o + 3] = a[o + 7] = w;
}

const FORM_ATTRS = ['aForm', 'aForm2', 'aForm3', 'aForm4'];

/** The four form attributes, then the front form's facing below its bench (one per vertex). */
function formArrays(count: number): Float32Array[] {
  return [...FORM_ATTRS.map(() => new Float32Array(count * 2 * 4)), new Float32Array(count * 2)];
}

function ringGeometry(L: RingLayer): BufferGeometry {
  // ringColumns' layout, without an object per vertex: a layer has thousands.
  const n = L.segments;
  const cols: Column[] = new Array(n + 1);
  let count = n + 1;
  for (let i = 0; i <= n; i++) {
    cols[i] = L.profile((i / n) * Math.PI * 2);
    if (i > 0 && formChanged(cols[i - 1], cols[i])) count++;
  }
  const dir = new Float32Array(count * 2 * 2);
  const top = new Float32Array(count * 2);
  const forms = formArrays(count);
  const below = -3 * DEG;
  const put1 = (v: number, a: number, el: number, col: Column) => {
    dir[v * 4] = a;
    dir[v * 4 + 1] = below;
    dir[v * 4 + 2] = a;
    dir[v * 4 + 3] = Math.max(-1, el) * DEG;
    top[v * 2 + 1] = 1;
    writeForm(forms, v, col, DEG, false);
  };
  let v = 0;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const col = cols[i];
    if (i > 0 && formChanged(cols[i - 1], col)) put1(v++, a, col.el, carryOn(cols[i - 1], n));
    put1(v++, a, col.el, col);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('aDir', new BufferAttribute(dir, 2));
  geo.setAttribute('aTop', new BufferAttribute(top, 1));
  FORM_ATTRS.forEach((name, k) => geo.setAttribute(name, new BufferAttribute(forms[k], 4)));
  geo.setAttribute('aFrontLo', new BufferAttribute(forms[4], 1));
  // three wants a position attribute to count vertices; the shader ignores it.
  geo.setAttribute('position', new BufferAttribute(new Float32Array(count * 2 * 3), 3));
  geo.setIndex(quadStrips([count]));
  return geo;
}

/** Each landform an arc of wall from below the waterline to its profile, all in one geometry. */
function worldGeometry(L: WorldLayer): BufferGeometry {
  const cols: { a: number; r: number; col: Column }[][] = [];
  for (const s of L.strips) {
    const n = Math.max(2, Math.ceil((s.a1 - s.a0) / DEG / STRIP_STEP));
    const run: { a: number; r: number; col: Column }[] = [];
    for (let i = 0; i <= n; i++) {
      const a = s.a0 + ((s.a1 - s.a0) * i) / n;
      run.push({ a, r: s.r, col: s.col(a) ?? { el: -1, top: 1 } });
    }
    cols.push(run);
  }
  const count = cols.reduce((k, r) => k + r.length, 0);
  const pos = new Float32Array(count * 2 * 3);
  const top = new Float32Array(count * 2);
  const forms = formArrays(count);
  let v = 0;
  for (const run of cols) {
    for (const { a, r, col } of run) {
      const x = L.cx + Math.sin(a) * r;
      const z = L.cz - Math.cos(a) * r;
      // The foot sinks under the sea so the water draws the waterline.
      const o = v * 6;
      pos[o] = pos[o + 3] = x;
      pos[o + 1] = L.sea - 8;
      // A tail lower than this is a sub-pixel sliver at a kilometer or two: under the water instead.
      pos[o + 4] = L.sea + (col.el < 1.5 ? -1 : col.el);
      pos[o + 2] = pos[o + 5] = z;
      top[v * 2 + 1] = 1;
      writeForm(forms, v, col, 1, true);
      v++;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('aTop', new BufferAttribute(top, 1));
  FORM_ATTRS.forEach((name, k) => geo.setAttribute(name, new BufferAttribute(forms[k], 4)));
  geo.setAttribute('aFrontLo', new BufferAttribute(forms[4], 1));
  // The shader ignores aDir here; three still binds it.
  geo.setAttribute('aDir', new BufferAttribute(new Float32Array(count * 2 * 2), 2));
  geo.setIndex(quadStrips(cols.map((r) => r.length)));
  geo.computeBoundingSphere();
  return geo;
}

/** Indices for runs of (base, top) vertex pairs, each run its own strip. */
function quadStrips(runs: number[]): BufferAttribute {
  let quads = 0;
  let max = 0;
  let start = 0;
  for (const len of runs) {
    if (len > 1) {
      quads += len - 1;
      max = (start + len - 2) * 2 + 3;
    }
    start += len;
  }
  // The type three's setIndex picks for a plain array with this largest index.
  const idx = max >= 65535 ? new Uint32Array(quads * 6) : new Uint16Array(quads * 6);
  let o = 0;
  start = 0;
  for (const len of runs) {
    for (let i = 0; i < len - 1; i++) {
      const b0 = (start + i) * 2;
      idx[o++] = b0;
      idx[o++] = b0 + 1;
      idx[o++] = b0 + 2;
      idx[o++] = b0 + 2;
      idx[o++] = b0 + 1;
      idx[o++] = b0 + 3;
    }
    start += len;
  }
  return new BufferAttribute(idx, 1);
}

export function createBackdrop(ace: AceRenderer, world: HoleWorld, sea: BackdropSea | null): BackdropView {
  const fogColor = new Color();
  const inscatter = new Vector3();
  const sun = new Vector4(0, -1, 8, 0);
  const sunDirU = new Vector3(0, 1, 0);
  const sunIrr = new Color();
  const fogK = new Vector4();
  const shared = {
    uFogColor: { value: fogColor },
    uInscatter: { value: inscatter },
    uSun: { value: sun },
    uSunDir: { value: sunDirU },
    uSunIrr: { value: sunIrr },
    uFogK: { value: fogK },
    uCurtain: { value: new Vector2(SEA_CURTAIN[0], SEA_CURTAIN[1]) },
  };
  const meshes: Mesh[] = [];
  const layers = layersFor(world.theme, world, sea);
  const look = THEME_GROUND[world.theme];
  const floorAlb = look.slots.off.color;
  const floor = { value: new Vector4(floorAlb[0], floorAlb[1], floorAlb[2], 0.5) };
  // The plain past the skirt sits about this far away; its haze matches the skirt's far edge.
  const floorDist = look.skirtReach + 0.5 * Math.max(world.bounds.maxX - world.bounds.minX, world.bounds.maxZ - world.bounds.minZ);
  // Farthest first, so nearer ridges draw over them.
  layers.forEach((L, li) => {
    const isWorld = L.kind === 'world';
    const geo = isWorld ? worldGeometry(L) : ringGeometry(L);
    const uniforms: Record<string, IUniform> = {
      ...shared,
      uTint: { value: new Vector3(...L.tint) },
      uCap: { value: new Vector3(...(L.cap ?? L.tint)) },
      uTalus: { value: new Vector3(...(L.talus ?? L.tint)) },
      uHaze: { value: isWorld ? 0 : L.haze },
      uMode: { value: L.mode ?? 0 },
      uFloor: floor,
      uBeds: { value: L.beds ?? 1 },
      uBedRef: { value: (L.bedRef ?? 1) * (isWorld ? 1 : DEG) },
      uSea: { value: isWorld ? L.sea : 0 },
      uDepth: { value: 1 - (2 + 3 * li) * 1e-6 },
    };
    // Drawn after the sky (transparent pass). Layers at infinity write no depth, so ambient
    // occlusion treats them as sky and nearer layers cover farther ones; rock standing in the sea
    // writes its real depth, so the water in front of it covers its foot and the water behind it
    // stays hidden.
    const mat = new ShaderMaterial({
      uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, fog: false,
      transparent: true, blending: NoBlending, depthWrite: isWorld, side: DoubleSide,
      defines: isWorld ? { WORLD: '' } : {},
    });
    mat.name = `ace-backdrop-${li}`;
    const mesh = new Mesh(geo, mat);
    mesh.name = `ace-backdrop-${li}`;
    mesh.frustumCulled = isWorld;
    mesh.raycast = () => {};
    mesh.renderOrder = -10 + li;
    meshes.push(mesh);
  });

  const fogUniforms = UniformsLib.fog as unknown as Record<string, IUniform<{ x: number; y: number; z: number; w?: number }>>;
  const sunDir = new Vector3();
  const tmp = new Color();
  const update = () => {
    ace.fogColor(fogColor);
    const density = (ace.scene.fog as { density?: number } | null)?.density ?? 0;
    // Out to sea the water itself runs to the horizon; only the desert plain continues past the skirt.
    floor.value.w = world.theme === 'desert' ? 1 - Math.exp(-density * look.fogScale * floorDist) : 1;
    const fh = fogUniforms.aceFogHeight?.value;
    fogK.set(density * look.fogScale, fh?.x ?? 0, fh?.y ?? 0, (fh?.w ?? 0) > 0 ? 1 : 0);
    ace.sunColor(sunIrr).multiplyScalar(ace.sunIntensity());
    const sd = ace.sunDirection();
    sunDirU.set(sd.x, sd.y, sd.z).normalize();
    const live = fogUniforms.aceFogSun?.value;
    const ins = fogUniforms.aceFogInscatter?.value;
    const up = Math.max(0, Math.min(1, sd.y * 4));
    if (live && ins) {
      sun.set(live.x, live.z, live.w ?? 8, up);
      inscatter.set(ins.x, ins.y, ins.z);
    } else {
      sunDir.set(sd.x, 0, sd.z).normalize();
      ace.fogColorToward({ x: sunDir.x, y: 0, z: sunDir.z }, tmp);
      sun.set(sunDir.x, sunDir.z, 8, up);
      inscatter.set(tmp.r - fogColor.r, tmp.g - fogColor.g, tmp.b - fogColor.b);
    }
  };
  update();

  return {
    object: meshes,
    update,
    dispose() {
      for (const m of meshes) {
        m.geometry.dispose();
        (m.material as ShaderMaterial).dispose();
      }
    },
  };
}
