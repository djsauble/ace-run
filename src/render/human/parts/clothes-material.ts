/**
 * Cloth shading for garment meshes. Each mesh carries cloth coordinates (meters along the fabric's
 * own grain: around and along a panel), its distances to the garment's edges, its panel, and how far
 * it hangs off the body. From these the shader draws the weave (as a bump, so it reads in the light
 * rather than as paint), plaid and stripes that follow the grain, the trims a style has (ribbed
 * bands, contrast tipping, stitching, plackets, side panels), soft hanging folds, and a shadowed
 * inside where an opening shows it. Patterns and weave fade to their average where they get finer
 * than a pixel, so a distant golfer does not shimmer.
 */
import * as THREE from 'three';
import type { TopPattern } from '../../../core/types';

/** Garment kinds the shader knows (clKind). */
export const KIND = {
  tee: 0, polo: 1, jersey: 2, longSleeve: 3, buttonUp: 4, hoodie: 5, tank: 6,
  shorts: 10, pants: 11, joggers: 12,
  under: 20, collar: 30, pocket: 31, hood: 32, cord: 33, sock: 34, button: 35, band: 36,
} as const;

/** Panels (aPanel), constant over a panel so they never blend. */
export const PANEL = { torso: 0, sleeve: 1, leg: 2, pelvis: 3, trim: 4, rim: 5, back: 6 } as const;

const PATTERN: Record<TopPattern, number> = { solid: 0, plaid: 1, stripe: 2 };

const PARS = /* glsl */ `
uniform vec3 clColor, clAccent, clPatColor;
uniform int clKind, clPattern;
uniform float clH, clNeckY, clWaistY, clVBottom, clFold, clSeed, clZ0, clPitY;
varying vec2 vCloth;
varying vec4 vEdge;
varying float vPanel;
varying float vLoose;
varying vec3 vRestC;
float gClothH = 0.0;
float gClothRough = 0.85;
float gClothAo = 1.0;

float clHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.13));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float clNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(clHash(i), clHash(i + vec3(1, 0, 0)), f.x), mix(clHash(i + vec3(0, 1, 0)), clHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(clHash(i + vec3(0, 0, 1)), clHash(i + vec3(1, 0, 1)), f.x), mix(clHash(i + vec3(0, 1, 1)), clHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
/* A line every p meters, half width w; averages out once a period nears a pixel. */
float clLine(float x, float p, float w) {
  float fw = max(fwidth(x), 1e-6);
  float d = abs(fract(x / p + 0.5) - 0.5) * p;
  float a = 1.0 - smoothstep(w - fw, w + fw, d);
  return mix(a, 2.0 * w / p, smoothstep(0.18, 0.45, fw / p));
}
/* A periodic bump of period p, 0..1, fading to 0.5 when finer than the pixel. */
float clWave(float x, float p) {
  float fw = max(fwidth(x), 1e-6);
  float w = 0.5 + 0.5 * cos(6.2831853 * x / p);
  return mix(w, 0.5, smoothstep(0.25, 0.6, fw / p));
}
/* 1 within w of an edge (e is the distance inside), antialiased. */
float clBand(float e, float w) {
  float fw = max(fwidth(e), 1e-5);
  return 1.0 - smoothstep(w - fw, w + fw, e);
}
/* A thin line at distance a from an edge. */
float clAt(float e, float a, float w) {
  float fw = max(fwidth(e), 1e-5);
  return 1.0 - smoothstep(w - fw, w + fw, abs(e - a));
}
/* Running stitches along a line at distance a from an edge; x runs along the line. */
float clStitch(float e, float a, float x) {
  float l = clAt(e, a, 0.0005);
  float fw = max(fwidth(x), 1e-6);
  float dash = smoothstep(0.2, 0.3, abs(fract(x / 0.004) - 0.5) * 2.0);
  return l * mix(dash, 0.6, smoothstep(0.2, 0.5, fw / 0.004));
}
vec3 clPlaid(vec2 q, vec3 base, vec3 pc) {
  const float P = 0.074;
  float bu = clLine(q.x, P, 0.012), bv = clLine(q.y, P, 0.012);
  float su = clLine(q.x + 0.5 * P, P, 0.0035), sv = clLine(q.y + 0.5 * P, P, 0.0035);
  float tu = clLine(q.x + 0.27 * P, P, 0.0012), tv = clLine(q.y + 0.27 * P, P, 0.0012);
  vec3 c = base;
  c = mix(c, pc, 0.5 * max(bu, bv) + 0.35 * bu * bv);
  c = mix(c, pc * 0.75, 0.55 * max(su, sv));
  c = mix(c, mix(base, vec3(0.86, 0.9, 0.88), 0.45), 0.7 * max(tu, tv));
  return c;
}
`;

