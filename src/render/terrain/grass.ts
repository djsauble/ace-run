/**
 * Instanced grass blades around the camera (DESIGN §11, Ground).
 *
 * Two layers of tufts, each a square tile of random positions. In the vertex shader every tuft
 * wraps to the copy of its tile nearest the camera, so blades never pop as the camera moves: one
 * leaves the far edge as its twin enters the other. Blades shrink to nothing toward the tile's
 * radius. Height, density, and color come from the same splat maps the ground uses (short on the
 * fairway, tall in the rough), and blade bases sit on the mesh's own triangles, read from the
 * height texture. Wind bends the tips. No shadows are cast; they would cost a cascade pass each.
 */
import {
  BufferAttribute,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshStandardMaterial,
  Vector3,
  Vector4,
  type DataTexture,
  type IUniform,
} from 'three';
import { createRng } from '../../core/rng';
import type { HoleWorld, ThemeId, WindState } from '../../core/types';
import { THEME_GROUND, type BladeLook, type Slot } from './layers';
import { EDGE_WEIGHTS, FRAY, HEATH_ALT, SAVANNA_TREAD, WALL_SD } from './groundShader';
import { PAVE_SCALE, type SplatData } from './splat';

interface LayerSpec {
  /** Tile size (m); blades live within half of it of the camera. */
  tile: number;
  /** Fade band as fractions of the half tile. */
  fade: [number, number];
  blades: number;
  segments: number;
  width: number;
  spread: number;
}

const LAYERS: LayerSpec[] = [
  { tile: 16, fade: [0.55, 0.95], blades: 9, segments: 3, width: 0.008, spread: 0.07 },
  { tile: 56, fade: [0.3, 0.92], blades: 9, segments: 2, width: 0.013, spread: 0.14 },
];

const BLADE_SLOTS: Slot[] = ['fairway', 'green', 'rough', 'off', 'offAlt'];

/** Tall grass that lays over in the ground's rolling gusts: the open, windy themes. */
const WIND_WAVES: Record<ThemeId, boolean> = { forest: false, links: true, desert: false, urban: false, highlands: true, savanna: true };
/** Off the fairway the blades are heather sprigs, not grass (see ACE_HEATHER below). */
const HEATHER: Record<ThemeId, boolean> = { forest: false, links: false, desert: false, urban: false, highlands: true, savanna: false };
/** Open country frays its surface edges (groundShader.ts FRAY); the blades follow the ground's. */
const FRAYED: Record<ThemeId, boolean> = { forest: false, links: true, desert: true, urban: false, highlands: true, savanna: false };

