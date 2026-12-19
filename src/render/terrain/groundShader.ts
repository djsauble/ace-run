/**
 * The splat shader, injected into MeshStandardMaterial so the ground keeps three's PBR lighting,
 * the sun cascades, image light, and the renderer's fog.
 *
 * Per pixel: surface weights from the splat maps (signed distances for the mown edges, one-hot
 * nodes plus noise for sand, rock, and dirt, analytic shapes for the green and tee pads), then a
 * height blend so edges look grown, then each active slot's photo set sampled twice with
 * noise-picked offsets so no tile repeats, triplanar on steep ground. Slow noise drifts the color
 * over tens of meters; canopy shade darkens and occludes; water edges go dark and glossy.
 */
import { SLOT_COUNT, SLOTS, THEME_GROUND } from './layers';
import { PAVE_SCALE, WALL_PACK, WALL_THICK_STEP } from './splat';

const S = (name: (typeof SLOTS)[number]) => SLOTS.indexOf(name);
const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** One over the heather slot's mean luminance, the scan's middle gray once recolored. */
const HEATH_INV = (1 / lum(THEME_GROUND.highlands.slots.off.color)).toFixed(4);
/**
 * Where bleached moor grass breaks through the heather, in drifts a few meters across: the share of
 * the off-fairway ground that is the offAlt slot, a soft ramp that the ground breaks up plant by
 * plant. The grass blades read it too.
 */
export const HEATH_ALT = 'smoothstep( 0.54, 0.9, nzF.b * 0.3 + nzF.a * 0.45 + nzM.a * 0.25 )';

/**
 * Open country (links, desert, moor): where one surface meets another the edge frays at a meter's
 * scale and its width wanders along it, crisp in one place and grown over a couple of meters in
 * the next, so no edge reads as a paint-bucket outline from a flyover. aceFray is that fine
 * breakup; ACE_FRAY_K the edge's width, 0..1, from the 37 m noise (nzF). The grass blades read
 * both, so their edge stays the ground's.
 */
export const FRAY = /* glsl */ `
float aceFray( vec2 p ) {
	vec4 n = texture2D( tGroundNoise, p * ( 1.0 / 9.0 ) + vec2( 0.53, 0.19 ) );
	return ( n.g - 0.5 ) * 1.2 + ( n.b - 0.5 ) * 0.6;
}
#define ACE_FRAY_K smoothstep( 0.35, 0.7, nzF.r )
`;
/** The mown edge and the rough's edge, as the ground and the blades both draw them. */
export const EDGE_WEIGHTS = /* glsl */ `
	#ifdef ACE_FRAY
		float fray = aceFray( FRAY_AT );
		float frayK = ACE_FRAY_K;
		// The fray moves the edge by up to a meter (fm and rm are meters) where the edge is grown.
		float wFair = 1.0 - smoothstep( -0.07 - 0.45 * frayK, 0.07 + 0.45 * frayK, fm + 0.1 * nEdge + ( 0.25 + 0.75 * frayK ) * fray );
		float wRoughEdge = 1.0 - smoothstep( -0.3 - 0.9 * frayK, 0.3 + 0.9 * frayK, rm + 0.55 * nEdge + 0.7 * ( nzF.r - 0.5 ) + ( 0.5 + 1.0 * frayK ) * fray );
	#else
		float fray = 0.0;
		float wFair = 1.0 - smoothstep( -0.07, 0.07, fm + 0.1 * nEdge );
		float wRoughEdge = 1.0 - smoothstep( -0.3, 0.3, rm + 0.55 * nEdge + 0.7 * ( nzF.r - 0.5 ) );
	#endif
`;

/**
 * Savanna: how worn to bare earth the ground is by feet, 0..1, round the basket and round each tee
 * pad with a step out in front. Reads xz, nzF, nzT, uGreen, uTee, and uTeeHalf where it is pasted.
 */
export const SAVANNA_TREAD = /* glsl */ `max(
	( 1.0 - smoothstep( 1.2, 4.6, length( xz - uGreen.xy ) + 2.2 * ( nzF.r - 0.5 ) + 1.2 * ( nzT.b - 0.5 ) ) ) * uGreen.w,
	max(
		1.0 - smoothstep( 0.75, 1.25, length( vec2( dot( xz - uTee[ 0 ].xy, vec2( - uTee[ 0 ].w, uTee[ 0 ].z ) ), dot( xz - uTee[ 0 ].xy, uTee[ 0 ].zw ) + 0.4 ) / vec2( uTeeHalf.x + 1.5, uTeeHalf.y + 2.2 ) ) + 0.45 * ( nzF.r - 0.5 ) + 0.25 * ( nzT.b - 0.5 ) ),
		1.0 - smoothstep( 0.75, 1.25, length( vec2( dot( xz - uTee[ 1 ].xy, vec2( - uTee[ 1 ].w, uTee[ 1 ].z ) ), dot( xz - uTee[ 1 ].xy, uTee[ 1 ].zw ) + 0.4 ) / vec2( uTeeHalf.x + 1.5, uTeeHalf.y + 2.2 ) ) + 0.45 * ( nzF.r - 0.5 ) + 0.25 * ( nzT.b - 0.5 ) )
	)
)`;

/**
 * Signed distance (m) from xz to the nearest padded wall footprint, and whether it is stone: each
 * of the four nodes around xz names a footprint in its own frame (splat.ts), evaluated exactly.
 * Needs tWall, uGrid, and uGridCell; far from any wall it returns 64 after one fetch.
 */
export const WALL_SD = /* glsl */ `
float aceWallSd( vec2 xz, out float stone ) {
	stone = 0.0;
	vec2 f = ( xz - uGrid.xy ) / uGridCell.x;
	ivec2 hi = textureSize( tWall, 0 ) - 1;
	// Nodes within reach of a footprint (2.5 m) hold one; the nearest node says whether any is near.
	if ( abs( texelFetch( tWall, clamp( ivec2( floor( f + 0.5 ) ), ivec2( 0 ), hi ), 0 ).g ) > 4.0 ) return 64.0;
	ivec2 c0 = ivec2( floor( f ) );
	float best = 64.0;
	for ( int k = 0; k < 4; k ++ ) {
		ivec2 ic = clamp( c0 + ivec2( k & 1, k >> 1 ), ivec2( 0 ), hi );
		vec4 t = texelFetch( tWall, ic, 0 );
		vec2 d = xz - uGrid.xy - vec2( ic ) * uGridCell.x;
		vec2 dir = vec2( sin( t.b ), - cos( t.b ) );
		float q = abs( t.a );
		vec2 hs = vec2( floor( q * ${(1 / WALL_PACK).toFixed(12)} ) * 0.01, mod( q, ${WALL_PACK}.0 ) * ${WALL_THICK_STEP} );
		vec2 e = abs( vec2( t.r + dot( d, dir ), t.g + dot( d, vec2( - dir.y, dir.x ) ) ) ) - hs;
		float sd = length( max( e, 0.0 ) ) + min( max( e.x, e.y ), 0.0 );
		if ( sd < best ) {
			best = sd;
			stone = step( t.a, 0.0 );
		}
	}
	return best;
}
`;

export const GROUND_VERTEX_PARS = /* glsl */ `
varying vec3 vAceWorld;
varying vec3 vAceNormal;
`;

export const GROUND_VERTEX = /* glsl */ `
vAceWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vAceNormal = normalize( mat3( modelMatrix ) * objectNormal );
`;

