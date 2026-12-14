/**
 * Facial hair (appearance.facialHair: none, stubble, mustache, goatee, chinStrap, beard, longBeard;
 * `length` 0..1 within the style; its own color).
 *
 * Every style paints its growth into the skin (one layer at stage 'stubble'): fine follicles over a
 * shadow of the hair's color, alone for stubble and under every fuller style, so gaps between hairs
 * read as beard rather than skin. Fuller styles add fur shells: a stack of thin layers grown out of
 * the face along its normals (shellFromBody, so they inherit the skin's UVs and weights and deform
 * with the head and neck), each cut to strands by a cell pattern in the face's UV space. Strands are
 * the same cells on every layer, tapering and thinning outward, so the beard has volume and a soft,
 * hairy edge instead of a hard shell. Long beards hang: their layers under the chin drop with
 * gravity as they grow.
 *
 * Where each style grows is facialHair-masks.ts (face-UV regions, one for paint and shells alike).
 * Eyebrow color is the body's (view.ts tints the brows with appearance.eyebrowColor).
 */
import * as THREE from 'three';
import { faceReport } from './face';
import { hangingBeard } from './facialHair-hang';
import { beardDensity, beardMask, BEARD_MASK_GLSL, FACE_UV, faceCoords, facialLength, lipsMeet, STYLE_CODE } from './facialHair-masks';
import type { SkinLayer } from './layers';
import { createSkinnedMesh, shellFromBody, skinnedGeometry } from './skinned';
import type { PartContext, PartResult } from './types';

const sm = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * How full growth of length L is, 0 sparse .. 1 full. A few millimeters of hair is sparse, with skin
 * between the hairs and the hair's own color, not a mat; a beard of a few centimeters is full.
 */
export function beardFullness(code: number, L: number): number {
  // A long beard is long at any setting.
  return code === STYLE_CODE.longBeard ? 1 : sm(0.33, 0.45, L);
}

/* ───────────────────────────── Paint ───────────────────────────── */