const GRASS_VERTEX_PARS = /* glsl */ `
attribute vec4 aTuft;   // x, z in the tile, yaw, random
attribute vec4 aBlade;  // dx, dz, yaw, random
uniform sampler2D tSplatA;
uniform sampler2D tSplatB;
uniform sampler2D tGroundNoise;
uniform highp sampler2D tHeight;
uniform vec4 uGrid;
uniform vec2 uGridCell;
uniform vec4 uGridSize;   // cols, rows, 0, 0
uniform vec4 uBounds;
uniform vec4 uTee[ 2 ];
uniform vec2 uTeeHalf;
uniform vec4 uGreen;
uniform vec4 uLook;
uniform vec4 uTile;      // tile, fade start, fade end, blade width
uniform float uSpread;   // a tuft's radius
uniform vec4 uWind;      // dir x, dir z, strength, time
uniform vec4 uWindG;     // the ground's wind: dir x, dir z, strength 0..1, time
uniform vec4 uClump;     // a, b, lo, hi: density *= a + b * smoothstep( lo, hi, n )
uniform vec2 uTuft;      // extra width for tall blades, wind waves on (1) or off (0)
uniform float uBladeH[ 5 ];
uniform float uBladeD[ 5 ];
uniform vec3 uBladeBase[ 5 ];
uniform vec3 uBladeTip[ 5 ];
#ifdef ACE_PAVING
uniform sampler2D tSplatC;
#endif
#ifdef ACE_WALLS
uniform highp sampler2D tWall;
${WALL_SD}
#endif
#ifdef ACE_MARSH
uniform sampler2D tMarsh;
uniform vec2 uMarshBlade;  // height, density
uniform vec3 uMarshBase;
uniform vec3 uMarshTip;
#endif
// Centroid: with MSAA a blade a pixel wide is sampled off its own sliver, and the color read
// there is extrapolated far past its ends into a lone white speck.
centroid varying vec3 vGrassColor;
#ifdef ACE_FRAY
${FRAY}
#endif

float aceGroundHeight( vec2 xz ) {
	vec2 f = ( xz - uGrid.xy ) / uGridCell.x;
	vec2 c = clamp( floor( f ), vec2( 0.0 ), uGridSize.xy - 2.0 );
	vec2 uv = clamp( f - c, 0.0, 1.0 );
	ivec2 ic = ivec2( c );
	float ha = texelFetch( tHeight, ic, 0 ).r;
	float hb = texelFetch( tHeight, ic + ivec2( 1, 0 ), 0 ).r;
	float hc = texelFetch( tHeight, ic + ivec2( 0, 1 ), 0 ).r;
	float hd = texelFetch( tHeight, ic + ivec2( 1, 1 ), 0 ).r;
	// The mesh's own triangles: the diagonal runs from (c+1, r) to (c, r+1).
	if ( uv.x + uv.y <= 1.0 ) return ha + ( hb - ha ) * uv.x + ( hc - ha ) * uv.y;
	return hd + ( hc - hd ) * ( 1.0 - uv.x ) + ( hb - hd ) * ( 1.0 - uv.y );
}
`;