export const GROUND_FRAGMENT_PARS = /* glsl */ `
#if defined( ACE_LINKS ) || defined( ACE_DESERT ) || defined( ACE_HIGHLANDS )
	#define ACE_FRAY
#endif
#ifdef ACE_PAVING
	#define ACE_SLOTS ${SLOT_COUNT + 1}
	#define S_PATH ${SLOT_COUNT}
#else
	#define ACE_SLOTS ${SLOT_COUNT}
#endif
#define S_FAIRWAY ${S('fairway')}
#define S_GREEN ${S('green')}
#define S_ROUGH ${S('rough')}
#define S_OFF ${S('off')}
#define S_OFFALT ${S('offAlt')}
#define S_DIRT ${S('dirt')}
#define S_SAND ${S('sand')}
#define S_ROCK ${S('rock')}
#define S_TEE ${S('tee')}
varying vec3 vAceWorld;
varying vec3 vAceNormal;
uniform sampler2DArray tGroundAlbedo;
uniform sampler2DArray tGroundDetail;
uniform sampler2D tGroundNoise;
uniform sampler2D tSplatA;
uniform sampler2D tSplatB;
uniform sampler2D tSplatC;
uniform vec4 uGrid;      // origin x, origin z, 1 / (cols * cell), 1 / (rows * cell)
uniform vec2 uGridCell;  // cell, half a cell
uniform vec4 uBounds;    // min x, min z, max x, max z
uniform float uSlotLayer[ ACE_SLOTS ];
uniform float uSlotScale[ ACE_SLOTS ];
uniform vec3 uSlotTint[ ACE_SLOTS ];
uniform float uSlotRough[ ACE_SLOTS ];
uniform float uSlotBump[ ACE_SLOTS ];
uniform vec4 uTee[ 2 ];   // x, z, dir x, dir z
uniform vec2 uTeeHalf;    // half width, half length
uniform vec4 uGreen;      // x, z, radius, on
uniform vec4 uLook;       // litter strength, sea level, has sea, debug view
uniform float uSlotTurf[ ACE_SLOTS ];
uniform vec3 uHueLush;
uniform vec3 uHueDry;
uniform float uRockSide;  // array layer for cliff faces
uniform vec4 uWindG;      // dir x, dir z, strength 0..1, time
#ifdef ACE_FRAY
${FRAY}
#endif
uniform float uFogScale;  // haze thinning for open country
uniform float uGrassOn;   // 1 when grass blades are drawn near the camera
uniform vec3 uShoreTint;  // the damp, rank fringe along ponds and creeks
uniform float uShore;     // how far the fringe pulls toward it at the waterline
#ifdef ACE_MARSH
uniform sampler2D tMarsh; // R how much marsh, G standing water (marsh.ts)
uniform vec3 uMarshSward;
uniform vec3 uMarshRust;
uniform vec3 uMarshPool;
uniform float uMarshRef;  // the dune ground's mean luminance, so the sward keeps the scan's detail
#endif
#ifdef ACE_WALLS
uniform highp sampler2D tWall;  // nearest wall footprint to each node, in its own frame (splat.ts)
${WALL_SD}
#endif
float aceMarsh;
#ifdef ACE_HIGHLANDS
float aceHeath;
#endif
float acePool;
float aceMud;
float aceRoughness;
float aceWet;
float aceSubmerged;
vec3 aceDebug;
float aceAO;
vec3 aceNormalW;

// Rotation (cos, sin) and offset of the tiling in one anti-tiling cell.
vec4 aceTile( float i ) {
	float a = fract( sin( i * 12.9898 + 4.1 ) * 43758.5453 ) * 6.2831853;
	vec2 o = fract( sin( vec2( i * 78.233 + 1.3, i * 39.425 + 7.7 ) ) * 43758.5453 ) * 17.0;
	return vec4( cos( a ), sin( a ), o );
}

vec2 aceSplatUv( vec2 xz ) {
	return ( xz - uGrid.xy + uGridCell.y ) * uGrid.zw;
}

#ifdef ACE_HIGHLANDS
// Heather in bloom over peat: the scan's own light and dark become stems and flowers. Bright
// specks on the tops of tufts flower, dusky purple-pink, thick in patches and thin between; the
// gaps between tufts fall dark to the peat. The average stays near the slot's own color.
// g is the scan's own light and dark about 1. Lean: this runs on most of the moor's pixels.
vec3 aceHeather( float g, float tuft, float bloomP, float hue, float near ) {
	// Near the camera the sprigs carry the bloom; the ground under them is stems and shade.
	float f = smoothstep( 0.2, 0.68, tuft * 0.55 + g * 0.45 - 0.27 ) * ( 0.6 + 0.4 * bloomP ) * ( 1.0 - 0.45 * near );
	vec3 foliage = vec3( 0.056, 0.052, 0.03 ) * ( 0.7 + 0.4 * g );
	// Saturated enough that the purple holds under a warm or grey sky.
	vec3 flower = ( vec3( 0.115, 0.056, 0.088 ) + vec3( 0.035, 0.01, 0.027 ) * hue ) * ( 0.8 + 0.3 * g );
	// Stands past their best fall darker than the ones in full bloom.
	return mix( foliage, flower, f ) * ( ( 0.62 + 0.5 * smoothstep( 0.2, 0.7, tuft ) ) * ( 0.85 + 0.21 * bloomP ) * ( 1.0 - 0.2 * near ) );
}
#endif
#ifdef ACE_DESERT
// Sandstone beds: layers a meter or two thick that wander slowly in height, cream caps over red
// walls over dark, varnished bands, with dark streaks running down steep faces.
vec3 aceStrata( vec3 wp, float face, vec3 tw, float inside ) {
	float y = wp.y + ( texture2D( tGroundNoise, wp.xz * ( 1.0 / 290.0 ) + vec2( 0.21, 0.63 ) ).g - 0.5 ) * 9.0;
	float b1 = texture2D( tGroundNoise, vec2( y * ( 1.0 / 15.0 ), 0.31 ) ).g;
	float b2 = texture2D( tGroundNoise, vec2( y * ( 1.0 / 5.0 ), 0.67 ) ).b;
	vec3 dark = vec3( 0.66, 0.6, 0.62 );
	vec3 cream = vec3( 1.55, 1.38, 1.18 );
	vec3 c = mix( dark, vec3( 1.0 ), smoothstep( 0.3, 0.46, b1 ) );
	c = mix( c, cream, smoothstep( 0.6, 0.74, b1 ) );
	c *= 0.88 + 0.24 * b2;
	float hc = mix( wp.x, wp.z, tw.x / max( tw.x + tw.z, 1e-3 ) );
	// Two scales and a high threshold: a few streaks at uneven spacing, never a row of pleats.
	float streak = texture2D( tGroundNoise, vec2( hc * ( 1.0 / 11.0 ), wp.y * ( 1.0 / 70.0 ) + 0.4 ) ).b * 0.6
		+ texture2D( tGroundNoise, vec2( hc * ( 1.0 / 3.7 ) + 0.29, wp.y * ( 1.0 / 31.0 ) + 0.83 ) ).g * 0.4;
	c *= 1.0 - 0.4 * face * ( 0.3 + 0.7 * inside ) * smoothstep( 0.58, 0.78, streak );
	return mix( vec3( 1.0 ), c, 0.35 + 0.65 * face );
}
#endif
`;

