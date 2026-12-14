/**
 * Frequency separation for a photo face's plain skin, as a retoucher does it. What a photo shows on
 * a cheek at a few millimeters to a couple of centimeters across is mostly not skin: stubble and the
 * fringe of a beard, the creases of a grin, the shade under the eyes and the brim, the ghost of a
 * glasses frame. Painted onto a head that shades itself, those read as blotches. Pores and fine
 * grain (under about a millimeter) do read as skin, so plain skin keeps them, and keeps only some
 * of the bands above; features (lids, brows, lips, nostrils, a beard under its shells) keep all.
 *
 * Pure: arrays in, arrays out, no DOM.
 */

/** Separable box blur in place, `passes` times (three approach a Gaussian). */
export function boxBlur(a: Float32Array, w: number, h: number, r: number, passes = 3): void {
  if (r < 1) return;
  const tmp = new Float32Array(Math.max(w, h));
  const inv = 1 / (2 * r + 1);
  // One run of n samples starting at `o`, `s` apart, edges clamped. Plain loops: this runs over a
  // megatexel several times per face, and closures per sample cost several times as much.
  const run = (o: number, s: number, n: number) => {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += a[o + Math.min(n - 1, Math.max(0, i)) * s];
    for (let i = 0; i < n; i++) {
      tmp[i] = acc * inv;
      acc += a[o + Math.min(n - 1, i + r + 1) * s] - a[o + Math.max(0, i - r) * s];
    }
    for (let i = 0; i < n; i++) a[o + i * s] = tmp[i];
  };
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) run(y * w, 1, w);
    for (let x = 0; x < w; x++) run(x, w, h);
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Sizes of the bands, in meters of face. */
export const DEBLOTCH = {
  /** Below this stays: pores and grain. */
  fine: 0.0012,
  /** Between fine and this: blotches, stubble, creases. Above it: uneven light the division left. */
  mid: 0.009,
  /** Share of each band plain skin keeps: darker than its surroundings, lighter, and the broad residue. */
  keepDark: 0.35,
  keepLight: 0.5,
  keepBroad: 0.5,
  /** Fine detail on plain skin passes up to about this (log light): pores do, a stray dark hair does not. */
  fineCap: 0.07,
  /** Where skin is flattened outright (under drawn facial hair): what each band keeps there. */
  keepFlat: 0.12,
  fineCapFlat: 0.04,
};

/**
 * Even out plain skin in `rgb` (linear, three per texel, in place). `detail` is each texel's light
 * relative to the face's (about 1 on average skin), `feature` 0..1 how much it is a feature, `on`
 * which texels hold the photo, `alpha` how much of it shows (hidden texels, under a hat or hair,
 * neither count nor change). `flat` 0..1 flattens plain skin further, toward even skin. `oblique`
 * 0..1 marks skin the photo saw at a slant: it takes the broad light of the skin around it, without
 * patches of its own. `lightIn` 0..1 weights where the skin's overall light is kept (default
 * everywhere). Blurs run over plain skin only, so a dark brow or beard nearby never lifts the skin
 * beside it. Returns the mean absolute change in log light over plain skin.
 */
export function deblotch(rgb: Float32Array, detail: Float32Array, feature: Float32Array, flat: Float32Array, on: Uint8Array, alpha: Float32Array, w: number, h: number, texelM: number,
  opts: { oblique?: Float32Array; lightIn?: Float32Array } = {}): number {
  const { oblique, lightIn } = opts;
  const N = w * h;
  const wt = new Float32Array(N), f1 = new Float32Array(N), f2 = new Float32Array(N), w2 = new Float32Array(N);
  let sw = 0, sl = 0, swAll = 0, slAll = 0;
  for (let i = 0; i < N; i++) {
    if (!on[i] || !(detail[i] > 0)) continue;
    const plain = (1 - feature[i]) * Math.min(1, Math.max(0, alpha[i]));
    const l = Math.log(detail[i]);
    wt[i] = plain;
    f1[i] = plain * l;
    // Skin's own light comes from skin alone: where facial hair is drawn the photo shows its beard,
    // and counted as skin that dark pulled the whole face's light down with it.
    // Skin seen at a slant neither: its light is the photo's light on a turned surface.
    const ob = oblique ? Math.min(1, Math.max(0, oblique[i])) : 0;
    const skin = plain * (1 - Math.min(1, Math.max(0, flat[i]))) * (1 - ob);
    w2[i] = skin;
    f2[i] = skin * l;
    sw += skin; sl += skin * l;
    swAll += plain; slAll += plain * l;
  }
  // The broad band is measured from plain skin's own mean, so evening it out never shifts the
  // skin's overall light against the features'.
  const mean = sw > 0.05 * swAll && sw > 0 ? sl / sw : swAll > 0 ? slAll / swAll : 0;
  const w1 = wt.slice();
  const r1 = Math.max(1, Math.round(DEBLOTCH.fine / texelM)), r2 = Math.max(2, Math.round(DEBLOTCH.mid / texelM));
  boxBlur(f1, w, h, r1, 2);
  boxBlur(w1, w, h, r1, 2);
  boxBlur(f2, w, h, r2, 3);
  boxBlur(w2, w, h, r2, 3);
  // Deep inside a drawn beard no skin is near: its broad light falls back to the skin's mean.
  const EPS = 0.05;
  let moved = 0, count = 0;
  // Light over skin before and after, linear: evening out moves light between places but must not
  // take any away. Log-domain evening pulls bright cheeks toward a geometric mean, below the
  // arithmetic one, and the whole face read darker for it.
  let lit0 = 0, lit1 = 0;
  const gain = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const plain = wt[i];
    if (plain <= 0 || w1[i] < 1e-3) continue;
    const b1 = f1[i] / w1[i], b2 = (f2[i] + EPS * mean) / (w2[i] + EPS);
    const mid = b1 - b2, broad = b2 - mean;
    const f = flat[i];
    const ob = oblique ? Math.min(1, Math.max(0, oblique[i])) : 0;
    // A slanted surface keeps the broad light of the skin beside it but none of its own patches.
    const keepMid = lerp(lerp(mid < 0 ? DEBLOTCH.keepDark : DEBLOTCH.keepLight, DEBLOTCH.keepFlat, f), DEBLOTCH.keepFlat, ob);
    const keepBroad = lerp(DEBLOTCH.keepBroad, DEBLOTCH.keepFlat, f);
    const cap = lerp(DEBLOTCH.fineCap, DEBLOTCH.fineCapFlat, f);
    const fine = Math.log(detail[i]) - b1;
    const capped = cap * Math.tanh(fine / cap);
    // log(new / old): each band scaled toward none by how plain the texel is.
    const d = plain * ((keepMid - 1) * mid + (keepBroad - 1) * broad + (capped - fine));
    const k = Math.exp(d);
    gain[i] = k;
    const sw = plain * (1 - Math.min(1, Math.max(0, f))) * (lightIn ? lightIn[i] : 1);
    lit0 += sw * detail[i];
    lit1 += sw * detail[i] * k;
    moved += Math.abs(d);
    count++;
  }
  const g = lit1 > 0 ? lit0 / lit1 : 1;
  for (let i = 0; i < N; i++) {
    if (!(gain[i] > 0)) continue;
    const k = gain[i] * Math.pow(g, wt[i]);
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] *= k;
  }
  return count ? moved / count : 0;
}
