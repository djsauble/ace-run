/**
 * Character materials. The body is one physical material: garment fields decide per pixel whether a
 * point is skin, shirt, bottoms, sock, or shoe, so hems and necklines stay crisp at any mesh density.
 */
import * as THREE from 'three';
import type { BottomStyle, GolferAppearance, ShoeStyle, TopPattern, TopStyle } from '../../core/types';
import type { Rig } from './rig';
import { bi } from './rig';
import { facialLength } from './hair';

const TOP_CODE: Record<TopStyle, number> = { tee: 0, polo: 1, longSleeve: 2, hoodie: 3, tank: 4, jersey: 5, buttonUp: 6 };
const BOTTOM_CODE: Record<BottomStyle, number> = { shorts: 0, pants: 1, joggers: 2 };
const PATTERN_CODE: Record<TopPattern, number> = { solid: 0, plaid: 1, stripe: 2 };
const SHOE_CODE: Record<ShoeStyle, number> = { runner: 0, trail: 1, canvas: 2, boot: 3 };

const NOISE_GLSL = /* glsl */ `
float chHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.13));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float chNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(chHash(i + vec3(0, 0, 0)), chHash(i + vec3(1, 0, 0)), f.x),
                 mix(chHash(i + vec3(0, 1, 0)), chHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(chHash(i + vec3(0, 0, 1)), chHash(i + vec3(1, 0, 1)), f.x),
                 mix(chHash(i + vec3(0, 1, 1)), chHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

/**
 * Dual-quaternion skinning. Linear blending shrinks joints that bend or twist far (shoulders reaching
 * across the chest, wrists that turn); blending rigid transforms as dual quaternions keeps volume.
 */
const DQS_PARS = /* glsl */ `
vec4 dqsQuat(mat3 m) {
  float tr = m[0][0] + m[1][1] + m[2][2];
  if (tr > 0.0) {
    float s = sqrt(tr + 1.0) * 2.0;
    return vec4((m[1][2] - m[2][1]) / s, (m[2][0] - m[0][2]) / s, (m[0][1] - m[1][0]) / s, 0.25 * s);
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    float s = sqrt(1.0 + m[0][0] - m[1][1] - m[2][2]) * 2.0;
    return vec4(0.25 * s, (m[1][0] + m[0][1]) / s, (m[2][0] + m[0][2]) / s, (m[1][2] - m[2][1]) / s);
  } else if (m[1][1] > m[2][2]) {
    float s = sqrt(1.0 + m[1][1] - m[0][0] - m[2][2]) * 2.0;
    return vec4((m[1][0] + m[0][1]) / s, 0.25 * s, (m[2][1] + m[1][2]) / s, (m[2][0] - m[0][2]) / s);
  }
  float s = sqrt(1.0 + m[2][2] - m[0][0] - m[1][1]) * 2.0;
  return vec4((m[2][0] + m[0][2]) / s, (m[2][1] + m[1][2]) / s, 0.25 * s, (m[0][1] - m[1][0]) / s);
}
void dqsAdd(mat4 M, float w, vec4 r0, inout vec4 br, inout vec4 bd) {
  vec4 r = dqsQuat(mat3(M));
  vec3 t = M[3].xyz;
  vec4 d = 0.5 * vec4(r.w * t + cross(t, r.xyz), -dot(t, r.xyz));
  float sg = dot(r, r0) < 0.0 ? -1.0 : 1.0;
  br += w * sg * r;
  bd += w * sg * d;
}
`;

const DQS_BASE = /* glsl */ `
#include <skinbase_vertex>
vec4 dqR = vec4(0.0);
vec4 dqD = vec4(0.0);
{
  mat4 M0 = bindMatrixInverse * boneMatX * bindMatrix;
  mat4 M1 = bindMatrixInverse * boneMatY * bindMatrix;
  mat4 M2 = bindMatrixInverse * boneMatZ * bindMatrix;
  mat4 M3 = bindMatrixInverse * boneMatW * bindMatrix;
  vec4 r0 = dqsQuat(mat3(M0));
  dqsAdd(M0, skinWeight.x, r0, dqR, dqD);
  dqsAdd(M1, skinWeight.y, r0, dqR, dqD);
  dqsAdd(M2, skinWeight.z, r0, dqR, dqD);
  dqsAdd(M3, skinWeight.w, r0, dqR, dqD);
  float len = length(dqR);
  dqR /= len;
  dqD /= len;
}
`;

/** Patch a material's shader source to skin with dual quaternions. */
export function dqsPatch(shader: { vertexShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <skinning_pars_vertex>', `#include <skinning_pars_vertex>\n#ifdef USE_SKINNING\n${DQS_PARS}\n#endif`)
    .replace('#include <skinbase_vertex>', `#ifdef USE_SKINNING\n${DQS_BASE}\n#endif`)
    .replace('#include <skinnormal_vertex>', `#ifdef USE_SKINNING
  objectNormal = objectNormal + 2.0 * cross(dqR.xyz, cross(dqR.xyz, objectNormal) + dqR.w * objectNormal);
#endif`)
    .replace('#include <skinning_vertex>', `#ifdef USE_SKINNING
  transformed = transformed + 2.0 * cross(dqR.xyz, cross(dqR.xyz, transformed) + dqR.w * transformed)
    + 2.0 * (dqR.w * dqD.xyz - dqD.w * dqR.xyz + cross(dqR.xyz, dqD.xyz));
#endif`);
}

