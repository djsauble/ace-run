/**
 * Paint in the skin's own space. A layer is a small GLSL function the body material runs per
 * fragment, after the base skin and before lighting, in a fixed order by stage:
 *
 *   base skin -> face -> hair -> stubble -> socks -> clothes -> shoes
 *
 * Every layer sees the same inputs (HumanPaint) and edits the same running surface (HumanSurface).
 * Within a stage, layers run in part order (view.ts). The material is built once per golfer with all
 * its layers; changing a layer's uniform values later (a photo that finished loading) needs no
 * rebuild, changing its GLSL does.
 *
 * Inputs, per fragment:
 *
 *   struct HumanPaint {
 *     vec2 uv;      // MakeHuman UV, v up: the skin texture's space (sample your own maps here)
 *     vec3 rest;    // bind-space position, meters (stable under any pose)
 *     vec3 region;  // x: arm-chain weight, y: leg-chain weight, z: head-bone weight, each 0..1
 *   };
 *   struct HumanSurface {
 *     vec3 color;   // linear albedo so far
 *     float rough;  // roughness
 *     float cloth;  // 0 skin .. 1 fabric: fabric gets sheen and dull specular
 *     float skin;   // 1 bare skin .. 0 covered: scales the subsurface wrap light
 *   };
 *
 * Shared uniforms (bind space, see BodyLandmarks): float uHuH, uHuHeadK; vec3 uHuEye, uHuNeck,
 * uHuShoulder, uHuArmDir, uHuHip, uHuLegDir (right side; mirror x for the left).
 * Shared functions: huHash(vec3), huNoise(vec3) value noise 0..1; huCover(f) antialiased coverage of
 * a signed field (positive inside); huUnder(a, b, x) 1 below a fading to 0 above b; huOver(s, color,
 * alpha, rough, cloth) the usual "paint over" of all four fields.
 *
 * Naming. `name` is a GLSL identifier, unique per golfer; it names the layer's function, and every
 * uniform and helper in `pars` must start with it (e.g. name 'hairScalp', uniform 'hairScalpColor').
 * It also keys the shader program cache: two layers with the same name must have the same GLSL, so
 * put per-golfer values in uniforms, not in the source.
 */
import * as THREE from 'three';
import type { BodyLandmarks } from './types';

export type LayerStage = 'face' | 'hair' | 'stubble' | 'socks' | 'clothes' | 'shoes';

/** The fixed compositing order. */
export const LAYER_STAGES: readonly LayerStage[] = ['face', 'hair', 'stubble', 'socks', 'clothes', 'shoes'];

export interface SkinLayer {
  stage: LayerStage;
  name: string;
  /** Declarations: uniforms, constants, helper functions. Names prefixed with `name`. */
  pars?: string;
  /** Body of `void <name>(inout HumanSurface s, in HumanPaint p)`. */
  main: string;
  uniforms?: Record<string, THREE.IUniform>;
}

/** GLSL every layer can use; the body material includes it once. */
export const LAYER_COMMON = /* glsl */ `
struct HumanPaint { vec2 uv; vec3 rest; vec3 region; };
struct HumanSurface { vec3 color; float rough; float cloth; float skin; };
uniform float uHuH, uHuHeadK;
uniform vec3 uHuEye, uHuNeck, uHuShoulder, uHuArmDir, uHuHip, uHuLegDir;
float huHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.13));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float huNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(huHash(i), huHash(i + vec3(1, 0, 0)), f.x), mix(huHash(i + vec3(0, 1, 0)), huHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(huHash(i + vec3(0, 0, 1)), huHash(i + vec3(1, 0, 1)), f.x), mix(huHash(i + vec3(0, 1, 1)), huHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float huCover(float f) { float w = max(fwidth(f), 1e-5) * 0.75; return smoothstep(-w, w, f); }
float huUnder(float a, float b, float x) { return 1.0 - smoothstep(a, b, x); }
void huOver(inout HumanSurface s, vec3 color, float a, float rough, float cloth) {
  s.color = mix(s.color, color, a);
  s.rough = mix(s.rough, rough, a);
  s.cloth = mix(s.cloth, cloth, a);
  s.skin *= 1.0 - a;
}
`;

/** Uniform values for LAYER_COMMON. */
export function layerCommonUniforms(m: BodyLandmarks): Record<string, THREE.IUniform> {
  return {
    uHuH: { value: m.H },
    uHuHeadK: { value: m.headK },
    uHuEye: { value: m.eye.clone() },
    uHuNeck: { value: m.neckBase.clone() },
    uHuShoulder: { value: m.shoulder.clone() },
    uHuArmDir: { value: m.armDir.clone() },
    uHuHip: { value: m.hip.clone() },
    uHuLegDir: { value: m.legDir.clone() },
  };
}

export interface ComposedLayers {
  /** Declarations to place after LAYER_COMMON. */
  pars: string;
  /** Calls, in stage order, on `HumanSurface s` and `HumanPaint p`. */
  calls: string;
  uniforms: Record<string, THREE.IUniform>;
  /** Program cache key: the ordered layer names. */
  key: string;
}

const IDENT = /^[A-Za-z][A-Za-z0-9_]*$/;

/** Order layers by stage (stable within a stage) and join them into shader source. */
export function composeLayers(layers: readonly SkinLayer[]): ComposedLayers {
  const order = layers
    .map((l, i) => ({ l, i }))
    .sort((a, b) => LAYER_STAGES.indexOf(a.l.stage) - LAYER_STAGES.indexOf(b.l.stage) || a.i - b.i)
    .map((x) => x.l);
  const names = new Set<string>();
  const uniforms: Record<string, THREE.IUniform> = {};
  let pars = '';
  let calls = '';
  for (const l of order) {
    if (!IDENT.test(l.name) || l.name.startsWith('hu')) throw new Error(`skin layer name "${l.name}" is not a GLSL identifier of its own`);
    if (names.has(l.name)) throw new Error(`two skin layers named ${l.name}`);
    if (!LAYER_STAGES.includes(l.stage)) throw new Error(`skin layer ${l.name} has unknown stage ${l.stage}`);
    names.add(l.name);
    for (const [k, u] of Object.entries(l.uniforms ?? {})) {
      if (k in uniforms) throw new Error(`skin layer ${l.name} redeclares uniform ${k}`);
      uniforms[k] = u;
    }
    pars += `\n// layer ${l.name} (${l.stage})\n${l.pars ?? ''}\nvoid ${l.name}(inout HumanSurface s, in HumanPaint p) {\n${l.main}\n}\n`;
    calls += `  ${l.name}(s, p);\n`;
  }
  return { pars, calls, uniforms, key: order.map((l) => l.name).join(',') };
}
