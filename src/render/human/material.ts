/**
 * Materials for the MakeHuman body. Skin is a photographic texture (a light and a dark source,
 * blended in log luminance) scaled so its mean matches appearance.skinTone. Over it the parts' skin
 * layers (parts/layers.ts) paint in a fixed order: photo face, scalp, stubble, then the painted
 * sportswear fallbacks. A wrap-lighting term stands in for subsurface scattering: light bleeds a
 * little past the terminator, reddened, as it does in skin, wherever the surface is still skin.
 */
import * as THREE from 'three';
import type { HumanAsset } from './asset';
import { dqPatchVertex, type DqUniforms } from './dq';
import { composeLayers, LAYER_COMMON, layerCommonUniforms, type SkinLayer } from './parts/layers';
import type { BodyLandmarks } from './parts/types';
import type { Frame } from './shape';

const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/**
 * How a skin tone becomes albedo. appearance.skinTone is how skin looks in a photo, not its albedo:
 * the palest tones sit near 0.8 in linear luminance, brighter than real skin (about 0.4 to 0.6) and
 * as bright as a white shirt, and the palest are nearly gray. Under the game's sun, sky, and tone
 * curve they washed out to chalk. So luminance above a knee is compressed (the order of tones is
 * kept), and a tone redder-than-green by less than real skin ever is gets its chroma lifted to that
 * floor. Applied to the skin and the photo face together (a layer closing the 'face' stage), so
 * face, neck, and body stay one color, and before any paint that has a color of its own.
 */
export function skinAlbedoTuning(tone: string): THREE.Vector3 {
  const c = new THREE.Color(tone);
  const L = lum(c);
  const KNEE = 0.36, SLOPE = 0.35, MIN_RG = 1.4;
  const scale = L <= KNEE ? 1 : (KNEE + (L - KNEE) * SLOPE) / L;
  // Chroma k about the luminance so that red over green reaches MIN_RG: (L + (r-L)k) = MIN_RG (L + (g-L)k).
  const den = c.r - L - MIN_RG * (c.g - L);
  const k = c.r / Math.max(c.g, 1e-4) >= MIN_RG || den <= 1e-4 ? 1 : Math.min(1.8, ((MIN_RG - 1) * L) / den);
  // As a gain per channel, so every texel shifts alike: the palest parts of the skin texture (hands,
  // inner arms) are nearly gray, and scaling their chroma would leave them gray.
  const gain = (x: number) => (Math.max(1e-4, L + (x - L) * k) / Math.max(x, 1e-4)) * scale;
  return new THREE.Vector3(gain(c.r), gain(c.g), gain(c.b));
}

/** Which skin sources to blend and how to scale each toward the target tone (linear). */
export function skinBlend(asset: HumanAsset, frame: Frame, tone: string) {
  const fem = frame === 'fem';
  const a = asset.skins[fem ? 'lightFemale' : 'lightMale'];
  const b = asset.skins[fem ? 'darkFemale' : 'darkMale'];
  const target = new THREE.Color(tone);
  const t = Math.max(0, Math.min(1, Math.log(lum(target) / lum(a.mean)) / Math.log(lum(b.mean) / lum(a.mean))));
  // Mostly match the tone per channel, but keep a little of the photo's own warmth, which a
  // full per-channel gain bleaches out of very pale targets.
  const gain = (m: THREE.Color) => {
    const l = lum(target) / lum(m);
    return new THREE.Vector3(target.r / m.r, target.g / m.g, target.b / m.b).lerp(new THREE.Vector3(l, l, l), 0.2);
  };
  return { a: a.texture, b: b.texture, gainA: gain(a.mean), gainB: gain(b.mean), mixB: t };
}

/**
 * The sky sheen on skin (see the body shader): its reflectance face-on and at grazing (fed to three's
 * rough-surface table, so it rises toward grazing far less than these two numbers suggest), how
 * much of the skin's own color it carries, and the skin tones it is for. In shade, dark skin's light
 * falls in the tone curve's toe, and the sky's reflection is most of what shows its shape there; on
 * lighter skin the diffuse light already does, so the sheen fades out between these two linear
 * luminances of appearance.skinTone and leaves lighter skin as it was. The reflectance is above real
 * skin's on purpose: it stands in for what the toe takes away. Tuned so that at Saltgrass 15 at
 * midday the sunlit face stays at least 1.7 times the shaded one.
 */