function stubbleLayer(code: number, L: number, color: string, lipScale: number): SkinLayer {
  return {
    stage: 'stubble',
    name: 'facialHairPaint',
    pars: /* glsl */ `
uniform vec3 facialHairPaintColor;
uniform float facialHairPaintL, facialHairPaintDense, facialHairPaintSoft, facialHairPaintStreak, facialHairPaintFull, facialHairPaintLipS;
uniform int facialHairPaintCode;
uniform vec3 facialHairPaintUv;
${BEARD_MASK_GLSL.replace(/fhMask/g, 'facialHairPaintMask').replace(/fhDensity/g, 'facialHairPaintDensity').replace(/fhLips/g, 'facialHairPaintLips')}
// Linear sRGB to and from XYZ; the cube roots of XYZ, in which CIELAB's lines are straight.
const mat3 facialHairPaintRgbToXyz = mat3(0.4124, 0.2126, 0.0193, 0.3576, 0.7152, 0.1192, 0.1805, 0.0722, 0.9505);
const mat3 facialHairPaintXyzToRgb = mat3(3.2406, -0.9689, 0.0557, -1.5372, 1.8758, -0.2040, -0.4986, 0.0415, 1.0570);
vec3 facialHairPaintF(vec3 c) { return pow(max(facialHairPaintRgbToXyz * c, vec3(1e-6)), vec3(1.0 / 3.0)); }`,
    main: /* glsl */ `
  // Only the head's UV island carries a face.
  if (p.uv.x < 0.6) return;
  vec2 da = (p.uv - facialHairPaintUv.xy) / facialHairPaintUv.z;
  float L = facialHairPaintL;
  bool dense = facialHairPaintDense > 0.5;
  // Stubble fades out over a wider margin than a beard's edge, broken up so it has no line.
  // Short growth (a strap, a short goatee) thins out at its edges as real hair does, rather than
  // stopping at a painted line.
  float soft = facialHairPaintSoft;
  float gr = 0.35 + 0.3 * soft;
  float ls = facialHairPaintLipS;
  float m = dense ? facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, gr, ls)
    : 0.5 * (facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, 0.2, ls) + facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, 1.3, ls));
  // Short growth (fullness below 1) is sparse: its edge thins over a centimeter or so, not a line.
  float sparse = dense ? 1.0 - facialHairPaintFull : 0.0;
  if (sparse > 0.0) m = mix(m, 0.25 * (facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, gr - 0.6, ls) + 2.0 * m + facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, gr + 0.9, ls)), sparse);
  if (m <= 0.0) return;
  float g = huNoise(p.rest * 700.0);
  float e = huNoise(p.rest * 220.0);
  if (!dense) m = clamp(m * (0.7 + 0.6 * e) - 0.1 * (1.0 - m), 0.0, 1.0);
  // The edge of fuller growth wanders, and is cut by hairs lying down the face (fine streaks along d,
  // each about 0.4 mm across and 1.5 mm long, that blur to their mean below a pixel), so it ends in
  // hair tips with skin between them rather than at a painted line.
  vec2 sp = vec2(da.x * 6.5, da.y * 26.0);
  float sn = huNoise(vec3(sp, 1.7)) * 0.62 + huNoise(vec3(sp * vec2(2.1, 1.7), 5.3)) * 0.38;
  float hairs = mix(smoothstep(0.36, 0.7, sn), 0.47, smoothstep(0.45, 1.4, fwidth(sp.y)));
  if (dense) m = clamp(m + (e - 0.5) * 2.0 * m * (1.0 - m), 0.0, 1.0);
  float reach = dense ? clamp(m + (hairs - 0.47) * 2.4 * m * (1.0 - m), 0.0, 1.0) : m;
  // Short growth seen through the skin: follicles that fade to their average below a pixel.
  float f = huNoise(p.rest * 2600.0);
  float fw = fwidth(p.rest.x * 2600.0) + fwidth(p.rest.y * 2600.0);
  float dots = mix(smoothstep(0.42, 0.8, f), 0.38, smoothstep(0.4, 1.2, fw));
  // Dark hair under skin reads as a cool shadow; light hair barely shows.
  float hl = dot(facialHairPaintColor, vec3(0.2126, 0.7152, 0.0722));
  vec3 shadow = s.color * mix(vec3(0.5, 0.52, 0.58), vec3(0.9, 0.88, 0.82), clamp(hl * 4.0, 0.0, 1.0));
  // Sparse (short) growth: the skin shows between the hairs, and the hairs keep their own color
  // instead of a shadow under them.
  float full = facialHairPaintFull;
  vec3 c = dense ? mix(mix(s.color, facialHairPaintColor, 0.8), mix(s.color * 0.55, facialHairPaintColor, 0.9), full) * (0.85 + 0.25 * g) : mix(shadow, facialHairPaintColor, 0.25);
  float a = dense ? reach * (0.82 - 0.22 * soft + (0.15 + 0.25 * soft) * dots) * mix(0.68, 1.0, full) : m * (0.4 + 0.4 * L) * (0.45 + 0.9 * dots);
  if (facialHairPaintStreak > 0.0) {
    // A strap is short growth throughout: the streaks show over all of it, thinning where it grows
    // sparse, with the skin between them.
    float dens = facialHairPaintDensity(facialHairPaintCode, L, da.x, da.y);
    a = reach * (0.45 + 0.45 * dens) * (0.3 + 0.7 * hairs) * mix(0.7, 1.0, full);
    c = mix(mix(s.color, facialHairPaintColor, 0.8), mix(s.color * 0.5, facialHairPaintColor, 0.85), full) * mix(0.92 + 0.12 * e + 0.08 * g, 0.78 + 0.3 * e + 0.15 * g, full);
  }
  a = clamp(a, 0.0, 1.0);
  vec3 col = mix(s.color, c, a);
  if (sparse > 0.0) {
    // Sparse growth is separate hairs in their own color, lying down the face (about 0.3 mm across
    // and 3 mm long), with skin between them, fewer toward the edge. A wash of mixed color at a
    // lower opacity read as felt instead.
    vec2 hp = vec2(da.x * 6.0, da.y * 30.0);
    float hn = huNoise(vec3(hp, 9.1)) * 0.65 + huNoise(vec3(hp * vec2(2.3, 1.6), 2.7)) * 0.35;
    float grow = m * facialHairPaintDensity(facialHairPaintCode, L, da.x, da.y);
    float cut = 0.5 + 0.2 * (1.0 - grow);
    // Below a pixel the hairs blur to their share of the skin.
    // Clumping is slight: strong, it read as dark blots with skin around them (a leopard print).
    vec2 cq = vec2(da.x * 4.0, da.y * 9.0);
    float clumpP = mix(smoothstep(0.2, 0.8, huNoise(vec3(cq, 4.4))), 0.5, smoothstep(0.5, 1.2, fwidth(cq.y)));
    cut += 0.04 * (0.5 - clumpP);
    float hs = mix(smoothstep(cut, cut + 0.08, hn), grow * mix(0.26, 0.38, clumpP) * (1.0 - 0.35 * smoothstep(0.05, 0.3, hl)), smoothstep(0.45, 1.4, fwidth(hp.y)));
    // Each hair is opaque and the hair's own color: sparseness is how few there are, not how faint.
    // Faint hairs took the skin's color, and black came out the same brown as dark brown.
    float aS = hs;
    vec3 sc = mix(s.color, facialHairPaintColor * (0.92 + 0.1 * e + 0.06 * g), aS);
    col = mix(col, sc, sparse);
    a = mix(a, aS, sparse);
  }
  // The growth's color lies on the line from the skin to the hair in CIELAB (a straight line in the
  // cube roots of XYZ), as far along as the hair covers: mixed in linear light, the skin's warmth
  // stayed in the dark of short black growth (it read tan) and a blond's yellow washed the skin.
  vec3 fhS = facialHairPaintF(s.color), fhL = facialHairPaintF(facialHairPaintColor) - fhS;
  float fhLL = dot(fhL, fhL);
  if (fhLL > 1e-6) {
    vec3 fhOn = fhS + fhL * clamp(dot(facialHairPaintF(col) - fhS, fhL) / fhLL, 0.0, 1.0);
    col = mix(col, max(facialHairPaintXyzToRgb * (fhOn * fhOn * fhOn), vec3(0.0)), 0.85);
  }
  // Dark growth seen through the skin is a cool gray; under shells a little cooler still, as the
  // shells blended over it in linear light warm the zone toward the skin again.
  col = mix(col, vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), (dense ? 0.22 * m : 0.3 * a) * (1.0 - smoothstep(0.03, 0.15, hl)));
  s.color = col;
  s.rough = mix(s.rough, 0.75, m);
  s.skin *= 1.0 - 0.75 * a;`,
    uniforms: {
      facialHairPaintColor: { value: new THREE.Color(color) },
      facialHairPaintL: { value: L },
      facialHairPaintDense: { value: code === STYLE_CODE.stubble ? 0 : 1 },
      facialHairPaintSoft: { value: code !== STYLE_CODE.stubble && code !== STYLE_CODE.longBeard && L < 0.5 ? 1 : 0 },
      facialHairPaintStreak: { value: code === STYLE_CODE.chinStrap ? 1 : 0 },
      facialHairPaintFull: { value: beardFullness(code, L) },
      facialHairPaintCode: { value: code },
      facialHairPaintLipS: { value: lipScale },
      facialHairPaintUv: { value: new THREE.Vector3(FACE_UV.eyeU, FACE_UV.eyeV, FACE_UV.cm) },
    },
  };
}