/* Color, roughness, and the bump height (gClothH, meters) by garment and panel. */
const MAIN = /* glsl */ `
{
  vec2 q = vCloth;
  float u = q.x, v = q.y;
  int kind = clKind;
  bool isTop = kind <= 6;
  bool isBottom = kind >= 10 && kind <= 12;
  int panel = int(vPanel + 0.5);
  vec3 c = clColor;
  float rough = 0.86;
  float h = 0.0;
  // Weave by fabric: knit jersey, pique, poplin, fleece, athletic mesh, twill, rib.
  float heather = clNoise(vec3(q * vec2(900.0, 260.0), clSeed));
  float slub = clNoise(vec3(q * vec2(60.0, 340.0), clSeed + 7.0));
  if (kind == 0 || kind == 3 || kind == 6 || kind == 20 || kind == 34) {
    // Single jersey: knit columns along the grain, fine rows across it.
    h += 0.00012 * clWave(u, 0.0011) + 0.00006 * clWave(v, 0.0009);
    c *= 0.965 + 0.05 * heather + 0.02 * slub;
  } else if (kind == 1) {
    // Pique: a raised honeycomb.
    h += 0.00016 * clWave(u + 0.5 * floor(v / 0.0016) * 0.0016, 0.0016) * clWave(v, 0.0016);
    c *= 0.97 + 0.04 * heather;
  } else if (kind == 2) {
    // Athletic mesh: rows of small open holes.
    float hx = abs(fract(u / 0.0028 + 0.5 * floor(v / 0.0028)) - 0.5), hy = abs(fract(v / 0.0028) - 0.5);
    float hole = 1.0 - smoothstep(0.16, 0.26, length(vec2(hx, hy)));
    float fw = max(fwidth(u), 1e-6) / 0.0028;
    hole = mix(hole, 0.12, smoothstep(0.2, 0.5, fw));
    c *= 1.0 - 0.28 * hole;
    h -= 0.00018 * hole;
    rough = 0.7;
  } else if (kind == 4) {
    // Poplin: too fine to see; a faint cross grain and a crisp hand.
    h += 0.00004 * clWave(u, 0.0007) + 0.00004 * clWave(v, 0.0007);
    c *= 0.975 + 0.035 * heather;
    rough = 0.78;
  } else if (kind == 5 || kind == 32 || kind == 31) {
    // Fleece: soft, matte, a little pilled.
    float pill = clNoise(vec3(q * 700.0, clSeed + 3.0));
    h += 0.00025 * pill;
    c *= 0.94 + 0.09 * pill + 0.03 * slub;
    rough = 0.95;
  } else if (isBottom) {
    if (kind == 12) {
      // Sweat knit.
      h += 0.0001 * clWave(u, 0.0012);
      c *= 0.95 + 0.07 * clNoise(vec3(q * 600.0, clSeed));
      rough = 0.93;
    } else {
      // Twill: diagonal ribs.
      h += 0.00018 * clWave(u + v, 0.0018);
      c *= 0.955 + 0.06 * heather + 0.025 * slub;
      rough = 0.84;
    }
  } else if (kind == 33) {
    h += 0.0002 * clWave(v, 0.003);
    rough = 0.7;
  }

  // Pattern, along the grain.
  if (isTop && clPattern == 1) c = clPlaid(q, c, clPatColor * (c / max(clColor, vec3(1e-3))));
  else if (isTop && clPattern == 2) c = mix(c, clPatColor, clLine(u, 0.0105, 0.0006));
  if (kind == 30 && clPattern == 1) c = clPlaid(q, c, clPatColor);
  if (kind == 30 && clPattern == 2) c = mix(c, clPatColor, clLine(u, 0.0105, 0.0006));

  float eN = vEdge.x, eH = vEdge.y, eS = vEdge.z, eX = vEdge.w;
  if (kind == 11) {
    // The break: a soft fold across the front where the hem lands on the shoe.
    float br = smoothstep(0.02, 0.035, eH) * (1.0 - smoothstep(0.05, 0.08, eH)) * float(panel == 2) * smoothstep(0.03, 0.0, abs(u));
    h += 0.002 * br * sin(6.2831853 * (eH - 0.02) / 0.05);
  }
  float rib = clWave(u, 0.0026);
  // Trims by style.
  if (kind == 0) {
    float collar = clBand(eN, 0.013);
    c = mix(c, clAccent, collar);
    h += 0.0004 * collar * rib;
    c = mix(c, clAccent, clBand(eS, 0.009) * step(0.5, float(panel == 1)));
    c *= 1.0 - 0.18 * (clStitch(eH, 0.016, u) + clStitch(eS, 0.014, u) * float(panel == 1));
  } else if (kind == 1) {
    float band = clBand(eS, 0.015) * float(panel == 1);
    c = mix(c, clAccent, band * 0.85);
    h += 0.0004 * band * rib;
    // Placket: a stitched box down the front from the collar.
    float px = abs(u), py = clNeckY - v;
    float box = (1.0 - smoothstep(0.0, max(fwidth(px), 1e-5), abs(px - 0.016))) * step(py, 0.085 * clH / 1.8) * step(0.0, py);
    float bottom = (1.0 - smoothstep(0.0, max(fwidth(py), 1e-5), abs(py - 0.085 * clH / 1.8))) * step(px, 0.016);
    c *= 1.0 - 0.3 * max(box, bottom) * float(panel == 0);
    c *= 1.0 - 0.15 * clStitch(eH, 0.02, u);
  } else if (kind == 2) {
    float trim = clBand(eN, 0.017) + clBand(eS, 0.014) * float(panel == 1);
    c = mix(c, clAccent, min(1.0, trim));
    // Side panels of the accent along the side seams, from the armpit to the hem.
    float sz = abs(vRestC.z - clZ0);
    float fz = max(fwidth(sz), 1e-5);
    float pan = (1.0 - smoothstep(0.011 - fz, 0.011 + fz, sz)) * float(panel == 0 || panel == 6) * smoothstep(clPitY + 0.01, clPitY - 0.01, vRestC.y);
    c = mix(c, clAccent, pan);
  } else if (kind == 3) {
    float cuff = clBand(eS, 0.04) * float(panel == 1);
    c = mix(c, clAccent, cuff);
    h += 0.0004 * cuff * rib;
    float collar = clBand(eN, 0.013);
    c = mix(c, clAccent, collar);
    h += 0.0004 * collar * rib;
    c *= 1.0 - 0.15 * clStitch(eH, 0.017, u);
  } else if (kind == 4) {
    // Cuffs with a seam, a yoke seam across the back, the hem stitched.
    float cuff = clBand(eS, 0.06) * float(panel == 1);
    c *= 1.0 - 0.3 * clAt(eS, 0.06, 0.0006) * float(panel == 1);
    c *= 1.0 - 0.2 * clStitch(eS, 0.004, u) * float(panel == 1);
    c *= 1.0 - 0.3 * clAt(v, clNeckY - 0.075 * clH / 1.8, 0.0006) * float(panel == 6);
    c *= 1.0 - 0.2 * clStitch(eH, 0.006, u);
    // The placket below the open collar: buttons on the center line, the overlapping front's edge
    // a finger's width to the wearer's right of them, stitched down on both sides.
    float ax = u;
    float below = step(v, clVBottom + 0.004) * float(panel == 0);
    c *= 1.0 - 0.45 * clAt(ax, 0.016, 0.0007) * below;
    c *= 1.0 - 0.3 * (clAt(ax, 0.012, 0.0004) + clAt(ax, -0.016, 0.0004)) * below;
    h += 0.0007 * smoothstep(0.0175, 0.0155, ax) * smoothstep(-0.018, -0.015, ax) * below;
    h += 0.0004 * cuff;
  } else if (kind == 5) {
    float band = clBand(eH, 0.06) + clBand(eS, 0.06) * float(panel == 1);
    band = min(1.0, band);
    c = mix(c, c * 0.86, band);
    h += 0.0006 * band * clWave(u, 0.003);
    c *= 1.0 - 0.25 * (clAt(eH, 0.06, 0.0007) + clAt(eS, 0.06, 0.0007) * float(panel == 1));
  } else if (kind == 6) {
    float bind = clBand(eN, 0.01) + clBand(eX, 0.01);
    c = mix(c, clAccent, min(1.0, bind));
  } else if (isBottom) {
    // Waistband, fly, pockets, side seams, hems.
    float wb = kind == 12 ? 0.045 : 0.038;
    float band = clBand(eN, wb);
    if (kind == 12) {
      c = mix(c, c * 0.9, band);
      h += 0.0005 * band * clWave(u, 0.003);
      // Gathered cuffs and a light side stripe.
      float cuff = clBand(eH, 0.055) * float(panel == 2);
      c = mix(c, c * 0.9, cuff);
      h += 0.0005 * cuff * clWave(u, 0.003);
      c *= 1.0 - 0.3 * clAt(eH, 0.055, 0.0007) * float(panel == 2);
      // The leg gathers into the cuff in soft rings.
      float gather = smoothstep(0.055, 0.07, eH) * (1.0 - smoothstep(0.12, 0.2, eH)) * float(panel == 2);
      h += 0.0016 * gather * sin(6.2831853 * v / 0.028 + 4.0 * clNoise(vec3(u * 30.0, v * 20.0, clSeed)));
      float stripe = (1.0 - smoothstep(0.0045, 0.0055, abs(u - 1.5708 * 0.06))) * float(panel == 2) * (1.0 - cuff);
      c = mix(c, mix(clColor, vec3(0.92), 0.55), stripe);
    } else {
      c *= 1.0 - 0.06 * band;
      c *= 1.0 - 0.3 * (clAt(eN, wb, 0.0006) + clStitch(eN, 0.004, u) * 0.6);
      // Belt loops at the front, sides, and back.
      float lu = mod(u + 0.05, 0.1) - 0.05;
      float loop = (1.0 - smoothstep(0.0055, 0.0065, abs(lu))) * band * float(panel == 3);
      c *= 1.0 - 0.25 * loop * (1.0 - smoothstep(0.004, 0.005, abs(lu)));
      h += 0.0012 * loop;
      // The fly: a J of stitching left of center.
      float fy = clNeckY - v;
      float fly = clAt(u, -0.028, 0.0005) * step(wb, eN) * step(v, clNeckY) * step(clWaistY, v) * float(panel == 3);
      c *= 1.0 - 0.35 * fly;
      c *= 1.0 - 0.4 * clAt(u, 0.0, 0.0006) * step(wb, eN) * step(clWaistY - 0.01, v) * float(panel == 3);
      // Slant pocket openings at the front hips.
      float pk = abs(u) - (0.095 + (clNeckY - v) * 0.45);
      float pocket = (1.0 - smoothstep(0.0, max(fwidth(pk), 1e-5) * 1.5, abs(pk))) * step(wb, eN) * step(clNeckY - 0.15, v) * float(panel == 3) * step(abs(u), 0.21);
      c *= 1.0 - 0.45 * pocket;
      // Back pockets.
      float bu = abs(abs(u) - 0.075), bv = clNeckY - 0.055 - v;
      float bp = (1.0 - smoothstep(0.0, 0.001, abs(bv))) * step(bu, 0.06) * float(panel == 6);
      c *= 1.0 - 0.35 * bp;
      c *= 1.0 - 0.2 * clStitch(eH, kind == 10 ? 0.022 : 0.03, u);
      c *= 1.0 - 0.2 * (1.0 - smoothstep(0.0, 0.0008, abs(abs(u) - 1.5708 * 0.06))) * float(panel == 2);
    }
  } else if (kind == 20) {
    float rb = clBand(eN, 0.012);
    h += 0.0003 * rb * rib;
    c *= 1.0 - 0.06 * rb;
  } else if (kind == 30) {
    c *= 1.0 - 0.25 * clStitch(eN, 0.005, u);
  } else if (kind == 36) {
    // A knit collar: ribbed, with a tipped edge in the accent.
    h += 0.0003 * clWave(u, 0.0024);
    c = mix(c, clAccent, clAt(eN, 0.007, 0.0012) * 0.85);
  } else if (kind == 31) {
    c *= 1.0 - 0.3 * clStitch(eN, 0.005, v);
  } else if (kind == 32) {
    c *= 1.0 - 0.2 * clStitch(eN, 0.012, u);
  }
  if (panel == 5) c *= 0.9;
  // Hanging folds: soft ridges that run down where the cloth falls free. Keyed to the bind pose,
  // not the panel's grain, so they run on unbroken across seams.
  vec3 fp = vRestC + vec3(clSeed);
  float fold = clNoise(vec3(fp.x * 38.0, fp.y * 6.0, fp.z * 38.0)) - 0.5;
  float crease = clNoise(vec3(fp.x * 70.0, fp.y * 14.0, fp.z * 70.0)) - 0.5;
  h += (0.003 * fold + 0.0012 * crease) * (0.25 + min(1.0, vLoose / 0.02)) * clFold;
  gClothH = h;
  gClothRough = rough;
  diffuseColor.rgb *= c;
}
`;

