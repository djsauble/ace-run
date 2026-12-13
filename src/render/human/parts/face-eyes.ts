/**
 * The eyeballs' material, in the golfer's eye color at a believable size and brightness.
 *
 * MakeHuman's grey eye texture has an iris about 12.5 mm across on its 24 mm ball, and tinting its
 * pattern around a bright mean made every iris a lit, saturated disc, larger and lighter than the
 * eyes in the friends' photos. Here the iris is drawn a little smaller (the sclera's own texture is
 * stretched in over the old rim), its mean albedo is appearance.eyeColor itself, a limbal ring darkens
 * its edge as real irises have, the pupil is black, and the white is a soft, slightly warm off-white
 * that shades toward the lids. The eyes receive shadows (view.ts), so a brim's shade reaches them.
 */
import * as THREE from 'three';
import type { HumanAsset } from '../asset';

/** Iris radius against the texture's own, and the texture's iris and eyeball radii (UV). */
const IRIS_SCALE = 0.86;
const IRIS_R = 0.116;
const BALL_R = 0.26;

export function createEyeMaterial(asset: HumanAsset, eyeColor: string): THREE.MeshPhysicalMaterial {
  const uniforms = { uIris: { value: new THREE.Color(eyeColor) } };
  const mat = new THREE.MeshPhysicalMaterial({
    map: asset.eye,
    // The cornea shell maps to a transparent patch of the texture; drop it so the iris shows.
    alphaTest: 0.5,
    roughness: 0.35,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    specularIntensity: 0.5,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uIris;`)
      .replace('#include <map_fragment>', `{
  // The texture holds two eyeballs, each with its iris centered.
  vec2 cA = vec2(0.705, 0.702), cB = vec2(0.293, 0.299);
  vec2 c = distance(vMapUv, cA) < distance(vMapUv, cB) ? cA : cB;
  vec2 d = vMapUv - c;
  float r = length(d);
  vec2 dir = d / max(r, 1e-5);
  float ri = ${(IRIS_R * IRIS_SCALE).toFixed(4)};
  // Iris texels read the texture's iris scaled down; the white between reads the texture's white,
  // stretched in from the old rim, so no ring of grey iris is left on it.
  float rt = r < ri ? r / ${IRIS_SCALE.toFixed(3)} : (r < ${BALL_R.toFixed(3)} ? ${IRIS_R.toFixed(3)} + 0.006 + (r - ri) * ${((BALL_R - IRIS_R - 0.006) / (BALL_R - IRIS_R * IRIS_SCALE)).toFixed(4)} : r);
  vec4 t = texture2D(map, c + dir * rt);
  vec4 t0 = texture2D(map, vMapUv);
  float l = dot(t.rgb, vec3(0.2126, 0.7152, 0.0722));
  float q = r / ri;
  // Mean albedo is the golfer's color; the pattern varies it a little; the limbal ring darkens the rim.
  vec3 iris = uIris * clamp(0.45 + 0.55 * l / 0.32, 0.3, 1.35);
  iris *= 1.0 - 0.55 * smoothstep(0.72, 1.0, q);
  iris = mix(vec3(0.012), iris, smoothstep(0.24, 0.31, q));
  float inIris = 1.0 - smoothstep(0.97, 1.03, q);
  // The white: off-white, warm, a touch darker toward the corners and lids it meets.
  vec3 white = t.rgb * vec3(0.86, 0.83, 0.8) * (1.0 - 0.25 * smoothstep(0.13, 0.25, r));
  diffuseColor.rgb *= mix(white, iris, inIris);
  diffuseColor.a *= t0.a;
}`);
  };
  mat.customProgramCacheKey = () => 'human-eye-v2';
  return mat;
}