/* ───────────────────────────── Shells ───────────────────────────── */

/** How thick a style grows at face coordinates (d, a), meters, before its mask. */
function thickness(code: number, L: number, d: number, a: number): number {
  const chin = sm(7, 9.8, d) * (1 - sm(3, 7, Math.abs(a)));
  switch (code) {
    case STYLE_CODE.mustache: return 0.0025 + 0.0065 * L;
    case STYLE_CODE.goatee: return (0.0025 + 0.004 * L) + chin * 0.014 * L;
    // Full on the chin, lying close along the jaw: a strap as deep at the ear as at the chin stands
    // off the jaw's edge like a rope.
    case STYLE_CODE.chinStrap: return (0.0012 + 0.0045 * L) * (0.5 + 0.6 * beardDensity(code, L, d, a));
    case STYLE_CODE.beard: return (0.0025 + 0.01 * L) * (1 + 0.7 * chin);
    case STYLE_CODE.longBeard: return 0.004 + 0.012 * L + chin * 0.02 * L;
    default: return 0;
  }
}

/** Layers by style and length: enough that the outer ones read as separate strands. */
function layerCount(code: number, L: number): number {
  if (code === STYLE_CODE.longBeard) return 14;
  if (code === STYLE_CODE.chinStrap) return 6;
  return Math.round(7 + 7 * L);
}

