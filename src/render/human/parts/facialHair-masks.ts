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
 *
 * The lips stay bare, and only the lips: their outline is the skin texture's (the red of the lips),
 * measured from the line where they meet on the head (lipsMeet), so a style that grows to the lip
 * meets it. A photo face that rebuilds its lips thinner (face-photo.ts) passes `lipScale`, their
 * height over the texture's, drawn toward that line.
 */
import type { FacialHair } from '../../../core/types';

/** The face island: eye midpoint in UV and the UV length of a centimeter there. */
export const FACE_UV = { eyeU: 0.835, eyeV: 0.485, cm: 0.0118 };

export const STYLE_CODE: Record<FacialHair, number> = { none: 0, stubble: 1, mustache: 2, goatee: 3, chinStrap: 4, beard: 5, longBeard: 6 };

/** The middle of the skin texture's lips, face-UV centimeters down the face (where a photo's lips go). */
export const LIPS_MEET = 6.3;

/**
 * Where the closed lips meet on the head (the slit seen from the front), down the face at `a`: higher
 * in the texture than the middle of its lips, and lower toward the corners.
 */
export function lipsMeet(a: number): number {
  return 5.82 + 0.2 * sm(0.8, 1.6, Math.abs(a));
}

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
 * 0 on the lips, 1 off them: the texture's lips, measured from where they meet (their upper edge
 * 0.67 cm above in the middle, the lower 1.43 cm below, both closing at the corners, |a| = 1.8), `s`
 * of their height. A bare ellipse sized for them left a ring of skin between a beard and the lips,
 * widest at the corners.
 */
export function lipsBare(d: number, a: number, s = 1): number {
  const aa = Math.abs(a);
  const m = lipsMeet(a);
  const up = (0.4 + 0.27 * (1 - sm(0, 0.9, aa))) * (1 - sm(1.25, 1.75, aa));
  const down = 1.43 * (1 - 0.17 * sm(0, 1, aa)) * (1 - sm(1.0, 1.7, aa));
  return sm(-0.05, 0.15, Math.max(m - s * up - d, d - m - s * down, aa - 1.8));
}

/**
 * Coverage 0..1 of a style at face coordinates (d, a), length L 0..1. `paint` asks for the skin
 * under a beard (a little wider, so a shell's thinning edge lands on painted growth), else the
 * region the shells grow from. `lipScale`: see lipsBare.
 */