/** Shadow-pass material that skins the same way as the visible one. */
export function createDqsDepthMaterial(): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (shader) => dqsPatch(shader);
  m.customProgramCacheKey = () => 'ace-character-depth-dqs';
  return m;
}

export interface BodyMaterialHandle {
  material: THREE.MeshPhysicalMaterial;
  setFaceMap(tex: THREE.Texture | null): void;
}

/**
 * Garment patterns, sized in meters like real cloth. A plaid is broad bands of the pattern color with
 * a narrow dark line and a thin pale line; a stripe is a fine pinstripe. Lines too fine for the pixel
 * fade to their average so distant shirts do not shimmer.
 */
const CLOTH_GLSL = /* glsl */ `
float clothLine(float x, float p, float w) {
  float fw = max(fwidth(x), 1e-6);
  float d = abs(fract(x / p + 0.5) - 0.5) * p;
  float a = 1.0 - smoothstep(w - fw, w + fw, d);
  return mix(a, 2.0 * w / p, smoothstep(0.18, 0.45, fw / p));
}
vec3 plaidAt(vec2 q, vec3 base, vec3 pc) {
  const float P = 0.074;
  float bu = clothLine(q.x, P, 0.012), bv = clothLine(q.y, P, 0.012);
  float su = clothLine(q.x + 0.5 * P, P, 0.0035), sv = clothLine(q.y + 0.5 * P, P, 0.0035);
  float tu = clothLine(q.x + 0.27 * P, P, 0.0012), tv = clothLine(q.y + 0.27 * P, P, 0.0012);
  vec3 c = base;
  c = mix(c, pc, 0.5 * max(bu, bv) + 0.35 * bu * bv);
  c = mix(c, pc * 0.75, 0.55 * max(su, sv));
  c = mix(c, mix(base, vec3(0.86, 0.9, 0.88), 0.45), 0.7 * max(tu, tv));
  return c;
}
vec3 stripeAt(float u, vec3 base, vec3 pc) {
  return mix(base, pc, clothLine(u, 0.0105, 0.0006));
}
`;

function col(hex: string): THREE.Color {
  return new THREE.Color(hex);
}