/** Replaces <map_fragment>: computes albedo, roughness, the perturbed world normal, and AO. */
export const GROUND_FRAGMENT_MAIN = /* glsl */ `
{
	vec3 wp = vAceWorld;
	vec2 xz = wp.xz;
	vec3 nG = normalize( vAceNormal );

	vec4 sA = texture2D( tSplatA, aceSplatUv( xz ) );
	vec4 sB = texture2D( tSplatB, aceSplatUv( xz ) );
	float fm = ( sA.r * 255.0 - 128.0 ) / 16.0;
	float rm = ( sA.g * 255.0 - 128.0 ) / 16.0;
	float shade = sA.b;
	float wet = sA.a;
	// Crests above and hollows below the ground around them, near (4 m) and broad (12 m).
	#if defined( ACE_LINKS ) || defined( ACE_DESERT ) || defined( ACE_URBAN ) || defined( ACE_SAVANNA ) || defined( ACE_HIGHLANDS ) || defined( ACE_PAVING )
		vec4 sC = texture2D( tSplatC, aceSplatUv( xz ) );
	#endif
	#if defined( ACE_LINKS ) || defined( ACE_DESERT ) || defined( ACE_URBAN ) || defined( ACE_SAVANNA ) || defined( ACE_HIGHLANDS )
		float relN = ( sC.r * 255.0 - 128.0 ) / 100.0;
		float relB = ( sC.g * 255.0 - 128.0 ) / 20.0;
	#else
		float relN = 0.0;
		float relB = 0.0;
	#endif

	// Beyond the bounds the splat smears its edge texels; the ground there is the theme's own.
	float outside = max( max( uBounds.x - xz.x, xz.x - uBounds.z ), max( uBounds.y - xz.y, xz.y - uBounds.w ) );
	float inB = 1.0 - smoothstep( -1.0, 2.0, outside );
	fm = mix( 8.0, fm, inB );
	rm = mix( 8.0, rm, inB );
	sB *= inB;
	shade *= inB;
	wet *= inB;
	relN *= inB;
	relB *= inB;
	if ( uLook.z > 0.5 ) {
		// Beaches past the bounds, where the generator's carving has stopped.
		float beach = ( 1.0 - inB ) * smoothstep( uLook.y + 2.2, uLook.y + 0.9, wp.y );
		sB.r = max( sB.r, beach );
		wet = max( wet, ( 1.0 - inB ) * smoothstep( uLook.y + 0.5, uLook.y + 0.05, wp.y ) );
	}

	vec4 nzF = texture2D( tGroundNoise, xz * ( 1.0 / 37.0 ) );
	vec4 nzM = texture2D( tGroundNoise, xz * ( 1.0 / 811.0 ) + vec2( 0.37, 0.71 ) );
	vec4 nzT = texture2D( tGroundNoise, xz * ( 1.0 / 53.0 ) + vec2( 0.13, 0.57 ) );
	float nEdge = ( nzF.g - 0.5 ) * 1.3 + ( nzF.a - 0.5 ) * 1.0;

	float w[ ACE_SLOTS ];
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] = 0.0;

	// The facet's own normal: smoothed vertex normals understate a steep riser between gentle
	// neighbors.
	vec3 nF = normalize( cross( dFdx( wp ), dFdy( wp ) ) );
	nF *= sign( nF.y + 1e-4 );

	#define FRAY_AT xz
	${EDGE_WEIGHTS}
	float wRoughAll = wRoughEdge;
	float wOffAll = ( 1.0 - wFair ) * ( 1.0 - wRoughAll );
	float litter = sB.a * uLook.x;
	float alt = clamp( smoothstep( 0.42, 0.72, nzM.b + 0.35 * ( nzF.r - 0.5 ) ) + litter, 0.0, 1.0 );
	#ifdef ACE_DESERT
		// Scree gathers on the slopes under ledges and rims.
		alt = max( alt, smoothstep( 0.975, 0.9, nG.y + 0.03 * nEdge ) );
	#endif
	#ifdef ACE_HIGHLANDS
		alt = ${HEATH_ALT};
	#endif
	#ifdef ACE_SAVANNA
		// Leaves lie where they fall, thickest near the trunk and in drifts; the long grass keeps
		// its own floor everywhere else, and the mown lane wears its share too.
		litter *= smoothstep( 0.25, 0.75, sB.a + 0.5 * ( nzF.b - 0.5 ) + 0.3 * ( nzT.g - 0.5 ) );
		alt = 0.55 * litter;
		w[ S_FAIRWAY ] = wFair * ( 1.0 - 0.45 * litter );
		w[ S_ROUGH ] = ( 1.0 - wFair ) * wRoughAll * ( 1.0 - 0.75 * litter );
		w[ S_OFFALT ] = wOffAll * alt + ( 1.0 - wFair ) * wRoughAll * 0.75 * litter + wFair * 0.45 * litter;
		w[ S_OFF ] = wOffAll * ( 1.0 - alt );
	#else
		w[ S_FAIRWAY ] = wFair;
		w[ S_ROUGH ] = ( 1.0 - wFair ) * wRoughAll * ( 1.0 - 0.6 * litter );
		w[ S_OFFALT ] = wOffAll * alt + ( 1.0 - wFair ) * wRoughAll * 0.6 * litter;
		w[ S_OFF ] = wOffAll * ( 1.0 - alt );
	#endif

	// Overlays, lowest first. Each covers what is below it.
	float steep = ( 1.0 - inB ) * smoothstep( 0.8, 0.7, nG.y + 0.08 * nEdge );
	#ifdef ACE_DESERT
		// Ledges, rims, and canyon walls show bare rock off the fairway, not grassed slopes.
		float nY = mix( nG.y, nF.y, 0.5 );
		steep = max( steep, smoothstep( 0.925, 0.84, nY + 0.05 * nEdge ) * ( 1.0 - wFair ) );
	#endif
	float o;
	// The fray only moves an edge that is there: never a patch out of nothing.
	o = smoothstep( 0.32, 0.68, sB.b + 0.3 * nEdge + 0.2 * fray * smoothstep( 0.0, 0.15, sB.b ) );
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
	w[ S_DIRT ] += o;
	o = smoothstep( 0.4, 0.6, sB.r + 0.22 * nEdge + 0.12 * fray );
	#ifdef ACE_LINKS
		// Past the bounds, steep dune faces are blown-out sand, not rock.
		o = max( o, steep );
		steep = 0.0;
	#endif
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
	w[ S_SAND ] += o;
	#ifdef ACE_FRAY
		// Rock breaks through thin turf at its edge, in fragments, rather than lying as a decal.
		o = smoothstep( 0.22, 0.78, sB.g + ( 0.3 * nEdge + 0.35 * fray ) * smoothstep( 0.0, 0.15, sB.g ) );
		// A thin skin of turf over level rock: grey shows where the stone stands proud, in pieces,
		// and the height blend below picks rock or turf by the scans' own relief.
		o = max( o * ( 0.55 + 0.45 * smoothstep( -0.2, 0.35, fray + 0.4 * ( nzF.a - 0.5 ) ) ), steep );
	#else
		o = max( smoothstep( 0.35, 0.65, sB.g + 0.3 * nEdge ), steep );
	#endif
	#ifdef ACE_DESERT
		// Past the bounds, slickrock breaks through the red soil in broad patches.
		if ( inB < 1.0 ) {
			float slick = texture2D( tGroundNoise, xz * ( 1.0 / 173.0 ) + vec2( 0.71, 0.29 ) ).g * 0.7 + nzM.b * 0.3;
			o = max( o, ( 1.0 - inB ) * smoothstep( 0.6, 0.68, slick + 0.06 * nEdge ) );
		}
	#endif
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
	w[ S_ROCK ] += o;
	float wallFoot = 0.0;
	#ifdef ACE_PAVING
	{
		// Paving and the ground under walls have ruler edges: about a pixel wide at any distance.
		float pw = max( 0.006, 0.6 * max( length( dFdx( xz ) ), length( dFdy( xz ) ) ) );
		float pm = ( sC.a * 255.0 - 128.0 ) / ${PAVE_SCALE}.0;
		o = ( 1.0 - smoothstep( - pw, pw, pm ) ) * inB;
		for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
		w[ S_PATH ] += o;
		#ifdef ACE_WALLS
			float stone;
			float sd = aceWallSd( xz, stone );
			if ( sd < 1.0 ) {
				o = ( 1.0 - smoothstep( - pw, pw, sd ) ) * inB;
				// A wall shades its own foot and a hand's width of ground beside it.
				wallFoot = ( 1.0 - smoothstep( 0.0, 0.5, sd ) ) * inB;
				// Constant indices only: a computed one would push the weights out of registers.
				for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
				w[ S_ROCK ] += o * stone;
				w[ S_PATH ] += o * ( 1.0 - stone );
			}
		#endif
	}
	#endif
	if ( uGreen.w > 0.5 ) {
		float rG = length( xz - uGreen.xy );
		float edge = uGreen.z - 0.45 - 0.45 * ( nzF.g - 0.5 ) * 2.0;
		o = ( 1.0 - smoothstep( edge - 0.05, edge + 0.05, rG ) ) * ( 1.0 - step( 0.97, wet ) );
		for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
		w[ S_GREEN ] += o;
	}
	for ( int k = 0; k < 2; k ++ ) {
		vec2 d = xz - uTee[ k ].xy;
		float along = dot( d, uTee[ k ].zw );
		float side = dot( d, vec2( - uTee[ k ].w, uTee[ k ].z ) );
		float e = max( abs( along ) - uTeeHalf.y, abs( side ) - uTeeHalf.x );
		o = 1.0 - smoothstep( - 0.012, 0.012, e );
		for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
		w[ S_TEE ] += o;
	}

	// Projection weights from the facet itself, so the top projection does not smear down a riser.
	// Flat ground reads only the top projection.
	vec3 nT = normalize( mix( nG, nF, 0.7 ) );
	vec3 tw = pow( abs( nT ), vec3( 6.0 ) );
	tw /= tw.x + tw.y + tw.z;
	bool sides = tw.y < 0.985;
	vec2 dX = dFdx( xz );
	vec2 dY = dFdy( xz );
	vec2 sxX = dFdx( wp.zy );
	vec2 sxY = dFdy( wp.zy );
	vec2 szX = dFdx( wp.xy );
	vec2 szY = dFdy( wp.xy );

	// Anti-tiling: each noise cell gets its own rotation and offset of the tiling; neighbors
	// crossfade where the cell changes, led by texture height so the seam looks like ground.
	#ifdef ACE_ANTITILE
		float kIdx = ( nzT.g * 0.75 + nzT.b * 0.25 ) * 11.0;
		float ia = floor( kIdx );
		float fa = fract( kIdx );
		vec4 tA = aceTile( ia );
		vec4 tB = aceTile( ia + 1.0 );
		mat2 rA = mat2( tA.x, tA.y, - tA.y, tA.x );
		mat2 rB = mat2( tB.x, tB.y, - tB.y, tB.x );
	#else
		vec4 tA = vec4( 1.0, 0.0, 0.0, 0.0 );
		mat2 rA = mat2( 1.0 );
	#endif

	#ifdef ACE_HIGHLANDS
		// Moor grass, heather, and bleached grass read one scan at one scale (layers.ts), so the
		// heather slot samples it once for all three and splits the look after pass 2.
		float moorR = w[ S_ROUGH ];
		float moorO = w[ S_OFF ];
		float moorA = w[ S_OFFALT ];
		w[ S_OFF ] = moorR + moorO + moorA;
		w[ S_ROUGH ] = 0.0;
		w[ S_OFFALT ] = 0.0;
	#endif

	// Pass 1: heights from the top projection, for a blend that looks grown, not painted.
	float h[ ACE_SLOTS ];
	vec4 det[ ACE_SLOTS ];
	float mixS[ ACE_SLOTS ];
	float hMax = -1.0;
	for ( int i = 0; i < ACE_SLOTS; i ++ ) {
		h[ i ] = 0.0;
		mixS[ i ] = 0.0;
		det[ i ] = vec4( 0.0, 0.0, 0.5, 1.0 );
		if ( w[ i ] < 0.004 ) continue;
		float sc = uSlotScale[ i ];
		vec2 p = xz * sc;
		vec2 gx = dX * sc;
		vec2 gy = dY * sc;
		vec4 d0 = textureGrad( tGroundDetail, vec3( rA * p + tA.zw, uSlotLayer[ i ] ), rA * gx, rA * gy );
		d0.rg = transpose( rA ) * ( d0.rg * 2.0 - 1.0 );
		#ifdef ACE_ANTITILE
			vec4 d1 = textureGrad( tGroundDetail, vec3( rB * p + tB.zw, uSlotLayer[ i ] ), rB * gx, rB * gy );
			d1.rg = transpose( rB ) * ( d1.rg * 2.0 - 1.0 );
			float m = smoothstep( 0.2, 0.8, fa + ( d1.b - d0.b ) * 0.7 );
			mixS[ i ] = m;
			d0 = mix( d0, d1, m );
		#endif
		det[ i ] = d0;
		h[ i ] = w[ i ] + d0.b * 0.55;
		hMax = max( hMax, h[ i ] );
	}
	float wSum = 0.0;
	#ifdef ACE_FRAY
		// Where the edge is grown, the blend window opens too: a gradient over a meter or two, not
		// a crisp line however ragged.
		float hWin = 0.22 + 0.4 * frayK;
	#else
		float hWin = 0.22;
	#endif
	for ( int i = 0; i < ACE_SLOTS; i ++ ) {
		w[ i ] = w[ i ] < 0.004 ? 0.0 : max( h[ i ] - hMax + hWin, 0.0 );
		wSum += w[ i ];
	}

	#ifdef ACE_HIGHLANDS
		// The moor's sample and weight, kept from pass 2 and worked up after it, so the loop stays
		// the same for every slot.
		vec4 moorAS = vec4( 0.0 );
		float moorWi = 0.0;
	#endif

	// Pass 2: albedo, roughness, and normals for the slots that survived.
	vec3 alb = vec3( 0.0 );
	float rough = 0.0;
	vec3 tnTop = vec3( 0.0 );
	vec3 tnX = vec3( 0.0 );
	vec3 tnZ = vec3( 0.0 );
	float grassy = 0.0;
	float tall = 0.0;
	float fairW = 0.0;
	float hTex = 0.0;
	for ( int i = 0; i < ACE_SLOTS; i ++ ) {
		if ( w[ i ] <= 0.0 ) continue;
		float wi = w[ i ] / wSum;
		float sc = uSlotScale[ i ];
		vec2 p = xz * sc;
		vec2 gx = dX * sc;
		vec2 gy = dY * sc;
		vec4 a0 = textureGrad( tGroundAlbedo, vec3( rA * p + tA.zw, uSlotLayer[ i ] ), rA * gx, rA * gy );
		#ifdef ACE_ANTITILE
			vec4 a1 = textureGrad( tGroundAlbedo, vec3( rB * p + tB.zw, uSlotLayer[ i ] ), rB * gx, rB * gy );
			a0 = mix( a0, a1, mixS[ i ] );
		#endif
		float bump = uSlotBump[ i ];
		vec2 nTop = det[ i ].rg * bump;
		vec4 aS = a0;
		tnTop += vec3( nTop, 1.0 ) * wi;
		#ifdef ACE_TRIPLANAR
		if ( sides ) {
			aS *= tw.y;
			// Cliff faces may read their own scan.
			float sideLayer = i == S_ROCK ? uRockSide : uSlotLayer[ i ];
			if ( tw.x > 0.02 ) {
				vec3 uvx = vec3( wp.zy * sc, sideLayer );
				aS += textureGrad( tGroundAlbedo, uvx, sxX * sc, sxY * sc ) * tw.x;
				vec2 nx = ( textureGrad( tGroundDetail, uvx, sxX * sc, sxY * sc ).rg * 2.0 - 1.0 ) * bump;
				tnX += vec3( nx, 1.0 ) * wi;
			}
			if ( tw.z > 0.02 ) {
				vec3 uvz = vec3( wp.xy * sc, sideLayer );
				aS += textureGrad( tGroundAlbedo, uvz, szX * sc, szY * sc ) * tw.z;
				vec2 nz = ( textureGrad( tGroundDetail, uvz, szX * sc, szY * sc ).rg * 2.0 - 1.0 ) * bump;
				tnZ += vec3( nz, 1.0 ) * wi;
			}
			aS /= tw.y + ( tw.x > 0.02 ? tw.x : 0.0 ) + ( tw.z > 0.02 ? tw.z : 0.0 );
		}
		#endif
		vec3 tint = uSlotTint[ i ];
		#ifdef ACE_DESERT
			if ( i == S_ROCK ) tint *= aceStrata( wp, 1.0 - tw.y, tw, inB );
		#endif
		#ifdef ACE_HIGHLANDS
			if ( i == S_OFF ) {
				moorAS = aS;
				moorWi = wi;
				continue;
			}
			// Granite under pale lichen, in patches: mid-grey stone, never snow.
			if ( i == S_ROCK ) tint *= mix( vec3( 1.0 ), vec3( 1.2, 1.24, 1.14 ), smoothstep( 0.6, 0.72, det[ i ].b * 0.6 + nzF.a * 0.4 ) );
		#endif
		alb += aS.rgb * tint * wi;
		rough += aS.a * uSlotRough[ i ] * wi;
		grassy += wi * uSlotTurf[ i ];
		tall += i == S_OFF || i == S_OFFALT ? wi : i == S_ROUGH ? 0.45 * wi : 0.0;
		fairW += i == S_FAIRWAY ? wi : 0.0;
		hTex += det[ i ].b * wi;
	}
	#ifdef ACE_HIGHLANDS
		float moorW = w[ S_OFF ];
		if ( moorWi > 0.0 ) {
			// The split, with edges that follow the tufts: heather reaches into the grass beside it
			// and grass breaks through the heather, plant by plant, not along a painted line.
			float tuftH = det[ S_OFF ].b - 0.5;
			float shR = smoothstep( 0.15, 0.85, moorR / max( moorR + moorO + moorA, 1e-4 ) + 0.6 * tuftH );
			// Never a solid fill: heather keeps a share of every patch, so none reads as a painted blotch.
		float shA = ( 1.0 - shR ) * 0.75 * smoothstep( 0.15, 0.85, moorA / max( moorO + moorA, 1e-4 ) - 0.7 * tuftH );
			float shO = 1.0 - shR - shA;
			// Heather tufts and the gaps between them: the scan's own height, and clumps a meter across.
			float tuft = det[ S_OFF ].b * 0.7 + nzF.a * 0.3;
			// Patches where the heather is thick in bloom.
			// A meter or two across, not blotches the size of a green.
			float bloomP = smoothstep( 0.3, 0.72, nzF.a * 0.4 + nzF.b * 0.35 + nzT.a * 0.25 );
			// Only the near layer of sprigs is dense enough to carry the bloom (grass.ts).
			vec2 toCam = wp.xz - cameraPosition.xz;
			float heathNear = uGrassOn * ( 1.0 - smoothstep( 16.0, 64.0, dot( toCam, toCam ) ) );
			vec3 c = moorAS.rgb * uSlotTint[ S_ROUGH ] * shR;
			float g = clamp( dot( moorAS.rgb, uSlotTint[ S_OFF ] * vec3( 0.2126, 0.7152, 0.0722 ) ) * ${HEATH_INV}, 0.3, 2.2 );
			vec3 heath = aceHeather( g, tuft, bloomP, nzM.r, heathNear );
			// Old, brown stands and young, green ones among the bloom, in patches a few meters across.
			float age = nzF.g * 0.55 + nzT.b * 0.45;
			heath = mix( heath, vec3( dot( heath, vec3( 0.2126, 0.7152, 0.0722 ) ) ) * vec3( 1.3, 1.02, 0.66 ), 0.6 * smoothstep( 0.56, 0.72, age ) );
			heath = mix( heath, heath.ggg * vec3( 0.9, 1.15, 0.7 ), 0.45 * smoothstep( 0.44, 0.3, age ) );
			c += heath * shO;
			// Heather tufts reach into the bleached grass.
			c += moorAS.rgb * uSlotTint[ S_OFFALT ] * mix( vec3( 1.0 ), vec3( 0.62, 0.46, 0.58 ), 0.55 * smoothstep( 0.42, 0.68, tuft ) ) * shA;
			alb += c * moorWi;
			rough += moorAS.a * ( shR * uSlotRough[ S_ROUGH ] + shO * uSlotRough[ S_OFF ] + shA * uSlotRough[ S_OFFALT ] ) * moorWi;
			grassy += moorWi * ( shR * uSlotTurf[ S_ROUGH ] + shO * uSlotTurf[ S_OFF ] + shA * uSlotTurf[ S_OFFALT ] );
			tall += moorWi * ( 0.45 * shR + shO + shA );
			hTex += det[ S_OFF ].b * moorWi;
			// Each moor slot's own share again, for the tints below.
			w[ S_ROUGH ] = moorW * shR;
			w[ S_OFFALT ] = moorW * shA;
			w[ S_OFF ] = moorW * shO;
		}
		aceHeath = w[ S_OFF ] / wSum;
	#endif

	// Color drift over tens of meters, and patches of lush and dry turf on grass.
	float drift = ( nzM.r - 0.5 ) * 0.34 + ( nzM.g - 0.5 ) * 0.22 + ( nzF.r - 0.5 ) * 0.1;
	alb *= 1.0 + drift;
	float dry = smoothstep( 0.32, 0.72, nzM.a * 0.65 + nzF.r * 0.35 );
	alb *= mix( vec3( 1.0 ), mix( uHueLush, uHueDry, dry ), 0.75 * grassy );
	// Scattered worn spots a meter or two across.
	float worn = smoothstep( 0.68, 0.8, nzF.b * 0.6 + nzT.a * 0.4 ) * grassy;
	alb = mix( alb, alb * vec3( 1.25, 1.05, 0.75 ), 0.5 * worn );
	// A marsh hazard's weight and standing water, read early so a bunker's lip can give way to mud.
	vec2 mk = vec2( 0.0 );
	#ifdef ACE_MARSH
		vec4 mkT = texture2D( tMarsh, aceSplatUv( xz ) );
		mk = mkT.rg * inB;
	#endif
	float marshK = smoothstep( 0.05, 0.4, mk.r );
	#if defined( ACE_LINKS ) || defined( ACE_DESERT ) || defined( ACE_URBAN ) || defined( ACE_SAVANNA ) || defined( ACE_HIGHLANDS )
		// Humps and hollows show in the turf: crests dry out and bleach, water and seed gather below.
		// Mown turf has little relief, so it answers to a few centimeters; dunes to decimeters.
		float relT = relN + 0.15 * relB;
		float turfCrest = smoothstep( 0.012, 0.09, relT );
		float turfHollow = smoothstep( -0.012, -0.09, relT );
		alb *= mix( vec3( 1.0 ), uHueDry * 1.05, turfCrest * 0.65 * grassy * ( 1.0 - tall ) );
		alb *= mix( vec3( 1.0 ), uHueLush * 0.84, turfHollow * 0.55 * grassy * ( 1.0 - tall ) );
		float crest = smoothstep( 0.05, 0.45, relN + 0.25 * relB );
		float hollow = smoothstep( -0.05, -0.45, relN + 0.25 * relB );
	#endif
	#ifdef ACE_LINKS
	{
		// Mowing stripes down the fairway, along the line from the tee: the plainest sign of short
		// grass from far up the hole.
		float mow = dot( xz - uTee[ 0 ].xy, vec2( - uTee[ 0 ].w, uTee[ 0 ].z ) ) * ( 1.0 / 5.5 );
		float band = smoothstep( -0.25, 0.25, sin( mow * 3.14159 ) ) - 0.5;
		alb *= 1.0 + 0.11 * band * fairW;
	}
	{
		// Fescue combed by the wind: streaks along it, and gusts rolling through as broad pale bands
		// where bent blades show their undersides.
		vec2 wd = uWindG.xy;
		float al = dot( xz, wd );
		float ac = dot( xz, vec2( - wd.y, wd.x ) );
		// Combed only a little longer than wide: long, thin streaks read as motion blur from above.
		float comb = texture2D( tGroundNoise, vec2( al * ( 1.0 / 13.0 ), ac * ( 1.0 / 4.3 ) ) ).b;
		float combF = texture2D( tGroundNoise, vec2( al * ( 1.0 / 5.0 ), ac * ( 1.0 / 1.9 ) ) ).a;
		float ph = al * 0.11 - uWindG.w * ( 0.6 + 0.9 * uWindG.z ) + ( nzM.g - 0.5 ) * 9.0 + ( nzF.a - 0.5 ) * 2.5;
		float wave = smoothstep( 0.15, 1.0, sin( ph ) ) * ( 0.3 + 0.7 * uWindG.z );
		float k = 0.9 + 0.32 * ( comb - 0.5 ) + 0.14 * ( combF - 0.5 ) + 0.22 * wave;
		// Tussocks a meter or two across, shadowed between, and bare patches among them.
		k *= ( 0.8 + 0.4 * nzF.a ) * ( 0.88 + 0.3 * fray );
		// Near the camera the blades carry the color; the floor under them is in their shade.
		k *= 1.0 - 0.32 * uGrassOn * ( 1.0 - smoothstep( 16.0, 28.0, length( wp - cameraPosition ) ) );
		alb *= mix( vec3( 1.0 ), k * mix( vec3( 1.0 ), vec3( 1.04, 1.04, 0.95 ), wave ), tall );
		// Fescue bleaches on the dune crests and grows rank and green in the slacks between.
		alb *= mix( vec3( 1.0 ), vec3( 1.12, 1.08, 0.96 ), crest * tall );
		alb *= mix( vec3( 1.0 ), vec3( 0.84, 0.88, 0.8 ), hollow * tall );
		// Gorse and heather in dark drifts across the dunes, thicker past the bounds.
		float gorse = smoothstep( 0.64, 0.8, texture2D( tGroundNoise, xz * ( 1.0 / 47.0 ) + vec2( 0.62, 0.14 ) ).g * 0.75 + nzF.a * 0.25 );
		alb = mix( alb, vec3( 0.075, 0.075, 0.04 ), gorse * mix( 0.22, 0.42, 1.0 - inB ) * ( w[ S_OFF ] + w[ S_OFFALT ] ) / wSum );
	}
	#endif
	#ifdef ACE_DESERT
		// Straw grass in patches across the hardpan.
		float straw = smoothstep( 0.48, 0.78, nzF.a * 0.55 + nzT.b * 0.45 );
		alb = mix( alb, alb * vec3( 1.04, 0.98, 0.74 ), straw * fairW );
		// Sage and blackbrush fleck the soil: thinly among the planted shrubs, thickly past the bounds.
		float offW = ( w[ S_OFF ] + w[ S_OFFALT ] + w[ S_DIRT ] ) / wSum;
		float sage = smoothstep( 0.58, 0.72, texture2D( tGroundNoise, xz * ( 1.0 / 4.3 ) ).a ) * smoothstep( 0.3, 0.6, nzM.g );
		alb = mix( alb, vec3( 0.06, 0.065, 0.045 ), sage * offW * mix( 0.3, 0.55, 1.0 - inB ) );
		// Wind scours the crests pale; finer red soil settles in the hollows.
		alb *= mix( vec3( 1.0 ), vec3( 1.1, 1.12, 1.14 ), crest * offW );
		alb *= mix( vec3( 1.0 ), vec3( 0.86, 0.82, 0.8 ), hollow * offW );
		// Soils change across the country: red over the shales, buff where the sandstone weathers.
		float buff = smoothstep( 0.45, 0.7, texture2D( tGroundNoise, xz * ( 1.0 / 260.0 ) + vec2( 0.11, 0.83 ) ).r );
		alb *= mix( vec3( 1.0 ), vec3( 1.18, 1.32, 1.42 ), 0.55 * buff * offW );
	#endif
	#if defined( ACE_LINKS ) || defined( ACE_DESERT )
	{
		// Blowouts, bunkers, and dry washes are cuts below the ground: its lip stands over the sand, so the
		// sand just inside the edge nearest the eye lies in the lip's shadow, and the far side shows
		// a ragged, darker face where the turf breaks away. Where the sand meets rock there is no lip.
		float sandW = w[ S_SAND ] / wSum * ( 1.0 - marshK ) * ( 1.0 - smoothstep( 0.0, 0.3, sB.g ) );
		if ( sandW > 0.0 ) {
			vec2 toEye = cameraPosition.xz - xz;
			toEye *= 1.0 / max( length( toEye ), 1e-3 );
			// How much less sand there is a meter or so toward the eye, and away from it.
			float reach = 1.1 + 0.6 * frayK;
			float sNear = textureLod( tSplatB, aceSplatUv( xz + toEye * reach ), 0.0 ).r * inB;
			float sFar = textureLod( tSplatB, aceSplatUv( xz - toEye * reach ), 0.0 ).r * inB;
			float nearLip = smoothstep( 0.05, 0.6, sB.r - sNear + 0.15 * fray );
			float farFace = smoothstep( 0.1, 0.6, sB.r - sFar + 0.2 * fray );
			alb *= 1.0 - 0.34 * nearLip * sandW;
			alb = mix( alb, alb * vec3( 0.62, 0.6, 0.52 ), 0.45 * farFace * sandW );
			// The floor is never one flat fill: damp hollows and wind-sorted streaks of paler grains.
			alb *= 1.0 + sandW * ( 0.14 * fray - 0.12 * smoothstep( 0.55, 0.8, nzF.b ) );
		}
	}
	#endif
	#ifdef ACE_SAVANNA
	{
		// Field grass, cut rough: tussocks and the thin ground between them a meter or two across,
		// never an even sward.
		float field = ( w[ S_FAIRWAY ] + w[ S_GREEN ] + w[ S_ROUGH ] ) / wSum;
		float meadow = w[ S_OFF ] / wSum;
		float lane = fairW + w[ S_GREEN ] / wSum;
		// Tussocks stand darker and greener than the thin, yellowing ground between them.
		float tuss = nzF.a * 0.6 + nzT.a * 0.4;
		alb *= mix( vec3( 1.0 ), mix( vec3( 1.22, 1.12, 0.86 ), vec3( 0.74, 0.86, 0.72 ), smoothstep( 0.3, 0.7, tuss ) ), 0.85 * field );
		// Clover and plantain: low, dark, blue-green mats a pace or two across.
		float mat = smoothstep( 0.7, 0.8, nzT.r * 0.6 + nzF.g * 0.4 );
		alb = mix( alb, vec3( 0.045, 0.085, 0.036 ) * ( 0.7 + 0.6 * hTex ), 0.5 * mat * field );
		// Thatch: the last cut lies where it fell and bleaches to straw, in swathes along the lane
		// and in drifts off it.
		float along = dot( xz - uTee[ 0 ].xy, uTee[ 0 ].zw );
		float across = dot( xz - uTee[ 0 ].xy, vec2( - uTee[ 0 ].w, uTee[ 0 ].z ) );
		float swath = texture2D( tGroundNoise, vec2( along * ( 1.0 / 11.0 ), across * ( 1.0 / 4.5 ) ) ).g;
		float thatch = smoothstep( 0.42, 0.7, swath * 0.6 + nzF.g * 0.4 ) * ( lane + 0.35 * ( field - lane ) );
		alb = mix( alb, vec3( 0.23, 0.19, 0.1 ) * ( 0.6 + 0.8 * hTex ), 0.45 * thatch );
		// Bare earth worn through where feet gather: round the basket and the tee pads, and in
		// scuffs anywhere mown. (grass.ts thins its blades by the same tread.)
		float bare = max( ${SAVANNA_TREAD}, smoothstep( 0.72, 0.84, nzF.b * 0.55 + nzT.a * 0.45 ) * 0.55 ) * field * inB;
		alb = mix( alb, vec3( 0.088, 0.068, 0.046 ) * ( 0.7 + 0.6 * hTex ) * ( 0.8 + 0.4 * nzF.a ), 0.8 * bare );
		// The long grass from above and afar: straw heads over green, in drifts, darker where it is rank.
		float heads = smoothstep( 0.3, 0.7, nzF.g * 0.5 + nzT.a * 0.5 );
		float far = smoothstep( 14.0, 40.0, length( wp - cameraPosition ) );
		vec3 sward = mix( vec3( 0.08, 0.112, 0.038 ), vec3( 0.15, 0.155, 0.072 ), 0.25 + 0.45 * heads + 0.5 * ( nzM.g - 0.5 ) ) * ( 0.86 + 0.28 * nzF.a );
		alb = mix( alb, sward, meadow * mix( 0.35, 0.9, far ) * mix( 1.0, far, uGrassOn ) );
	}
	#endif
	#ifdef ACE_URBAN
	{
		// Mowing stripes down the lawns, along the line from the tee: faint and slow, coming and going
		// with the mower's passes, never a pattern to count.
		float mow = dot( xz - uTee[ 0 ].xy, vec2( - uTee[ 0 ].w, uTee[ 0 ].z ) ) * ( 1.0 / 6.5 );
		float band = smoothstep( -0.5, 0.5, sin( mow * 3.14159 ) ) - 0.5;
		float pass = smoothstep( 0.35, 0.7, nzM.g * 0.6 + nzF.r * 0.4 );
		alb *= 1.0 + 0.075 * band * fairW * ( 0.35 + 0.65 * pass );
		// Park grass: longer and a little uneven, never wild.
		float park = ( w[ S_ROUGH ] + w[ S_OFF ] + w[ S_OFFALT ] ) / wSum;
		alb *= 1.0 + park * ( 0.2 * ( nzF.a - 0.5 ) + 0.12 * ( nzT.a - 0.5 ) );
		#ifdef ACE_PAVING
			// Tarmac wears paler along the middle, where feet go, and darkens with grime at the edge.
			float pathW = w[ S_PATH ] / wSum;
			float pm = ( sC.a * 255.0 - 128.0 ) / ${PAVE_SCALE}.0;
			float wear = smoothstep( 0.4, 0.75, nzF.b * 0.6 + nzT.a * 0.4 ) * smoothstep( -0.3, -1.0, pm );
			alb *= 1.0 + pathW * ( 0.12 * wear - 0.18 * smoothstep( -0.25, -0.02, pm ) );
		#endif
	}
	#endif
	#ifdef ACE_HIGHLANDS
	// Peat lies wet and black in the hollows of the moor; the knolls dry out paler.
	if ( moorW > 0.0 ) {
		float moor = moorW / wSum;
		// Peat hags: the cut faces of the moor's banks and knolls show black peat, not heather. A
		// tint, not a slot of its own, so the moor samples no more scans for it.
		float hag = smoothstep( 0.9, 0.83, mix( nG.y, nF.y, 0.6 ) + 0.05 * nEdge ) * inB;
		// Moor grass in tussocks, shadowed between.
		float tus = w[ S_ROUGH ] / wSum;
		alb *= ( 1.0 + moor * ( 0.06 * crest - 0.31 * hollow ) ) * ( 1.0 + tus * ( 0.3 * hTex + 0.25 * nzF.a - 0.275 ) );
		alb = mix( alb, vec3( 0.034, 0.025, 0.017 ) * ( 0.7 + 0.6 * hTex ), 0.85 * hag * moor );
	}
	// Grazed turf is never even: paler, yellower patches and darker, mossy ones a few meters across.
	alb *= mix( vec3( 1.0 ), vec3( 1.0 + 0.22 * ( nzF.b - 0.5 ) + 0.16 * ( nzT.g - 0.5 ) ) * mix( vec3( 0.94, 1.0, 1.06 ), vec3( 1.06, 1.0, 0.86 ), nzF.g ), fairW );
	#endif
	#if defined( ACE_LINKS ) || defined( ACE_DESERT ) || defined( ACE_URBAN ) || defined( ACE_SAVANNA ) || defined( ACE_HIGHLANDS )
	{
		// Ponds and burns sit below their banks, so from up the hole the surface itself is hidden.
		// What shows is the bank: damp and rank, darker than the land around it. Sand there is wet
		// sand, not turf.
		float shore = sC.b * inB;
		vec3 rank = uShoreTint * ( 0.6 + 0.8 * hTex ) * ( 0.8 + 0.4 * nzF.a );
		vec3 shoreC = mix( rank, alb * vec3( 0.34, 0.35, 0.3 ), w[ S_SAND ] / wSum );
		alb = mix( alb, shoreC, uShore * shore );
	}
	#endif

	aceMarsh = 0.0;
	acePool = 0.0;
	aceMud = 0.0;
	#ifdef ACE_MARSH
	// Only pixels on or near the marsh pay for it; it is one region, so whole tiles skip together.
	if ( mk.r > 0.002 ) {
		// A marsh hazard: dark, rank sward that comes in over several meters in patches, mud where
		// the sand was, and a skim of water in the pans and hollows. The painted line stays outside.
		#ifdef ACE_ANTITILE
			// Explicit gradients: implicit ones are undefined inside a branch.
			vec4 nzP = textureGrad( tGroundNoise, xz * ( 1.0 / 6.1 ) + vec2( 0.41, 0.17 ), dX * ( 1.0 / 6.1 ), dY * ( 1.0 / 6.1 ) );
			vec4 nzL = textureGrad( tGroundNoise, xz * ( 1.0 / 1.7 ) + vec2( 0.83, 0.29 ), dX * ( 1.0 / 1.7 ), dY * ( 1.0 / 1.7 ) );
		#else
			// Low: the patches come baked into the marsh map already read, and the fine layer from
			// channels already read, so the marsh samples nothing of its own.
			vec4 nzP = vec4( mkT.a, mkT.b, clamp( 0.5 + 0.9 * ( mkT.a - mkT.b ), 0.0, 1.0 ), mkT.a );
			vec4 nzL = vec4( nzF.a, nzP.b, nzT.a, mkT.b );
		#endif
		// Patches with thresholds across the whole ramp, so islands of sward stand out in the rough
		// and tongues of rough reach into the marsh; the outer ones are only half turned.
		float edgeT = 0.5 + 0.8 * ( nzP.g - 0.5 ) + 0.35 * ( nzF.g - 0.5 );
		float m = smoothstep( edgeT - 0.12, edgeT + 0.12, mk.r ) * ( 0.45 + 0.55 * smoothstep( 0.2, 0.85, mk.r ) );
		// The ground's own light and dark (tussocks, litter, the scan's grain) carried into the sward.
		float detail = clamp( dot( alb, vec3( 0.2126, 0.7152, 0.0722 ) ) / uMarshRef, 0.55, 1.35 );
		// Mottled a meter or two across: rank tussocks and the shade between them, never a lawn.
		vec3 sward = uMarshSward * detail * ( 0.8 + 0.4 * nzP.a ) * ( 0.85 + 0.3 * hTex ) * ( 0.7 + 0.6 * nzL.r );
		#ifdef ACE_ANTITILE
			// Reddening drifts, and last year's blades lying bleached; Low keeps the sward's own
			// patches and the black wet ground between the tussocks, which carry the read.
			float rust = smoothstep( 0.55, 0.75, nzM.g * 0.45 + nzF.b * 0.55 );
			sward = mix( sward, uMarshRust * detail * ( 0.7 + 0.6 * hTex ), 0.7 * rust );
			float straw = smoothstep( 0.45, 0.85, nzP.r * 0.6 + nzL.b * 0.4 );
			sward = mix( sward, uMarshSward * vec3( 1.9, 1.6, 1.75 ) * detail, 0.35 * straw );
		#endif
		sward *= 1.0 - 0.3 * smoothstep( 0.55, 0.8, nzL.r * 0.5 + nzP.b * 0.5 );
		// Sand here is grey mud with a soft margin, not a bunker. It follows the region, not the
		// sward's patches, so no pale sand shows through where the sward is only half turned.
		// Wherever the blend still holds any sand it is mud too, or a pale rim shows at the margin.
		aceMud = clamp( max( smoothstep( 0.3, 0.6, sB.r + 0.25 * nEdge + 0.35 * ( nzP.b - 0.5 ) ), 1.6 * w[ S_SAND ] / wSum ), 0.0, 1.0 ) * marshK;
		float pk = mk.g + 0.2 * ( nzF.g - 0.5 ) + 0.12 * ( nzT.a - 0.5 ) + 0.1 * ( nzP.r - 0.5 );
		// Bare wet mud round the pans and in drifts between the stands (marsh.ts MUD_LEVEL), ragged
		// at its edge: what keeps the marsh dark, low, and wet from up the hole.
		aceMud = max( aceMud, smoothstep( 0.1, 0.2, pk ) * smoothstep( 0.3, 0.6, mk.r ) );
		// The sand's grain, flattened, is the mud's; sward creeps over it in drifts.
		// (Against the sand's own mean where it is sand, the dune ground's where the pans are.)
		float grain = clamp( dot( alb, vec3( 0.2126, 0.7152, 0.0722 ) ) / ( mix( 1.0, 1.9, w[ S_SAND ] / wSum ) * uMarshRef ), 0.6, 1.4 );
		vec3 mud = uMarshPool * vec3( 2.0, 1.7, 1.3 ) * grain * ( 0.7 + 0.6 * nzL.g ) * ( 0.85 + 0.3 * nzP.a );
		#ifdef ACE_ANTITILE
			mud = mix( mud, sward * 0.7, 0.5 * smoothstep( 0.5, 0.8, nzL.a * 0.6 + nzP.g * 0.4 ) );
		#endif
		alb = mix( alb, mud, aceMud );
		// The rough just outside turns rank and damp before the marsh proper.
		alb *= mix( vec3( 1.0 ), vec3( 0.8, 0.86, 0.72 ), 0.6 * marshK * ( 1.0 - m ) * ( 1.0 - aceMud ) );
		alb = mix( alb, sward, m * ( 1.0 - aceMud ) );
		// Each pool has a dark, sodden rim, then a crisp waterline: a soft one reads as a patch of
		// light on the mud, not as water. (Low keeps the waterline alone.)
		#ifdef ACE_ANTITILE
			alb *= 1.0 - ( 0.35 + 0.15 * aceMud ) * smoothstep( 0.3, 0.5, pk ) * m;
		#endif
		// About a pixel wide, from the footprint (no derivatives inside this branch).
		float pw = max( 0.012, 0.3 * max( length( dX ), length( dY ) ) );
		acePool = smoothstep( 0.5 - pw, 0.5 + pw, pk ) * m;
		// The bed shows through from above: dark mud under clear water, not a hole.
		alb = mix( alb, uMarshPool * ( 1.6 + 0.6 * hTex ), acePool );
		aceMarsh = m;
	}
	#endif

	// Under canopies: less sky, and a darker, damper floor.
	aceAO = 1.0 - 0.6 * shade;
	alb *= 1.0 - 0.22 * shade;
	#ifdef ACE_WALLS
		aceAO *= 1.0 - 0.45 * wallFoot;
		alb *= 1.0 - 0.4 * wallFoot;
	#endif

	// Wet banks: darker, glossier. Under the water (wet saturates there) the bed loses its gloss:
	// light reaches it scattered, and the water surface does the reflecting.
	float wetK = wet * wet;
	float under = smoothstep( 0.9, 1.0, wet );
	aceWet = wetK * ( 1.0 - under );
	aceSubmerged = under;
	alb *= 1.0 - 0.45 * wetK - 0.15 * under;
	rough = mix( mix( rough, 0.22, 0.8 * wetK ), 0.95, under );
	#ifdef ACE_MARSH
		// A marsh's sward is sodden; its pools are open water, glassy and level, and show the sky.
		aceWet = max( aceWet, max( 0.45 * aceMarsh + 0.15 * aceMud, acePool ) );
		rough = mix( mix( mix( rough, 0.5, 0.5 * aceMarsh ), 0.42, aceMud ), 0.03, acePool );
	#endif
	aceRoughness = clamp( rough, 0.04 - 0.01 * acePool, 1.0 );

	// Whiteout-blended triplanar normals (OpenGL tangent space; v follows +z, +y on the sides).
	vec3 nW;
	{
		vec3 t = tnTop;
		vec3 top = vec3( t.x + nG.x, abs( t.z ) * nG.y, t.y + nG.z );
		nW = top * tw.y;
		#ifdef ACE_TRIPLANAR
		if ( sides ) {
			vec3 sx = vec3( abs( tnX.z ) * nG.x, tnX.y + nG.y, tnX.x + nG.z );
			vec3 sz = vec3( tnZ.x + nG.x, tnZ.y + nG.y, abs( tnZ.z ) * nG.z );
			if ( tw.x > 0.02 ) nW += sx * tw.x;
			if ( tw.z > 0.02 ) nW += sz * tw.z;
		}
		#endif
		// Water flattens the bank's bumps; a marsh's mud and pools lie level whatever the ground under them.
		#ifdef ACE_MARSH
			nW = normalize( mix( nW, nG, max( 0.6 * wetK, 0.7 * aceMud ) ) );
			// A faint chop from the scan's own bumps, so a pool shows more than the hazy horizon.
			nW = normalize( mix( nW, vec3( 0.14 * tnTop.x, 1.0, 0.14 * tnTop.y ), acePool ) );
		#else
			nW = normalize( mix( nW, nG, 0.6 * wetK ) );
		#endif
	}
	aceNormalW = nW;
	diffuseColor.rgb = alb;
	if ( uLook.w > 0.5 ) {
		int dv = int( uLook.w + 0.5 );
		if ( dv == 1 ) aceDebug = alb;
		else if ( dv == 2 ) aceDebug = vec3( aceRoughness );
		else if ( dv == 3 ) aceDebug = nW * 0.5 + 0.5;
		else if ( dv == 5 ) aceDebug = vec3( nzM.b, litter, 0.0 );
		else if ( dv == 6 ) aceDebug = vec3( nzF.r, nzF.g, nzF.a );
		else {
			// Slots as colors: fairway, green, rough, off, offAlt, dirt, sand, rock, tee.
			#ifdef ACE_PAVING
				vec3 pal[ ACE_SLOTS ] = vec3[]( vec3( 0.1, 0.8, 0.1 ), vec3( 0.5, 1.0, 0.5 ), vec3( 0.05, 0.35, 0.05 ), vec3( 0.35, 0.2, 0.05 ), vec3( 0.7, 0.35, 0.1 ), vec3( 0.25, 0.12, 0.05 ), vec3( 1.0, 0.9, 0.5 ), vec3( 0.5, 0.5, 0.55 ), vec3( 1.0, 1.0, 1.0 ), vec3( 0.2, 0.3, 0.9 ) );
			#else
				vec3 pal[ ACE_SLOTS ] = vec3[]( vec3( 0.1, 0.8, 0.1 ), vec3( 0.5, 1.0, 0.5 ), vec3( 0.05, 0.35, 0.05 ), vec3( 0.35, 0.2, 0.05 ), vec3( 0.7, 0.35, 0.1 ), vec3( 0.25, 0.12, 0.05 ), vec3( 1.0, 0.9, 0.5 ), vec3( 0.5, 0.5, 0.55 ), vec3( 1.0, 1.0, 1.0 ) );
			#endif
			aceDebug = vec3( 0.0 );
			for ( int i = 0; i < ACE_SLOTS; i ++ ) aceDebug += pal[ i ] * w[ i ] / wSum;
		}
	}
}
`;

