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
import { hangingBeard } from './facialHair-hang';
import { beardMask, BEARD_MASK_GLSL, FACE_UV, faceCoords, facialLength, STYLE_CODE } from './facialHair-masks';
import type { SkinLayer } from './layers';
import { createSkinnedMesh, shellFromBody, skinnedGeometry } from './skinned';
import type { PartContext, PartResult } from './types';

const sm = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/* ───────────────────────────── Paint ───────────────────────────── */

function stubbleLayer(code: number, L: number, color: string): SkinLayer {
  return {
    stage: 'stubble',
    name: 'facialHairPaint',
    pars: /* glsl */ `
uniform vec3 facialHairPaintColor;
uniform float facialHairPaintL, facialHairPaintDense, facialHairPaintSoft;
uniform int facialHairPaintCode;
uniform vec3 facialHairPaintUv;
${BEARD_MASK_GLSL.replace(/fhMask/g, 'facialHairPaintMask')}`,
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
  float m = dense ? facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, 0.35 + 0.5 * soft)
    : 0.5 * (facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, 0.2) + facialHairPaintMask(facialHairPaintCode, L, da.x, da.y, 1.3));
  if (m <= 0.0) return;
  float g = huNoise(p.rest * 700.0);
  float e = huNoise(p.rest * 220.0);
  if (!dense) m = clamp(m * (0.7 + 0.6 * e) - 0.1 * (1.0 - m), 0.0, 1.0);
  else if (soft > 0.0) m = clamp(m * (0.75 + 0.5 * e) - 0.15 * (1.0 - m), 0.0, 1.0);
  // Short growth seen through the skin: follicles that fade to their average below a pixel.
  float f = huNoise(p.rest * 2600.0);
  float fw = fwidth(p.rest.x * 2600.0) + fwidth(p.rest.y * 2600.0);
  float dots = mix(smoothstep(0.42, 0.8, f), 0.38, smoothstep(0.4, 1.2, fw));
  // Dark hair under skin reads as a cool shadow; light hair barely shows.
  float hl = dot(facialHairPaintColor, vec3(0.2126, 0.7152, 0.0722));
  vec3 shadow = s.color * mix(vec3(0.5, 0.52, 0.58), vec3(0.9, 0.88, 0.82), clamp(hl * 4.0, 0.0, 1.0));
  vec3 c = dense ? mix(s.color * 0.55, facialHairPaintColor, 0.9) * (0.85 + 0.25 * g) : mix(shadow, facialHairPaintColor, 0.25);
  float a = dense ? m * (0.82 - 0.22 * soft + (0.15 + 0.25 * soft) * dots) : m * (0.4 + 0.4 * L) * (0.45 + 0.9 * dots);
  s.color = mix(s.color, c, clamp(a, 0.0, 1.0));
  s.rough = mix(s.rough, 0.75, m);
  s.skin *= 1.0 - 0.75 * clamp(a, 0.0, 1.0);`,
    uniforms: {
      facialHairPaintColor: { value: new THREE.Color(color) },
      facialHairPaintL: { value: L },
      facialHairPaintDense: { value: code === STYLE_CODE.stubble ? 0 : 1 },
      facialHairPaintSoft: { value: code !== STYLE_CODE.stubble && code !== STYLE_CODE.longBeard && L < 0.5 ? 1 : 0 },
      facialHairPaintCode: { value: code },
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
    case STYLE_CODE.chinStrap: return 0.0015 + 0.005 * L;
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
uniform float facialHairCells, facialHairCurl, facialHairStreak, facialHairL;
uniform int facialHairCode;
float fhHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
${BEARD_MASK_GLSL}
`;

function shellMaterial(color: string, cellsPerCm: number, curl: number, streak: number, code: number, L: number): THREE.MeshStandardMaterial {
  const uniforms = {
    facialHairColor: { value: new THREE.Color(color) },
    // The face's own styles take their mask per fragment; a long beard's hanging wedge has no face UVs.
    facialHairCode: { value: code === STYLE_CODE.longBeard ? 0 : code },
    facialHairL: { value: L },
    facialHairUv: { value: new THREE.Vector3(FACE_UV.eyeU, FACE_UV.eyeV, FACE_UV.cm) },
    facialHairCells: { value: cellsPerCm },
    facialHairCurl: { value: curl },
    facialHairStreak: { value: streak },
  };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide, alphaToCoverage: true, envMapIntensity: 0.4 });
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
  if (facialHairCode > 0) m = fhMask(facialHairCode, facialHairL, vFhDa.x, vFhDa.y, 0.0);
  // Strands lean down the face as they grow, and curl a little.
  vec2 g = vFhDa * facialHairCells;
  // Short growth lies down the face in fine streaks, not round stubs; below the jaw a long beard
  // falls, its strands longer streaks still.
  g.x *= facialHairStreak * mix(1.0, 0.22, smoothstep(10.0, 12.5, vFhDa.x));
  g.x -= h * h * 2.2;
  g += facialHairCurl * h * vec2(sin(g.x * 1.7 + g.y * 0.9), cos(g.y * 1.3 - g.x * 0.7)) * 0.6;
  vec2 cell = floor(g), f = fract(g);
  float k = fhHash(cell);
  vec2 c = vec2(fhHash(cell + 13.1), fhHash(cell + 71.7)) * 0.5 + 0.25;
  // Each strand has its own length; the mask thins the edge of the beard by shortening strands.
  float len = (0.45 + 0.55 * k) * smoothstep(0.0, 0.7, m);
  float r = 0.42 * (1.0 - 0.65 * h / max(len, 0.05));
  float cov = (1.0 - smoothstep(r * 0.55, r, length(f - c))) * step(h, len);
  // Strands smaller than a few pixels blur to their mean coverage instead of shimmering.
  float px = max(fwidth(g.x), fwidth(g.y));
  float mean = 0.55 * clamp(len - h, 0.0, 1.0) / max(len, 0.05);
  cov = mix(cov, mean, smoothstep(0.25, 0.6, px));
  diffuseColor.rgb = facialHairColor * mix(0.45, 1.15, h) * (0.75 + 0.5 * fhHash(cell + 3.3));
  diffuseColor.a = cov;
  if (cov < 0.02) discard;
  }
}`);
  };
  mat.customProgramCacheKey = () => 'human-beard-shell-v3';
  return mat;
}

export function buildFacialHair(ctx: PartContext): PartResult {
  const fh = ctx.app.facialHair;
  const code = STYLE_CODE[fh.style];
  if (!code) return { dispose() {} };
  const L = facialLength(fh);
  const layers = [stubbleLayer(code, L, fh.color)];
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
    const m = beardMask(code, L, d, a);
    mask[v] = m;
    thick[v] = m * thickness(code, L, d, a);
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
  const mat = shellMaterial(fh.color, cells, long ? 0.5 : 0.3, long ? 1 : 0.4 + 0.5 * L, code, L);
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