export interface ClothMaterialOptions {
  kind: number;
  color: string;
  accent?: string;
  pattern?: TopPattern;
  patternColor?: string;
  H: number;
  neckY?: number;
  waistY?: number;
  vBottom?: number;
  /** Fold strength, 0..1. */
  fold?: number;
  seed?: number;
  /** Torso axis depth and armpit height (bind space), for side-seam trims. */
  z0?: number;
  pitY?: number;
}

export interface ClothMaterial extends THREE.MeshPhysicalMaterial {
  userData: { clothUniforms: Record<string, THREE.IUniform> };
}

/** A cloth material; skin it with createSkinnedMesh. */
export function createClothMaterial(o: ClothMaterialOptions): THREE.MeshPhysicalMaterial {
  const uniforms: Record<string, THREE.IUniform> = {
    clColor: { value: new THREE.Color(o.color) },
    clAccent: { value: new THREE.Color(o.accent ?? o.color) },
    clPatColor: { value: new THREE.Color(o.patternColor ?? o.accent ?? o.color) },
    clKind: { value: o.kind },
    clPattern: { value: PATTERN[o.pattern ?? 'solid'] },
    clH: { value: o.H },
    clNeckY: { value: o.neckY ?? 0 },
    clWaistY: { value: o.waistY ?? 0 },
    clVBottom: { value: o.vBottom ?? 0 },
    clFold: { value: o.fold ?? 1 },
    clSeed: { value: o.seed ?? 0 },
    clZ0: { value: o.z0 ?? 0 },
    clPitY: { value: o.pitY ?? 0 },
  };
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0,
    sheen: 1,
    sheenRoughness: 0.8,
    sheenColor: new THREE.Color(0.35, 0.35, 0.35),
    specularIntensity: 0.35,
    side: THREE.DoubleSide,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aCloth;
attribute vec4 aEdge;
attribute float aPanel;
attribute float aLoose;
varying vec2 vCloth;
varying vec4 vEdge;
varying float vPanel;
varying float vLoose;
varying vec3 vRestC;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
vCloth = aCloth; vEdge = aEdge; vPanel = aPanel; vLoose = aLoose; vRestC = position;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${MAIN}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = gClothRough;`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
// Seen from inside far from every opening, the cloth is folded over itself (an armpit in a full
// swing): shade it as its outside, or each fold shows as a speck of the inside's shadow.
float gClothOpen = 1.0 - smoothstep(0.04, 0.09, min(min(vEdge.x, vEdge.y), min(vEdge.z, vEdge.w)));
if (!gl_FrontFacing && gClothOpen < 0.5) normal = -normal;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // Bump from the weave and folds: height slope per meter of surface, from screen derivatives.
  vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
  float lx = max(length(dpx), 1e-7), ly = max(length(dpy), 1e-7);
  vec2 g = vec2(dFdx(gClothH) / lx, dFdy(gClothH) / ly);
  // A seam changes the grain abruptly; never let that read as a cliff.
  g = clamp(g, vec2(-0.35), vec2(0.35));
  vec3 sx = dpx / lx, sy = dpy / ly;
  vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (g.x * r1 + g.y * r2);
  normal = normalize(abs(det) * normal - grad);
}`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
// Sheen on dark cloth reads as a gray film; keep most of it for light colors.
material.sheenColor *= 0.3 + 0.7 * smoothstep(0.0, 0.2, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)));`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
// The inside of a garment, seen through an opening, sits in its own shadow.
if (!gl_FrontFacing) {
  reflectedLight.indirectDiffuse *= mix(1.0, 0.35, gClothOpen);
  reflectedLight.indirectSpecular *= mix(1.0, 0.2, gClothOpen);
  reflectedLight.directDiffuse *= mix(1.0, 0.55, gClothOpen);
  reflectedLight.directSpecular *= mix(1.0, 0.2, gClothOpen);
}`);
  };
  mat.customProgramCacheKey = () => 'human-cloth-v2';
  mat.userData.clothUniforms = uniforms;
  return mat;
}