const GRASS_VERTEX = /* glsl */ `
vec3 aceGrassPos;
{
	vec2 cam = cameraPosition.xz;
	float T = uTile.x;
	vec2 p = aTuft.xy + T * floor( ( cam - aTuft.xy ) / T + 0.5 );
	float tc = cos( aTuft.z );
	float ts = sin( aTuft.z );
	vec2 bOff = aBlade.xy;
	#ifdef ACE_HEATHER
		// Tufts spread wider on the moor: heather grows in low domes a hand or two across that
		// close up into a carpet.
		bOff *= 1.9;
	#endif
	vec2 bp = p + mat2( tc, ts, - ts, tc ) * bOff;
	float dist = length( bp - cam );
	float fade = 1.0 - smoothstep( uTile.y, uTile.z, dist );

	vec2 suv = ( bp - uGrid.xy + uGridCell.y ) * uGrid.zw;
	vec4 sA = texture( tSplatA, suv );
	vec4 sB = texture( tSplatB, suv );
	float fm = ( sA.r * 255.0 - 128.0 ) / 16.0;
	float rm = ( sA.g * 255.0 - 128.0 ) / 16.0;
	vec4 nzF = texture( tGroundNoise, bp * ( 1.0 / 37.0 ) );
	vec4 nzM = texture( tGroundNoise, bp * ( 1.0 / 811.0 ) + vec2( 0.37, 0.71 ) );
	float nEdge = ( nzF.g - 0.5 ) * 1.3 + ( nzF.a - 0.5 ) * 1.0;
	#define FRAY_AT bp
	${EDGE_WEIGHTS}
	float wRough = ( 1.0 - wFair ) * wRoughEdge;
	float wOff = 1.0 - wFair - wRough;
	float litter = sB.a * uLook.x;
	#ifdef ACE_HEATHER
		float alt = ${HEATH_ALT};
	#elif defined( ACE_SAVANNA )
		// Long grass stands everywhere but in the leaves under the crowns (groundShader.ts).
		vec4 nzT = texture( tGroundNoise, bp * ( 1.0 / 53.0 ) + vec2( 0.13, 0.57 ) );
		litter *= smoothstep( 0.25, 0.75, sB.a + 0.5 * ( nzF.b - 0.5 ) + 0.3 * ( nzT.g - 0.5 ) );
		float alt = 0.55 * litter;
	#else
		float alt = clamp( smoothstep( 0.42, 0.72, nzM.b + 0.35 * ( nzF.r - 0.5 ) ) + litter, 0.0, 1.0 );
	#endif
	float wGreen = 0.0;
	if ( uGreen.w > 0.5 ) {
		float edge = uGreen.z - 0.45 - 0.45 * ( nzF.g - 0.5 ) * 2.0;
		wGreen = 1.0 - step( edge, length( bp - uGreen.xy ) );
	}
	float wts[ 5 ];
	wts[ 0 ] = wFair * ( 1.0 - wGreen );
	wts[ 1 ] = wGreen;
	wts[ 2 ] = wRough * ( 1.0 - wGreen );
	wts[ 3 ] = wOff * ( 1.0 - alt ) * ( 1.0 - wGreen );
	wts[ 4 ] = wOff * alt * ( 1.0 - wGreen );
	float hgt = 0.0;
	float dens = 0.0;
	vec3 cBase = vec3( 0.0 );
	vec3 cTip = vec3( 0.0 );
	for ( int i = 0; i < 5; i ++ ) {
		hgt += uBladeH[ i ] * wts[ i ];
		dens += uBladeD[ i ] * wts[ i ];
		cBase += uBladeBase[ i ] * wts[ i ];
		cTip += uBladeTip[ i ] * wts[ i ];
	}
	float marshBare = 0.0;
	#ifdef ACE_MARSH
	{
		// Marsh sward in place of the rough's own blades, and none standing in its pools.
		vec2 mk = texture( tMarsh, suv ).rg;
		// The ground's own patches (groundShader.ts), so the blades turn where the sward does.
		float nzP = texture( tGroundNoise, bp * ( 1.0 / 6.1 ) + vec2( 0.41, 0.17 ) ).g;
		float edgeT = 0.5 + 0.8 * ( nzP - 0.5 ) + 0.35 * ( nzF.g - 0.5 );
		float m = smoothstep( edgeT - 0.12, edgeT + 0.12, mk.r ) * ( 0.45 + 0.55 * smoothstep( 0.2, 0.85, mk.r ) );
		hgt = mix( hgt, uMarshBlade.x, m );
		dens = mix( dens, uMarshBlade.y, m );
		cBase = mix( cBase, uMarshBase, m );
		cTip = mix( cTip, uMarshTip, m );
		// Bare on the open mud as well as in the pools (marsh.ts MUD_LEVEL).
		marshBare = smoothstep( 0.12, 0.22, mk.g + 0.2 * ( nzF.g - 0.5 ) ) * m;
	}
	#endif
	// No blades on sand, rock, dirt, tee pads, in water, or past the bounds.
	float bare = max( max( max( sB.r, sB.g ), sB.b ), marshBare );
	#ifdef ACE_PAVING
		// Nor on paving or the ground under a wall, to the edge.
		bare = max( bare, step( ( texture( tSplatC, suv ).a * 255.0 - 128.0 ) / ${PAVE_SCALE}.0, 0.03 ) );
		#ifdef ACE_WALLS
			float wStone;
			bare = max( bare, step( aceWallSd( bp, wStone ), 0.03 ) );
		#endif
	#endif
	bare = max( bare, smoothstep( 0.35, 0.6, sA.a ) );
	vec2 ob = max( uBounds.xy - bp, bp - uBounds.zw );
	bare = max( bare, step( 0.0, max( ob.x, ob.y ) ) );
	for ( int k = 0; k < 2; k ++ ) {
		vec2 d = bp - uTee[ k ].xy;
		float e = max( abs( dot( d, uTee[ k ].zw ) ) - uTeeHalf.y, abs( dot( d, vec2( - uTee[ k ].w, uTee[ k ].z ) ) ) - uTeeHalf.x );
		bare = max( bare, step( e, 0.05 ) );
	}
	#ifdef ACE_SAVANNA
	{
		// Thin in the leaves on the mown ground too, and none where feet have worn it to earth.
		vec2 xz = bp;
		dens *= 1.0 - 0.6 * litter * ( 1.0 - wOff );
		bare = max( bare, ( ${SAVANNA_TREAD} ) * ( 1.0 - wOff ) );
	}
	#endif
	dens *= 1.0 - smoothstep( 0.3, 0.7, bare );
	dens *= 1.0 - 0.5 * sA.b;
	// Clumps: density and height swell and fade over a meter or so.
	float clump = smoothstep( uClump.z, uClump.w, nzF.a * 0.7 + nzF.b * 0.3 );
	#ifdef ACE_HEATHER
		// Heather is a carpet, not tussocks: even cover, a little thinner between plants.
		float heath = wts[ 3 ] * ( 1.0 - marshBare );
		dens *= mix( uClump.x + uClump.y * clump, 0.85 + 0.15 * clump, heath );
	#else
		dens *= uClump.x + uClump.y * clump;
	#endif
	// Thin out by a hash, so density is a fraction of the blades that stand.
	float keep = step( fract( aBlade.w * 7.13 + aTuft.w * 3.71 ), dens );
	float var = 0.45 + 0.9 * fract( aBlade.w * 13.7 + aTuft.w );
	float clumpH = 0.6 + 0.6 * clump;
	// Mown blades only matter up close; farther out they read as specks.
	float shortFade = 1.0 - smoothstep( 3.5, 6.5, dist ) * ( 1.0 - smoothstep( 0.05, 0.1, hgt ) );
	#ifdef ACE_HEATHER
		// A dome: sprigs at the middle stand tallest, all of them near one height.
		float rIn = clamp( length( aBlade.xy ) / uSpread, 0.0, 1.0 );
		var = mix( var, ( 0.95 + 0.2 * fract( aBlade.w * 13.7 ) ) * ( 1.0 - 0.35 * rIn * rIn ), heath );
		clumpH = mix( clumpH, 0.85 + 0.3 * clump, heath );
		// The far layer is too sparse to read as a carpet: lower there, it roughens the ground's top
		// instead of standing up as single sprigs.
		clumpH *= 1.0 - 0.45 * heath * step( 0.1, uSpread );
	#endif
	float H = hgt * var * fade * shortFade * keep * clumpH * ( 0.85 + 0.3 * nzF.b );
	float t = position.y;
	float by = aceGroundHeight( bp );
	float yaw = aBlade.z + aTuft.z;
	vec2 face = vec2( cos( yaw ), sin( yaw ) );
	vec2 across;
	// Wider blades far away stay above a pixel and thin out the shimmer.
	float wdt = uTile.w * ( 1.0 + dist * 0.06 ) * ( 0.7 + 0.6 * fract( aBlade.w * 5.3 ) ) * ( 1.0 + uTuft.x * smoothstep( 0.15, 0.6, hgt ) );
	// Tall blades droop more than short ones.
	float lean = ( 0.12 + 0.45 * fract( aBlade.w * 3.1 ) ) * ( 1.0 + 1.6 * smoothstep( 0.15, 0.5, hgt ) );
	float profile = 1.0 - t * 0.85;
	#ifdef ACE_HEATHER
		// Heather: stiff, leafy sprigs, upright at the middle of a dome and splaying out at its edge,
		// broad enough that neighbors close into a mass.
		lean = mix( lean, 0.06 + 0.5 * rIn * rIn + 0.08 * fract( aBlade.w * 3.1 ), heath );
		wdt *= 1.0 + 0.8 * heath;
	#endif
	// Lean away from the tuft's middle, like a real clump.
	vec2 out2 = length( aBlade.xy ) > 1e-4 ? normalize( mat2( tc, ts, - ts, tc ) * aBlade.xy ) : face;
	face = normalize( face + out2 * 1.5 );
	across = vec2( - face.y, face.x );
	float gust = 0.6 + 0.4 * sin( uWind.w * 1.7 + dot( bp, vec2( 0.31, 0.27 ) ) ) * sin( uWind.w * 0.63 + dot( bp, vec2( -0.05, 0.11 ) ) );
	float sway = uWind.z * gust + 0.08 * sin( uWind.w * 2.3 + aBlade.w * 6.28 );
	// The ground's rolling gust bands: blades lay over as a band passes, in step with the ground.
	if ( uTuft.y > 0.5 ) {
		float ph = dot( bp, uWindG.xy ) * 0.11 - uWindG.w * ( 0.6 + 0.9 * uWindG.z ) + ( nzM.g - 0.5 ) * 9.0 + ( nzF.a - 0.5 ) * 2.5;
		sway += smoothstep( 0.15, 1.0, sin( ph ) ) * ( 0.3 + 0.7 * uWindG.z ) * 0.35;
	}
	#ifdef ACE_HEATHER
		// Woody sprigs hardly move in the wind.
		sway *= 1.0 - 0.7 * heath;
	#endif
	vec2 bend = face * lean * t * t + uWind.xy * sway * t * t;
	float bl = length( bend );
	if ( bl > 0.85 ) bend *= 0.85 / bl;
	#ifdef ACE_HEATHER
		// A leafy stem under a spike of bells that swells along its upper part to a rounded top.
		profile = mix( profile, ( 0.5 + 0.5 * smoothstep( 0.2, 0.55, t ) ) * ( 1.0 - 0.55 * smoothstep( 0.8, 1.0, t ) ), heath );
	#endif
	aceGrassPos = vec3( bp.x, by, bp.y )
		+ vec3( across.x, 0.0, across.y ) * position.x * wdt * profile
		+ vec3( bend.x, sqrt( 1.0 - dot( bend, bend ) ), bend.y ) * t * H;
	// Normals lean toward the sky so the backs of blades are not black.
	objectNormal = normalize( mix( vec3( face.x, 0.0, face.y ), vec3( 0.0, 1.0, 0.0 ), 0.75 ) );
	float drift = 1.0 + ( nzM.r - 0.5 ) * 0.34 + ( nzM.g - 0.5 ) * 0.22;
	vec3 tipC = cTip;
	// A share of dead, straw-colored blades.
	float dead = step( 0.84, fract( aBlade.w * 17.3 + aTuft.w * 5.1 ) );
	#ifdef ACE_HEATHER
		// Heather keeps few dead sprigs: most of the old growth is under the new.
		dead *= 1.0 - 0.7 * heath;
	#endif
	tipC = mix( tipC, vec3( dot( cTip, vec3( 0.5, 0.4, 0.1 ) ) ) * vec3( 1.35, 1.05, 0.55 ), dead * 0.85 );
	float tc0 = t;
	#ifdef ACE_HEATHER
		// The bloom covers the upper half of most sprigs, thicker in patches; elsewhere the green shows.
		float bloomB = smoothstep( 0.3, 0.72, nzF.a * 0.45 + nzF.b * 0.55 );
		float bells = fract( aBlade.w * 23.7 + aTuft.w * 3.3 );
		tc0 = mix( t, smoothstep( 0.35, 0.7, t ) * mix( 0.5, 1.0, bloomB ) * step( 0.12, bells ) * ( 0.45 + 0.55 * bells ), heath );
	#endif
	// Blades catch more light than the soil between them.
	vGrassColor = 1.35 * mix( cBase, tipC, tc0 ) * drift * ( 0.8 + 0.4 * fract( aTuft.w * 9.1 ) ) * mix( 0.8, 1.0, t ) * ( 1.0 - 0.3 * sA.b );
}
`;

