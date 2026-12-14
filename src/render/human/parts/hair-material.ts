/**
 * Strand-card material for hair and beards: alpha-to-coverage cards, tinted, lit like hair.
 *
 * Cards are drawn in the opaque pass with alpha to coverage (MSAA turns alpha into partial coverage,
 * no sorting needed); without MSAA it falls back to a crisp cutout. The alpha is sharpened by its
 * screen-space rate and lifted in small mips, so strands neither blur into a haze up close nor thin
 * out and vanish at a distance.
 *
 * Color: the strand map holds shade around the asset's mean (tools/human-import-proxies.mjs), so
 * `color` sets the mean and the map only varies it. Inner cards darken (aHair.x), which is most of
 * what separates hair from a helmet. Light: a soft diffuse on a smoothed "volume" normal (built per
 * vertex by the part) plus two Kajiya-Kay highlights along the strand: a white one shifted toward
 * the root and a broader one in the hair's own color toward the tip.
 *
 * Vertex attributes (all in bind space): aStrand (vec3, root-to-tip direction), aHair (vec4: x
 * occlusion 0..1, y hang 0..1, z collision 0..1, w the strand's radius around its axis), aRoot
 * (vec3, the scalp point under the vertex), aAxis (vec3, the strand's axis point: a braid's
 * centerline, or the vertex itself). Hang and collision are posed per frame by HairRig (hair-rig.ts); the hat cut squashes
 * hair toward its root under a band (see HairCut in hair.ts).
 */
import * as THREE from 'three';
import { skinMaterial } from './skinned';
import type { PartContext } from './types';

/** Hat cut, in canonical head space (head.ts): see HairCut in hair.ts. */
export interface HairCutUniform {
  /** 0 none, 1 closed crown (cap, beanie, hats), 2 open band (visor, headband). */
  mode: number;
  /** Lower edge of the band at the front (z = -0.1) and back (z = 0.11). */
  front: number;
  back: number;
  /** Band height above its lower edge (open bands only). */
  band: number;
  /** How far hair may stand off the scalp under the band, canonical meters. */
  press: number;
}

export const MAX_CAPSULES = 10;

export interface HairUniforms {
  [k: string]: THREE.IUniform;
  hairColor: { value: THREE.Color };
  hairStrands: { value: THREE.Texture };
  hairContrast: { value: number };
  hairSpec: { value: number };
  hairAlphaCut: { value: number };
  /** Fine strands per unit of UV across the strands. */
  hairDetail: { value: number };
  /** Braid chevrons per unit of u (0: not a braid). */
  hairBraid: { value: number };
  hairCutA: { value: THREE.Vector4 };
  hairCutB: { value: THREE.Vector4 };
  hairFrameO: { value: THREE.Vector3 };
  hairFrameS: { value: THREE.Vector3 };
  hairPivot: { value: THREE.Vector3 };
  hairHangQ: { value: THREE.Vector4 };
  hairCaps: { value: THREE.Vector4[] };
  hairCapCount: { value: number };
  hairTorso: { value: THREE.Matrix4 };
  hairTorsoInv: { value: THREE.Matrix4 };
  hairTorsoOn: { value: number };
}

const PLACEHOLDER = (() => {
  const t = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
})();

export function createHairUniforms(ctx: PartContext, color: string): HairUniforms {
  const f = ctx.head.frame;
  return {
    hairColor: { value: new THREE.Color(color) },
    hairStrands: { value: PLACEHOLDER },
    hairContrast: { value: 1 },
    hairSpec: { value: 1 },
    hairAlphaCut: { value: 0.42 },
    hairDetail: { value: 600 },
    hairBraid: { value: 0 },
    hairCutA: { value: new THREE.Vector4(0, 0, 0, 0) },
    hairCutB: { value: new THREE.Vector4(0, 0, 0, 0) },
    hairFrameO: { value: f.origin.clone() },
    hairFrameS: { value: f.scale3.clone() },
    hairPivot: { value: new THREE.Vector3() },
    hairHangQ: { value: new THREE.Vector4(0, 0, 0, 1) },
    hairCaps: { value: Array.from({ length: MAX_CAPSULES * 2 }, () => new THREE.Vector4()) },
    hairCapCount: { value: 0 },
    hairTorso: { value: new THREE.Matrix4() },
    hairTorsoInv: { value: new THREE.Matrix4() },
    hairTorsoOn: { value: 0 },
  };
}

