/**
 * Bark and leaf materials for instanced trees. Standard PBR materials, patched so the vertex shader
 * fits each variant to its instance (treeFit.ts) and sways it in the wind, with a depth material
 * that does the same so shadows move with the tree. Leaves also keep their outward normal on both
 * faces and let some sunlight through.
 */
import {
  Color,
  DoubleSide,
  MeshDepthMaterial,
  MeshStandardMaterial,
  RGBADepthPacking,
  ShaderChunk,
  type IUniform,
  type Texture,
  Vector4,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { TREE_FIT_GLSL } from './treeFit';

export interface WindUniforms {
  uAceTime: IUniform<number>;
  /** x, z: direction the wind blows toward; z: strength (about m/s ÷ 10); w: gustiness 0..1. */
  uAceWind: IUniform<Vector4>;
}

export function createWindUniforms(): WindUniforms {
  return { uAceTime: { value: 0 }, uAceWind: { value: new Vector4(1, 0, 0.3, 0.3) } };
}

/** Sway grows with the square of height; leaves add a quick flutter. Positions are instance-local meters. */
const WIND_GLSL = /* glsl */ `
uniform float uAceTime;
uniform vec4 uAceWind;
vec3 aceTreeWind( vec3 p ) {
  #ifdef USE_INSTANCING
    vec2 origin = vec2( instanceMatrix[3][0], instanceMatrix[3][2] );
    vec3 wdir = vec3( uAceWind.x, 0.0, uAceWind.y );
    // Into the instance's own frame (its matrix is a turn about +Y and a move).
    vec3 ldir = vec3( dot( instanceMatrix[0].xyz, wdir ), 0.0, dot( instanceMatrix[2].xyz, wdir ) );
  #else
    vec2 origin = vec2( 0.0 );
    vec3 ldir = vec3( uAceWind.x, 0.0, uAceWind.y );
  #endif
  float ph = dot( origin, vec2( 0.173, 0.131 ) );
  float H = max( iFitB.w, 0.5 );
  float h = clamp( p.y / H, 0.0, 1.3 );
  float t = uAceTime;
  float s = uAceWind.z;
  float g = uAceWind.w;
  // A steady lean plus a slow rock; gusty days rock harder. Tall trees move slower.
  float rate = 1.0 / sqrt( H * 0.12 + 0.5 );
  float rock = 0.55 + 0.3 * sin( t * 1.3 * rate + ph ) + g * 0.35 * sin( t * 0.47 * rate + ph * 2.3 ) * sin( t * 2.1 * rate + ph );
  vec3 d = ldir * ( 0.016 * H * h * h * s * rock );
  // Side to side, a little.
  d += vec3( -ldir.z, 0.0, ldir.x ) * ( 0.004 * H * h * h * s * sin( t * 1.7 * rate + ph * 1.3 ) );
  #ifdef ACE_LEAF
    float k = dot( aCenter, vec3( 1.73, 2.31, 1.13 ) );
    vec3 fdir = normalize( vec3( sin( k * 3.1 ), 0.7, cos( k * 2.3 ) ) );
    float flutter = sin( t * ( 5.0 + 2.0 * g ) + k * 4.0 + ph ) * 0.5 + sin( t * 8.3 + k * 7.0 ) * 0.25;
    d += fdir * ( ( 0.025 + 0.05 * s ) * flutter * s * min( 1.0, p.y / max( 0.6, H * 0.2 ) ) );
  #endif
  return d;
}
`;

const BEGIN_VERTEX = /* glsl */ `
vec3 transformed = aceTreeFit( vec3( position ) );
transformed += aceTreeWind( transformed );
#ifdef USE_ALPHAHASH
  vPosition = vec3( position );
#endif
`;

/**
 * Dithered cross-fade between levels of detail. Each instance carries iFade: 0 draws every pixel;
 * v in (0, 1) drops the pixels whose screen noise is below v (the copy fading out); v in (-1, 0)
 * keeps only those below -v (the copy fading in). The two copies of a tree in transition split
 * the screen between them, so it changes level without a pop.
 */
const FADE_PARS_V = /* glsl */ `
attribute float iFade;
varying float vAceFade;
`;
const FADE_V = /* glsl */ `
vAceFade = iFade;
`;
const FADE_PARS_F = /* glsl */ `
varying float vAceFade;
`;
const FADE_F = /* glsl */ `
if ( vAceFade != 0.0 ) {
  float aceNoise = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
  if ( vAceFade > 0.0 ? aceNoise < vAceFade : aceNoise >= - vAceFade ) discard;
}
#include <clipping_planes_fragment>
`;

function patchFade(shader: WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${FADE_PARS_V}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${FADE_V}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FADE_PARS_F}`)
    .replace('#include <clipping_planes_fragment>', FADE_F);
}

const RE_DIRECT = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';

/** Light through a leaf: from behind the surface, strongest looking toward the light. */
const TRANSLUCENT = /* glsl */ `
#ifdef ACE_LEAF
  reflectedLight.directDiffuse += directLight.color * material.diffuseColor * RECIPROCAL_PI * uAceTransl
    * saturate( 0.5 - 0.5 * dot( geometryNormal, directLight.direction ) )
    * ( 0.3 + 0.7 * pow( saturate( dot( geometryViewDir, - directLight.direction ) ), 4.0 ) );
#endif
`;

function patchVertex(shader: WebGLProgramParametersWithUniforms, wind: WindUniforms): void {
  shader.uniforms.uAceTime = wind.uAceTime;
  shader.uniforms.uAceWind = wind.uAceWind;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${TREE_FIT_GLSL}\n${WIND_GLSL}`)
    .replace('#include <begin_vertex>', BEGIN_VERTEX);
}