export const SKIN_SKY_SHEEN = { f0: 0.0912, f90: 0.488, tint: 0.7, fullBelow: 0.04, noneAbove: 0.13 } as const;

/**
 * Where the sheen applies. Skin turned from the sun: by the cosine to the sun, full below nlFull,
 * none above nlNone, whatever casts a shadow on it. And deep shade: by the sun's share of the light
 * (the sun on skin turned to it, against the sky on this skin), none below shareNone, full from
 * shareFull. A clear sky at midday or golden hour is above 0.8; overcast is near 0.65.
 */
export const SKIN_SHEEN_SHADE = { nlFull: -0.1, nlNone: 0.25, shareNone: 0.55, shareFull: 0.8 } as const;

/** How much of the sky sheen a skin tone gets, 0..1. */
export function skinSheenWeight(tone: string): number {
  const L = lum(new THREE.Color(tone));
  const { fullBelow: a, noneAbove: b } = SKIN_SKY_SHEEN;
  return Math.min(1, Math.max(0, (b - L) / (b - a)));
}

export interface BodyMaterialOptions {
  asset: HumanAsset;
  frame: Frame;
  skinTone: string;
  marks: BodyLandmarks;
  dq: DqUniforms;
  boneCount: number;
  layers: readonly SkinLayer[];
  /** Debug: color the weights of up to four rig bones (red, green, blue, yellow). */
  showBones?: number[];
}

