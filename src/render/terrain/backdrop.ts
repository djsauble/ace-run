/**
 * Far scenery past the fog curtain (DESIGN §11, Ground: backdrop): forested ridges and a tree
 * line, low dunes with headlands and islands out to sea, or mesas and buttes in red-rock country.
 *
 * Each layer is a band of silhouette around the camera, drawn at infinity (it moves with the
 * camera, like the sky) and just in front of the sky's depth, so any real geometry hides it. Its
 * color is the haze's own color toward that direction, darkened by how much ridge shows through,
 * so it sits in the same air as the fogged terrain in front of it.
 *
 * Rock layers (mesas, headland cliffs) are shaded as landforms: a talus slope under a cliff under
 * a caprock, sandstone beds, buttresses that catch the sun or fall into shade, and the side walls
 * of each butte lit or shadowed by where the sun is.
 */
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, NoBlending, ShaderMaterial, UniformsLib, Vector3, Vector4, type IUniform } from 'three';
import { createNoise2D } from '../../core/noise';
import { createRng, hashSeed, type Rng } from '../../core/rng';
import type { HoleWorld, ThemeId, Vec2 } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { THEME_GROUND } from './layers';

/** One column of a layer: the top elevation, and for rock layers its landform. */
interface Column {
  /** Top elevation (degrees above the horizon). */
  el: number;
  /** Height of the landform's top here (degrees), for its beds. 0 for plain ridges. */
  top?: number;
  /** Where the cliff starts, as a fraction of `top`; below is talus. */
  cliff?: number;
  /** -1..1: a side wall facing toward lower (-1) or higher (+1) azimuth. */
  face?: number;
  /** Where the caprock (or a headland's turf) begins, as a fraction of `top`. */
  cap?: number;
}

interface LayerDef {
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
}

const DEG = Math.PI / 180;

function ringNoise(seed: number) {
  const n = createNoise2D(seed);
  // Sample on a circle so the profile wraps without a seam.
  return (a: number, freq: number) => n(Math.cos(a) * freq, Math.sin(a) * freq);
}

function fbm(f: (a: number, freq: number) => number, a: number, base: number, oct: number): number {
  let s = 0;
  let amp = 1;
  let norm = 0;
  for (let k = 0; k < oct; k++) {
    s += f(a, base * 2 ** k) * amp;
    norm += amp;
    amp *= 0.5;
  }
  return s / norm;
}