export function setHairCutUniform(u: HairUniforms, c: HairCutUniform | null): void {
  if (!c || c.mode === 0) {
    u.hairCutA.value.set(0, 0, 0, 0);
    return;
  }
  u.hairCutA.value.set(c.mode, c.front, c.back, c.band);
  u.hairCutB.value.set(c.press, 0, 0, 0);
}

/* Vertex: hat cut before skinning (on the bind position), hang and collision after. */
const VERT_PARS = /* glsl */ `
attribute vec3 aStrand;
attribute vec4 aHair;
attribute vec3 aRoot;
attribute vec3 aAxis;
attribute float aEdge;
varying float vHairEdge;
uniform vec4 hairCutA, hairCutB;
uniform vec3 hairFrameO, hairFrameS, hairPivot;
uniform vec4 hairHangQ;
uniform vec4 hairCaps[${MAX_CAPSULES * 2}];
uniform int hairCapCount;
uniform mat4 hairTorso, hairTorsoInv;
uniform float hairTorsoOn;
varying vec3 vHairStrand;
varying vec4 vHairInfo;
varying vec3 vHairRest;
vec3 hairRotQ(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
/* Under a band, hair is pressed onto the scalp; returns the squash factor 0 (none) .. 1 (pressed). */
float hairUnderCut(vec3 p) {
  if (hairCutA.x < 0.5) return 0.0;
  vec3 q = (p - hairFrameO) / hairFrameS;
  float y0 = mix(hairCutA.y, hairCutA.z, clamp((q.z + 0.1) / 0.21, 0.0, 1.0));
  // Pressed from a little below the band's edge, so hair leaving it hugs the head before it falls.
  float under = smoothstep(y0 - 0.03, y0 - 0.002, q.y);
  if (hairCutA.x > 1.5) under *= 1.0 - smoothstep(y0 + hairCutA.w, y0 + hairCutA.w + 0.012, q.y);
  return under;
}
vec3 hairCut(vec3 p) {
  float k = hairUnderCut(p);
  if (k <= 0.0) return p;
  vec3 d = p - aRoot;
  float len = length(d);
  float press = hairCutB.x * hairFrameS.y;
  float s = len > press ? press / len : 1.0;
  return aRoot + d * mix(1.0, s, k);
}
vec3 hairHang(vec3 p, vec3 pivot) {
  float h = aHair.y;
  if (h <= 0.0) return p;
  vec4 q = normalize(mix(vec4(0.0, 0.0, 0.0, 1.0), hairHangQ, h));
  return pivot + hairRotQ(q, p - pivot);
}
/* Push a strand out of the capsules by its axis point (a braid's centerline, or the card itself),
   moving every vertex of it the same way, so tubes and clumps keep their shape on a shoulder. */
vec3 hairCollide(vec3 p, vec3 axis) {
  if (aHair.z <= 0.0) return p;
  vec3 o = axis;
  for (int i = 0; i < ${MAX_CAPSULES}; i++) {
    if (i >= hairCapCount) break;
    vec3 a = hairCaps[i * 2].xyz, b = hairCaps[i * 2 + 1].xyz;
    float r = hairCaps[i * 2].w + aHair.w;
    vec3 ab = b - a;
    float t = clamp(dot(o - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    vec3 c = a + ab * t;
    vec3 d = o - c;
    float l = length(d);
    if (l < r) o = c + (l > 1e-5 ? d / l : vec3(0.0, 0.0, 1.0)) * r;
  }
  if (hairTorsoOn > 0.5) {
    // Out of the torso's ellipsoid, along its own radius in the unit frame.
    vec3 q = (hairTorsoInv * vec4(o, 1.0)).xyz;
    float l = length(q);
    // The margin in meters, over the ellipsoid's smallest radius (about 0.1 m).
    float r = 1.0 + aHair.w * 10.0;
    if (l < r && l > 1e-4) o = (hairTorso * vec4(q / l * r, 1.0)).xyz;
  }
  return p + (o - axis) * aHair.z;
}
`;