export function createBodyMaterial(o: BodyMaterialOptions): THREE.MeshPhysicalMaterial {
  const sb = skinBlend(o.asset, o.frame, o.skinTone);
  const tune = skinAlbedoTuning(o.skinTone);
  // Last of the 'face' stage: the skin and the photo face are tuned as one, before scalp, stubble,
  // and clothes paint over them in their own colors.
  const tuneLayer: SkinLayer = {
    stage: 'face',
    name: 'skinTune',
    pars: 'uniform vec3 skinTuneGain;',
    main: '  s.color *= skinTuneGain;',
    uniforms: { skinTuneGain: { value: tune } },
  };
  const layers = composeLayers([...o.layers, tuneLayer]);
  const showBones = o.showBones ?? [];
  const uniforms = {
    ...o.dq,
    ...layerCommonUniforms(o.marks),
    ...layers.uniforms,
    uSkinB: { value: sb.b },
    uGainA: { value: sb.gainA },
    uGainB: { value: sb.gainB },
    uMixB: { value: sb.mixB },
    uSkinSky: { value: new THREE.Vector4(SKIN_SKY_SHEEN.f0, SKIN_SKY_SHEEN.f90, SKIN_SKY_SHEEN.tint, skinSheenWeight(o.skinTone)) },
    uSkinShade: { value: new THREE.Vector4(SKIN_SHEEN_SHADE.nlFull, SKIN_SHEEN_SHADE.nlNone, SKIN_SHEEN_SHADE.shareNone, SKIN_SHEEN_SHADE.shareFull) },
    uShowBones: { value: new THREE.Vector4(...[0, 1, 2, 3].map((i) => showBones[i] ?? -1)) },
  };
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: sb.a,
    roughness: 0.55,
    metalness: 0,
    specularIntensity: 0.55,
    sheen: 1,
    sheenRoughness: 0.7,
    sheenColor: new THREE.Color(0.3, 0.3, 0.3),
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    dqPatchVertex(shader, o.boneCount);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec3 aRegion;
uniform vec4 uShowBones;
varying vec3 vRegion;
varying vec3 vRest;
varying vec4 vShow;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
vRegion = aRegion; vRest = position;
vShow = vec4(0.0);
for (int k = 0; k < 4; k++) {
  for (int j = 0; j < 4; j++) if (abs(aBones[k] - uShowBones[j]) < 0.5) vShow[j] += aWeights[k];
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uSkinB;
uniform vec3 uGainA, uGainB;
uniform float uMixB;
uniform vec4 uSkinSky, uSkinShade;
uniform vec4 uShowBones;
varying vec3 vRegion;
varying vec3 vRest;
varying vec4 vShow;
float gCloth = 0.0;
float gSkin = 1.0;
float gRough = 0.5;
${LAYER_COMMON}
${layers.pars}`)
      .replace('#include <map_fragment>', `{
  HumanSurface s;
  s.color = mix(texture2D(map, vMapUv).rgb * uGainA, texture2D(uSkinB, vMapUv).rgb * uGainB, uMixB);
  s.rough = 0.5 + 0.08 * huNoise(vRest * 260.0);
  s.cloth = 0.0;
  s.skin = 1.0;
  HumanPaint p = HumanPaint(vMapUv, vRest, vRegion);
${layers.calls}
  gCloth = s.cloth;
  gSkin = s.skin;
  gRough = s.rough;
  vec3 c = s.color;
  if (uShowBones.x >= 0.0) c = mix(vec3(0.5), vec3(1.0, 0.1, 0.05) * vShow.x + vec3(0.1, 0.9, 0.1) * vShow.y + vec3(0.1, 0.2, 1.0) * vShow.z + vec3(0.9, 0.9, 0.1) * vShow.w, min(1.0, dot(vShow, vec4(1.0))));
  diffuseColor.rgb *= c;
}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = gRough;`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
material.sheenColor *= gCloth;
material.specularColor *= mix(1.0, 0.35, gCloth);
material.specularColorBlended *= mix(1.0, 0.35, gCloth);`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_PMREM )
if (uSkinSky.w > 0.0) {
  // Skin is glossy: in open shade it mirrors the sky, and that sheen is what keeps dark skin
  // readable there. It reads the scene's own sky along the reflection, taking some of the skin's
  // color from the layer just under the surface. It rises toward grazing only as much as rough
  // skin does (three's own DFG table), so silhouettes do not glow.
  vec3 lw = vec3(0.2126, 0.7152, 0.0722);
  float f = uSkinSky.w * EnvironmentBRDF(normal, geometryViewDir, vec3(uSkinSky.x), uSkinSky.y, material.roughness).x;
  vec3 r = transformDirectionByInverseViewMatrix(reflect(-geometryViewDir, normal), viewMatrix);
  // A reflection that looks down (under the brow, the eyes, the nose) sees the ground, which is lit:
  // dimmer than the sky, never black. Only its brightness is taken, in the sky's color, so a cheek
  // keeps one hue where its reflection crosses the horizon.
  float up = smoothstep(-0.6, 0.15, r.y);
  vec3 sky = textureLod(envMap, envMapRotation * normalize(vec3(r.x, max(r.y, 0.0) + 0.3, r.z)), roughnessToMip(0.6)).rgb * envMapIntensity;
  vec3 gnd = textureLod(envMap, envMapRotation * normalize(vec3(r.x, min(r.y, 0.0) - 0.3, r.z)), roughnessToMip(0.6)).rgb * envMapIntensity;
  // Faded where the skin turns edge-on, or the jaw's underside glows along its edge.
  vec3 down = sky * (dot(gnd, lw) / max(dot(sky, lw), 1e-6)) * smoothstep(0.05, 0.5, saturate(dot(normal, geometryViewDir)));
  float al = max(dot(material.diffuseContribution, lw), 1e-4);
  float skyE = dot(iblIrradiance, lw);
  float shade, shadeDown;
#if NUM_SUN_LIGHTS > 0
  // Shade here is skin turned from the sun, not skin a visor or an arm shadows while it faces the
  // sun: those also hide the sky above it. And the sheen is for deep shade, where the sun is most
  // of the light; under an overcast sky the diffuse light already shows the face.
  float sunL = dot(sunLights[0].color, lw);
  float nl = dot(normal, sunLights[0].direction);
  float share = smoothstep(uSkinShade.z, uSkinShade.w, sunL / max(sunL + skyE, 1e-6));
  shade = (1.0 - smoothstep(uSkinShade.x, uSkinShade.y, nl)) * share;
  // The undersides of a face turned to the sun (nostrils, lips, chin) face only a little away from
  // it; they keep their own shadow, so the sunlit face looks as it did.
  shadeDown = (1.0 - smoothstep(-0.6, -0.25, nl)) * share;
#else
  float sunE = dot(reflectedLight.directDiffuse, lw) * PI / al;
  shade = 1.0 - smoothstep(0.1, 0.5, sunE / max(sunE + skyE, 1e-6));
  shadeDown = shade;
#endif
  vec3 seen = mix(shadeDown * down, shade * sky, up);
  // Under trees part of the sky is hidden (if the sun does not reach the air just in front of the
  // skin, less sky does too), but the renderer keeps the whole sky's diffuse light on everyone there;
  // the sheen stands in for that light on dark skin, so it drops only a little.
  float open = 1.0;
#if defined( USE_SHADOWMAP ) && NUM_SUN_LIGHT_SHADOWS > 0 && NUM_SUN_LIGHTS > 0
  if (receiveShadow) {
    vec3 toSun = transformDirectionByInverseViewMatrix(sunLights[0].direction, viewMatrix);
    vec4 probe = vec4(vSunShadowWorldPosition.xyz + toSun * 0.6, 1.0);
    float depth = vSunShadowWorldPosition.w;
    for (int i = SUN_LIGHT_CASCADES - 1; i >= 0; i--) {
      vec4 cascade = sunShadowCascade[i];
      if (depth >= cascade.x && depth < cascade.y) {
        open = getShadow(sunShadowMap[0], sunLightShadows[0].shadowMapSize, sunLightShadows[0].shadowIntensity, sunLightShadows[0].shadowBias, sunLightShadows[0].shadowRadius, sunShadowMatrix[i] * probe);
      }
    }
  }
#endif
  vec3 tint = mix(vec3(1.0), material.diffuseContribution / al, uSkinSky.z);
  reflectedLight.indirectSpecular += gSkin * mix(0.7, 1.0, open) * f * seen * tint;
}
#endif
#if NUM_DIR_LIGHTS > 0
{
  // Light scattered under the skin reaches a little past the terminator, reddened.
  for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
    float nl = dot(normal, directionalLights[i].direction);
    float wrap = max(0.0, (nl + 0.4) / 1.4) - max(0.0, nl);
    reflectedLight.directDiffuse += gSkin * wrap * directionalLights[i].color * BRDF_Lambert(material.diffuseColor) * vec3(0.85, 0.32, 0.22);
  }
}
#endif`);
  };
  mat.customProgramCacheKey = () => `human-body-v6-${o.boneCount}-${layers.key}`;
  // For debug scenes that tune the sheen live.
  mat.userData.skinSky = uniforms.uSkinSky;
  mat.userData.skinShade = uniforms.uSkinShade;
  return mat;
}