export function beardMask(code: number, L: number, d: number, a: number, paint = false, lipScale = 1): number {
  if (code === 0) return 0;
  const aa = Math.abs(a);
  const grow = paint ? 0.35 : 0;
  const lips = lipsBare(d, a, lipScale);
  // Nostrils and the nose base, between the smile lines only: beside them the cheek line (below)
  // sets the top of a beard, which rises toward the sideburns. Cut across the whole face, the nose
  // base drew a level line from cheek to cheek.
  const nose = 1 - (1 - sm(4.35 - 0.5 * grow, 4.75 - 0.5 * grow, d)) * (1 - sm(2.2, 3.2, aa));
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
    // Chin strap: one band from the sideburn down the back of the jaw, along the jaw and around the
    // chin. Its upper edge is a single curve, from under the lower lip at the chin to a finger's
    // width above the jaw at the side, so the chin and the strap read as one growth; every edge is
    // a wide feather (short growth thins into the skin, it does not stop at a line).
    const f = 0.4 + 0.3 * L;
    const top = 7.8 - 0.6 * L - grow + 1.15 * sm(0.6, 5.5, aa);
    const under = 1 - sm(10.3 + 0.3 * L + grow - f, 10.3 + 0.3 * L + grow + f, d);
    const jaw = sm(top - f, top + f, d) * under * (1 - sm(9.0, 9.9, aa));
    // Up the back of the jaw it narrows toward the sideburn, its front edge slanting back.
    const front = 8.4 - 0.4 * L - grow + 0.8 * (1 - sm(1, 9, d));
    const ramus = sm(front - f, front + f, aa) * sm(-1.4, 0.4, d) * under;
    return Math.max(jaw, ramus) * ear * lips;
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

/**
 * How thickly a style's hair grows inside its mask, 0..1 (1 for most, and below 1 the edge thins
 * too). A short chin strap is fullest on the chin and thins along the jaw toward the sideburn, as
 * real growth does; a strap of even density reads as a painted band.
 */
export function beardDensity(code: number, L: number, d: number, a: number): number {
  if (code !== 4) return 1;
  const aa = Math.abs(a);
  const chin = 1 - sm(2.5, 7, aa);
  // Up the back of the jaw it thins again toward the sideburn.
  const up = (1 - sm(3, 9, d)) * sm(7.5, 9.5, aa);
  return (0.7 + 0.1 * L + (0.3 - 0.1 * L) * chin) * (1 - 0.35 * up);
}

/** The same masks in GLSL, for the stubble paint: `float fhMask(int code, float L, float d, float a, float grow, float lipScale)`, and `fhDensity(code, L, d, a)`. */
export const BEARD_MASK_GLSL = /* glsl */ `
float fhLips(float d, float a, float s) {
  float aa = abs(a);
  float m = 5.82 + 0.2 * smoothstep(0.8, 1.6, aa);
  float up = (0.4 + 0.27 * (1.0 - smoothstep(0.0, 0.9, aa))) * (1.0 - smoothstep(1.25, 1.75, aa));
  float down = 1.43 * (1.0 - 0.17 * smoothstep(0.0, 1.0, aa)) * (1.0 - smoothstep(1.0, 1.7, aa));
  return smoothstep(-0.05, 0.15, max(max(m - s * up - d, d - m - s * down), aa - 1.8));
}
float fhDensity(int code, float L, float d, float a) {
  if (code != 4) return 1.0;
  float aa = abs(a);
  float chin = 1.0 - smoothstep(2.5, 7.0, aa);
  float up = (1.0 - smoothstep(3.0, 9.0, d)) * smoothstep(7.5, 9.5, aa);
  return (0.7 + 0.1 * L + (0.3 - 0.1 * L) * chin) * (1.0 - 0.35 * up);
}
float fhMask(int code, float L, float d, float a, float grow, float lipScale) {
  if (code == 0) return 0.0;
  float aa = abs(a);
  float lips = fhLips(d, a, lipScale);
  float nose = 1.0 - (1.0 - smoothstep(4.35 - 0.5 * grow, 4.75 - 0.5 * grow, d)) * (1.0 - smoothstep(2.2, 3.2, aa));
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
    float f = 0.4 + 0.3 * L;
    float top = 7.8 - 0.6 * L - grow + 1.15 * smoothstep(0.6, 5.5, aa);
    float under = 1.0 - smoothstep(10.3 + 0.3 * L + grow - f, 10.3 + 0.3 * L + grow + f, d);
    float jaw = smoothstep(top - f, top + f, d) * under * (1.0 - smoothstep(9.0, 9.9, aa));
    float front = 8.4 - 0.4 * L - grow + 0.8 * (1.0 - smoothstep(1.0, 9.0, d));
    float ramus = smoothstep(front - f, front + f, aa) * smoothstep(-1.4, 0.4, d) * under;
    return max(jaw, ramus) * ear * lips;
  }
  float cheekD = aa < 3.0 ? 4.6 : 4.6 - (aa - 3.0) * 0.48;
  float below = smoothstep(cheekD - 0.5 - grow, cheekD + 0.3 - grow, d);
  float sideburn = smoothstep(8.6 - grow, 9.2 - grow, aa) * smoothstep(-1.0, -0.2, d);
  float ext = (code == 1 ? 1.4 : code == 5 ? 1.8 + 1.4 * L : 2.6) * (1.0 - smoothstep(4.0, 9.0, aa)) + 0.6;
  float neck = 1.0 - smoothstep(10.0 + ext - 0.6, 10.0 + ext + 0.6 + grow, d);
  return max(max(below * nose, sideburn), mus) * lips * ear * neck;
}
`;