function patchVertex(shader: { vertexShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
    // The cut acts on the bind position, before skinning (dq.ts patches begin_vertex after us).
    .replace('#include <begin_vertex>', `vec3 hairBindPos = hairCut(position);
vHairRest = hairBindPos;
#define position hairBindPos
#include <begin_vertex>`)
    .replace('#include <project_vertex>', `#undef position
{
  // The pivot rides the head like the cards near it; aRoot is a bind point, skinned the same way.
  vec3 pv = hDqPoint(hairPivot);
  vec3 ax = hairHang(hDqPoint(aAxis), pv);
  transformed = hairCollide(hairHang(transformed, pv), ax);
}
#include <project_vertex>`);
}

const FRAG_PARS = /* glsl */ `
varying vec3 vHairRest;
uniform vec3 hairColor;
uniform sampler2D hairStrands;
uniform float hairContrast, hairSpec, hairAlphaCut, hairDetail, hairBraid;
varying vec3 vHairStrand;
varying vec4 vHairInfo;
varying float vHairEdge;
float hairHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float hairNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hairHash(i), hairHash(i + vec2(1.0, 0.0)), f.x), mix(hairHash(i + vec2(0.0, 1.0)), hairHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
/* Fine strands along v (the maps' strand axis), faded out where they would alias. */
float hairStrandDetail(vec2 uv) {
  if (hairDetail <= 0.0) return 1.0;
  vec2 sp = vec2(uv.x * hairDetail, uv.y * hairDetail * 0.03);
  float n = hairNoise(sp) * 0.65 + hairNoise(sp * vec2(2.7, 1.9) + 7.0) * 0.35;
  float aa = 1.0 - smoothstep(0.35, 0.9, fwidth(sp.x));
  return mix(1.0, 0.7 + 0.6 * n, aa);
}
float gHairDetail = 1.0;
float hairMip(vec2 uv) {
  vec2 px = uv * vec2(textureSize(hairStrands, 0));
  vec2 dx = dFdx(px), dy = dFdy(px);
  return max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
}
vec3 gHairT;
float gHairAo;
`;

/** Two Kajiya-Kay lobes per direct light, added after the standard (dim, rough) response. */
const SPEC_PARS = /* glsl */ `
void RE_Direct_Hair(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  RE_Direct_Physical(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  vec3 L = directLight.direction, V = geometryViewDir, N = geometryNormal;
  vec3 H = normalize(L + V);
  vec3 t1 = normalize(gHairT + N * 0.12);
  vec3 t2 = normalize(gHairT - N * 0.1);
  float th1 = dot(t1, H), th2 = dot(t2, H);
  float s1 = pow(max(0.0, sqrt(max(0.0, 1.0 - th1 * th1))), 220.0);
  float s2 = pow(max(0.0, sqrt(max(0.0, 1.0 - th2 * th2))), 45.0);
  float nl = clamp(dot(N, L) * 0.6 + 0.4, 0.0, 1.0);
  float d = gHairDetail * gHairDetail;
  vec3 spec = (vec3(0.07) * s1 + material.diffuseColor * 0.5 * s2) * nl * gHairAo * hairSpec * d;
  reflectedLight.directSpecular += spec * directLight.color;
}
#undef RE_Direct
#define RE_Direct RE_Direct_Hair
`;

function patchFragment(shader: { fragmentShader: string }): void {
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
    .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${SPEC_PARS}`)
    .replace('#include <map_fragment>', `{
  vec4 t = texture2D(hairStrands, vMapUv);
  float shade = mix(1.0, t.r * 2.0, hairContrast);
  if (hairBraid > 0.0) {
    // A three-strand braid seen from any side: chevrons along it, each lobe lit in its middle and
    // dark where it tucks under the next, with strands running along the lobes.
    float sAlong = vMapUv.x * hairBraid;
    float side = abs(fract(vMapUv.y * 2.0) - 0.5) * 2.0;
    float ch = fract(sAlong + side * 0.55);
    float lobe = smoothstep(0.0, 0.2, ch) * (1.0 - smoothstep(0.6, 1.0, ch));
    float str = hairNoise(vec2(side * 18.0 - ch * 6.0, sAlong * 2.0 + vMapUv.y * 9.0));
    shade = mix(0.42, 1.2, lobe) * (0.8 + 0.4 * str);
    t.a = 1.0;
  }
  gHairAo = vHairInfo.x;
  gHairDetail = hairStrandDetail(vMapUv);
  diffuseColor.rgb = hairColor * shade * gHairDetail * mix(0.35, 1.0, gHairAo);
  // Coverage kept through the mips, then sharpened to about a pixel of soft edge.
  // At the hairline the strands thin out toward the mesh's edge; below 0 (a sideburn's tip) they
  // thin away entirely.
  float edge = mix(0.25 + 0.55 * hairNoise(vMapUv * vec2(900.0, 60.0)), 1.0, smoothstep(0.0, 0.85, vHairEdge)) * smoothstep(-1.0, 0.0, vHairEdge);
  float a = t.a * (1.0 + hairMip(vMapUv) * 0.22) * edge;
  a = (a - hairAlphaCut) / max(fwidth(a), 1e-4) + 0.5;
  diffuseColor.a = clamp(a, 0.0, 1.0);
#ifdef USE_ALPHAHASH
  // No multisampling (the game swaps coverage for hashed alpha there): a per-pixel random cut
  // stipples every soft edge, so cut at a fixed threshold instead and leave the edge to SMAA. A
  // little above half, so strands thinner than a pixel drop out rather than break into dots.
  // A card seen edge-on is a strip of strands under a pixel wide, and the cut breaks it into a
  // dotted line: dark where its strands are shaded or occluded, bright where they glint. Coverage
  // would average those pixels; a cut cannot, so such a card takes the hair's plain, lit tone and
  // its dots blend into the hair around them. Removing the card instead opened gaps.
  vec3 hairV = normalize(vViewPosition);
  vec3 hairFaceN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  float hairEdgeOn = 1.0 - smoothstep(0.1, 0.35, abs(dot(hairFaceN, hairV)));
  // At the silhouette the cut also opens pixel gaps onto the inner, occluded cards: lift those too.
  float hairRim = 1.0 - smoothstep(0.25, 0.5, abs(dot(normalize(vNormal), hairV)));
  float hairAoLift = max(gHairAo, 0.8 * max(hairEdgeOn, hairRim));
  diffuseColor.rgb *= mix(0.35, 1.0, hairAoLift) / mix(0.35, 1.0, gHairAo);
  diffuseColor.rgb = mix(diffuseColor.rgb, hairColor * mix(1.0, shade * gHairDetail, 0.35) * mix(0.35, 1.0, hairAoLift), hairEdgeOn);
  gHairAo = mix(gHairAo, 0.0, hairEdgeOn);
  diffuseColor.a = step(0.6, diffuseColor.a);
#endif
  if (diffuseColor.a < 0.02) discard;
}`)
    // Hair's own highlights are the strand lobes; the standard specular only adds a gray haze.
    .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
material.specularColor *= 0.3;
material.specularColorBlended *= 0.3;`)
    // Cards are lit by their volume normal on both faces, never flipped.
    .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
normal = normalize(vNormal);
gHairT = normalize(vHairStrand);`);
}

/**
 * What a hat covers, as the headwear part describes it (headwear-fit.ts HeadwearCover.glsl): GLSL
 * declaring `float headwearCoverSdf(vec3 p)` over bind space, negative where covered.
 */
export interface HairCover {
  pars: string;
  uniforms: Record<string, THREE.IUniform>;
}

const coverDiscard = (cover?: HairCover) => (cover ? 'if (headwearCoverSdf(vHairRest) < 0.0025) discard;' : '');

/** The visible hair material; pass it to createSkinnedMesh, which makes it skin like the body. */
export function createHairMaterial(_ctx: PartContext, u: HairUniforms, key: string, cover?: HairCover): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    // Hair scatters most of its light; the strand highlights below carry the sheen instead.
    roughness: 0.92,
    metalness: 0,
    envMapIntensity: 0.35,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
    // A map would add its own defines; the strand map is our own uniform, so ask for vMapUv here.
    map: PLACEHOLDER,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u, cover?.uniforms ?? {});
    patchVertex(shader);
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
vHairInfo = aHair;
vHairEdge = aEdge;`).replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
vHairStrand = normalize(normalMatrix * hDqDir(aStrand));`);
    patchFragment(shader);
    // Hair under a hat is the hat's: never let a card show through it.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${cover?.pars ?? ''}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${coverDiscard(cover)}`);
  };
  mat.customProgramCacheKey = () => `human-hair-v2-${key}${cover ? '-cover' : ''}`;
  // createSkinnedMesh patches it to skin like the body.
  return mat;
}

/** Shadow depth for hair: the same cut, hang, collision, and alpha as the visible cards. */
export function createHairDepthMaterial(ctx: PartContext, u: HairUniforms, key: string, cover?: HairCover): THREE.MeshDepthMaterial {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: PLACEHOLDER });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u, cover?.uniforms ?? {});
    patchVertex(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vHairRest;\nuniform sampler2D hairStrands;\nuniform float hairAlphaCut, hairBraid;\n${cover?.pars ?? ''}`)
      .replace('#include <map_fragment>', `if (hairBraid <= 0.0 && texture2D(hairStrands, vMapUv).a < hairAlphaCut) discard;\n${coverDiscard(cover)}`);
  };
  mat.customProgramCacheKey = () => `human-hair-depth-v2-${key}${cover ? '-cover' : ''}`;
  return skinMaterial(ctx, mat);
}