const SHELL_VERT = /* glsl */ `
attribute vec2 aFh;
varying vec2 vFh;
varying vec2 vFhDa;
uniform vec3 facialHairUv;
`;

const SHELL_FRAG = /* glsl */ `
varying vec2 vFh;
varying vec2 vFhDa;
uniform vec3 facialHairColor;
uniform float facialHairCells, facialHairCurl, facialHairStreak, facialHairL, facialHairStep, facialHairFull, facialHairLipS;
uniform int facialHairCode;
float fhHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fhNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f *= f * (3.0 - 2.0 * f);
  return mix(mix(fhHash(i), fhHash(i + vec2(1, 0)), f.x), mix(fhHash(i + vec2(0, 1)), fhHash(i + vec2(1, 1)), f.x), f.y);
}
${BEARD_MASK_GLSL}
/* Where sparse growth clumps (1) and where the skin shows (0), about 1 mm across and 2.5 mm along;
   its mean (0.5) where that is under a pixel. */
float fhPatch() {
  vec2 q = vFhDa * vec2(4.0, 9.0);
  return mix(smoothstep(0.2, 0.8, fhNoise(q + 11.0)), 0.5, smoothstep(0.5, 1.2, fwidth(q.y)));
}
/* Strand coverage of the layer at height h (0 root .. 1 tip), mask m, density dens; its cell. */
float fhCoverage(float h, float m, float dens, float thin, float clump, out vec2 cell, out float len) {
  // Strands lean down the face as they grow, and curl a little.
  vec2 g = vFhDa * facialHairCells;
  // Short growth lies down the face in fine streaks, not round stubs; below the jaw a long beard
  // falls, its strands longer streaks still.
  g.x *= facialHairStreak * mix(1.0, 0.22, smoothstep(10.0, 12.5, vFhDa.x));
  g.x -= h * h * 2.2;
  g += facialHairCurl * h * vec2(sin(g.x * 1.7 + g.y * 0.9), cos(g.y * 1.3 - g.x * 0.7)) * 0.6;
  cell = floor(g);
  vec2 f = fract(g);
  float px = max(fwidth(g.x), fwidth(g.y));
  float k = fhHash(cell);
  vec2 c = vec2(fhHash(cell + 13.1), fhHash(cell + 71.7)) * 0.5 + 0.25;
  // Each strand has its own length; the mask thins the edge of the beard by shortening strands.
  len = (0.45 + 0.55 * k) * smoothstep(0.0, 0.7, m);
  // Seen from afar a cell is many hairs, not one, so the mean is denser than one strand's disc.
  float mean = 0.85 * clump * clamp(len - h, 0.0, 1.0) / max(len, 0.05);
  // Toward a style's edge, and wherever it grows sparse, whole strands are missing, so the skin
  // shows between them and the edge is hair, not a line.
  // Short growth is sparse throughout, so the skin shows between its strands.
  float kept = dens * mix(thin, 1.0, smoothstep(0.1, 0.9, m)) * mix(0.62, 1.0, facialHairFull);
  len *= step(fhHash(cell + 29.7), kept);
  // From afar, the same fraction of the mean (cells left out one by one there read as a stipple).
  mean *= kept;
  // Sparse growth is a little patchy at about a millimeter, so from afar it is hair and skin side by
  // side, not a flat felt; strongly patchy, it read as dark blots (a leopard print).
  mean = min(0.95, mean * mix(1.0, 0.7 + 0.6 * fhPatch(), 1.0 - facialHairFull));
  // Short light hair is fine and lets the skin through: blurred to its mean, it washed the skin in
  // its color.
  mean *= 1.0 - 0.35 * (1.0 - facialHairFull) * smoothstep(0.05, 0.3, dot(facialHairColor, vec3(0.2126, 0.7152, 0.0722)));
  float r = 0.42 * (1.0 - 0.65 * h / max(len, 0.05));
  float cov = (1.0 - smoothstep(r * 0.55, r, length(f - c))) * step(h, len);
  // Strands smaller than a few pixels blur to their mean coverage instead of shimmering.
  return mix(cov, mean, smoothstep(0.25, 0.6, px));
}
`;

