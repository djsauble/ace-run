/**
 * Where beards grow, in MakeHuman's skin UV space. The UV layout is the same for every morph, so a
 * region drawn once lands on the same lips, jaw, and sideburns of every golfer.
 *
 * Face coordinates (measured with the ruler in the human-hair-facial debug scene): centimeters from
 * the midpoint of the eyes on the face island, `d` down the face (+u in UV) and `a` across it (+v).
 * On the base mesh: the eye line is d = 0, the nose base d = 4.5, the top of the upper lip d = 5,
 * the mouth d = 6, the jaw's lower edge d = 10 all the way back to the jaw angle (under the chin
 * d > 10 runs down the throat), the mouth corners |a| = 2.6, the front of the ear |a| = 10.5.
 *
 * Every mask exists twice, in TypeScript (per vertex, for the beard shells) and in GLSL (per
 * fragment, for the painted stubble), written side by side below; keep them the same.
 */
import type { FacialHair } from '../../../core/types';

/** The face island: eye midpoint in UV and the UV length of a centimeter there. */
export const FACE_UV = { eyeU: 0.835, eyeV: 0.485, cm: 0.0118 };

export const STYLE_CODE: Record<FacialHair, number> = { none: 0, stubble: 1, mustache: 2, goatee: 3, chinStrap: 4, beard: 5, longBeard: 6 };

/** Default `facialHair.length` by style (as the first renderer's). */
export const FACIAL_LENGTH: Record<FacialHair, number> = { none: 0, stubble: 0.3, mustache: 0.4, goatee: 0.4, chinStrap: 0.3, beard: 0.25, longBeard: 0.85 };

export function facialLength(f: { style: FacialHair; length?: number }): number {
  return Math.max(0, Math.min(1, f.length ?? FACIAL_LENGTH[f.style]));
}

/** UV to face centimeters. */
export function faceCoords(u: number, v: number): [number, number] {
  return [(u - FACE_UV.eyeU) / FACE_UV.cm, (v - FACE_UV.eyeV) / FACE_UV.cm];
}