function patchLeafFragment(shader: WebGLProgramParametersWithUniforms, transl: IUniform<number>): void {
  shader.uniforms.uAceTransl = transl;
  const lights = ShaderChunk.lights_fragment_begin.split(RE_DIRECT).join(`${RE_DIRECT}\n${TRANSLUCENT}`);
  // Both faces keep the crown's outward normal, so a card's back is not lit as if it faced away.
  const normals = ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', '');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uAceTransl;')
    .replace('#include <normal_fragment_begin>', normals)
    .replace('#include <lights_fragment_begin>', lights)
    // Cards seen edge-on would mirror the sky at grazing angles and look frosted; real leaves in a
    // crown mostly shade each other, so damp the sky reflection.
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectSpecular *= 0.25;\nreflectedLight.directSpecular *= 0.6;');
}

export interface TreeMaterialPair {
  material: MeshStandardMaterial;
  depth: MeshDepthMaterial;
  dispose(): void;
}

export interface BarkOptions {
  map: Texture | null;
  normalMap: Texture | null;
  roughnessMap: Texture | null;
  tint: string;
  gain: number;
  /** Read a per-instance `iFade` and dither the cross-fade (see FADE_F). Every mesh drawn with it must carry the attribute. */
  fade?: boolean;
  /** Paint the bark's color in the shader (BIRCH_F), keeping the set's relief. */
  paint?: 'birch';
  /** Moss on the lower trunk and the tops of limbs, 0..1 (MOSS_F): wet forests. */
  moss?: number;
}

/**
 * Moss: patches on the trunk's foot, more on one side (the same compass side on every tree),
 * thinning out upward over a meter or two with an edge broken by noise at two scales, and a few
 * on the tops of limbs. Noise is in the tree's fitted space (meters), offset per tree, so there is
 * no seam around the trunk and no two trees share a pattern. Keeps the bark's relief as shade.
 */