export interface GrassInputs {
  world: HoleWorld;
  splat: SplatData;
  noise: DataTexture;
  /** Uniform values shared with the ground: tees, green, look, and the marsh texture. */
  shared: Record<string, IUniform>;
  /** The hole has a marsh hazard (the ground's tMarsh is set). */
  marsh?: boolean;
}

export interface GrassView {
  meshes: Mesh[];
  setBudget(blades: number): void;
  update(dt: number, wind: WindState): void;
  dispose(): void;
}

function tuftGeometry(spec: LayerSpec, seed: number): InstancedBufferGeometry {
  const rng = createRng(seed);
  const vertsPerBlade = spec.segments * 2 + 1;
  const pos = new Float32Array(spec.blades * vertsPerBlade * 3);
  const blade = new Float32Array(spec.blades * vertsPerBlade * 4);
  const idx: number[] = [];
  for (let b = 0; b < spec.blades; b++) {
    const a = rng.next() * Math.PI * 2;
    const r = Math.sqrt(rng.next()) * spec.spread;
    const dx = Math.cos(a) * r;
    const dz = Math.sin(a) * r;
    const yaw = rng.next() * Math.PI * 2;
    const rnd = rng.next();
    const base = b * vertsPerBlade;
    for (let s = 0; s <= spec.segments; s++) {
      const t = s / spec.segments;
      const sides = s === spec.segments ? [0] : [-0.5, 0.5];
      for (let k = 0; k < sides.length; k++) {
        const v = base + (s === spec.segments ? spec.segments * 2 : s * 2 + k);
        pos[v * 3] = sides[k];
        pos[v * 3 + 1] = t;
        pos[v * 3 + 2] = 0;
        blade.set([dx, dz, yaw, rnd], v * 4);
      }
    }
    for (let s = 0; s < spec.segments; s++) {
      const a0 = base + s * 2;
      const a1 = a0 + 1;
      if (s === spec.segments - 1) {
        const tip = base + spec.segments * 2;
        idx.push(a0, a1, tip);
      } else {
        const b0 = a0 + 2;
        const b1 = a0 + 3;
        idx.push(a0, a1, b0, a1, b1, b0);
      }
    }
  }
  const geo = new InstancedBufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(new Float32Array(pos.length), 3));
  geo.setAttribute('aBlade', new BufferAttribute(blade, 4));
  geo.setIndex(idx);
  return geo;
}