function shellMaterial(color: string, cellsPerCm: number, curl: number, streak: number, code: number, L: number, layers: number, lipScale: number): { mat: THREE.MeshStandardMaterial; lipS: THREE.IUniform<number> } {
  const uniforms = {
    facialHairColor: { value: new THREE.Color(color) },
    // The face's own styles take their mask per fragment; a long beard's hanging wedge has no face UVs.
    facialHairCode: { value: code === STYLE_CODE.longBeard ? 0 : code },
    facialHairL: { value: L },
    facialHairUv: { value: new THREE.Vector3(FACE_UV.eyeU, FACE_UV.eyeV, FACE_UV.cm) },
    facialHairCells: { value: cellsPerCm },
    facialHairCurl: { value: curl },
    facialHairStreak: { value: streak },
    facialHairStep: { value: 1 / layers },
    facialHairFull: { value: beardFullness(code, L) },
    facialHairLipS: { value: lipScale },
  };
  // Blended, not alpha to coverage: the layers are drawn inner to outer (one geometry, in order), which
  // is back to front from any view outside the face, so blending is exact and needs no multisampling.
  // Coverage turned every layer's fraction into the same ordered dither, a fine grid over the whole
  // beard where it was multisampled and a stipple where it was not.
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide, transparent: true, envMapIntensity: 0.4 });
  // One pass in index order (three would draw every back face first, out of layer order).
  mat.forceSinglePass = true;
  // The skin under the beard keeps the depth: ambient occlusion reads it, and a few strands' depths
  // standing a centimeter off the face turned its shading into a pale speckle beside the beard.
  mat.depthWrite = false;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SHELL_VERT}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvFh = aFh;\nvFhDa = (uv - facialHairUv.xy) / facialHairUv.z;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${SHELL_FRAG}`)
      // Hair has no gray sheen of its own.
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
material.specularColor *= 0.25;
material.specularColorBlended *= 0.25;`)
      .replace('#include <map_fragment>', /* glsl */ `{
  float h = vFh.x, m = vFh.y;
  if (h < 0.0) {
    // A long beard's core: solid, so no light shows through the shells, and as bright as the
    // painted growth under the face's shells, so the two read as one beard.
    vec2 cg = floor(vFhDa * facialHairCells);
    diffuseColor.rgb = facialHairColor * (1.3 + 0.5 * fhHash(cg));
    diffuseColor.a = 1.0;
  } else {
  // The mask per fragment, not per vertex: interpolated across the face's centimeter-sized triangles,
  // the beard's edge (the cheek line, the lip line) came out as a sawtooth along their edges.
  float dens = 1.0;
  if (facialHairCode > 0) {
    m = fhMask(facialHairCode, facialHairL, vFhDa.x, vFhDa.y, 0.0, facialHairLipS);
    // Short growth thins out over a centimeter or so at its edge, as the paint under it does.
    float sparse = 1.0 - facialHairFull;
    if (sparse > 0.0) m = mix(m, 0.25 * (fhMask(facialHairCode, facialHairL, vFhDa.x, vFhDa.y, -0.6, facialHairLipS) + 2.0 * m + fhMask(facialHairCode, facialHairL, vFhDa.x, vFhDa.y, 0.9, facialHairLipS)), sparse);
    // The edge wanders: a smooth mask's contour is a drawn line, however soft.
    float wander = fhNoise(vFhDa * 0.9) * 0.6 + fhNoise(vFhDa * 2.3 + 7.1) * 0.4;
    m = clamp(m + (wander - 0.5) * 3.2 * m * (1.0 - m), 0.0, 1.0);
    dens = fhDensity(facialHairCode, facialHairL, vFhDa.x, vFhDa.y);
  }
  vec2 cell, cellOut;
  float len, lenOut;
  // A long beard (code 0: mask per vertex) is a mass, not a mat: its layers stack independently
  // and none of its strands drop out, so nothing shows through the hanging part.
  bool mass = facialHairCode == 0;
  float thin = mass ? 1.0 : 0.3;
  // Hair grows in clumps and streaks down the face: the density and tone vary at a few millimeters,
  // the same on every layer, so the growth has texture where single strands are below a pixel.
  float clump = 0.72 + 0.45 * fhNoise(vFhDa * vec2(2.2, 7.0) + 3.7);
  float cov = fhCoverage(h, m, dens, thin, clump, cell, len);
  if (!mass) {
    // The layers are the same strands at different heights, so what a layer adds over the one
    // outside it is the difference of their coverage, not its own: blended independently, a few
    // layers of half coverage stacked up to an opaque mat.
    float outer = fhCoverage(h + facialHairStep, m, dens, thin, clump, cellOut, lenOut);
    cov = clamp((cov - outer) / max(1.0 - outer, 1e-3), 0.0, 1.0);
  }
  // Dark at the root, light at the tip of each strand, however long: short strands at an edge
  // read as dark dots, and the edge as a drawn outline, when shaded by height alone.
  // Short strands are too few to shade each other: their roots darken far less. Nor do light ones,
  // which pass light on: dark-rooted, a blond beard came out a dull mustard, darker than its hair.
  float light = smoothstep(0.05, 0.3, dot(facialHairColor, vec3(0.2126, 0.7152, 0.0722)));
  float root = mix(mix(0.85, 0.45, facialHairFull), 0.8, light);
  diffuseColor.rgb = facialHairColor * mix(root, 1.15, min(h / max(len, 0.05), 1.0)) * mix(0.9 + 0.2 * fhHash(cell + 3.3), 0.75 + 0.5 * fhHash(cell + 3.3), facialHairFull) * mix(0.9 + 0.15 * clump, 0.75 + 0.35 * clump, facialHairFull);
  diffuseColor.a = cov;
  if (cov < 0.02) discard;
  }
}`);
  };
  mat.customProgramCacheKey = () => 'human-beard-shell-v10';
  return { mat, lipS: uniforms.facialHairLipS };
}

