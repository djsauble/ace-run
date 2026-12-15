/**
 * Shaders for flight effects. Everything is drawn as a colored core inside a dark edge so it reads
 * on bright sky, on grass, and on dark trees, and so shape carries the meaning as well as color.
 * Colors are scene-linear and divided by the exposure, so they show at the same display
 * brightness under every sky. Each effect also has a faint ghost pass for the parts hidden behind
 * trees or hills, faded out where ground near the camera is what hides them (cover.ts).
 */
import { Color, DoubleSide, GreaterDepth, ShaderMaterial, Vector2 } from 'three';

/** Opacity of the ghost pass that shows hidden parts. */
export const GHOST_OPACITY = 0.32;
/** Display-referred boost so a CSS color survives tone mapping roughly as picked. */
const COLOR_GAIN = 1.15;
export const EDGE_COLOR = new Color('#141414');

export function fxColor(css: string, exposure: number, out = new Color()): Color {
  out.set(css);
  return out.multiplyScalar(COLOR_GAIN / Math.max(1e-4, exposure));
}

const COMMON_UNIFORMS = () => ({
  uColor: { value: new Color(1, 1, 1) },
  uEdge: { value: EDGE_COLOR.clone() },
  uOpacity: { value: 1 },
  uResolution: { value: new Vector2(1280, 720) },
  uTime: { value: 0 },
});

/* ───────────────────────────── Ribbons ───────────────────────────── */

const RIBBON_VERT = /* glsl */ `
attribute vec3 aPrev;
attribute vec3 aNext;
attribute float aSide;
attribute float aU;
attribute float aT;
attribute float aGhost;
uniform vec2 uResolution;
uniform float uWorldWidth;
uniform float uMinPx;
uniform float uMaxPx;
uniform float uFocal;
uniform float uDepthBias;
uniform float uGhost;
varying float vSide;
varying float vU;
varying float vT;
varying float vDist;
varying float vHalf;
varying float vGhost;

vec2 toScreen(vec4 c) {
  return c.xy / max(c.w, 1e-3) * uResolution * 0.5;
}

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec4 c = projectionMatrix * mv;
  vec2 cs = toScreen(c);
  vec2 ps = toScreen(projectionMatrix * modelViewMatrix * vec4(aPrev, 1.0));
  vec2 ns = toScreen(projectionMatrix * modelViewMatrix * vec4(aNext, 1.0));
  vec2 d1 = cs - ps;
  vec2 d2 = ns - cs;
  vec2 t = vec2(0.0);
  if (dot(d1, d1) > 1e-8) t += normalize(d1);
  if (dot(d2, d2) > 1e-8) t += normalize(d2);
  if (dot(t, t) < 1e-8) t = vec2(1.0, 0.0);
  t = normalize(t);
  vec2 nrm = vec2(-t.y, t.x);
  float w = max(c.w, 1e-3);
  float hw = 0.5 * clamp(uWorldWidth * uFocal / w, uMinPx, uMaxPx);
  // One extra pixel each side for antialiasing.
  float reach = hw + 1.0;
  c.xy += nrm * aSide * reach / (uResolution * 0.5) * c.w;
  c.z -= uDepthBias * c.w;
  vSide = aSide * reach;
  vHalf = hw;
  vU = aU;
  vT = aT;
  vDist = -mv.z;
  // Only the ghost pass fades where near ground hides the line (cover.ts).
  vGhost = uGhost > 0.5 ? aGhost : 1.0;
  gl_Position = c;
}
`;

const RIBBON_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uEdge;
uniform float uOpacity;
uniform float uTime;
uniform float uAlphaStart;
uniform float uAlphaEnd;
uniform float uFadeNear;
uniform float uFadeFar;
uniform float uFarAlpha;
uniform float uDash;
uniform float uDashSpeed;
uniform float uEdgePx;
varying float vSide;
varying float vU;
varying float vT;
varying float vDist;
varying float vHalf;
varying float vGhost;

