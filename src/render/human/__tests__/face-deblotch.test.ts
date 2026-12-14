import { describe, expect, it } from 'vitest';
import { boxBlur, DEBLOTCH, deblotch } from '../parts/face-deblotch';

const W = 200, H = 200;
/** Meters per texel: the field is 4 cm across, about a cheek. */
const TEXEL = 0.0002;

function field(light: (x: number, y: number) => number) {
  const N = W * H;
  const detail = new Float32Array(N), rgb = new Float32Array(N * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      detail[i] = light(x, y);
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = 0.4 * detail[i];
    }
  }
  return { detail, rgb, feature: new Float32Array(N), flat: new Float32Array(N), on: new Uint8Array(N).fill(1), alpha: new Float32Array(N).fill(1) };
}

/** A dark blotch 6 mm across, 40% darker at its middle, at the field's center. */
const blotch = (x: number, y: number) => 1 - 0.4 * Math.exp(-((x - 100) ** 2 + (y - 100) ** 2) / (2 * 10 ** 2));
const at = (f: { rgb: Float32Array }, x: number, y: number) => f.rgb[(y * W + x) * 3] / 0.4;

describe('face deblotch', () => {
  it('blurs without changing a flat field', () => {
    const a = new Float32Array(50 * 40).fill(0.7);
    boxBlur(a, 50, 40, 4);
    for (const v of a) expect(v).toBeCloseTo(0.7, 5);
  });

  it('lifts most of a blotch on plain skin and leaves its surroundings', () => {
    const f = field(blotch);
    deblotch(f.rgb, f.detail, f.feature, f.flat, f.on, f.alpha, W, H, TEXEL);
    const before = Math.log(0.6), after = Math.log(at(f, 100, 100));
    // Mid-band darkness keeps about DEBLOTCH.keepDark of its depth (a little more: part sits in the fine band).
    expect(after / before).toBeGreaterThan(DEBLOTCH.keepDark * 0.6);
    expect(after / before).toBeLessThan(DEBLOTCH.keepDark + 0.2);
    expect(at(f, 10, 10)).toBeCloseTo(1, 1);
  });

  it('keeps features, hidden texels, and fine grain', () => {
    const f = field(blotch);
    f.feature.fill(1);
    deblotch(f.rgb, f.detail, f.feature, f.flat, f.on, f.alpha, W, H, TEXEL);
    expect(at(f, 100, 100)).toBeCloseTo(0.6, 4);

    const g = field(blotch);
    g.alpha.fill(0);
    deblotch(g.rgb, g.detail, g.feature, g.flat, g.on, g.alpha, W, H, TEXEL);
    expect(at(g, 100, 100)).toBeCloseTo(0.6, 4);

    // A checker of 3% grain, one texel across: pores, which plain skin keeps nearly whole.
    const h = field((x, y) => ((x + y) % 2 ? 1.03 : 0.97));
    deblotch(h.rgb, h.detail, h.feature, h.flat, h.on, h.alpha, W, H, TEXEL);
    expect(at(h, 101, 100) / at(h, 100, 100)).toBeGreaterThan(1.05);
  });

  it('flattens further where facial hair is drawn, and caps a stray dark hair', () => {
    const f = field(blotch), g = field(blotch);
    g.flat.fill(1);
    deblotch(f.rgb, f.detail, f.feature, f.flat, f.on, f.alpha, W, H, TEXEL);
    deblotch(g.rgb, g.detail, g.feature, g.flat, g.on, g.alpha, W, H, TEXEL);
    expect(at(g, 100, 100)).toBeGreaterThan(at(f, 100, 100));
    expect(Math.log(at(g, 100, 100)) / Math.log(0.6)).toBeLessThan(DEBLOTCH.keepFlat + 0.1);

    // One texel 50% darker: far past the fine cap, so it ends up close to the skin around it.
    const hair = field((x, y) => (x === 100 && y === 100 ? 0.5 : 1));
    deblotch(hair.rgb, hair.detail, hair.feature, hair.flat, hair.on, hair.alpha, W, H, TEXEL);
    expect(at(hair, 100, 100)).toBeGreaterThan(0.85);
  });

  it('keeps plain skin\'s overall light', () => {
    // Linear light, as the eye adds it up: evening out a lit side must not darken the face.
    const f = field((x) => 0.8 + 0.4 * (x / W));
    let before = 0, after = 0;
    for (let i = 0; i < W * H; i++) before += f.rgb[i * 3];
    deblotch(f.rgb, f.detail, f.feature, f.flat, f.on, f.alpha, W, H, TEXEL);
    for (let i = 0; i < W * H; i++) after += f.rgb[i * 3];
    expect(after / before).toBeCloseTo(1, 3);
  });

  it('never lets a dark beard zone darken the skin above it', () => {
    // The lower half is a photographed beard (40% of the skin's light) under drawn facial hair.
    const f = field((_x, y) => (y >= H / 2 ? 0.4 : 1));
    for (let y = H / 2; y < H; y++) for (let x = 0; x < W; x++) f.flat[y * W + x] = 1;
    deblotch(f.rgb, f.detail, f.feature, f.flat, f.on, f.alpha, W, H, TEXEL);
    // Skin well above the beard keeps its light; the beard zone is lifted toward it.
    expect(at(f, 100, 20)).toBeCloseTo(1, 2);
    expect(at(f, 100, 180)).toBeGreaterThan(0.75);
  });
});