const MOSS_PARS_V = /* glsl */ `
varying vec3 vAceMossP;
varying vec3 vAceMossQ;
varying vec3 vAceMossN;
`;
const MOSS_V = /* glsl */ `
vAceMossP = aceTreeFit( vec3( position ) );
vAceMossQ = vAceMossP;
vAceMossN = normal;
#ifdef USE_INSTANCING
vAceMossQ += vec3( instanceMatrix[ 3 ].x, 0.0, instanceMatrix[ 3 ].z ) * 0.37;
vAceMossN = mat3( instanceMatrix ) * normal;
#endif
`;
const MOSS_PARS_F = /* glsl */ `
uniform float uAceMoss;
varying vec3 vAceMossP;
varying vec3 vAceMossQ;
varying vec3 vAceMossN;
float aceMH( vec3 p ) {
  p = fract( p * 0.3183099 + 0.1 ) * 17.0;
  return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
float aceMN( vec3 x ) {
  vec3 i = floor( x ), f = fract( x );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( mix( aceMH( i ), aceMH( i + vec3( 1, 0, 0 ) ), f.x ), mix( aceMH( i + vec3( 0, 1, 0 ) ), aceMH( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
    mix( mix( aceMH( i + vec3( 0, 0, 1 ) ), aceMH( i + vec3( 1, 0, 1 ) ), f.x ), mix( aceMH( i + vec3( 0, 1, 1 ) ), aceMH( i + vec3( 1, 1, 1 ) ), f.x ), f.y ),
    f.z );
}
`;
const MOSS_F = /* glsl */ `
#include <map_fragment>
{
  // Tongues that run up the bark, broken by a finer mottle.
  float big = aceMN( vAceMossQ * vec3( 2.2, 0.45, 2.2 ) );
  float fine = aceMN( vAceMossQ * vec3( 7.0, 3.0, 7.0 ) + 7.3 );
  float patchy = 0.6 * big + 0.4 * fine;
  vec2 nh = vAceMossN.xz;
  float side = -nh.y / max( 1e-3, length( nh ) );
  float h = vAceMossP.y;
  // The edge wanders between about 0.4 and 2.5 m, higher on the mossy side, and the coat thins
  // over 1.7 m below it, so it never stops at a line.
  float edge = 0.4 + 1.5 * big + 0.5 * fine + 0.4 * side;
  float rise = 1.0 - smoothstep( edge - 1.4, edge + 0.3, h );
  // Share of bark covered: under half at the foot, less on the dry side.
  float cover = ( 0.26 + 0.14 * side ) * rise;
  float m = smoothstep( 0.82 - cover, 1.15 - cover, patchy + 0.12 * rise );
  float top = smoothstep( 0.55, 0.9, vAceMossN.y ) * smoothstep( 0.6, 0.78, patchy ) * 0.7;
  m = max( m, top ) * min( 0.85, uAceMoss * 1.2 );
  float relief = dot( diffuseColor.rgb, vec3( 0.3, 0.59, 0.11 ) );
  vec3 moss = mix( vec3( 0.06, 0.08, 0.022 ), vec3( 0.15, 0.19, 0.055 ), clamp( relief * 2.2 + ( fine - 0.5 ) * 0.5, 0.0, 1.0 ) );
  diffuseColor.rgb = mix( diffuseColor.rgb, moss, m );
}
`;

function patchMoss(shader: WebGLProgramParametersWithUniforms, amount: number): void {
  shader.uniforms.uAceMoss = { value: amount };
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${MOSS_PARS_V}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${MOSS_V}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${MOSS_PARS_F}`)
    .replace('#include <map_fragment>', MOSS_F);
}

/**
 * Birch bark: white, with short dark lenticels across the stem, a few torn bands, black furrowed
 * bark at the base, and greyer thin twigs. In the bark's own UVs (around, along; about tileM
 * meters a unit), so the marks wrap the stem without a seam.
 */
const BIRCH_PARS_V = /* glsl */ `
varying float vAceBirchH;
varying vec2 vAceBirchUv;
varying float vAceBirchThin;
`;
const BIRCH_V = /* glsl */ `
vAceBirchH = aceTreeFit( vec3( position ) ).y;
vAceBirchUv = uv;
vAceBirchThin = 1.0 - aWood.y;
`;
const BIRCH_PARS_F = /* glsl */ `
varying float vAceBirchH;
varying vec2 vAceBirchUv;
varying float vAceBirchThin;
float aceBH( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float aceBN( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( aceBH( i ), aceBH( i + vec2( 1, 0 ) ), f.x ), mix( aceBH( i + vec2( 0, 1 ) ), aceBH( i + vec2( 1, 1 ) ), f.x ), f.y );
}
`;
const BIRCH_F = /* glsl */ `
#include <map_fragment>
{
  vec2 bu = vAceBirchUv;
  // The photo's relief as a little light and shade on the white.
  float relief = dot( diffuseColor.rgb, vec3( 0.3, 0.59, 0.11 ) );
  vec3 white = vec3( 0.80, 0.79, 0.75 ) * ( 0.86 + 0.3 * clamp( relief * 2.0, 0.0, 1.0 ) );
  // Lenticels: short dashes across the stem, one chance per cell; the cells wrap with the UVs.
  vec2 cell = vec2( bu.x * 10.0, bu.y * 26.0 );
  vec2 ci = floor( cell ), cf = fract( cell ) - 0.5;
  float r = aceBH( ci );
  cf.x += ( aceBH( ci + 1.7 ) - 0.5 ) * 0.5;
  float len = 0.1 + 0.35 * aceBH( ci + 7.1 );
  float th = 0.04 + 0.1 * aceBH( ci + 3.3 );
  float dash = step( 0.4, r ) * ( 1.0 - smoothstep( len - 0.08, len, abs( cf.x ) ) ) * ( 1.0 - smoothstep( th - 0.04, th, abs( cf.y + 0.2 * ( r - 0.7 ) ) ) );
  vec3 dashCol = vec3( 0.05, 0.045, 0.04 ) + 0.12 * aceBH( ci + 5.5 );
  // Torn bands and dark scars: now and then a ragged dark ring or patch.
  float band = smoothstep( 0.93, 0.98, aceBN( vec2( bu.x * 3.0, bu.y * 3.2 ) ) );
  // Dark scars: ragged, wider than tall, where the white bark has torn away.
  float sn = aceBN( vec2( bu.x * 2.5, bu.y * 6.0 ) + 31.0 ) + 0.14 * ( aceBN( bu * vec2( 30.0, 60.0 ) ) - 0.5 );
  float scar = smoothstep( 0.83, 0.86, sn );
  vec3 bark = mix( white, dashCol, dash * 0.9 );
  bark = mix( bark, vec3( 0.03, 0.028, 0.026 ), max( band * 0.7, scar * 0.9 ) );
  // A faint warm peel.
  bark *= mix( vec3( 1.0 ), vec3( 1.0, 0.9, 0.78 ), smoothstep( 0.6, 0.9, aceBN( bu * vec2( 2.0, 1.5 ) + 9.0 ) ) * 0.5 );
  // Black, deeply furrowed bark at the base, climbing higher in places.
  float reach = 0.5 + 0.9 * aceBN( vec2( bu.x * 2.0, 0.5 ) );
  float base = 1.0 - smoothstep( reach * 0.6, reach, vHeight() );
  // Plates of grey between black vertical fissures.
  float furrow = smoothstep( 0.55, 0.75, aceBN( vec2( bu.x * 16.0, bu.y * 2.5 ) ) );
  vec3 rough = mix( vec3( 0.012, 0.011, 0.01 ), vec3( 0.09, 0.085, 0.08 ), furrow );
  bark = mix( bark, rough, base );
  // Thin twigs grey-brown.
  bark = mix( bark, vec3( 0.12, 0.1, 0.09 ), smoothstep( 0.55, 0.95, vAceBirchThin ) );
  diffuseColor.rgb = bark;
}
`;

function patchBirch(shader: WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${BIRCH_PARS_V}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${BIRCH_V}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${BIRCH_PARS_F}\nfloat vHeight() { return vAceBirchH; }`)
    .replace('#include <map_fragment>', BIRCH_F);
}

