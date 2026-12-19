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
 *
 * The town and the moor are one mesh each, also at infinity: a city's faces (walls with windows,
 * slate roofs, a spire, a works chimney) and tree lines over the park, or ranges of bare mountains
 * with a loch in a glen. Pieces are drawn far first, so nearer ones cover them.
 */
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, NoBlending, ShaderMaterial, UniformsLib, Vector2, Vector3, Vector4, type IUniform } from 'three';
import { createNoise2D } from '../../core/noise';
import { createRng, hashSeed } from '../../core/rng';
import type { HoleWorld, ThemeId, TimeOfDayId, Vec2 } from '../../core/types';
import type { AceRenderer } from '../renderer';
import {
  DEG, carryOn, coastTurns, fbm, formChanged, headlandAt, islandAt, makeMesas, makeMoor, makeTown, mesaColumn, pointInPoly, ringNoise,
  type Column, type FarItem, type Headland, type Island,
} from './backdropForms';
import { THEME_GROUND } from './layers';
// The sea's distance curtain, as the water draws it: landforms in the sea take the same haze.
import { BANK_DIP_END, BANK_DIP_MAX, BANK_DIRS, SEA_CURTAIN, type FarMirror } from './water';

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
  // The town and the moor draw their far world as one mesh of their own (farScenery).
  if (theme === 'urban' || theme === 'highlands') return [];
  const seed = hashSeed(world.courseId, world.number, 'backdrop');
  const n1 = ringNoise(hashSeed(seed, 1));
  const n2 = ringNoise(hashSeed(seed, 2));
  const n3 = ringNoise(hashSeed(seed, 3));
  const n4 = ringNoise(hashSeed(seed, 4));
  // The oak grove looks out on the same wooded valley hills as the forest.
  if (theme === 'forest' || theme === 'savanna') {
    // Round the grove, nearer than the hills: the creek woods, a wall of broadleaf crowns in full
    // leaf, lumpy and uneven, standing over the fields.
    const woods: LayerDef[] = theme !== 'savanna' ? [] : [{
      kind: 'ring', segments: 4096, haze: 0.2, tint: [0.045, 0.085, 0.03],
      profile: (a) => ({ el: 3.3 + 1.3 * fbm(n1, a, 5.5, 3) + 0.75 * Math.abs(fbm(n2, a, 64, 2)) + 0.3 * Math.abs(fbm(n3, a, 240, 2)) }),
    }];
    return [
      { kind: 'ring', segments: 512, haze: 0.8, tint: [0.07, 0.09, 0.08], profile: (a) => ({ el: 4.2 + 2.6 * fbm(n1, a, 2.2, 4) }) },
      { kind: 'ring', segments: 768, haze: 0.64, tint: [0.05, 0.07, 0.05], profile: (a) => ({ el: 2.6 + 1.9 * fbm(n2, a, 3.1, 4) }) },
      {
        kind: 'ring', segments: 6144, haze: 0.46, tint: [0.035, 0.055, 0.035],
        profile: (a) => {
          const ridge = 1.0 + 0.9 * fbm(n3, a, 4.5, 3);
          // Conifer crowns along the near ridge, in uneven stands: unevenly spaced, each its own
          // width, height, and taper, neighbors overlapping, so no row of like triangles shows.
          const x = a * 140 + 0.9 * fbm(n4, a, 33, 2);
          const cell = Math.floor(x);
          const stand = Math.max(0, 0.35 + fbm(n4, a, 14, 2));
          let crown = 0;
          for (let k = cell - 1; k <= cell + 1; k++) {
            const r1 = 0.5 + 0.5 * n4(k * 0.71, 2.1);
            const r2 = 0.5 + 0.5 * n4(k * 0.53, 7.3);
            const r3 = 0.5 + 0.5 * n4(k * 0.37, 11.9);
            const t = Math.abs(x - (k + 0.5 + (r2 - 0.5) * 0.6)) / (0.3 + 0.5 * r3);
            if (t >= 1) continue;
            // A narrow top over fuller lower boughs; some crowns blunt, some spired.
            const shape = Math.pow(1 - t, 0.8 + 0.9 * r2);
            crown = Math.max(crown, shape * (0.12 + 0.8 * r1 * r1));
          }
          return { el: ridge + crown * Math.min(1, stand * 1.6) };
        },
      },
      ...woods,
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
#ifdef STAND
uniform vec4 uCover;   // where the ground skirt ends (min x, min z, max x, max z)
uniform vec2 uStand;   // the ground's base height, the eye height the layers were drawn for (m)
#endif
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
#ifdef STAND
	// Standing on the ground where its skirt ends, at the height that keeps the drawn angles from a
	// standing eye: a camera higher up looks down on their feet instead of on a plain under them.
	vec2 h = vec2( sin( aDir.x ), - cos( aDir.x ) );
	vec2 hs = vec2( abs( h.x ) < 1e-4 ? 1e-4 : h.x, abs( h.y ) < 1e-4 ? 1e-4 : h.y );
	vec2 t = max( ( uCover.xy - cameraPosition.xz ) / hs, ( uCover.zw - cameraPosition.xz ) / hs );
	float R = max( min( t.x, t.y ), 100.0 );
	float Rp = min( R, 3900.0 );
	float y = uStand.x + uStand.y + tan( aDir.y ) * R;
	vec4 p = projectionMatrix * viewMatrix * vec4( cameraPosition.x + h.x * Rp, cameraPosition.y + ( y - cameraPosition.y ) * ( Rp / R ), cameraPosition.z + h.y * Rp, 1.0 );
#else
	vec4 p = projectionMatrix * viewMatrix * vec4( cameraPosition + d * 1000.0, 1.0 );
	// At infinity, just in front of the sky dome's depth; nearer layers a few depth steps nearer.
	p.z = p.w * uDepth;
#endif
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

/* ───────────────────── The town and the moor ───────────────────── */

const FAR_VERTEX = /* glsl */ `
attribute vec2 aDir;  // azimuth (heading), elevation (radians)
attribute vec2 aUV;   // pieces: meters along the face and up it; strips: degrees along, the column's top (degrees)
attribute vec4 aFace; // pieces: normal heading, normal tilt; strips: facing, loch; then distance (m), kind
attribute vec4 aAlb;  // albedo, seed
attribute vec4 aWin;  // pieces: storey, bay, window shares (or soot start); hills: the ridge in front, the layer's peak
attribute vec2 aRows; // pieces: window rows run between these heights (m)
uniform vec4 uCover;  // the hole's bounds grown by a margin (min x, min z, max x, max z): nothing far stands inside
uniform vec2 uSkirt;  // the ground's base height, and the eye height the pieces were drawn for (m)
#ifdef TOWN
uniform vec2 uMirrorEye;                // the water mirror's pass: the eye's height over the water (0 in the view), the water's level
uniform float uBank[ ${BANK_DIRS} ];    // one over the distance to the ponds' far bank, by heading
#endif
varying vec3 vDir;
varying vec2 vUV;
varying vec4 vFace;
varying vec4 vAlb;
varying vec4 vWin;
varying vec2 vRows;
varying vec2 vRay;    // meters to this point, and how far it stands above (+) or below the eye
void main() {
	vUV = aUV;
	vFace = aFace;
	vAlb = aAlb;
	vWin = aWin;
	vRows = aRows;
	float c = cos( aDir.y );
	vec3 d = vec3( sin( aDir.x ) * c, sin( aDir.y ), - cos( aDir.x ) * c );
	// Shading keeps the angles each piece was drawn at.
	vDir = d;
	// Each piece stands on the ground at its own distance, or past the hole's edge if that is
	// farther, at the height that puts it at its drawn angle from a standing eye. The ground in front
	// hides its foot and it hides the ground behind it; a camera higher up looks down on it.
	vec2 h = vec2( sin( aDir.x ), - cos( aDir.x ) );
	vec2 hs = vec2( abs( h.x ) < 1e-4 ? 1e-4 : h.x, abs( h.y ) < 1e-4 ? 1e-4 : h.y );
	vec2 t = max( ( uCover.xy - cameraPosition.xz ) / hs, ( uCover.zw - cameraPosition.xz ) / hs );
	float R = max( aFace.z, min( t.x, t.y ) );
	// Inside the far plane; the angle from the eye is kept, so only the drop from a high camera changes a little.
	float Rp = min( R, 3800.0 );
	float y = uSkirt.x + uSkirt.y + tan( aDir.y ) * R;
	vRay = vec2( length( vec2( R, y - cameraPosition.y ) ), y - cameraPosition.y );
#ifdef TOWN
	// In the water's mirror a pond's far bank would hide the park's trees and the town's feet, which
	// stand close behind it (water.ts, FarMirror): there the town is raised by what the bank hides,
	// and not at all once the eye looks well down on the bank. Its haze stays the view's.
	if ( uMirrorEye.x > 0.0 ) {
		float u = fract( aDir.x / 6.2831853 ) * ${BANK_DIRS}.0;
		int i = min( int( u ), ${BANK_DIRS - 1} );
		float inv = mix( uBank[ i ], uBank[ ( i + 1 ) % ${BANK_DIRS} ], u - float( i ) );
		float dip = uMirrorEye.x * inv;
		y += max( 0.0, uMirrorEye.y - uSkirt.x + R * dip - uMirrorEye.x ) * ( 1.0 - smoothstep( ${BANK_DIP_MAX}, ${BANK_DIP_END}, dip ) ) * step( 1e-6, inv );
	}
#endif
	vec3 wp = vec3( cameraPosition.x + h.x * Rp, cameraPosition.y + ( y - cameraPosition.y ) * ( Rp / R ), cameraPosition.z + h.y * Rp );
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
}
`;

const FAR_FRAGMENT = /* glsl */ `
uniform vec3 uFogColor;
uniform vec3 uInscatter;
uniform vec4 uSun;      // horizontal sun direction x, z, inscatter exponent, sun up 0..1
uniform vec3 uSunDir;
uniform vec3 uSunIrr;
uniform vec2 uHazeK;    // optical depth: a base, and a share of the ground's own haze along the ray
uniform vec4 uFogK;     // the ground's haze: density (its scale applied), height falloff, base height, 1 for height fog
uniform vec3 uLit;      // a lit window's radiance
uniform float uLitShare;
uniform float uMist;    // mist lying in the glens, 0..1
uniform vec2 uCloud;    // cloud base (m above the moor) and how much it hides
varying vec3 vDir;
varying vec2 vUV;
varying vec4 vFace;
varying vec4 vAlb;
varying vec4 vWin;
varying vec2 vRows;
varying vec2 vRay;

// Integer hashes: steady at the large coordinates a whole horizon reaches.
uint aceIh( uint x ) {
	x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
	return x;
}
float aceH1( float x, uint s ) {
	return float( aceIh( uint( int( floor( x ) ) + 1048576 ) ^ aceIh( s ) ) ) * ( 1.0 / 4294967295.0 );
}
float aceH2( vec2 p, uint s ) {
	return float( aceIh( uint( int( floor( p.x ) ) + 1048576 ) ^ aceIh( uint( int( floor( p.y ) ) + 1048576 ) ^ aceIh( s ) ) ) ) * ( 1.0 / 4294967295.0 );
}
float aceN1( float x, uint s ) {
	float i = floor( x );
	float f = fract( x );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( aceH1( i, s ), aceH1( i + 1.0, s ), f );
}
float aceN2( vec2 p, uint s ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( aceH2( i, s ), aceH2( i + vec2( 1.0, 0.0 ), s ), f.x ), mix( aceH2( i + vec2( 0.0, 1.0 ), s ), aceH2( i + vec2( 1.0 ), s ), f.x ), f.y );
}
// Noise around the horizon closes on itself: a whole number of cells in a turn, so north has no seam.
float aceN2L( vec2 p, float n, uint s ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	float x0 = mod( i.x, n );
	float x1 = mod( i.x + 1.0, n );
	return mix( mix( aceH2( vec2( x0, i.y ), s ), aceH2( vec2( x1, i.y ), s ), f.x ), mix( aceH2( vec2( x0, i.y + 1.0 ), s ), aceH2( vec2( x1, i.y + 1.0 ), s ), f.x ), f.y );
}
// Cells of about 'cell' meters along the horizon at this strip's distance, shifted 'dx' meters;
// y is the other coordinate, already in cells.
float aceWN( float cell, float dx, float y, uint s ) {
	float n = max( 1.0, floor( 6.2831853 * vFace.z / cell + 0.5 ) );
	return aceN2L( vec2( vUV.x / 360.0 * n + dx / cell, y ), n, s );
}
// A pulse train (share w of each unit, centered), box-filtered over a pixel, so rows of windows
// fade to their mean tone with distance instead of shimmering.
float acePulseInt( float x, float w ) {
	return floor( x ) * w + clamp( fract( x ) - 0.5 * ( 1.0 - w ), 0.0, w );
}
float acePulse( float x, float w, float fw ) {
	return ( acePulseInt( x + 0.5 * fw, w ) - acePulseInt( x - 0.5 * fw, w ) ) / fw;
}
float aceFstep( float edge, float x, float fw ) {
	return clamp( ( x - edge ) / fw + 0.5, 0.0, 1.0 );
}

void main() {
	vec3 dir = normalize( vDir );
	vec2 hz = normalize( dir.xz + 1e-6 );
	vec2 tang = vec2( - hz.y, hz.x );
	vec3 fogC = uFogColor + uInscatter * pow( max( dot( hz, uSun.xy ), 0.0 ), uSun.z );
	float sunUp = clamp( uSun.w, 0.0, 1.0 );
	float kind = vFace.w;
	float dist = vFace.z;
	uint seed = uint( vAlb.w * 65535.0 + 0.5 );
	float elDeg = degrees( asin( clamp( dir.y, - 1.0, 1.0 ) ) );
	// The ground's own haze along the ray to this point (its height fog), so a foot
	// standing on the ground takes the haze of the ground just in front of it, and the air thins up
	// a mountain's flank.
	float tau = uFogK.x * vRay.x;
	if ( uFogK.w > 0.5 ) {
		float rise = clamp( uFogK.y * vRay.y, - 30.0, 30.0 );
		tau *= exp( clamp( - uFogK.y * ( cameraPosition.y - uFogK.z ), - 30.0, 30.0 ) ) * ( abs( rise ) > 1e-4 ? ( 1.0 - exp( - rise ) ) / rise : 1.0 );
	}
	tau = uHazeK.x + uHazeK.y * tau;
	vec3 c;
#ifdef TOWN
	if ( kind < 2.5 ) {
		float h = vFace.x;
		float e = vFace.y;
		vec3 n = vec3( sin( h ) * cos( e ), sin( e ), - cos( h ) * cos( e ) );
		vec2 uv = vUV;
		vec3 alb = vAlb.rgb;
		float lam = max( dot( n, uSunDir ), 0.0 );
		// Sky light, and the sunlit ground and street below bouncing onto walls.
		vec3 light = uSunIrr * lam * sunUp + uFogColor * ( 1.5 + 1.1 * n.y ) + uSunIrr * max( uSunDir.y, 0.0 ) * sunUp * 0.06 * ( 1.0 - n.y );
		if ( kind > 1.5 ) {
			// Slate: courses of a slightly different tone, weathered in patches.
			alb *= 0.82 + 0.3 * aceN2( uv * vec2( 0.25, 0.9 ), seed + 7u ) + 0.08 * ( aceN1( uv.y * 3.0, seed + 9u ) - 0.5 );
			c = alb * light * 0.3183;
		} else {
			// Brick and stone: each house its own batch, mottled.
			alb *= 0.88 + 0.16 * aceN2( uv * vec2( 0.5, 0.8 ), seed ) + 0.1 * ( aceH1( uv.x / max( vWin.y * 2.0, 1.0 ), seed + 3u ) - 0.5 );
			if ( vWin.x < 0.5 && vWin.y > 0.0 ) alb *= 1.0 - 0.6 * smoothstep( vWin.y - 3.0, vWin.y + 4.0, uv.y );
			// Walls darken toward their foot, where the street's grime is.
			alb *= 0.8 + 0.2 * smoothstep( 0.0, 12.0, uv.y );
			c = alb * light * 0.3183;
			if ( kind < 0.5 ) {
				vec2 cell = vec2( uv.x / vWin.y, ( uv.y - vRows.x ) / vWin.x );
				vec2 fw = max( fwidth( cell ), vec2( 1e-4 ) );
				float rows = floor( ( vRows.y - vRows.x ) / vWin.x + 0.25 );
				float win = acePulse( cell.x, vWin.z, fw.x ) * acePulse( cell.y, vWin.w, fw.y ) * aceFstep( 0.0, cell.y, fw.y ) * aceFstep( cell.y, rows, fw.y );
				// Each window its own: dark rooms, sky in the glass, the odd curtain or lit lamp.
				// Below a couple of pixels a window is its mean.
				float detail = 1.0 - smoothstep( 0.2, 0.5, max( fw.x, fw.y ) );
				float r = mix( 0.35, aceH2( cell, seed + 11u ), detail );
				float r2 = aceH2( cell, seed + 13u );
				// Glass facing the viewer mirrors the sky behind the viewer, not the glow toward the sun.
				vec3 glass = uFogColor * ( 0.08 + 0.3 * r * r ) + vec3( 0.02 ) * light * 0.3183;
				glass = mix( glass, vec3( 0.22, 0.19, 0.15 ) * light * 0.3183 * 0.7, step( 0.86, r2 ) * detail * 0.7 );
				float lit = mix( uLitShare, step( aceH2( cell, seed + 17u ), uLitShare ), detail );
				glass += uLit * lit * ( 0.6 + 0.8 * r2 );
				c = mix( c, glass, win );
			}
		}
	} else {
		// Trees: clumps of foliage lit on top and dark beneath, in the haze like distant ground.
		float top = vUV.y;
		// Below the horizon (seen from above) the canopy runs on toward the haze.
		float f = clamp( elDeg / max( top, 0.05 ), 0.35, 1.0 );
		float Y = radians( elDeg ) * dist;
		float b = 0.6 * aceWN( 3.2, 0.0, Y / 2.6, seed ) + 0.4 * aceWN( 1.3, 0.0, Y / 1.1, seed + 5u );
		// Each crown lit over its dome, just under the outline, and in shade deeper in the canopy.
		float under = radians( max( top - elDeg, 0.0 ) ) * dist;
		// Deeper in, crowns merge into one shaded canopy, so a crown's own tint does not run down to the ground as a stripe.
		vec3 alb = mix( vAlb.rgb, vec3( 0.054, 0.076, 0.03 ), 0.7 * smoothstep( 1.5, 7.0, under ) );
		alb *= ( 0.6 + 0.75 * b ) * ( 0.5 + 0.5 * smoothstep( 0.0, 0.9, f ) ) * ( 0.75 + 0.45 * ( 1.0 - smoothstep( 0.5, 4.0, under ) ) );
		// Seen with the sun behind, crowns show their lit side; toward it, their shaded one.
		vec3 light = uSunIrr * ( 0.2 + 0.5 * max( - dot( hz, uSun.xy ), 0.0 ) ) * sunUp * ( 0.55 + 0.7 * b ) + uFogColor * 2.0;
		c = alb * light * 0.3183;
	}
	c = mix( c, fogC, 1.0 - exp( - tau ) );
#endif
#ifdef MOOR
	float alt = radians( max( elDeg, 0.0 ) ) * dist;
	float top = vUV.y;
	float front = vWin.x;
	// Height up the column's own slope: the lower shoulders are smooth, the upper slopes cut up.
	float rel = clamp( elDeg / max( top, 0.05 ), 0.0, 1.0 );
	// Only mountains are cut up: a low ridge keeps smooth flanks however high up it one looks.
	float steepK = smoothstep( 220.0, 480.0, radians( top ) * dist );
	float relief = smoothstep( 0.1, 0.65, rel ) * steepK;
	// Cover on a steep mountain runs down the fall line; on a gentle hill it lies foreshortened,
	// wider than tall: meters up the face per meter along it.
	float fall = mix( 0.3, 1.6, steepK );
	// Meters per pixel across the face, so detail finer than a pixel or two fades to its mean.
	float mpp = max( fwidth( elDeg ), 1e-4 ) * 0.017453 * dist;
	// Broad spurs and hollows: the flank turns toward and away from the light over hundreds of meters.
	float wander = ( aceWN( 900.0, 0.0, alt / 600.0, seed + 1u ) - 0.5 ) * 500.0;
	float g = aceWN( 230.0, wander, alt / 700.0, seed + 2u );
	// Gullies: creases down the fall line, wandering and each only so long; across one the light
	// changes from one side's facing to the other's.
	float v1 = aceWN( 95.0, wander * 0.8, alt / 380.0 + 0.37, seed + 4u );
	float v2 = aceWN( 40.0, wander * 0.6, alt / 170.0 + 0.71, seed + 13u );
	float w1 = 0.05 + 2.0 * mpp / 95.0;
	float w2 = 0.05 + 2.0 * mpp / 40.0;
	float crease = ( smoothstep( - w1, w1, v1 - 0.5 ) * 2.0 - 1.0 ) * 0.55 + ( smoothstep( - w2, w2, v2 - 0.5 ) * 2.0 - 1.0 ) * 0.3 * smoothstep( 6.0, 2.0, mpp );
	float slant = clamp( vFace.x * 1.6 + ( ( g - 0.5 ) * 0.9 + crease * relief ) * ( 0.35 + 0.65 * relief ), - 2.0, 2.0 );
	vec2 nH = normalize( - hz + tang * slant );
	vec3 n = normalize( vec3( nH.x * 0.8, 0.6, nH.y * 0.8 ) );
	// Many facets too small to see: light falls off softly toward the terminator.
	float lam = clamp( ( dot( n, uSunDir ) + 0.45 ) / 1.45, 0.0, 1.0 );
	// Fine texture of the ground cover, faded where it would be finer than a pixel.
	float fine = ( aceWN( 18.0, 0.0, alt / ( 18.0 * fall ), seed + 14u ) - 0.5 ) * smoothstep( 9.0, 3.0, mpp ) + ( aceWN( 55.0, wander * 0.3, alt / ( 55.0 * fall ), seed + 15u ) - 0.5 );
	// Cover in long patches down the fall line, two scales summed so no lattice shows.
	float p1 = aceWN( 260.0, wander * 0.5, alt / ( 260.0 * fall ) + 0.61, seed + 5u );
	float p = 0.65 * p1 + 0.35 * aceWN( 110.0, wander, alt / ( 110.0 * fall ) + 0.23, seed + 10u );
	// Heather brown and grey-green grass on the lower slopes.
	vec3 alb = mix( vAlb.rgb, vec3( 0.086, 0.088, 0.054 ), smoothstep( 0.3, 0.75, p ) * 0.8 );
	alb *= 1.0 + 0.22 * fine;
	// Gullies hold shade and wet ground.
	float gully = 1.0 - smoothstep( 0.0, w1 * 2.5, abs( v1 - 0.5 ) );
	alb *= 1.0 - 0.18 * gully * relief;
	// Bare ground high up: grey scree and broken rock, reaching down the gullies in tongues and
	// running out along the spurs, never along a contour.
	float bare = alt + ( p - 0.5 ) * 220.0 + ( g - 0.5 ) * 180.0 + gully * 120.0 * relief + fine * 60.0;
	float scree = smoothstep( 440.0, 620.0, bare ) * smoothstep( 0.25, 0.5, rel );
	alb = mix( alb, vec3( 0.112, 0.108, 0.1 ) * ( 1.0 + 0.25 * fine ), scree * 0.9 );
	// Crags: dark rock in broken bands near the tops and down the steep sides of the creases.
	float band = aceWN( 70.0, wander, alt / 22.0, seed + 16u );
	float crag = smoothstep( 600.0, 720.0, alt + ( g - 0.5 ) * 200.0 + ( band - 0.5 ) * 140.0 ) * smoothstep( 0.35, 0.65, band + 0.25 * fine );
	crag = max( crag, smoothstep( 0.62, 0.85, rel ) * steepK * smoothstep( 0.3, 0.7, abs( crease ) ) * smoothstep( 0.45, 0.65, band ) * 0.8 );
	alb = mix( alb, vec3( 0.068, 0.068, 0.068 ) * ( 0.9 + 0.3 * fine ), crag );
	// A few snow patches lying in the high gullies, longer down the fall line than across it.
	float sn = gully * smoothstep( 580.0, 660.0, alt + ( p - 0.5 ) * 160.0 ) * smoothstep( 0.62, 0.8, rel ) * ( 1.0 - smoothstep( 0.86, 0.95, rel ) );
	sn *= smoothstep( 0.68, 0.78, aceWN( 22.0, wander * 0.8, alt / 75.0, seed + 6u ) ) * smoothstep( 0.5, 0.65, p1 );
	alb = mix( alb, vec3( 0.5, 0.52, 0.56 ), sn * 0.85 );
	vec3 light = uSunIrr * lam * sunUp + uFogColor * ( 2.0 + 0.8 * n.y );
	c = alb * light * 0.3183;
	// Moist air lies in each glen, just over the ridge in front (not on the open moor before the nearest hills).
	float above = elDeg - front;
	float glenK = smoothstep( 0.05, 0.3, front );
	tau += 0.15 * ( 1.0 - smoothstep( 0.0, 1.2, above ) ) * glenK;
	c = mix( c, fogC, 1.0 - exp( - tau ) );
	// The loch: pale with the sky, the far shore's hills dark in it, ripples running across.
	float loch = vFace.y;
	float wk = 0.0;
	if ( loch > 0.0 ) {
		float fwE = max( fwidth( elDeg ), 1e-4 );
		wk = aceFstep( elDeg, loch, fwE );
		// Still water at a grazing angle mirrors the sky just over the far shore, brighter than the
		// haze on the land; the far shore's hills lie dark in it, and a wet margin draws the shoreline.
		float shore = smoothstep( loch * 0.35, loch, elDeg );
		vec3 water = fogC * ( 1.22 + 0.08 * aceWN( 45.0, 0.0, elDeg * 260.0, seed + 9u ) );
		water = mix( water, vAlb.rgb * uFogColor * 2.0 * 0.3183, 0.55 * shore * shore );
		water *= 1.0 - 0.35 * smoothstep( loch - 3.0 * fwE, loch - fwE, elDeg );
		water += uSunIrr * 0.05 * pow( max( dot( hz, uSun.xy ), 0.0 ), 30.0 ) * sunUp;
		// Water lies at its own distance: the band of haze at the horizon is the land's, not its.
		float wHaze = 1.0 - exp( - tau * 0.6 );
		c = mix( c, mix( water, fogC, wHaze ), wk );
	}
	float mistN = aceWN( 700.0, 0.0, 0.5, seed + 7u ) * 0.7 + aceWN( 160.0, 0.0, 0.5, seed + 12u ) * 0.3;
	// Thin over open water, which the morning breeze keeps clearer than the glen's floor.
	float mist = uMist * glenK * ( 1.0 - smoothstep( - 0.1, 0.15 + 0.75 * mistN, above ) ) * ( 1.0 - 0.55 * wk );
	c = mix( c, fogC * 1.12, mist );
	float cloud = uCloud.y * smoothstep( uCloud.x - 50.0, uCloud.x + 70.0, alt + ( aceWN( 320.0, 0.0, alt / 70.0, seed + 8u ) - 0.5 ) * 160.0 );
	c = mix( c, fogC * 1.04, cloud );
#endif
	gl_FragColor = vec4( c, 1.0 );
}
`;

/** Time-of-day dress for the far town and moor: lit windows, glen mist, and cloud on the tops. */
interface FarWeather {
  /** Share of windows lit. */
  lit: number;
  mist: number;
  /** Cloud base (m above the moor) and how much of what is above it the cloud hides. */
  cloud: [number, number];
}
const FAR_WEATHER: Record<'urban' | 'highlands', Record<TimeOfDayId, FarWeather>> = {
  urban: {
    morning: { lit: 0.03, mist: 0, cloud: [0, 0] },
    midday: { lit: 0, mist: 0, cloud: [0, 0] },
    golden: { lit: 0.1, mist: 0, cloud: [0, 0] },
    overcast: { lit: 0.07, mist: 0, cloud: [0, 0] },
  },
  highlands: {
    morning: { lit: 0, mist: 0.85, cloud: [0, 0] },
    midday: { lit: 0, mist: 0.08, cloud: [0, 0] },
    golden: { lit: 0, mist: 0.2, cloud: [0, 0] },
    overcast: { lit: 0, mist: 0.6, cloud: [560, 0.85] },
  },
};
/**
 * Optical depth of the far scenery: a base, and a share of the ground's own haze along the ray. At
 * 1 a foot meets the ground in front of it in the same air.
 */
const FAR_HAZE: Record<'urban' | 'highlands', [number, number]> = {
  urban: [0.02, 1],
  highlands: [0.05, 1],
};
/** How far past the hole's bounds the far scenery stands at least (m): the park's own edge, the moor's. */
const FAR_COVER: Record<'urban' | 'highlands', number> = { urban: 60, highlands: 400 };
/** The eye height the far scenery's angles were drawn for (m). */
const FAR_EYE = 1.7;
/** A lit window's color, and its brightness on screen. */
const LIT_WINDOW = [1, 0.62, 0.3] as const;
const LIT_DISPLAY = 0.35;

/** The town or the moor for this hole; null for the themes drawn as layers. */
function farScenery(world: HoleWorld): FarItem[] | null {
  switch (world.theme) {
    case 'urban': {
      const legs = [world.tees.pro.heading / DEG, world.tees.am.heading / DEG];
      return makeTown(createRng(hashSeed(world.courseId, world.number, 'town')), { legs }).items;
    }
    case 'highlands':
      return makeMoor(createRng(hashSeed(world.courseId, world.number, 'moor'))).items;
    case 'forest':
    case 'links':
    case 'desert':
    case 'savanna':
      return null;
  }
}

/** Landmarks of the far scenery on this hole (degrees), for checks: the town's chimney and spire, the moor's lochs. */
export function farLandmarks(world: HoleWorld): {
  chimney?: { az: number; top: number }; spire?: { az: number; top: number }; skyline?: number; lochs?: { az: number; half: number; level: number }[];
} | null {
  if (world.theme === 'urban') {
    const t = makeTown(createRng(hashSeed(world.courseId, world.number, 'town')), { legs: [world.tees.pro.heading / DEG, world.tees.am.heading / DEG] });
    return { chimney: t.chimney, spire: t.spire, skyline: t.skyline };
  }
  if (world.theme === 'highlands') return { lochs: makeMoor(createRng(hashSeed(world.courseId, world.number, 'moor'))).lochs };
  return null;
}

/** One geometry for every far piece and strip, in draw order. */
function farGeometry(items: FarItem[]): BufferGeometry {
  let verts = 0;
  let quads = 0;
  for (const it of items) {
    if (it.strip) {
      verts += it.az.length * 2;
      quads += it.az.length - 1;
    } else {
      verts += 4;
      quads += 1;
    }
  }
  const dir = new Float32Array(verts * 2);
  const uv = new Float32Array(verts * 2);
  const face = new Float32Array(verts * 4);
  const alb = new Float32Array(verts * 4);
  const win = new Float32Array(verts * 4);
  const rows = new Float32Array(verts * 2);
  const idx = verts > 65535 ? new Uint32Array(quads * 6) : new Uint16Array(quads * 6);
  let v = 0;
  let o = 0;
  const quad = (b0: number, b1: number, t1: number, t0: number) => {
    idx[o++] = b0;
    idx[o++] = b1;
    idx[o++] = t1;
    idx[o++] = b0;
    idx[o++] = t1;
    idx[o++] = t0;
  };
  for (const it of items) {
    if (it.strip) {
      const n = it.az.length;
      // Low enough that the ground in front, not the strip's own foot, ends it from a flyover's height.
      const below = -15 * DEG;
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < 2; k++) {
          const w = v + k;
          dir[w * 2] = it.az[i] * DEG;
          dir[w * 2 + 1] = k ? it.top[i] * DEG : below;
          uv[w * 2] = it.az[i];
          uv[w * 2 + 1] = it.top[i];
          face[w * 4] = it.col2[i * 4];
          face[w * 4 + 1] = it.col2[i * 4 + 1];
          face[w * 4 + 2] = it.dist;
          face[w * 4 + 3] = it.kind;
          for (let c = 0; c < 4; c++) alb[w * 4 + c] = it.col[i * 4 + c];
          win[w * 4] = it.col2[i * 4 + 2];
          win[w * 4 + 1] = it.col2[i * 4 + 3];
        }
        if (i > 0) quad(v - 2, v, v + 1, v - 1);
        v += 2;
      }
    } else {
      for (let k = 0; k < 4; k++) {
        const w = v + k;
        dir[w * 2] = it.az[k] * DEG;
        dir[w * 2 + 1] = it.el[k] * DEG;
        uv[w * 2] = it.u[k];
        uv[w * 2 + 1] = it.v[k];
        face[w * 4] = it.normal;
        face[w * 4 + 1] = it.up;
        face[w * 4 + 2] = it.dist;
        face[w * 4 + 3] = it.kind;
        alb[w * 4] = it.alb[0];
        alb[w * 4 + 1] = it.alb[1];
        alb[w * 4 + 2] = it.alb[2];
        alb[w * 4 + 3] = it.seed;
        for (let c = 0; c < 4; c++) win[w * 4 + c] = it.win[c];
        rows[w * 2] = it.rows[0];
        rows[w * 2 + 1] = it.rows[1];
      }
      quad(v, v + 1, v + 2, v + 3);
      v += 4;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('aDir', new BufferAttribute(dir, 2));
  geo.setAttribute('aUV', new BufferAttribute(uv, 2));
  geo.setAttribute('aFace', new BufferAttribute(face, 4));
  geo.setAttribute('aAlb', new BufferAttribute(alb, 4));
  geo.setAttribute('aWin', new BufferAttribute(win, 4));
  geo.setAttribute('aRows', new BufferAttribute(rows, 2));
  // three wants a position attribute to count vertices; the shader ignores it.
  geo.setAttribute('position', new BufferAttribute(new Float32Array(verts * 3), 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  return geo;
}

/**
 * Layers that stand on the ground where its skirt ends, rather than at infinity: from a flyover the
 * buttes' feet meet the far ground instead of a plain painted under them.
 */
const STAND_ON_SKIRT: Record<ThemeId, boolean> = { forest: false, links: false, desert: true, urban: false, highlands: false, savanna: false };
/** Rock layers read the plain below them as running on past the skirt, in its haze, only in the desert. */
const PLAIN_PAST_SKIRT: Record<ThemeId, boolean> = { forest: false, links: false, desert: true, urban: false, highlands: false, savanna: false };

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

export function createBackdrop(ace: AceRenderer, world: HoleWorld, sea: BackdropSea | null, farMirror?: FarMirror | null): BackdropView {
  const steps = backdropSteps(ace, world, sea, farMirror);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The same backdrop as createBackdrop, a layer per next(), so a build can spread it over frames. */
export function* backdropSteps(ace: AceRenderer, world: HoleWorld, sea: BackdropSea | null, farMirror?: FarMirror | null): Generator<void, BackdropView, void> {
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
  // Where the skirt ends, for layers that stand on it.
  const sb = world.bounds;
  const standCover = { value: new Vector4(sb.minX - look.skirtReach, sb.minZ - look.skirtReach, sb.maxX + look.skirtReach, sb.maxZ + look.skirtReach) };
  const stand = { value: new Vector2(0, FAR_EYE) };
  // Farthest first, so nearer ridges draw over them.
  for (let li = 0; li < layers.length; li++) {
    yield;
    const L = layers[li];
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
      uCover: standCover,
      uStand: stand,
    };
    // Drawn after the sky (transparent pass). Layers at infinity write no depth, so ambient
    // occlusion treats them as sky and nearer layers cover farther ones; rock standing in the sea
    // writes its real depth, so the water in front of it covers its foot and the water behind it
    // stays hidden.
    const mat = new ShaderMaterial({
      uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, fog: false,
      transparent: true, blending: NoBlending, depthWrite: isWorld, side: DoubleSide,
      defines: isWorld ? { WORLD: '' } : STAND_ON_SKIRT[world.theme] ? { STAND: '' } : {},
    });
    mat.name = `ace-backdrop-${li}`;
    const mesh = new Mesh(geo, mat);
    mesh.name = `ace-backdrop-${li}`;
    mesh.frustumCulled = isWorld;
    mesh.raycast = () => {};
    mesh.renderOrder = -10 + li;
    meshes.push(mesh);
  }

  // The town or the moor: one mesh, its own shader, and a few uniforms the time of day sets.
  yield;
  const farItems = farScenery(world);
  const farTheme = world.theme === 'urban' || world.theme === 'highlands' ? world.theme : null;
  const lit = { value: new Vector3() };
  const litShare = { value: 0 };
  const mist = { value: 0 };
  const cloud = { value: new Vector2() };
  const b = world.bounds;
  const coverM = farTheme ? FAR_COVER[farTheme] : 0;
  const cover = { value: new Vector4(b.minX - coverM, b.minZ - coverM, b.maxX + coverM, b.maxZ + coverM) };
  const skirt = { value: new Vector2(0, FAR_EYE) };
  if (farItems && farTheme) {
    const mat = new ShaderMaterial({
      uniforms: {
        ...shared,
        uHazeK: { value: new Vector2(...FAR_HAZE[farTheme]) },
        uCover: cover,
        uLit: lit,
        uLitShare: litShare,
        uMist: mist,
        uCloud: cloud,
        uSkirt: skirt,
        // Zero without a water mirror: the town stands where it stands.
        uMirrorEye: farMirror?.eye ?? { value: new Vector2() },
        uBank: farMirror?.bank ?? { value: new Float32Array(BANK_DIRS) },
      },
      vertexShader: FAR_VERTEX, fragmentShader: FAR_FRAGMENT, fog: false,
      transparent: true, blending: NoBlending, depthWrite: false, side: DoubleSide,
      defines: farTheme === 'urban' ? { TOWN: '' } : { MOOR: '' },
    });
    mat.name = 'ace-backdrop-far';
    yield;
    const mesh = new Mesh(farGeometry(farItems), mat);
    mesh.name = 'ace-backdrop-far';
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    mesh.renderOrder = -10;
    meshes.push(mesh);
  }

  const fogUniforms = UniformsLib.fog as unknown as Record<string, IUniform<{ x: number; y: number; z: number; w?: number }>>;
  const sunDir = new Vector3();
  const tmp = new Color();
  const update = () => {
    ace.fogColor(fogColor);
    const density = (ace.scene.fog as { density?: number } | null)?.density ?? 0;
    stand.value.x = fogUniforms.aceFogHeight?.value.y ?? 0;
    if (farTheme) {
      const w = FAR_WEATHER[farTheme][ace.environmentInfo()?.time ?? 'midday'];
      const k = LIT_DISPLAY / Math.max(ace.exposure(), 1e-4);
      lit.value.set(LIT_WINDOW[0] * k, LIT_WINDOW[1] * k, LIT_WINDOW[2] * k);
      litShare.value = w.lit;
      mist.value = w.mist;
      cloud.value.set(w.cloud[0], w.cloud[1]);
      skirt.value.x = fogUniforms.aceFogHeight?.value.y ?? 0;
    }
    // Out to sea the water itself runs to the horizon; only the desert plain continues past the skirt.
    floor.value.w = PLAIN_PAST_SKIRT[world.theme] ? 1 - Math.exp(-density * look.fogScale * floorDist) : 1;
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