const sm = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Coverage 0..1 of a style at face coordinates (d, a), length L 0..1. `paint` asks for the skin
 * under a beard (a little wider, so a shell's thinning edge lands on painted growth), else the
 * region the shells grow from.
 */
export function beardMask(code: number, L: number, d: number, a: number, paint = false): number {
  if (code === 0) return 0;
  const aa = Math.abs(a);
  const grow = paint ? 0.35 : 0;
  // Lips stay bare: an ellipse around the mouth.
  const lips = sm(0.9, 1.15, Math.hypot((d - 6.05) / 1.05, a / 2.75));
  // Nostrils and the nose base.
  const nose = sm(4.35, 4.75 - grow, d);
  // Behind the front of the ear there is no beard.
  const ear = 1 - sm(10.0 + grow, 10.7 + grow, aa);
  // Mustache: an arched band from the nose to the lip, to the mouth corners; a long one adds thin
  // tails down past the corners.
  const top = 4.5 + 0.35 * (aa / 3) * (aa / 3);
  const wEnd = 2.7 + 0.5 * L;
  const band = sm(top - 0.15, top + 0.2, d) * (1 - sm(wEnd - 0.5, wEnd + grow, aa)) * (1 - sm(5.9, 6.2 + grow, d));
  const tailW = 0.22 + 0.15 * L + grow;
  const tail = (1 - sm(tailW * 0.5, tailW, Math.abs(aa - (2.6 + 0.15 * L)))) * sm(5.3, 5.6, d) * (1 - sm(5.8 + 1.1 * L, 6.1 + 1.1 * L + grow, d)) * sm(0.35, 0.6, L);
  const mus = Math.max(band, tail) * nose;
  if (code === 2) return mus * lips;
  if (code === 3) {
    // Goatee: the chin and the mustache, joined around the mouth corners.
    const chin = 1 - sm(0.85, 1.15, Math.hypot((d - 8.7) / (2.3 + 0.3 * L), a / (2.5 + 0.9 * L + grow)));
    const link = (1 - sm(3.1 + grow, 3.5 + grow, aa)) * sm(1.9, 2.4, aa) * sm(4.8, 5.2, d) * (1 - sm(7.6, 8.2, d));
    return Math.max(mus, chin, link) * lips;
  }
  if (code === 4) {
    // Chin strap: along the jaw's edge, up the back of the jaw to the sideburn, and the point of the chin.
    // Soft on every side: a short strap thins into the cheek's stubble rather than stopping at a line.
    const w = 0.55 + 0.6 * L + grow;
    const jaw = (1 - sm(w * 0.35, w * 1.25, Math.abs(d - (9.8 + 0.25 * sm(0, 7, aa))))) * (1 - sm(9.2, 9.8, aa));
    const ramus = sm(7.8 - grow, 9.3 - grow, aa) * sm(-1.2, 0.4, d) * (1 - sm(10.2, 10.8, d));
    const chin = 1 - sm(0.8, 1.1, Math.hypot((d - 9.2) / 1.4, a / (1.8 + 0.8 * L)));
    return Math.max(jaw, ramus, chin) * ear * lips;
  }
  // Stubble and beards: the cheeks below a line from the mouth corners up to the sideburns, the
  // sideburns, the chin, and the throat a little below the jaw.
  const cheekD = aa < 3 ? 4.6 : 4.6 - (aa - 3) * 0.48;
  const below = sm(cheekD - 0.5 - grow, cheekD + 0.3 - grow, d);
  const sideburn = sm(8.6 - grow, 9.2 - grow, aa) * sm(-1.0, -0.2, d);
  const ext = (code === 1 ? 1.4 : code === 5 ? 1.8 + 1.4 * L : 2.6) * (1 - sm(4, 9, aa)) + 0.6;
  const neck = 1 - sm(10 + ext - 0.6, 10 + ext + 0.6 + grow, d);
  return Math.max(below * nose, sideburn, mus) * lips * ear * neck;
}

/** The same masks in GLSL, for the stubble paint: `float fhMask(int code, float L, float d, float a, float grow)`. */
export const BEARD_MASK_GLSL = /* glsl */ `
float fhMask(int code, float L, float d, float a, float grow) {
  if (code == 0) return 0.0;
  float aa = abs(a);
  float lips = smoothstep(0.9, 1.15, length(vec2((d - 6.05) / 1.05, a / 2.75)));
  float nose = smoothstep(4.35, 4.75 - grow, d);
  float ear = 1.0 - smoothstep(10.0 + grow, 10.7 + grow, aa);
  float top = 4.5 + 0.35 * (aa / 3.0) * (aa / 3.0);
  float wEnd = 2.7 + 0.5 * L;
  float band = smoothstep(top - 0.15, top + 0.2, d) * (1.0 - smoothstep(wEnd - 0.5, wEnd + grow, aa)) * (1.0 - smoothstep(5.9, 6.2 + grow, d));
  float tailW = 0.22 + 0.15 * L + grow;
  float tail = (1.0 - smoothstep(tailW * 0.5, tailW, abs(aa - (2.6 + 0.15 * L)))) * smoothstep(5.3, 5.6, d) * (1.0 - smoothstep(5.8 + 1.1 * L, 6.1 + 1.1 * L + grow, d)) * smoothstep(0.35, 0.6, L);
  float mus = max(band, tail) * nose;
  if (code == 2) return mus * lips;
  if (code == 3) {
    float chin = 1.0 - smoothstep(0.85, 1.15, length(vec2((d - 8.7) / (2.3 + 0.3 * L), a / (2.5 + 0.9 * L + grow))));
    float link = (1.0 - smoothstep(3.1 + grow, 3.5 + grow, aa)) * smoothstep(1.9, 2.4, aa) * smoothstep(4.8, 5.2, d) * (1.0 - smoothstep(7.6, 8.2, d));
    return max(max(mus, chin), link) * lips;
  }
  if (code == 4) {
    float w = 0.55 + 0.6 * L + grow;
    float jaw = (1.0 - smoothstep(w * 0.35, w * 1.25, abs(d - (9.8 + 0.25 * smoothstep(0.0, 7.0, aa))))) * (1.0 - smoothstep(9.2, 9.8, aa));
    float ramus = smoothstep(7.8 - grow, 9.3 - grow, aa) * smoothstep(-1.2, 0.4, d) * (1.0 - smoothstep(10.2, 10.8, d));
    float chin = 1.0 - smoothstep(0.8, 1.1, length(vec2((d - 9.2) / 1.4, a / (1.8 + 0.8 * L))));
    return max(max(jaw, ramus), chin) * ear * lips;
  }
  float cheekD = aa < 3.0 ? 4.6 : 4.6 - (aa - 3.0) * 0.48;
  float below = smoothstep(cheekD - 0.5 - grow, cheekD + 0.3 - grow, d);
  float sideburn = smoothstep(8.6 - grow, 9.2 - grow, aa) * smoothstep(-1.0, -0.2, d);
  float ext = (code == 1 ? 1.4 : code == 5 ? 1.8 + 1.4 * L : 2.6) * (1.0 - smoothstep(4.0, 9.0, aa)) + 0.6;
  float neck = 1.0 - smoothstep(10.0 + ext - 0.6, 10.0 + ext + 0.6 + grow, d);
  return max(max(below * nose, sideburn), mus) * lips * ear * neck;
}
`;