export function createBodyMaterial(rig: Rig, app: GolferAppearance, sockHex: string): BodyMaterialHandle {
  const H = rig.H;
  const uniforms = {
    uSkin: { value: col(app.skinTone) },
    uTop: { value: col(app.top.color) },
    uTopAccent: { value: col(app.top.accent) },
    uBottom: { value: col(app.bottom.color) },
    uSock: { value: col(sockHex) },
    uShoe: { value: col(app.shoes.color) },
    uShoeAccent: { value: col(app.shoes.accent) },
    uHair: { value: col(app.hair.color) },
    uBeard: { value: col(app.facialHair.color) },
    uFaceMap: { value: null as THREE.Texture | null },
    uHasFace: { value: 0 },
    uTopStyle: { value: TOP_CODE[app.top.style] },
    uBottomStyle: { value: BOTTOM_CODE[app.bottom.style] },
    uNeckY: { value: rig.neckBaseY },
    uWaistY: { value: rig.sole + 0.575 * H },
    uShoulderX: { value: Math.abs(rig.bind[bi('upperarm_R')][0]) },
    uSole: { value: rig.sole },
    uH: { value: H },
    uBuzz: { value: app.hair.style === 'buzz' ? 1 : 0 },
    uStubble: { value: app.facialHair.style === 'stubble' ? 1 : 0 },
    uStubbleLen: { value: facialLength(app.facialHair) },
    uPattern: { value: PATTERN_CODE[app.top.pattern ?? 'solid'] },
    uPatternColor: { value: col(app.top.patternColor ?? app.top.accent) },
    uUnder: { value: col(app.top.under ?? app.top.color) },
    uHasUnder: { value: app.top.under && app.top.style === 'buttonUp' ? 1 : 0 },
    uVBottom: { value: rig.neckBaseY - 0.085 * H },
    uShoeStyle: { value: SHOE_CODE[app.shoes.style ?? 'runner'] },
    uSoleColor: { value: col(app.shoes.sole ?? app.shoes.accent) },
    uMidsole: { value: col(app.shoes.accent) },
    uOutsole: { value: app.shoes.sole && (app.shoes.style ?? 'runner') === 'runner' ? 1 : 0 },
    uFootX: { value: Math.abs(rig.bind[bi('foot_R')][0]) + 0.003 * H },
    uAnkleZ: { value: rig.bind[bi('foot_R')][2] },
  };
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.6,
    metalness: 0,
    sheen: 1,
    sheenRoughness: 0.75,
    sheenColor: new THREE.Color(0.35, 0.35, 0.35),
    specularIntensity: 0.6,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    dqsPatch(shader);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec4 aFields;
attribute vec3 aFace;
attribute vec4 aMisc;
varying vec4 vFields;
varying vec3 vFace;
varying vec4 vMisc;
varying vec3 vRest;
varying vec3 vRestN;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vFields = aFields; vFace = aFace; vMisc = aMisc; vRest = position; vRestN = normal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec4 vFields;
varying vec3 vFace;
varying vec4 vMisc;
varying vec3 vRest;
varying vec3 vRestN;
uniform vec3 uSkin, uTop, uTopAccent, uBottom, uSock, uShoe, uShoeAccent, uHair, uBeard, uPatternColor, uUnder, uSoleColor, uMidsole;
uniform sampler2D uFaceMap;
uniform float uHasFace, uNeckY, uWaistY, uShoulderX, uSole, uH, uBuzz, uStubble, uStubbleLen, uHasUnder, uVBottom, uFootX, uAnkleZ, uOutsole;
uniform int uTopStyle, uBottomStyle, uPattern, uShoeStyle;
${NOISE_GLSL}
${CLOTH_GLSL}
float cover(float f) { float w = max(fwidth(f), 1e-5); return smoothstep(-w, w, f); }
float band(float f, float width) { float w = max(fwidth(f), 1e-5); return cover(f) * (1.0 - smoothstep(width - w, width + w, f)); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float gCloth = 0.0;
float gRough = 0.5;
{
  vec3 c = uSkin;
  float n1 = chNoise(vRest * 180.0);
  float rough = 0.47 + 0.06 * n1;
  c *= 0.97 + 0.06 * chNoise(vRest * 40.0);
  if (vFace.z > 0.001 && uHasFace > 0.5) {
    vec4 fc = texture2D(uFaceMap, vFace.xy);
    c = mix(c, fc.rgb, vFace.z * fc.a);
    rough = mix(rough, 0.3, vFace.z * (1.0 - fc.a) * 0.0);
  }
  // Scalp under hair, and buzz cuts.
  if (vMisc.y > 0.001) {
    float g = chNoise(vRest * 900.0);
    float amt = uBuzz > 0.5 ? (0.55 + 0.35 * g) : 0.9;
    c = mix(c, uHair * (0.8 + 0.3 * g), vMisc.y * amt);
  }
  // Stubble and the skin under beards.
  if (vMisc.z > 0.001) {
    float g = chNoise(vRest * 1400.0);
    float g2 = chNoise(vRest * 3000.0);
    float dens = 0.6 + 1.3 * uStubbleLen;
    float amt = uStubble > 0.5 ? (0.12 + 0.3 * step(0.62, g2) * (0.6 + 0.4 * g)) * dens : 0.75;
    // A photo face already shows its own beard; paint only a little over it.
    amt *= 1.0 - 0.6 * vFace.z * uHasFace;
    c = mix(c, uBeard * 0.7, vMisc.z * amt);
  }
  float cSock = cover(vFields.z);
  float cBot = cover(vFields.y);
  float cTop = cover(vFields.x);
  float cShoe = cover(vFields.w);
  float weave = chNoise(vRest * 1500.0);

  c = mix(c, uSock * (0.92 + 0.08 * weave), cSock);
  rough = mix(rough, 0.92, cSock);
  gCloth = max(gCloth, cSock);

  vec3 b = uBottom * (0.93 + 0.07 * weave);
  float side = smoothstep(0.012, 0.004, abs(vRest.z - 0.004)) * step(0.06 * uH, abs(vRest.x));
  if (uBottomStyle == 2) {
    b = mix(b, mix(uBottom, vec3(0.92), 0.55), side * step(vRest.y, uWaistY - 0.04));
    b *= 1.0 - 0.18 * band(vFields.y, 0.03);
  } else if (uBottomStyle == 0) {
    b *= 1.0 - 0.12 * band(vFields.y, 0.012);
  }
  b *= 1.0 - 0.25 * step(uWaistY - 0.025, vRest.y);
  c = mix(c, b, cBot);
  rough = mix(rough, 0.86, cBot);
  gCloth = max(gCloth, cBot);

  // A shirt worn under an open collar.
  if (uHasUnder > 0.5) {
    float cU = cover(vMisc.w);
    c = mix(c, uUnder * (0.93 + 0.07 * weave), cU);
    rough = mix(rough, 0.86, cU);
    gCloth = max(gCloth, cU);
  }

  vec3 t = uTop;
  if (uPattern != 0) {
    // Triplanar in the bind pose, so the cloth pattern rides the body as it moves.
    vec3 nA = pow(abs(normalize(vRestN)), vec3(4.0));
    nA /= nA.x + nA.y + nA.z + 1e-5;
    if (uPattern == 1) {
      t = nA.z * plaidAt(vRest.xy, uTop, uPatternColor) + nA.x * plaidAt(vRest.zy, uTop, uPatternColor) + nA.y * plaidAt(vRest.xz, uTop, uPatternColor);
    } else {
      t = nA.z * stripeAt(vRest.x, uTop, uPatternColor) + nA.x * stripeAt(vRest.z, uTop, uPatternColor) + nA.y * stripeAt(vRest.x, uTop, uPatternColor);
    }
  }
  t *= 0.93 + 0.07 * weave;
  float collar = step(uNeckY - 0.12 * uH, vRest.y);
  float sleeve = step(uShoulderX * 1.15, abs(vRest.x)) * step(vRest.y, uNeckY - 0.02);
  float hem = step(vRest.y, uWaistY);
  if (uTopStyle == 0) {
    t = mix(t, uTopAccent, band(vFields.x, 0.011) * collar);
    t = mix(t, uTopAccent, band(vFields.x, 0.008) * sleeve);
  } else if (uTopStyle == 1) {
    float placket = step(abs(vRest.x), 0.011) * step(vRest.z, 0.0) * step(uNeckY - 0.075 * uH, vRest.y);
    t = mix(t, t * 0.86, placket);
    float btn = 0.0;
    for (int i = 0; i < 2; i++) {
      float by = uNeckY - (0.03 + 0.022 * float(i)) * uH;
      btn = max(btn, 1.0 - smoothstep(0.0035, 0.005, length(vec2(vRest.x, vRest.y - by))));
    }
    t = mix(t, uTopAccent, btn * step(vRest.z, 0.0));
    t = mix(t, uTopAccent, band(vFields.x, 0.01) * sleeve);
  } else if (uTopStyle == 2) {
    t = mix(t, uTopAccent, band(vFields.x, 0.03) * sleeve);
    t = mix(t, uTopAccent, band(vFields.x, 0.012) * collar);
  } else if (uTopStyle == 3) {
    t = mix(t, t * 0.82, band(vFields.x, 0.05) * (sleeve + hem));
    float pocket = step(abs(vRest.x), 0.08 * uH) * step(vRest.z, -0.02) * step(uWaistY - 0.06 * uH, vRest.y) * step(vRest.y, uWaistY + 0.045 * uH);
    float edge = pocket * (1.0 - step(abs(vRest.x), 0.074 * uH) * step(vRest.y, uWaistY + 0.039 * uH));
    t = mix(t, t * 0.8, edge);
    float cord = step(abs(abs(vRest.x) - 0.022 * uH), 0.0035) * step(uNeckY - 0.11 * uH, vRest.y) * step(vRest.z, 0.0) * step(vFields.x, 0.2);
    t = mix(t, uTopAccent, cord);
  } else if (uTopStyle == 4) {
    t = mix(t, uTopAccent, band(vFields.x, 0.009) * step(uWaistY + 0.02, vRest.y));
  } else if (uTopStyle == 6) {
    // Button-up: a placket from the open neck to the hem, buttons, cuffs, and a yoke seam behind.
    float front = smoothstep(0.004, -0.004, vRest.z);
    float ax = abs(vRest.x);
    float below = smoothstep(uVBottom + 0.004, uVBottom - 0.004, vRest.y);
    float fwx = max(fwidth(ax), 1e-5);
    float seam = (1.0 - smoothstep(0.0, fwx * 1.5, abs(ax - 0.0135))) * front * below;
    t = mix(t, t * 0.62, seam * 0.8);
    float by = mod(uVBottom - 0.03 - vRest.y, 0.088) - 0.044;
    float br = length(vec2(vRest.x, by));
    float fwb = max(fwidth(br), 1e-5);
    float btn = (1.0 - smoothstep(0.0048 - fwb, 0.0048 + fwb, br)) * front * step(vRest.y, uVBottom - 0.02) * step(uWaistY - 0.06 * uH, vRest.y);
    t = mix(t, uTopAccent, btn);
    float cuff = band(vFields.x - 0.058, 0.0025) + band(vFields.x, 0.0025);
    t = mix(t, t * 0.6, cuff * sleeve);
    float back = smoothstep(-0.004, 0.004, vRest.z);
    float yoke = 1.0 - smoothstep(0.0, max(fwidth(vRest.y), 1e-5) * 1.5, abs(vRest.y - (uNeckY - 0.075 * uH)));
    t = mix(t, t * 0.7, yoke * back * step(abs(vRest.x), uShoulderX * 0.9) * 0.7);
  } else {
    t = mix(t, uTopAccent, band(vFields.x, 0.014) * (collar + sleeve));
    // Side piping from the armpit to the hem.
    float panel = smoothstep(0.006 * uH, 0.004 * uH, abs(vRest.z - 0.008 * uH)) * step(0.065 * uH, abs(vRest.x)) * step(abs(vRest.x), uShoulderX * 0.95) * step(vRest.y, uNeckY - 0.085 * uH);
    t = mix(t, uTopAccent, panel);
  }
  c = mix(c, t, cTop);
  rough = mix(rough, 0.84, cTop);
  gCloth = max(gCloth, cTop);

  vec3 s = uShoe;
  // Sole height and trim by style: a runner's midsole and side stripe, a trail shoe's lugs and toe
  // guard, a canvas shoe's rubber sidewall, toe cap, and laces, a boot's heavy sole.
  float soleTop = uShoeStyle == 2 ? uSole + 0.008 : uShoeStyle == 3 ? uSole + 0.006 : uSole + 0.003;
  float soleBand = 1.0 - smoothstep(soleTop - 0.001, soleTop + 0.001, vRest.y);
  float footSide = abs(vRest.x) - uFootX;
  float toeZ = uAnkleZ - 0.122 * uH;
  vec3 sole = uSoleColor;
  if (uShoeStyle == 0 && uOutsole > 0.5) {
    // A runner with its own sole color: the outsole at the bottom, the foam midsole above it.
    sole = mix(uSoleColor, uMidsole, smoothstep(0.009, 0.011, vRest.y));
  } else if (uShoeStyle == 1) {
    float lug = step(0.5, fract(vRest.z * 70.0 + 0.5 * step(0.0, footSide))) * (1.0 - smoothstep(0.006, 0.008, vRest.y));
    sole *= 1.0 - 0.45 * lug;
    float guard = (1.0 - smoothstep(toeZ + 0.045, toeZ + 0.05, vRest.z)) * (1.0 - smoothstep(soleTop + 0.014, soleTop + 0.016, vRest.y));
    s = mix(s, s * 0.55, guard);
  } else if (uShoeStyle == 2) {
    float fox = smoothstep(0.0012, 0.0006, abs(vRest.y - (uSole + 0.0025)));
    sole = mix(sole, uShoeAccent, fox);
    float cap = (1.0 - smoothstep(toeZ + 0.03, toeZ + 0.035, vRest.z)) * (1.0 - smoothstep(soleTop + 0.012, soleTop + 0.014, vRest.y));
    s = mix(s, uSoleColor, cap);
    float laceZone = step(abs(footSide), 0.012) * step(uSole + 0.03 * uH, vRest.y) * step(toeZ + 0.05, vRest.z) * step(vRest.z, uAnkleZ - 0.02 * uH);
    float lace = step(0.62, fract(vRest.z * 60.0));
    s = mix(s, uShoeAccent, laceZone * lace);
  } else if (uShoeStyle == 3) {
    sole *= 0.85;
  }
  s = mix(s, sole, soleBand);
  if (uShoeStyle < 2) {
    float stripe = smoothstep(0.004, 0.002, abs(vRest.y - (uSole + 0.032 * uH))) * step(0.004, abs(vRest.x) - 0.06 * uH);
    s = mix(s, uShoeAccent, stripe);
  }
  c = mix(c, s, cShoe);
  rough = mix(rough, mix(0.55, 0.8, soleBand), cShoe);
  gCloth = gCloth * (1.0 - cShoe);

  diffuseColor.rgb = c;
  gRough = rough;
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = gRough;`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
// Sheen on dark cloth reads as a gray film; keep most of it for light colors only.
material.sheenColor *= gCloth * (0.3 + 0.7 * smoothstep(0.0, 0.2, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))));
material.specularColor *= mix(1.0, 0.4, gCloth);
material.specularColorBlended *= mix(1.0, 0.4, gCloth);`,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
reflectedLight.indirectDiffuse *= vMisc.x;
reflectedLight.indirectSpecular *= vMisc.x;
reflectedLight.directDiffuse *= mix(1.0, vMisc.x, 0.45);`,
      );
  };
  mat.customProgramCacheKey = () => 'ace-character-body-v3';
  return {
    material: mat,
    setFaceMap(tex) {
      uniforms.uFaceMap.value = tex;
      uniforms.uHasFace.value = tex ? 1 : 0;
    },
  };
}

/**
 * Hair: vertex colors with strand streaks that follow the head's meridians, or small curls.
 * `aHair.x` picks the pattern: 0 strands, 1 curls, 2 braids (along aHair.y), 3 facial hair.
 */
export function createHairMaterial(headCenter: THREE.Vector3): THREE.MeshPhysicalMaterial {
  const uniforms = { uHeadC: { value: headCenter.clone() } };
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.55,
    metalness: 0,
    sheen: 0.6,
    sheenRoughness: 0.45,
    sheenColor: new THREE.Color(0.5, 0.45, 0.4),
    specularIntensity: 0.4,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    dqsPatch(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aHair;
varying vec2 vHair;
varying vec3 vRestH;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vHair = aHair; vRestH = position;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vHair;
varying vec3 vRestH;
uniform vec3 uHeadC;
${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float hRough = 0.5;
{
  vec3 p = vRestH - uHeadC;
  float az = atan(p.x, -p.z);
  float el = p.y;
  float m = 1.0;
  if (vHair.x < 0.5) {
    float s1 = chNoise(vec3(az * 55.0, el * 9.0, 0.0));
    float s2 = chNoise(vec3(az * 150.0, el * 20.0, 3.0));
    m = 0.72 + 0.22 * s1 + 0.16 * s2;
    hRough = 0.42 + 0.2 * s2;
  } else if (vHair.x < 1.5) {
    float s1 = chNoise(p * 260.0);
    float s2 = chNoise(p * 700.0);
    m = 0.7 + 0.25 * s1 + 0.15 * s2;
    hRough = 0.6;
  } else if (vHair.x < 2.5) {
    float s1 = fract(vHair.y * 1.0);
    float ridge = abs(s1 - 0.5) * 2.0;
    m = 0.68 + 0.38 * (1.0 - ridge * ridge);
    hRough = 0.5;
  } else {
    float s1 = chNoise(vec3(p.x * 500.0, p.y * 120.0, p.z * 500.0));
    m = 0.7 + 0.35 * s1;
    hRough = 0.65;
  }
  diffuseColor.rgb *= m;
}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = hRough;`);
  };
  mat.customProgramCacheKey = () => 'ace-character-hair-v2';
  return mat;
}
