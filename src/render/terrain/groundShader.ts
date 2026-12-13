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
import { SLOT_COUNT, SLOTS } from './layers';

const S = (name: (typeof SLOTS)[number]) => SLOTS.indexOf(name);

export const GROUND_VERTEX_PARS = /* glsl */ `
varying vec3 vAceWorld;
varying vec3 vAceNormal;
`;

export const GROUND_VERTEX = /* glsl */ `
vAceWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vAceNormal = normalize( mat3( modelMatrix ) * objectNormal );
`;

export const GROUND_FRAGMENT_PARS = /* glsl */ `
#define ACE_SLOTS ${SLOT_COUNT}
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

	// Beyond the bounds the splat smears its edge texels; the ground there is the theme's own.
	float outside = max( max( uBounds.x - xz.x, xz.x - uBounds.z ), max( uBounds.y - xz.y, xz.y - uBounds.w ) );
	float inB = 1.0 - smoothstep( -1.0, 2.0, outside );
	fm = mix( 8.0, fm, inB );
	rm = mix( 8.0, rm, inB );
	sB *= inB;
	shade *= inB;
	wet *= inB;
	if ( uLook.z > 0.5 ) {
		// Beaches past the bounds, where the generator's carving has stopped.
		float beach = ( 1.0 - inB ) * smoothstep( uLook.y + 2.2, uLook.y + 0.9, wp.y );
		sB.r = max( sB.r, beach );
		wet = max( wet, ( 1.0 - inB ) * smoothstep( uLook.y + 0.5, uLook.y + 0.05, wp.y ) );
	}

	vec4 nzF = texture2D( tGroundNoise, xz * ( 1.0 / 37.0 ) );
	vec4 nzM = texture2D( tGroundNoise, xz * ( 1.0 / 811.0 ) + vec2( 0.37, 0.71 ) );
	float nEdge = ( nzF.g - 0.5 ) * 1.3 + ( nzF.a - 0.5 ) * 1.0;

	float w[ ACE_SLOTS ];
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] = 0.0;

	float wFair = 1.0 - smoothstep( -0.07, 0.07, fm + 0.1 * nEdge );
	float wRoughAll = 1.0 - smoothstep( -0.3, 0.3, rm + 0.55 * nEdge + 0.7 * ( nzF.r - 0.5 ) );
	float wOffAll = ( 1.0 - wFair ) * ( 1.0 - wRoughAll );
	float litter = sB.a * uLook.x;
	float alt = clamp( smoothstep( 0.42, 0.72, nzM.b + 0.35 * ( nzF.r - 0.5 ) ) + litter, 0.0, 1.0 );
	w[ S_FAIRWAY ] = wFair;
	w[ S_ROUGH ] = ( 1.0 - wFair ) * wRoughAll * ( 1.0 - 0.6 * litter );
	w[ S_OFFALT ] = wOffAll * alt + ( 1.0 - wFair ) * wRoughAll * 0.6 * litter;
	w[ S_OFF ] = wOffAll * ( 1.0 - alt );

	// Overlays, lowest first. Each covers what is below it.
	float steep = ( 1.0 - inB ) * smoothstep( 0.8, 0.7, nG.y + 0.08 * nEdge );
	float o;
	o = smoothstep( 0.32, 0.68, sB.b + 0.3 * nEdge );
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
	w[ S_DIRT ] += o;
	o = smoothstep( 0.4, 0.6, sB.r + 0.22 * nEdge );
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
	w[ S_SAND ] += o;
	o = max( smoothstep( 0.35, 0.65, sB.g + 0.3 * nEdge ), steep );
	for ( int i = 0; i < ACE_SLOTS; i ++ ) w[ i ] *= 1.0 - o;
	w[ S_ROCK ] += o;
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

	// Projection weights from the facet itself: smoothed vertex normals understate a steep riser
	// between gentle neighbors, and the top projection would smear down it. Flat ground reads only
	// the top projection.
	vec3 nF = normalize( cross( dFdx( wp ), dFdy( wp ) ) );
	nF *= sign( nF.y + 1e-4 );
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
	vec4 nzT = texture2D( tGroundNoise, xz * ( 1.0 / 53.0 ) + vec2( 0.13, 0.57 ) );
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
	for ( int i = 0; i < ACE_SLOTS; i ++ ) {
		w[ i ] = w[ i ] < 0.004 ? 0.0 : max( h[ i ] - hMax + 0.22, 0.0 );
		wSum += w[ i ];
	}

	// Pass 2: albedo, roughness, and normals for the slots that survived.
	vec3 alb = vec3( 0.0 );
	float rough = 0.0;
	vec3 tnTop = vec3( 0.0 );
	vec3 tnX = vec3( 0.0 );
	vec3 tnZ = vec3( 0.0 );
	float grassy = 0.0;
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
		vec2 nTop = det[ i ].rg * uSlotBump[ i ];
		vec4 aS = a0;
		tnTop += vec3( nTop, 1.0 ) * wi;
		#ifdef ACE_TRIPLANAR
		if ( sides ) {
			aS *= tw.y;
			if ( tw.x > 0.02 ) {
				vec3 uvx = vec3( wp.zy * sc, uSlotLayer[ i ] );
				aS += textureGrad( tGroundAlbedo, uvx, sxX * sc, sxY * sc ) * tw.x;
				vec2 nx = ( textureGrad( tGroundDetail, uvx, sxX * sc, sxY * sc ).rg * 2.0 - 1.0 ) * uSlotBump[ i ];
				tnX += vec3( nx, 1.0 ) * wi;
			}
			if ( tw.z > 0.02 ) {
				vec3 uvz = vec3( wp.xy * sc, uSlotLayer[ i ] );
				aS += textureGrad( tGroundAlbedo, uvz, szX * sc, szY * sc ) * tw.z;
				vec2 nz = ( textureGrad( tGroundDetail, uvz, szX * sc, szY * sc ).rg * 2.0 - 1.0 ) * uSlotBump[ i ];
				tnZ += vec3( nz, 1.0 ) * wi;
			}
			aS /= tw.y + ( tw.x > 0.02 ? tw.x : 0.0 ) + ( tw.z > 0.02 ? tw.z : 0.0 );
		}
		#endif
		alb += aS.rgb * uSlotTint[ i ] * wi;
		rough += aS.a * uSlotRough[ i ] * wi;
		if ( i <= S_OFFALT ) grassy += wi;
	}

	// Color drift over tens of meters, and patches of lush and dry turf on grass.
	float drift = ( nzM.r - 0.5 ) * 0.34 + ( nzM.g - 0.5 ) * 0.22 + ( nzF.r - 0.5 ) * 0.1;
	alb *= 1.0 + drift;
	vec3 hueDry = vec3( 1.22, 1.06, 0.78 );
	vec3 hueLush = vec3( 0.86, 1.02, 1.0 );
	float dry = smoothstep( 0.32, 0.72, nzM.a * 0.65 + nzF.r * 0.35 );
	alb *= mix( vec3( 1.0 ), mix( hueLush, hueDry, dry ), 0.75 * grassy );
	// Scattered worn spots a meter or two across.
	float worn = smoothstep( 0.68, 0.8, nzF.b * 0.6 + nzT.a * 0.4 ) * grassy;
	alb = mix( alb, alb * vec3( 1.25, 1.05, 0.75 ), 0.5 * worn );

	// Under canopies: less sky, and a darker, damper floor.
	aceAO = 1.0 - 0.6 * shade;
	alb *= 1.0 - 0.22 * shade;

	// Wet banks: darker, glossier. Under the water (wet saturates there) the bed loses its gloss:
	// light reaches it scattered, and the water surface does the reflecting.
	float wetK = wet * wet;
	float under = smoothstep( 0.9, 1.0, wet );
	aceWet = wetK * ( 1.0 - under );
	aceSubmerged = under;
	alb *= 1.0 - 0.45 * wetK - 0.15 * under;
	rough = mix( mix( rough, 0.22, 0.8 * wetK ), 0.95, under );
	aceRoughness = clamp( rough, 0.04, 1.0 );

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
		// Water flattens the bank's bumps.
		nW = normalize( mix( nW, nG, 0.6 * wetK ) );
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
			vec3 pal[ ACE_SLOTS ] = vec3[]( vec3( 0.1, 0.8, 0.1 ), vec3( 0.5, 1.0, 0.5 ), vec3( 0.05, 0.35, 0.05 ), vec3( 0.35, 0.2, 0.05 ), vec3( 0.7, 0.35, 0.1 ), vec3( 0.25, 0.12, 0.05 ), vec3( 1.0, 0.9, 0.5 ), vec3( 0.5, 0.5, 0.55 ), vec3( 1.0, 1.0, 1.0 ) );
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
if ( aceSubmerged > 0.0 ) {
	material.specularColor *= 1.0 - 0.8 * aceSubmerged;
	material.specularF90 *= 1.0 - 0.8 * aceSubmerged;
}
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