function pointInPoly(x: number, z: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Signed angle a - b wrapped to (-PI, PI]. */
function angleDelta(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

const smooth01 = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

/** A mesa or butte seen from far away: a flat top, a cliff, and a talus apron, all in degrees. */
interface Landform {
  /** Center azimuth (radians). */
  a: number;
  /** Half-width of the flat top (degrees of azimuth). */
  w: number;
  /** Height of the top (degrees of elevation). */
  h: number;
  /** Fraction of the height where the cliff meets the talus. */
  cliff: number;
  /** Width of the cliff band and of the talus apron (degrees of azimuth). */
  cliffW: number;
  talusW: number;
  /** A shoulder: a lower bench on one side, as a fraction of the height (0 for none). */
  bench: number;
  benchSide: number;
  /** Where across the top (-1..1) the two visible faces meet: a block seen corner-on. */
  corner: number;
  /** A ledge partway down the wall, as a fraction of the height (0 for a sheer wall). */
  ledge: number;
}

function makeLandforms(rng: Rng, n: number, opts: { hMin: number; hMax: number; wMin: number; wMax: number; buttes: number; focus?: number; spread?: number }): Landform[] {
  const out: Landform[] = [];
  for (let i = 0; i < n; i++) {
    const butte = rng.next() < opts.buttes;
    const a = opts.focus !== undefined && i === 0
      ? opts.focus + rng.range(-1, 1) * (opts.spread ?? 0.4)
      : rng.next() * Math.PI * 2;
    const h = rng.range(opts.hMin, opts.hMax) * (butte ? 1.1 : 1);
    // Buttes are blocks, not spires: their tops are a good fraction of their height across.
    const w = butte ? h * rng.range(0.3, 0.6) : rng.range(opts.wMin, opts.wMax);
    const cliff = rng.range(0.28, 0.45);
    out.push({
      a,
      w,
      h,
      cliff,
      // Walls stand nearly straight; the talus spreads about one and a half times its height.
      cliffW: h * rng.range(0.02, 0.05),
      talusW: h * cliff * rng.range(1.3, 2.3),
      bench: butte ? 0 : rng.next() < 0.5 ? rng.range(0.55, 0.75) : 0,
      benchSide: rng.next() < 0.5 ? -1 : 1,
      corner: rng.range(-0.6, 0.6),
      ledge: rng.next() < 0.65 ? rng.range(0.6, 0.82) : 0,
    });
  }
  return out;
}

/** The tallest landform over an azimuth, with its beds and which way its wall faces. */
function landformColumn(forms: Landform[], a: number, jag: (a: number) => number): Column {
  let best: Column = { el: -1, top: 0, cliff: 0.4, face: 0 };
  for (const f of forms) {
    const dDeg = angleDelta(a, f.a) / DEG;
    const side = Math.sign(dDeg) || 1;
    let d = Math.abs(dDeg);
    let h = f.h;
    let w = f.w;
    // A lower shoulder on one side widens the form.
    if (f.bench > 0 && side === f.benchSide && d > w) {
      const bw = w * 0.9;
      if (d <= w + bw) {
        d = 0;
        h = f.h * f.bench;
        w = 0;
      } else {
        d -= bw;
        h = f.h * f.bench;
      }
    }
    let el: number;
    let face = 0;
    // A ledge splits the wall: the upper wall stands back from the lower by a short shelf.
    const shelf = f.ledge > 0 ? h * 0.07 : 0;
    const upper = f.ledge > 0 ? f.cliffW * (1 - f.ledge) / (1 - f.cliff) : 0;
    const lower = f.cliffW - upper;
    if (d <= w) {
      el = h;
      // Two faces meet at a corner, one turned toward each side, so the block reads in the round.
      face = (dDeg / Math.max(w, 1e-3) < f.corner ? -1 : 1) * 0.3;
    } else if (f.ledge > 0 && d <= w + upper) {
      el = h - (h - h * f.ledge) * ((d - w) / upper);
      face = side;
    } else if (f.ledge > 0 && d <= w + upper + shelf) {
      // The shelf slopes gently out to the lower wall's rim.
      el = h * f.ledge * (1 - 0.06 * ((d - w - upper) / shelf));
      face = side * 0.6;
    } else if (d <= w + upper + shelf + (f.ledge > 0 ? lower : f.cliffW)) {
      // The cliff drops nearly straight from the rim (or the shelf) to the head of the talus.
      const top = f.ledge > 0 ? h * f.ledge * 0.94 : h;
      const t = (d - w - upper - shelf) / (f.ledge > 0 ? lower : f.cliffW);
      el = top - (top - h * f.cliff) * t;
      face = side;
    } else if (d <= w + shelf + f.cliffW + f.talusW) {
      // Talus: steep under the cliff, flattening toward the plain.
      const t = (d - w - shelf - f.cliffW) / f.talusW;
      el = h * f.cliff * (1 - t) ** 1.7;
      face = side * 0.5 * (1 - t);
    } else {
      continue;
    }
    // Ragged rims and cliffs: the caprock breaks back in steps.
    el += jag(a) * Math.min(0.5, h * 0.025) * (d <= w ? 1 : 0.4);
    if (el > best.el) best = { el, top: f.h, cliff: f.cliff, face };
  }
  return best;
}

function layersFor(theme: ThemeId, world: HoleWorld, sea: { polygon: Vec2[] } | null): LayerDef[] {
  const seed = hashSeed(world.courseId, world.number, 'backdrop');
  const n1 = ringNoise(hashSeed(seed, 1));
  const n2 = ringNoise(hashSeed(seed, 2));
  const n3 = ringNoise(hashSeed(seed, 3));
  const n4 = ringNoise(hashSeed(seed, 4));
  if (theme === 'forest') {
    return [
      { segments: 512, haze: 0.8, tint: [0.07, 0.09, 0.08], profile: (a) => ({ el: 4.2 + 2.6 * fbm(n1, a, 2.2, 4) }) },
      { segments: 768, haze: 0.64, tint: [0.05, 0.07, 0.05], profile: (a) => ({ el: 2.6 + 1.9 * fbm(n2, a, 3.1, 4) }) },
      {
        segments: 6144, haze: 0.46, tint: [0.035, 0.055, 0.035],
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
    const far = makeLandforms(rng.fork('far'), 9, { hMin: 1.2, hMax: 2.4, wMin: 3, wMax: 11, buttes: 0.15 });
    const mid = makeLandforms(rng.fork('mid'), 9, { hMin: 2.2, hMax: 3.8, wMin: 1.5, wMax: 7, buttes: 0.35, focus: turn, spread: 0.5 });
    const near = makeLandforms(rng.fork('near'), 4, { hMin: 4.2, hMax: 7.5, wMin: 2.5, wMax: 9, buttes: 0.3, focus: -turn * 0.7 + 0.35, spread: 0.45 });
    const jag = (a: number) => fbm(n4, a, 24, 3);
    return [
      // A distant range under the haze, blue with distance.
      { segments: 1024, haze: 0.72, tint: [0.2, 0.13, 0.12], profile: (a) => ({ el: 0.5 + 1.3 * Math.max(0, fbm(n1, a, 2.5, 5) + 0.35) }) },
      {
        segments: 4096, haze: 0.5, tint: [0.36, 0.15, 0.08], mode: 1, cap: [0.42, 0.3, 0.2], talus: [0.28, 0.14, 0.09],
        profile: (a) => {
          const c = landformColumn(far, a, jag);
          return c.el > 0 ? c : { el: 0.15 + 0.25 * (0.5 + 0.5 * fbm(n2, a, 6, 3)) };
        },
      },
      {
        segments: 4096, haze: 0.32, tint: [0.42, 0.14, 0.06], mode: 1, cap: [0.48, 0.32, 0.19], talus: [0.29, 0.14, 0.1],
        profile: (a) => {
          const c = landformColumn(mid, a, jag);
          return c.el > 0 ? c : { el: -0.5 };
        },
      },
      {
        segments: 6144, haze: 0.2, tint: [0.44, 0.14, 0.055], mode: 1, cap: [0.52, 0.34, 0.2], talus: [0.3, 0.14, 0.1],
        profile: (a) => {
          const c = landformColumn(near, a, (x) => fbm(n3, x, 30, 3));
          return c.el > 0 ? c : { el: -0.5 };
        },
      },
    ];
  }
  // Links: low dunes inland; headlands and islands out to sea.
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const seaAt = (a: number) => {
    if (!sea) return 0;
    let hits = 0;
    for (const r of [900, 1600, 2400]) if (pointInPoly(cx + Math.sin(a) * r, cz - Math.cos(a) * r, sea.polygon)) hits++;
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
  // Where the coast runs off to the horizon, a headland ends the land in a sea cliff.
  const rng = createRng(hashSeed(seed, 'headlands'));
  const heads: Headland[] = [];
  for (let i = 0; i < SEA_STEPS; i++) {
    const s0 = seaMask[i] >= 0.5;
    const s1 = seaMask[(i + 1) % SEA_STEPS] >= 0.5;
    if (s0 === s1) continue;
    heads.push({
      at: ((i + 0.5) / SEA_STEPS) * Math.PI * 2,
      // +1 when the sea lies toward higher azimuth.
      sea: s1 ? 1 : -1,
      h: rng.range(1.3, 2.4),
      top: rng.range(2, 5),
      slope: rng.range(6, 11),
      out: rng.range(0.6, 2.2),
    });
  }
  const headJag = (a: number) => fbm(n3, a, 40, 3);
  return [
    {
      segments: 1024, haze: 0.74, tint: [0.1, 0.11, 0.07],
      profile: (a) => {
        const s = seaSmooth(a);
        const land = 0.9 + 0.8 * fbm(n1, a, 3, 4);
        // Out to sea, only a few far islands break the horizon.
        const isle = Math.max(0, fbm(n2, a, 3, 3) - 0.42) * 7;
        return { el: land * (1 - s) + isle * s - 0.4 * s };
      },
    },
    {
      segments: 1024, haze: 0.55, tint: [0.12, 0.12, 0.07],
      profile: (a) => {
        const s = seaSmooth(a);
        // Low dunes inland, dropping away where the sea opens.
        const dunes = 0.35 + 0.35 * fbm(n3, a, 6, 3);
        return { el: dunes * (1 - s) - 0.4 * s };
      },
    },
    {
      segments: 3072, haze: 0.42, mode: 1, tint: [0.26, 0.24, 0.2], cap: [0.075, 0.088, 0.05], talus: [0.09, 0.1, 0.055], beds: 0.35,
      profile: (a) => headlandColumn(heads, a, headJag) ?? { el: -0.5 },
    },
  ];
}

/** A headland at a coast's turn to the horizon: a grassy top, a gentle landward flank, a sea cliff. */
interface Headland {
  /** Azimuth of the coast's turn (radians). */
  at: number;
  /** The side the sea is on: +1 toward higher azimuth. */
  sea: number;
  /** Height, top width, landward flank, and how far the cliff stands out to sea (degrees). */
  h: number;
  top: number;
  slope: number;
  out: number;
}

function headlandColumn(heads: Headland[], a: number, jag: (a: number) => number): Column | null {
  let best: Column | null = null;
  for (const hd of heads) {
    // d > 0 runs out to sea, d < 0 back over the land.
    const d = (angleDelta(a, hd.at) / DEG) * hd.sea - hd.out;
    // The sea face falls steeply but not plumb: a rounded shoulder, then rock to the water.
    const cliffW = hd.h * 0.45;
    let el: number;
    // Turf everywhere (all "talus" in the shader) except the seaward face, where bare rock shows
    // from the waterline up to a turf lip.
    let cliff = 1;
    let cap = 1;
    let face = 0;
    if (d > cliffW) continue;
    if (d > 0) {
      const t = d / cliffW;
      // Shoulder rolls over, then the face drops to a short apron of fallen rock at the water.
      el = hd.h * (1 - t * t * (1.6 - 0.6 * t));
      cliff = 0.08;
      cap = 0.8 + 0.12 * (1 - t);
      face = hd.sea * 0.8;
    } else if (d >= -hd.top) {
      // The top swells to a crown and rolls over toward the sea.
      const u = 1 + d / hd.top;
      el = hd.h * (0.72 + 0.28 * Math.sin(Math.min(1, u * 1.15) * Math.PI * 0.62) / Math.sin(Math.PI * 0.62));
      // Near the sea end the cliff's edge shows below the crown.
      const k = smooth01((u - 0.7) / 0.3);
      cliff = 1 - 0.92 * k;
      cap = 1 - 0.2 * k;
    } else if (d >= -hd.top - hd.slope) {
      const t = (-d - hd.top) / hd.slope;
      el = hd.h * 0.72 * (1 - smooth01(t));
      face = -hd.sea * 0.3;
    } else {
      continue;
    }
    el += jag(a) * hd.h * 0.04;
    if (!best || el > best.el) best = { el, top: hd.h, cliff, face, cap };
  }
  return best;
}

const VERTEX = /* glsl */ `
attribute vec2 aDir;   // azimuth (heading), elevation (radians)
attribute float aTop;  // 1 on the ridgeline, 0 at the base
attribute vec4 aForm;  // landform top (radians), cliff fraction, side-wall facing, cap line
uniform float uDepth;
varying vec3 vDir;
varying float vTop;
varying vec4 vForm;
void main() {
	float c = cos( aDir.y );
	vec3 d = vec3( sin( aDir.x ) * c, sin( aDir.y ), - cos( aDir.x ) * c );
	vDir = d;
	vTop = aTop;
	vForm = aForm;
	vec4 p = projectionMatrix * viewMatrix * vec4( cameraPosition + d * 1000.0, 1.0 );
	// At infinity, just in front of the sky dome's depth; nearer layers a few depth steps nearer.
	p.z = p.w * uDepth;
	gl_Position = p;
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
varying vec3 vDir;
varying float vTop;
varying vec4 vForm;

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
	vec2 hz = normalize( vDir.xz + 1e-6 );
	vec3 fogC = uFogColor + uInscatter * pow( max( dot( hz, uSun.xy ), 0.0 ), uSun.z );
	// Haze is total at and below the horizon, where the fogged terrain meets it.
	float haze = mix( 1.0, uHaze, smoothstep( -0.002, 0.02, vDir.y ) * smoothstep( 0.0, 0.5, vTop ) );
	float sunUp = clamp( uSun.w, 0.0, 1.0 );
	vec3 c;
	if ( uMode < 0.5 ) {
		// Lit like distant ground: a share of the sun plus sky light about as bright as the horizon.
		vec3 lightIn = uSunIrr * ( 0.25 + 0.35 * max( dot( hz, uSun.xy ), 0.0 ) ) * sunUp + uFogColor * 2.2;
		c = mix( uTint * lightIn * 0.3183, fogC, haze );
	} else {
		float az = atan( vDir.x, - vDir.z );
		float el = asin( clamp( vDir.y, -1.0, 1.0 ) );
		float top = max( vForm.x, 1e-4 );
		float f = el / top;
		float cliffAt = vForm.y;
		float capAt = vForm.w;
		vec2 tang = vec2( - hz.y, hz.x );
		// The wall turns gently toward or away from the sun over broad faces that break up with
		// height; the eye reads rock from thin, irregular joints, not from broad full-height stripes
		// (corrugated sheet) or blotches (camouflage).
		float turn = ( aceNoise2( vec2( az * 20.0 + 4.0, f * 1.2 ) ) - 0.5 ) * 0.8;
		float joint = smoothstep( 0.9, 0.985, aceNoise1( az * 160.0 + 2.0 ) ) * smoothstep( 0.25, 0.6, aceNoise2( vec2( az * 160.0, f * 4.0 ) ) );
		float cliffK = smoothstep( cliffAt - 0.02, cliffAt + 0.04, f );
		vec2 nH = normalize( - hz + tang * ( vForm.z * 3.0 + turn * 0.6 * cliffK ) );
		float talusK = 1.0 - cliffK;
		vec3 n = normalize( mix( vec3( nH.x, 0.0, nH.y ), vec3( nH.x * 0.55, 0.85, nH.y * 0.55 ), talusK ) );
		float lambert = max( dot( n, uSunDir ), 0.0 );
		float recess = ( 1.0 - 0.1 * smoothstep( 0.35, 0.1, aceNoise1( az * 90.0 ) ) * cliffK ) * ( 1.0 - 0.35 * joint * cliffK );
		// Beds: horizontal layers of uneven thickness that wander a little in height, each a little
		// redder, paler, or darker, some the pale sandstone of the caprock, with a recessed parting
		// between them. They, not the buttresses, should carry the wall's pattern.
		float fw = f + ( aceNoise1( az * 9.0 ) - 0.5 ) * 0.03;
		float fb = fw * 9.0 + 0.8 * sin( fw * 17.0 + 1.3 );
		float bi = floor( fb );
		float bh = aceHash( bi + 31.0 );
		float parting = 1.0 - 0.1 * uBeds * ( 1.0 - smoothstep( 0.0, 0.08 + fwidth( fb ), fract( fb ) ) );
		vec3 wall = uTint * mix( vec3( 1.0 ), mix( vec3( 0.7, 0.74, 0.82 ), vec3( 1.18, 1.07, 0.94 ), bh ), uBeds );
		wall = mix( wall, uCap, step( 0.78, aceHash( bi + 7.0 ) ) * 0.6 * uBeds );
		// Walls darken toward their foot; varnish streaks run down from the rim here and there.
		wall *= 0.82 + 0.22 * smoothstep( cliffAt, 1.0, f );
		float streak = smoothstep( 0.62, 0.92, aceNoise1( az * 120.0 ) ) * smoothstep( cliffAt, 1.0, f );
		wall *= 1.0 - 0.1 * streak;
		vec3 alb = mix( wall, uCap * ( 0.92 + 0.16 * bh ), smoothstep( capAt - 0.02, capAt + 0.02, f ) );
		vec3 talusC = uTalus * mix( vec3( 1.0 ), mix( vec3( 0.85, 0.85, 0.95 ), vec3( 1.15, 1.08, 1.0 ), aceHash( floor( f * 16.0 ) + 5.0 ) ), uBeds );
		alb = mix( alb, talusC, talusK ) * parting * recess;
		// Sky light falls off on walls that face away from the open sky.
		vec3 lightIn = uSunIrr * lambert * sunUp + uFogColor * ( 1.0 + 0.7 * n.y );
		c = mix( alb * lightIn * 0.3183, fogC, uHaze );
		// Below the horizon the plain runs on past the end of the ground mesh, in the same haze.
		vec3 floorC = mix( uFloor.rgb * ( uSunIrr * max( uSunDir.y, 0.0 ) * sunUp + uFogColor * 1.7 ) * 0.3183, fogC, uFloor.w );
		c = mix( floorC, c, smoothstep( -0.0012, 0.0012, vDir.y ) );
	}
	gl_FragColor = vec4( c, 1.0 );
}
`;

export interface BackdropView {
  object: Mesh[];
  update(): void;
  dispose(): void;
}

export function createBackdrop(ace: AceRenderer, world: HoleWorld, sea: { polygon: Vec2[] } | null): BackdropView {
  const fogColor = new Color();
  const inscatter = new Vector3();
  const sun = new Vector4(0, -1, 8, 0);
  const sunDirU = new Vector3(0, 1, 0);
  const sunIrr = new Color();
  const shared = {
    uFogColor: { value: fogColor },
    uInscatter: { value: inscatter },
    uSun: { value: sun },
    uSunDir: { value: sunDirU },
    uSunIrr: { value: sunIrr },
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
    const n = L.segments;
    const dir = new Float32Array((n + 1) * 2 * 2);
    const top = new Float32Array((n + 1) * 2);
    const form = new Float32Array((n + 1) * 2 * 4);
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const col = L.profile(a);
      const el = Math.max(-1, col.el) * DEG;
      dir.set([a, -3 * DEG, a, el], i * 4);
      top[i * 2] = 0;
      top[i * 2 + 1] = 1;
      const f = [(col.top ?? col.el) * DEG, col.cliff ?? 0, col.face ?? 0, col.cap ?? 0.88];
      form.set([...f, ...f], i * 8);
    }
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const b0 = i * 2;
      const t0 = b0 + 1;
      const b1 = b0 + 2;
      const t1 = b0 + 3;
      idx.push(b0, t0, b1, b1, t0, t1);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('aDir', new BufferAttribute(dir, 2));
    geo.setAttribute('aTop', new BufferAttribute(top, 1));
    geo.setAttribute('aForm', new BufferAttribute(form, 4));
    // three wants a position attribute to count vertices; the shader ignores it.
    geo.setAttribute('position', new BufferAttribute(new Float32Array((n + 1) * 2 * 3), 3));
    geo.setIndex(idx);
    const uniforms: Record<string, IUniform> = {
      ...shared,
      uTint: { value: new Vector3(...L.tint) },
      uCap: { value: new Vector3(...(L.cap ?? L.tint)) },
      uTalus: { value: new Vector3(...(L.talus ?? L.tint)) },
      uHaze: { value: L.haze },
      uMode: { value: L.mode ?? 0 },
      uFloor: floor,
      uBeds: { value: L.beds ?? 1 },
      uDepth: { value: 1 - (2 + 3 * li) * 1e-6 },
    };
    // Drawn after the sky (transparent pass) and without depth, so ambient occlusion treats it as
    // sky; nearer layers draw later and cover farther ones.
    const mat = new ShaderMaterial({
      uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, fog: false,
      transparent: true, blending: NoBlending, depthWrite: false, side: DoubleSide,
    });
    mat.name = `ace-backdrop-${li}`;
    const mesh = new Mesh(geo, mat);
    mesh.name = `ace-backdrop-${li}`;
    mesh.frustumCulled = false;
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