void main() {
  float d = abs(vSide);
  float cover = clamp(vHalf - d + 0.5, 0.0, 1.0);
  float edgePx = min(uEdgePx, vHalf * 0.45);
  float core = vHalf - edgePx;
  float edge = smoothstep(core - 0.5, core + 0.5, d);
  vec3 col = uColor;
  if (uDash > 0.0) {
    // Soft bright bands running along the line show which way it goes.
    float f = fract(vU / uDash - uTime * uDashSpeed);
    float band = smoothstep(0.0, 0.25, f) * (1.0 - smoothstep(0.35, 0.6, f));
    col = mix(col, max(col, vec3(1.0)) * 1.25, band * 0.35);
  }
  col = mix(col, uEdge, edge);
  float a = mix(uAlphaStart, uAlphaEnd, smoothstep(0.0, 1.0, vT));
  a *= mix(1.0, uFarAlpha, smoothstep(uFadeNear, uFadeFar, vDist));
  if (vGhost < 0.999) a *= vGhost;
  gl_FragColor = vec4(col, cover * a * uOpacity);
}
`;

export interface RibbonStyle {
  /** World width (m) and the pixel clamp it is held to. */
  worldWidth: number;
  minPx: number;
  maxPx: number;
  edgePx: number;
  alphaStart: number;
  alphaEnd: number;
  fadeNear: number;
  fadeFar: number;
  farAlpha: number;
  /** Dash period (m); 0 for none. */
  dash: number;
  dashSpeed: number;
  depthBias: number;
}

export function ribbonMaterial(style: RibbonStyle, ghost: boolean): ShaderMaterial {
  const m = new ShaderMaterial({
    vertexShader: RIBBON_VERT,
    fragmentShader: RIBBON_FRAG,
    uniforms: {
      ...COMMON_UNIFORMS(),
      uWorldWidth: { value: style.worldWidth },
      uMinPx: { value: style.minPx },
      uMaxPx: { value: style.maxPx },
      uEdgePx: { value: style.edgePx },
      uFocal: { value: 800 },
      uDepthBias: { value: style.depthBias },
      uAlphaStart: { value: style.alphaStart },
      uAlphaEnd: { value: style.alphaEnd },
      uFadeNear: { value: style.fadeNear },
      uFadeFar: { value: style.fadeFar },
      uFarAlpha: { value: style.farAlpha },
      uDash: { value: style.dash },
      uDashSpeed: { value: style.dashSpeed },
      uGhost: { value: ghost ? 1 : 0 },
    },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: false,
    toneMapped: false,
  });
  if (ghost) {
    m.depthFunc = GreaterDepth;
    m.uniforms.uOpacity.value = GHOST_OPACITY;
  }
  return m;
}

/* ──────────────────────────── Screen icons ─────────────────────────── */

export const ICON = { ring: 0, chevron: 1, diamond: 2, cross: 3, dot: 4 } as const;
export type IconShape = keyof typeof ICON;

const ICON_VERT = /* glsl */ `
uniform vec2 uResolution;
uniform float uSizePx;
uniform vec2 uOffsetPx;
uniform float uDepthBias;
varying vec2 vUv;
void main() {
  vec4 c = projectionMatrix * modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec2 px = position.xy * uSizePx + uOffsetPx;
  c.xy += px / (uResolution * 0.5) * c.w;
  c.z -= uDepthBias * c.w;
  vUv = position.xy * 2.0;
  gl_Position = c;
}
`;

const ICON_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uEdge;
uniform float uOpacity;
uniform float uSizePx;
uniform int uShape;
varying vec2 vUv;

float box(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

float shape(vec2 p) {
  if (uShape == 0) return abs(length(p) - 0.66) - 0.2;
  if (uShape == 1) {
    // Downward-pointing triangle.
    vec2 q = vec2(abs(p.x), -p.y + 0.15);
    float k = sqrt(3.0);
    float s = 0.8;
    q.x -= s;
    q.y += s / k;
    if (q.x + k * q.y > 0.0) q = vec2(q.x - k * q.y, -k * q.x - q.y) / 2.0;
    q.x -= clamp(q.x, -2.0 * s, 0.0);
    return -length(q) * sign(q.y);
  }
  if (uShape == 2) return (abs(p.x) + abs(p.y) - 0.86) * 0.7071;
  if (uShape == 3) {
    float c = 0.7071;
    vec2 r1 = vec2(c * p.x + c * p.y, -c * p.x + c * p.y);
    return min(box(r1, vec2(0.92, 0.22)), box(vec2(r1.y, -r1.x), vec2(0.92, 0.22)));
  }
  return length(p) - 0.8;
}

void main() {
  float d = shape(vUv);
  // Unit distance per half-size; convert to pixels for a fixed edge width.
  float px = d * uSizePx * 0.5;
  float edgeW = max(1.5, uSizePx * 0.11);
  float cover = clamp(0.5 - px, 0.0, 1.0);
  float edge = smoothstep(-edgeW - 0.5, -edgeW + 0.5, px);
  vec3 col = mix(uColor, uEdge, edge);
  if (cover <= 0.0) discard;
  gl_FragColor = vec4(col, cover * uOpacity);
}
`;

export function iconMaterial(shape: IconShape, sizePx: number, ghost: boolean): ShaderMaterial {
  const m = new ShaderMaterial({
    vertexShader: ICON_VERT,
    fragmentShader: ICON_FRAG,
    uniforms: {
      ...COMMON_UNIFORMS(),
      uSizePx: { value: sizePx },
      uOffsetPx: { value: new Vector2(0, 0) },
      uShape: { value: ICON[shape] },
      uDepthBias: { value: 0.0005 },
    },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: false,
    toneMapped: false,
  });
  if (ghost) {
    m.depthFunc = GreaterDepth;
    m.uniforms.uOpacity.value = 0.55;
  }
  return m;
}

/* ──────────────────────────── Ground decals ────────────────────────── */

const DECAL_VERT = /* glsl */ `
attribute float aR;
uniform float uDepthBias;
varying float vR;
void main() {
  vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  c.z -= uDepthBias * c.w;
  vR = aR;
  gl_Position = c;
}
`;

const DECAL_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uEdge;
uniform float uOpacity;
uniform float uInnerEdge;
uniform float uOuterEdge;
varying float vR;
void main() {
  float aa = fwidth(vR) * 0.75;
  float outer = smoothstep(1.0 - uOuterEdge - aa, 1.0 - uOuterEdge + aa, vR);
  float inner = uInnerEdge > 0.0 ? 1.0 - smoothstep(uInnerEdge - aa, uInnerEdge + aa, vR) : 0.0;
  float cover = 1.0 - smoothstep(1.0 - aa, 1.0, vR);
  vec3 col = mix(uColor, uEdge, max(outer, inner));
  gl_FragColor = vec4(col, cover * uOpacity);
}
`;

export function decalMaterial(innerEdge: number, outerEdge: number): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: DECAL_VERT,
    fragmentShader: DECAL_FRAG,
    uniforms: {
      ...COMMON_UNIFORMS(),
      uInnerEdge: { value: innerEdge },
      uOuterEdge: { value: outerEdge },
      uDepthBias: { value: 0.00025 },
    },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
}