export const GROUND_DEBUG = /* glsl */ `
#include <opaque_fragment>
if ( uLook.w > 0.5 ) gl_FragColor = vec4( aceDebug * 0.3, 1.0 );
`;

/** After <lights_physical_fragment>: litter, blades, and soil shadow their own grazing sheen; wet ground does not. */
export const GROUND_SPECULAR = /* glsl */ `
#include <lights_physical_fragment>
material.specularColor *= mix( 0.55, 1.0, aceWet );
material.specularF90 = mix( 0.3, 1.0, aceWet );
#ifdef ACE_HIGHLANDS
// Heather is a deep, matte canopy: looking into a low sun it stays dark and purple, not a sheet of
// sheen.
material.specularF90 *= 1.0 - 0.75 * aceHeath;
material.specularColor *= 1.0 - 0.6 * aceHeath;
#endif
#ifdef ACE_MARSH
// A marsh pool is open water: at a grazing angle it holds the sky, the brightest thing in the
// marsh and what gives it away from the tee; from above, water's own low reflectance.
material.specularF90 = mix( material.specularF90, 1.0, acePool );
material.specularColor = mix( material.specularColor, vec3( 0.03 ), acePool );
// Sward stays dark and saturated from every side: rank blades break up the sheen a wet film would
// throw toward a low sun, so looking into the light the marsh never lifts to the tone of the
// bleached dunes around it. Bare mud keeps a dull wet glint. Its pools keep their own.
float aceMarshK = aceMarsh * ( 1.0 - aceMud ) * ( 1.0 - acePool );
float aceMudK = aceMud * ( 1.0 - acePool );
material.specularF90 = mix( mix( material.specularF90, 0.06, aceMarshK ), 0.16, aceMudK );
material.specularColor *= 1.0 - 0.5 * max( aceMarshK, aceMudK );
#endif
if ( aceSubmerged > 0.0 ) {
	material.specularColor *= 1.0 - 0.8 * aceSubmerged;
	material.specularF90 *= 1.0 - 0.8 * aceSubmerged;
}
`;