export function createBarkMaterial(opts: BarkOptions, wind: WindUniforms): TreeMaterialPair {
  const material = new MeshStandardMaterial({
    name: 'ace-bark',
    map: opts.map,
    normalMap: opts.normalMap,
    roughnessMap: opts.roughnessMap,
    color: new Color(opts.tint).multiplyScalar(opts.gain),
    roughness: 1,
    metalness: 0,
  });
  material.onBeforeCompile = (shader) => {
    patchVertex(shader, wind);
    if (opts.fade) patchFade(shader);
    if (opts.paint === 'birch') patchBirch(shader);
    else if (opts.moss) patchMoss(shader, opts.moss);
  };
  // A painted or mossy bark is its own program; the others keep theirs exactly.
  const key = (opts.fade ? 'ace-bark-fade' : 'ace-bark') + (opts.paint ? `-${opts.paint}` : opts.moss ? `-moss${opts.moss}` : '');
  material.customProgramCacheKey = () => key;
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  depth.onBeforeCompile = (shader) => patchVertex(shader, wind);
  depth.customProgramCacheKey = () => 'ace-bark-depth';
  return {
    material,
    depth,
    dispose() {
      material.dispose();
      depth.dispose();
    },
  };
}

export interface LeafOptions {
  map: Texture;
  translucency: number;
  /** As BarkOptions.fade. */
  fade?: boolean;
}

export function createLeafMaterial(opts: LeafOptions, wind: WindUniforms): TreeMaterialPair {
  const transl = { value: opts.translucency };
  const material = new MeshStandardMaterial({
    name: 'ace-leaves',
    map: opts.map,
    alphaTest: 0.5,
    side: DoubleSide,
    vertexColors: true,
    roughness: 0.78,
    metalness: 0,
  });
  material.defines = { ACE_LEAF: '' };
  material.onBeforeCompile = (shader) => {
    patchVertex(shader, wind);
    patchLeafFragment(shader, transl);
    if (opts.fade) patchFade(shader);
  };
  material.customProgramCacheKey = () => (opts.fade ? 'ace-leaves-fade' : 'ace-leaves');
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  depth.defines = { ACE_LEAF: '' };
  depth.onBeforeCompile = (shader) => patchVertex(shader, wind);
  depth.customProgramCacheKey = () => 'ace-leaves-depth';
  return {
    material,
    depth,
    dispose() {
      material.dispose();
      depth.dispose();
    },
  };
}