/** Eyes: a wet, glossy ball; the grey iris is re-tinted to appearance.eyeColor. */
export function createEyeMaterial(asset: HumanAsset, eyeColor: string): THREE.MeshPhysicalMaterial {
  const uniforms = { uIris: { value: new THREE.Color(eyeColor) } };
  const mat = new THREE.MeshPhysicalMaterial({
    map: asset.eye,
    // The cornea shell maps to a transparent patch of the texture; drop it so the iris shows.
    alphaTest: 0.5,
    roughness: 0.35,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    specularIntensity: 0.5,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uIris;`)
      .replace('#include <map_fragment>', `{
  vec4 t = texture2D(map, vMapUv);
  float l = dot(t.rgb, vec3(0.2126, 0.7152, 0.0722));
  // The texture holds two eyeballs; each iris is a disc of known center and radius.
  float r = min(distance(vMapUv, vec2(0.705, 0.702)), distance(vMapUv, vec2(0.293, 0.299)));
  float iris = 1.0 - smoothstep(0.1, 0.116, r);
  // Keep the source pattern as brightness around its mean, in the golfer's color.
  vec3 tinted = uIris * (0.25 + 1.5 * l / 0.32);
  // The white of the eye is never paper white, and the lids and lashes shade the ball toward its
  // corners; without this the eyes glow out of a face in shade.
  vec3 sclera = t.rgb * vec3(0.84, 0.8, 0.77) * (1.0 - 0.35 * smoothstep(0.13, 0.3, r));
  diffuseColor.rgb *= mix(sclera, tinted, iris);
  diffuseColor.a *= t.a;
}`);
  };
  mat.customProgramCacheKey = () => 'human-eye-v2';
  return mat;
}

/** Brows and lashes: the texture's alpha is the hair mask, its gray adds strand variation. */
export function createHairCardMaterial(tex: THREE.Texture, color: string, opacity = 1): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    color: new THREE.Color(color),
    roughness: 0.7,
    transparent: true,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `{
  vec4 t = texture2D(map, vMapUv);
  diffuseColor.rgb *= 0.75 + 0.6 * t.r;
  diffuseColor.a *= t.a;
}`);
  };
  mat.customProgramCacheKey = () => 'human-haircard-v1';
  return mat;
}