/**
 * The renderer's height fog with the haze thinned by uFogScale. Desert and coastal air is clearer
 * than the preset haze reads on miles of open ground, so far terrain keeps its color to the horizon.
 */
export const GROUND_FOG = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor;
		vec3 aceFogTint = fogColor;
		if ( aceFogHeight.w > 0.0 ) {
			vec3 aceRay = ( vec4( vFogViewPosition, 0.0 ) * viewMatrix ).xyz;
			float aceDist = length( aceRay );
			float aceRise = clamp( aceFogHeight.x * aceRay.y, - 30.0, 30.0 );
			float aceDepth = fogDensity * uFogScale * aceDist * exp( clamp( - aceFogHeight.x * ( cameraPosition.y - aceFogHeight.y ), - 30.0, 30.0 ) );
			aceDepth *= abs( aceRise ) > 1e-4 ? ( 1.0 - exp( - aceRise ) ) / aceRise : 1.0;
			float aceFlat = length( aceRay.xz );
			aceDepth += 4.0 * smoothstep( aceFogHeight.z, aceFogHeight.w, aceFlat );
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

export const GROUND_ROUGHNESS = /* glsl */ `
float roughnessFactor = aceRoughness;
`;

export const GROUND_NORMAL = /* glsl */ `
normal = normalize( ( viewMatrix * vec4( aceNormalW, 0.0 ) ).xyz );
`;

export const GROUND_AO = /* glsl */ `
{
	float ambientOcclusion = aceAO;
	reflectedLight.indirectDiffuse *= ambientOcclusion;
	#if defined( USE_ENVMAP ) && defined( STANDARD )
		float dotNVao = saturate( dot( geometryNormal, geometryViewDir ) );
		reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNVao, ambientOcclusion, material.roughness );
	#endif
}
`;
