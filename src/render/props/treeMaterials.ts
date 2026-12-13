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
  };
  material.customProgramCacheKey = () => (opts.fade ? 'ace-bark-fade' : 'ace-bark');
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