export function buildFacialHair(ctx: PartContext): PartResult {
  const fh = ctx.app.facialHair;
  const code = STYLE_CODE[fh.style];
  if (!code) return { dispose() {} };
  const L = facialLength(fh);
  // A photo face's lips, rebuilt thinner than the head's, are what the hair grows to: known now from
  // a bake, or once the photo is warped (the shells' height around the lips keeps the first value).
  const face = faceReport(ctx);
  const lipScale = face?.lipScale ?? 1;
  const layers = [stubbleLayer(code, L, fh.color, lipScale)];
  const lipUniforms = [layers[0].uniforms!.facialHairPaintLipS];
  face?.lips.then((s) => lipUniforms.forEach((u) => (u.value = s)));
  if (code === STYLE_CODE.stubble) return { layers, dispose() {} };

  // Per morph vertex: face coordinates from its UV (the face island is seamless), mask, thickness.
  const { rIdx, uv, nSkinned } = ctx.body;
  const mask = new Float32Array(nSkinned), thick = new Float32Array(nSkinned), drop = new Float32Array(nSkinned);
  const seen = new Uint8Array(nSkinned);
  for (let r = 0; r < rIdx.length; r++) {
    const v = rIdx[r];
    if (seen[v] || uv[r * 2] < 0.6) continue;
    seen[v] = 1;
    const [d, a] = faceCoords(uv[r * 2], uv[r * 2 + 1]);
    const m = beardMask(code, L, d, a, false, lipScale);
    mask[v] = m;
    // The head folds into its mouth at the corners: shells grown out along its normals there stood
    // into the lips and caught the light as pale streaks.
    const fold = Math.exp(-(((Math.abs(a) - 1.85) / 0.45) ** 2) - (((d - lipsMeet(a)) / 0.4) ** 2));
    thick[v] = m * thickness(code, L, d, a) * (1 - 0.95 * fold);
    // A long beard's shells sag a little under the chin; its length hangs as cards (facialHair-cards.ts).
    if (code === STYLE_CODE.longBeard) drop[v] = 0.008 * sm(7.5, 10.5, d) * (1 - sm(2, 7.5, Math.abs(a)));
  }
  const tris = ctx.trianglesWhere((a, b, c) => mask[a] > 0.02 || mask[b] > 0.02 || mask[c] > 0.02);
  const N = layerCount(code, L);
  const parts: { position: Float32Array; normal: Float32Array; uv: Float32Array; index: Uint16Array | Uint32Array; bones: Uint16Array; weights: Float32Array; fh: Float32Array }[] = [];
  for (let i = 0; i < N; i++) {
    const h = (i + 0.5) / N;
    const s = shellFromBody(ctx, tris, (v) => thick[v] * h);
    parts.push({ ...s, normal: s.normal!, uv: s.uv!, bones: s.bones as Uint16Array, weights: s.weights as Float32Array, fh: new Float32Array((s.position.length / 3) * 2) });
  }
  // shellFromBody numbers shell vertices by first use over the chosen triangles; rebuild that order
  // once to attach per-vertex mask and drop.
  const order: number[] = [];
  {
    const seenR = new Map<number, number>();
    const { index } = ctx.body;
    for (let t = 0; t < ctx.body.triangles; t++) {
      if (!tris[t]) continue;
      for (let k = 0; k < 3; k++) {
        const r = index[t * 3 + k];
        if (!seenR.has(r)) { seenR.set(r, order.length); order.push(rIdx[r]); }
      }
    }
  }
  const down = new THREE.Vector3(0, -1, 0);
  parts.forEach((p, i) => {
    const h = (i + 0.5) / N;
    for (let j = 0; j < order.length; j++) {
      const v = order[j];
      p.fh[j * 2] = h;
      p.fh[j * 2 + 1] = mask[v];
      if (drop[v] > 0) {
        const k = drop[v] * h * h;
        p.position[j * 3] += down.x * k;
        p.position[j * 3 + 1] += down.y * k;
        p.position[j * 3 + 2] += down.z * k - 0.25 * k;
      }
    }
  });
  // A long beard's length hangs below the chin as a furred wedge (facialHair-hang.ts).
  if (code === STYLE_CODE.longBeard) {
    const hb = hangingBeard(ctx, L, 12, 0.006 + 0.008 * L);
    parts.push({ position: hb.position, normal: hb.normal, uv: hb.uv, index: hb.index, bones: hb.bones, weights: hb.weights, fh: hb.fh });
  }
  // One geometry: layers concatenated, drawn inner to outer.
  const nv = parts.reduce((s, p) => s + p.position.length / 3, 0);
  const ni = parts.reduce((s, p) => s + p.index.length, 0);
  const P = new Float32Array(nv * 3), Nn = new Float32Array(nv * 3), U = new Float32Array(nv * 2), F = new Float32Array(nv * 2);
  const B = new Uint16Array(nv * 4), W = new Float32Array(nv * 4);
  const I = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let vo = 0, io = 0;
  for (const p of parts) {
    const n = p.position.length / 3;
    P.set(p.position, vo * 3); Nn.set(p.normal, vo * 3); U.set(p.uv, vo * 2); F.set(p.fh, vo * 2);
    B.set(p.bones, vo * 4); W.set(p.weights, vo * 4);
    for (let k = 0; k < p.index.length; k++) I[io + k] = p.index[k] + vo;
    vo += n;
    io += p.index.length;
  }
  const geo = skinnedGeometry(ctx, { position: P, normal: Nn, uv: U, index: I, bones: B, weights: W });
  geo.setAttribute('aFh', new THREE.BufferAttribute(F, 2));
  // Short growth is finer and streaked: a few millimeters of hair is many thin strands, and coarse
  // round cells seen along a jaw read as a dotted patch rather than hair.
  const long = code === STYLE_CODE.longBeard;
  const cells = long ? 5 : 6.5 + 6 * (1 - L);
  const { mat, lipS } = shellMaterial(fh.color, cells, long ? 0.5 : 0.3, long ? 1 : 0.4 + 0.5 * L, code, L, N, lipScale);
  lipUniforms.push(lipS);
  const mesh = createSkinnedMesh(ctx, geo, mat, { name: 'facialHair', castShadow: false });
  return {
    objects: [mesh],
    layers,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