function tuftInstances(spec: LayerSpec, count: number, seed: number): InstancedBufferAttribute {
  const rng = createRng(seed);
  const data = new Float32Array(count * 4);
  // Jittered cells in a shuffled order keep the spacing even.
  const n = Math.ceil(Math.sqrt(count));
  const cell = spec.tile / n;
  const order = Array.from({ length: n * n }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (let i = 0; i < count; i++) {
    const c = order[i] % n;
    const r = Math.floor(order[i] / n);
    data[i * 4] = (c + rng.next()) * cell;
    data[i * 4 + 1] = (r + rng.next()) * cell;
    data[i * 4 + 2] = rng.next() * Math.PI * 2;
    data[i * 4 + 3] = rng.next();
  }
  return new InstancedBufferAttribute(data, 4);
}

export function createGrass(inp: GrassInputs): GrassView {
  const { world, splat } = inp;
  const look = THEME_GROUND[world.theme];
  const blade = (s: Slot): BladeLook => look.blades[s] ?? { height: 0, density: 0, base: [0, 0, 0], tip: [0, 0, 0] };
  const wind = new Vector4(1, 0, 0, 0);
  let time = 0;
  const common: Record<string, IUniform> = {
    tSplatA: { value: splat.splatA },
    tSplatB: { value: splat.splatB },
    tGroundNoise: { value: inp.noise },
    tHeight: { value: splat.height },
    uGrid: inp.shared.uGrid,
    uGridCell: inp.shared.uGridCell,
    uGridSize: { value: new Vector4(splat.cols, splat.rows, 0, 0) },
    uBounds: inp.shared.uBounds,
    uTee: inp.shared.uTee,
    uTeeHalf: inp.shared.uTeeHalf,
    uGreen: inp.shared.uGreen,
    uLook: inp.shared.uLook,
    uWind: { value: wind },
    uBladeH: { value: BLADE_SLOTS.map((s) => blade(s).height) },
    uBladeD: { value: BLADE_SLOTS.map((s) => blade(s).density) },
    uBladeBase: { value: BLADE_SLOTS.map((s) => new Vector3(...blade(s).base)) },
    uBladeTip: { value: BLADE_SLOTS.map((s) => new Vector3(...blade(s).tip)) },
    uWindG: inp.shared.uWindG,
    uClump: { value: new Vector4(...look.clump) },
    uTuft: { value: { x: look.tuftWidth, y: WIND_WAVES[world.theme] ? 1 : 0 } },
    tSplatC: { value: splat.splatC },
    tWall: { value: splat.wall },
    tMarsh: inp.shared.tMarsh ?? { value: null },
    uMarshBlade: { value: { x: look.marsh.blades.height, y: look.marsh.blades.density } },
    uMarshBase: { value: new Vector3(...look.marsh.blades.base) },
    uMarshTip: { value: new Vector3(...look.marsh.blades.tip) },
  };
  const marsh = inp.marsh === true && inp.shared.tMarsh?.value != null;
  const defines: Record<string, string> = {};
  if (marsh) defines.ACE_MARSH = '';
  if (splat.paving) defines.ACE_PAVING = '';
  if (splat.wall) defines.ACE_WALLS = '';
  if (HEATHER[world.theme]) defines.ACE_HEATHER = '';
  if (FRAYED[world.theme]) defines.ACE_FRAY = '';
  if (world.theme === 'savanna') defines.ACE_SAVANNA = '';
  const cacheKey = ['ace-grass', ...Object.keys(defines).sort()].join('-').toLowerCase();

  const meshes: Mesh[] = [];
  const geos: InstancedBufferGeometry[] = [];
  const mats: MeshStandardMaterial[] = [];
  LAYERS.forEach((spec, li) => {
    const geo = tuftGeometry(spec, 9100 + li);
    const half = spec.tile / 2;
    const uniforms: Record<string, IUniform> = {
      ...common,
      uTile: { value: new Vector4(spec.tile, half * spec.fade[0], half * spec.fade[1], spec.width) },
      uSpread: { value: spec.spread },
    };
    const mat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0, side: DoubleSide });
    mat.name = `ace-grass-${li}`;
    if (Object.keys(defines).length) mat.defines = { ...defines };
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${GRASS_VERTEX_PARS}`)
        .replace('#include <beginnormal_vertex>', `vec3 objectNormal = vec3( 0.0, 1.0, 0.0 );\n${GRASS_VERTEX}`)
        .replace('#include <begin_vertex>', 'vec3 transformed = aceGrassPos;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\ncentroid varying vec3 vGrassColor;')
        .replace('#include <color_fragment>', 'diffuseColor.rgb *= vGrassColor;')
        // Blades shadow their own grazing sheen.
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.specularColor *= 0.4;\nmaterial.specularF90 = 0.2;')
        // Both faces light from the same sky-leaning normal.
        .replace('#include <normal_fragment_maps>', 'normal = normalize( vNormal );\n#include <normal_fragment_maps>');
    };
    mat.customProgramCacheKey = () => cacheKey;
    const mesh = new Mesh(geo, mat);
    mesh.name = `ace-grass-${li}`;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    // After the ground, so early depth rejects hidden blades.
    mesh.renderOrder = 1;
    meshes.push(mesh);
    geos.push(geo);
    mats.push(mat);
  });

  const counts = LAYERS.map(() => -1);
  const setBudget = (blades: number) => {
    LAYERS.forEach((spec, li) => {
      const tufts = Math.max(0, Math.floor((blades * look.grassShare[li]) / spec.blades));
      if (tufts === counts[li]) return;
      counts[li] = tufts;
      // A fresh geometry, so the old instance buffer leaves the GPU with it.
      geos[li].dispose();
      const geo = tuftGeometry(spec, 9100 + li);
      if (tufts > 0) geo.setAttribute('aTuft', tuftInstances(spec, tufts, 4400 + li));
      geo.instanceCount = tufts;
      geos[li] = geo;
      meshes[li].geometry = geo;
      meshes[li].visible = tufts > 0;
    });
  };

  return {
    meshes,
    setBudget,
    update(dt, w) {
      time += dt;
      const s = Math.min(1, Math.max(0, w.speed) / 12);
      wind.set(Math.sin(w.heading), -Math.cos(w.heading), 0.05 + 0.5 * s * (0.8 + 0.4 * w.gust), time);
    },
    dispose() {
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
