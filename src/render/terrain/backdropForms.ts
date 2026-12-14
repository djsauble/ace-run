/**
 * The backdrop's far landforms as pure profiles (no three, no DOM), so they can be tested: mesas,
 * buttes, spires, and fins in red-rock country, and headlands and islands on a coast.
 *
 * A profile maps an azimuth to a Column: the silhouette's height there and how the face below it
 * is built (cliff, bench, caprock bands, and which way it turns), so the shader can shade it as
 * rock. Desert forms are measured in degrees (they sit at infinity); coast forms in meters above
 * the sea (they stand in the water at a real distance).
 */
import { createNoise2D } from '../../core/noise';
import type { Rng } from '../../core/rng';
import type { Vec2 } from '../../core/types';

export const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

/** One column of a layer: the top of the silhouette, and for rock layers its landform. */
export interface Column {
  /** Top of the silhouette: degrees above the horizon, or meters above the sea for coast forms. */
  el: number;
  /** Height the beds and bands are measured against here (same unit as el). 0 for plain ridges. */
  top?: number;
  /** Where the cliff starts, as a fraction of `top`; below is talus. */
  cliff?: number;
  /** -1..1: how the face turns, toward lower (-1) or higher (+1) azimuth. */
  face?: number;
  /** How the wall below a bench turns, where it differs from the wall above (a shoulder's front). */
  faceLo?: number;
  /** Coast forms: how much low haze over the land hides the foot (0..1). */
  mist?: number;
  /** Which landform this is, so the mesh never blends one form's attributes into another's. */
  form?: number;
  /** Where the caprock (or a headland's turf) begins, as a fraction of `top`. */
  cap?: number;
  /** A bench or slope band across the wall, as fractions of `top` (equal for none). */
  benchLo?: number;
  benchHi?: number;
  /** Degrees along the landform, offset per landform, so the rock's texture stays on the rock. */
  u?: number;
  /**
   * A lower form standing in front of this one: below its top (`front.el`), the face is its own.
   * Its fields mean what this column's do.
   */
  front?: Column;
}

export function ringNoise(seed: number) {
  const n = createNoise2D(seed);
  // Sample on a circle so the profile wraps without a seam.
  return (a: number, freq: number) => n(Math.cos(a) * freq, Math.sin(a) * freq);
}

export function fbm(f: (a: number, freq: number) => number, a: number, base: number, oct: number): number {
  let s = 0;
  let amp = 1;
  let norm = 0;
  for (let k = 0; k < oct; k++) {
    s += f(a, base * 2 ** k) * amp;
    norm += amp;
    amp *= 0.5;
  }
  return s / norm;
}

export function pointInPoly(x: number, z: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Signed angle a - b wrapped to (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

export const smooth01 = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

/**
 * The shader's coordinate along a landform: offset per landform, but kept small, because its
 * hash noise loses float precision at large arguments and turns into stripes.
 */
function texU(id: number, x: number): number {
  return x + (((id * 37) % 50) + 50) % 50 - 25;
}

/* ───────────────────────────── Red-rock country ───────────────────────────── */

export type MesaKind = 'mesa' | 'butte' | 'spire' | 'fin' | 'tier';

/** One flank, outward from the rim: the upper cliff, a bench, the lower cliff. */
export interface MesaSide {
  /** Horizontal run per unit of drop: 0.1 is a near-sheer wall, 0.4 a steep slope. */
  upper: number;
  /** Width of the bench or slope between the two cliffs (degrees). */
  bench: number;
  lower: number;
}

/** A mesa, butte, spire, fin, or a tier standing on a mesa's top, in degrees at infinity. */
export interface Mesa {
  kind: MesaKind;
  id: number;
  /** Center azimuth (radians, heading convention). */
  a: number;
  /** Rim height at the center (degrees above the horizon). */
  h: number;
  /** Half-widths of the top to each side (degrees of azimuth). */
  wl: number;
  wr: number;
  /** The caprock's tilt: relative rise of every bed per degree toward higher azimuth. */
  dip: number;
  /** Cliff foot (the head of the talus), the bench band, and the caprock, as fractions of h. */
  foot: number;
  benchLo: number;
  benchHi: number;
  cap: number;
  left: MesaSide;
  right: MesaSide;
  /** Talus run per unit of the foot's height. 0 for a tier, which stops at its floor. */
  talus: number;
  /**
   * Notches in the rim: center and half-width (degrees from the center), depth (fraction of h),
   * and shape, 0 a V to 1 a flat-bottomed slot.
   */
  notches: { x: number; w: number; d: number; slot: number }[];
  /** Steps down in the top: past x toward `side`, the top is lower by d (fraction of h). */
  shelves: { x: number; side: number; d: number }[];
  /** Where the top's faces meet (-1..1 across it): a block seen a little corner-on. */
  corner: number;
  /** Height of the whole stack, for the bands (degrees). */
  top: number;
  /** Which of two overlapping forms stands in front: the lower value. A tier stands behind its mesa. */
  depth: number;
}

/** A cliff's drop over its run: a rounded lip, a steep face, and an eased foot. */
function cliffShape(t: number): number {
  const s = t * t * (3 - 2 * t);
  return t + (s - t) * 0.45;
}

/**
 * The front turns in broad buttresses and alcoves and, across the whole width, toward each side,
 * so the light models it instead of filling a flat panel. Smooth, so no facet edge reads as a seam.
 */
function frontFace(m: Mesa, x: number, w: number, rough: (u: number) => number): number {
  const u = m.id * 97 + x;
  // A rounded turn across the width, not two planes meeting at a corner: that reads as a box.
  // Broad: a buttress narrower than a few pixels reads as a stripe, not as rock.
  const across = Math.max(-1, Math.min(1, (x / Math.max(w, 1e-3) - m.corner) * 1.1)) * 0.35;
  return across + 0.28 * rough(u * 0.3 + 31) + 0.07 * rough(u * 1.1 + 71);
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Facing and height of one landform at an azimuth offset; faceLo is the wall's below a bench. */
export interface MesaSample {
  el: number;
  face: number;
  faceLo: number;
}

/**
 * Height and facing of one landform at an azimuth offset x (degrees from its center), untilted;
 * null where it is not.
 */
export function mesaAt(m: Mesa, x: number, rough: (u: number) => number): MesaSample | null {
  const st = newShape();
  const el = mesaShape(m, x, rough, st);
  if (Number.isNaN(el)) return null;
  mesaFace(m, x, rough, st);
  return { el, face: st.face, faceLo: st.faceLo };
}

/** Where on a landform's flank an azimuth falls, kept so its facing can be worked out later. */
interface MesaShape {
  /** 0 the top, 1 the upper cliff (no bench), 2 the upper cliff over a bench, 3 the bench, 4 the lower cliff, 5 talus. */
  part: number;
  d0: number;
  run1: number;
  span: number;
  endRun: number;
  t: number;
  face: number;
  faceLo: number;
}

function newShape(): MesaShape {
  return { part: 0, d0: 0, run1: 0, span: 0, endRun: 0, t: 0, face: 0, faceLo: 0 };
}

/**
 * The height half of mesaAt, NaN where the form is not. Most forms tried at an azimuth lose to a
 * taller one, so the facing (mesaFace), which costs noise reads of its own, waits for the winner.
 */
function mesaShape(m: Mesa, x: number, rough: (u: number) => number, st: MesaShape): number {
  const side = x >= 0 ? 1 : -1;
  const w = side > 0 ? m.wr : m.wl;
  const s = side > 0 ? m.right : m.left;
  const u = m.id * 97 + x;
  const h = m.h;
  // Each end of the rim stands a little in or out of line. Slowly along it: a wobble steeper than
  // the wall itself left slivers of rim standing clear of the end as one-pixel needles.
  let d = Math.abs(x) - w + rough(m.id * 87.3 + 11 + x * 0.06) * Math.min(w * 0.18, h * 0.1);
  st.d0 = d;
  if (d <= 0) {
    st.part = 0;
    let el = h;
    if (m.kind === 'spire') el -= h * 0.12 * (x / Math.max(w, 1e-3)) ** 2;
    else {
      // The caprock rounds over at its edge instead of meeting the wall at a square corner.
      const lip = Math.min(w * 0.5, h * 0.12);
      el -= h * 0.035 * smooth01((d + lip) / lip);
    }
    for (const n of m.notches) {
      const k = 1 - Math.abs(x - n.x) / n.w;
      // V-notches and square-cut slots mixed, so the rim between them is not a row of even crowns.
      if (k > 0) el -= n.d * h * (k ** 1.6 + (smooth01(k * 2.5) - k ** 1.6) * n.slot);
    }
    // Where a bed has weathered back, the top steps down for the rest of the way to that end.
    for (const sh of m.shelves) {
      const t = (x - sh.x) * sh.side;
      if (t > 0) el -= sh.d * h * smooth01(t / (h * 0.06));
    }
    // Gentle swells, and blocks broken off the rim's edge (small: a fine saw-tooth reads as a comb).
    el += rough(u * 0.8 + 41) * Math.max(h * 0.03, 0.045) + rough(u * 4.3) * h * 0.008 + rough(u * 9.1 + 5) * h * 0.003;
    return el;
  }
  const hiE = h * m.benchHi;
  const loE = h * m.benchLo;
  const footE = h * m.foot;
  const hasBench = hiE > loE + 1e-6 && s.bench > 0;
  // The upper wall starts below the shelves stepped off the top at this end.
  let rimE = h;
  for (const sh of m.shelves) if (sh.side === side && sh.x * side < w) rimE -= sh.d * h;
  const upBase = hasBench ? hiE : footE;
  const run1 = Math.max(1e-3, (rimE - upBase) * s.upper * (1 + 0.35 * rough(u * 1.7 + 3)));
  st.run1 = run1;
  if (!hasBench) {
    st.part = 1;
    if (d <= run1) return cliffAt(rimE, upBase, d / run1, u, rough);
    d -= run1;
  } else {
    const run2 = Math.max(1e-3, (loE - footE) * s.lower);
    st.span = run1 + s.bench + run2;
    // A shoulder is the lower wall carried on past the upper one: it faces front, as the rest of
    // the front does, and turns to the side only near its own end wall.
    st.endRun = Math.min(s.bench, h * 0.3) + run2;
    st.part = 2;
    if (d <= run1) return cliffAt(rimE, upBase, d / run1, u, rough);
    d -= run1;
    if (d <= s.bench) {
      st.part = 3;
      // The bench: a slope of softer beds, steep under the upper cliff and easing out to the lower rim.
      const t = d / s.bench;
      // Its edge swells and breaks like the rim above it, so a wide shoulder is no level shelf.
      return hiE - (hiE - loE) * Math.sqrt(t) + (rough(u * 3.1 + 23) * (hiE - loE) * 0.2 + rough(u * 0.7 + 57) * h * 0.03) * smooth01(t * 4);
    }
    d -= s.bench;
    st.part = 4;
    if (d <= run2) return cliffAt(loE, footE, d / run2, u, rough);
    d -= run2;
  }
  if (m.talus <= 0) return NaN;
  const runT = footE * m.talus;
  if (d > runT) return NaN;
  // Talus: steep under the cliff, flattening toward the plain, with ribs and gullies.
  const t = d / runT;
  st.part = 5;
  st.t = t;
  const el = footE * ((1 - t) ** 1.7 + rough(u * 2.2 + 9) * 0.07 * Math.sin(Math.PI * t));
  return Math.max(0, el);
}

/** A cliff falls from its rim to its foot with ledges and fallen blocks breaking its edge. */
function cliffAt(top: number, base: number, t: number, u: number, rough: (u: number) => number): number {
  return top - (top - base) * cliffShape(t) + rough(u * 7.3 + 19) * (top - base) * 0.05 * Math.sin(Math.PI * t);
}

/** The facing half of mesaAt, for a shape mesaShape found: into st.face and st.faceLo. */
function mesaFace(m: Mesa, x: number, rough: (u: number) => number, st: MesaShape): void {
  const side = x >= 0 ? 1 : -1;
  if (st.part === 5) {
    const t = st.t;
    const u = m.id * 97 + x;
    st.face = st.faceLo = side * (0.9 - 0.45 * smooth01(t)) + rough(u * 1.3 + 51) * 0.2 * smooth01(t * 3);
    return;
  }
  const front = frontFace(m, x, side > 0 ? m.wr : m.wl, rough);
  if (st.part === 0) {
    st.face = st.faceLo = front;
    return;
  }
  const toSide = side * 0.9;
  // The upper wall's end turns to the side over its own run, not at a seam.
  const upFace = mix(front, toSide, smooth01(st.d0 / st.run1));
  if (st.part === 1) {
    st.face = st.faceLo = upFace;
    return;
  }
  const lowFace = mix(front, toSide, smooth01((st.d0 - (st.span - st.endRun)) / st.endRun));
  st.face = st.part === 2 ? upFace : lowFace;
  st.faceLo = lowFace;
}

/**
 * The tallest landform over an azimuth (radians), with its bands and which way it faces. Where a
 * lower form stands in front of it (a mesa under its own tier, a butte before a mesa), the face
 * below that form's top is that form's, so walls and bands do not change at a column boundary.
 */
export function mesaColumn(forms: Mesa[], a: number, rough: (u: number) => number): Column {
  // Thousands of columns per layer at hole load: only the winners get a facing and a Column.
  let cur = SHAPES[0];
  let best = SHAPES[1];
  let front = SHAPES[2];
  let bestEl = -1;
  let bestK = -1;
  let bestX = 0;
  let frontK = -1;
  let frontX = 0;
  let frontEl = 0;
  let frontDepth = Infinity;
  let reaches = REACH.get(forms);
  if (!reaches) {
    reaches = new Float64Array(forms.length * 2);
    for (let k = 0; k < forms.length; k++) {
      reaches[k * 2] = flankReach(forms[k], -1);
      reaches[k * 2 + 1] = flankReach(forms[k], 1);
    }
    REACH.set(forms, reaches);
  }
  for (let k = 0; k < forms.length; k++) {
    const m = forms[k];
    // A cheap reject: nothing reaches past its walls and talus. Most forms are far off, so a rough
    // wrap of the angle rejects them before the exact one is worked out.
    const raw = a - m.a;
    if (Math.abs(raw - TAU * Math.round(raw / TAU)) > (Math.max(reaches[k * 2], reaches[k * 2 + 1]) + 1e-6) * DEG) continue;
    const x = angleDelta(a, m.a) / DEG;
    if (Math.abs(x) > reaches[k * 2 + (x >= 0 ? 1 : 0)]) continue;
    // Nothing on a form stands higher than this (rim swells, a bench's lip, a cliff's blocks), so a
    // form that cannot top the best so far, nor stand in front, need not be shaped at all.
    if (m.depth >= frontDepth && (m.h * 1.3 + 0.05) * (1 + m.dip * x) <= bestEl) continue;
    const r = mesaShape(m, x, rough, cur);
    if (Number.isNaN(r)) continue;
    // Bands and the rim all tilt together with the caprock.
    const el = r * (1 + m.dip * x);
    if (el <= 0) continue;
    const isBest = el > bestEl;
    const isFront = m.depth < frontDepth;
    if (isBest) {
      bestEl = el;
      bestK = k;
      bestX = x;
    }
    if (isFront) {
      frontDepth = m.depth;
      frontK = k;
      frontX = x;
      frontEl = el;
    }
    // Keep this shape for whichever it won, and draw a fresh scratch for the next form.
    if (isBest) {
      if (isFront) copyShape(cur, front);
      const t = best;
      best = cur;
      cur = t;
    } else if (isFront) {
      const t = front;
      front = cur;
      cur = t;
    }
  }
  if (bestK < 0) return { el: -1, top: 0, cliff: 0.4, face: 0 };
  const col = formColumn(forms[bestK], bestX, bestEl, rough, best);
  if (frontK >= 0 && frontK !== bestK && frontEl < bestEl) col.front = formColumn(forms[frontK], frontX, frontEl, rough, front);
  return col;
}

const SHAPES = [newShape(), newShape(), newShape()];
/** Each form's reach to the left and right (degrees), per form list: a layer asks thousands of times. */
const REACH = new WeakMap<Mesa[], Float64Array>();

/**
 * How far (degrees from its center) one flank can reach for any noise: past this, mesaShape finds
 * nothing. Its terms follow mesaShape's, each at its widest (the noise is within -1..1).
 */
function flankReach(m: Mesa, side: number): number {
  const w = side > 0 ? m.wr : m.wl;
  const s = side > 0 ? m.right : m.left;
  const h = m.h;
  const hiE = h * m.benchHi;
  const loE = h * m.benchLo;
  const footE = h * m.foot;
  const hasBench = hiE > loE + 1e-6 && s.bench > 0;
  let rimE = h;
  for (const sh of m.shelves) if (sh.side === side && sh.x * side < w) rimE -= sh.d * h;
  const drop = (rimE - (hasBench ? hiE : footE)) * s.upper;
  let run = Math.max(1e-3, drop * 1.35, drop * 0.65);
  if (hasBench) run += s.bench + Math.max(1e-3, (loE - footE) * s.lower);
  if (m.talus > 0) run += footE * m.talus;
  // Never past the coarse reach the forms have always been cut at.
  const coarse = Math.max(m.wl, m.wr) + h * (1.2 + m.talus) + Math.max(m.left.bench, m.right.bench);
  return Math.min(coarse, w + Math.min(w * 0.18, h * 0.1) + run + 1e-6);
}

function copyShape(a: MesaShape, b: MesaShape): void {
  b.part = a.part;
  b.d0 = a.d0;
  b.run1 = a.run1;
  b.span = a.span;
  b.endRun = a.endRun;
  b.t = a.t;
}

function formColumn(m: Mesa, x: number, el: number, rough: (u: number) => number, st: MesaShape): Column {
  mesaFace(m, x, rough, st);
  return {
    el, top: m.top * (1 + m.dip * x), cliff: (m.foot * m.h) / m.top,
    face: Math.max(-1, Math.min(1, st.face)), faceLo: Math.max(-1, Math.min(1, st.faceLo)),
    cap: (m.cap * m.h) / m.top, benchLo: (m.benchLo * m.h) / m.top, benchHi: (m.benchHi * m.h) / m.top, u: texU(m.id, x), form: m.id,
  };
}

/** One vertex column of a ring layer: where it stands, its height, and whose attributes it carries. */
export interface RingVertex {
  a: number;
  el: number;
  col: Column;
}

/**
 * A ring layer's columns, n segments around the horizon. Where one landform gives way to another
 * (or to open plain), a second column at the same azimuth carries the old form on to the boundary,
 * so no segment blends two forms' attributes: that sweeps the shader's texture coordinate across
 * a whole form inside one pixel and leaves a dotted line.
 */
export function ringColumns(profile: (a: number) => Column, n: number): RingVertex[] {
  const out: RingVertex[] = [];
  let prev: Column | null = null;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const col = profile(a);
    if (prev && formChanged(prev, col)) out.push({ a, el: col.el, col: carryOn(prev, n) });
    out.push({ a, el: col.el, col });
    prev = col;
  }
  return out;
}

/** Whether a ring layer needs a second column here (see ringColumns). */
export function formChanged(prev: Column, col: Column): boolean {
  return prev.form !== col.form || prev.front?.form !== col.front?.form;
}

/** The previous column carried on one segment of n, to the boundary (see ringColumns). */
export function carryOn(prev: Column, n: number): Column {
  const du = 360 / n;
  const on = (c: Column): Column => ({ ...c, u: c.u === undefined ? undefined : c.u + du });
  return { ...on(prev), front: prev.front && on(prev.front) };
}

export interface MesaOptions {
  /** Main form height range (degrees). */
  hMin: number;
  hMax: number;
  /** Mesa half-width range (degrees). */
  wMin: number;
  wMax: number;
  /** Chance that a group's main form is a butte rather than a mesa. */
  buttes: number;
  /** Chance of a spire or fin beside a group's main form. */
  spires: number;
  /** The first group is centered near this azimuth (radians), within `spread`. */
  focus?: number;
  spread?: number;
  /** First id, so layers do not share texture coordinates. */
  idBase?: number;
}

function side(rng: Rng, bench: number): MesaSide {
  return { upper: rng.range(0.1, 0.38), bench, lower: rng.range(0.14, 0.45) };
}

/**
 * Groups of red-rock landforms: a mesa or butte, sometimes with a higher tier on its top, and
 * sometimes a spire, a fin, or a small butte standing off one end.
 */
export function makeMesas(rng: Rng, groups: number, o: MesaOptions): Mesa[] {
  const out: Mesa[] = [];
  let id = o.idBase ?? 0;
  const base = (kind: MesaKind, a: number, h: number, wl: number, wr: number): Mesa => {
    const benchy = kind === 'mesa' || kind === 'butte' ? rng.next() < 0.7 : false;
    const benchHi = benchy ? rng.range(0.48, 0.72) : 0.5;
    const benchLo = benchy ? benchHi - rng.range(0.05, 0.16) : 0.5;
    // Shoulders: one side's bench may run out wide, the other stays narrow.
    const wide = rng.next() < 0.45 ? (rng.next() < 0.5 ? -1 : 1) : 0;
    const bw = (s: number) => (benchy ? h * (wide === s ? rng.range(0.4, 0.95) : rng.range(0.06, 0.35)) : 0);
    const m: Mesa = {
      kind, id: id++, a, h, wl, wr,
      dip: kind === 'spire' ? 0 : rng.range(-1, 1) * 0.006,
      foot: kind === 'spire' ? rng.range(0.3, 0.45) : rng.range(0.22, benchy ? Math.min(0.42, benchLo - 0.06) : 0.42),
      benchLo, benchHi,
      cap: rng.range(0.84, 0.93),
      left: side(rng, bw(-1)),
      right: side(rng, bw(1)),
      talus: rng.range(1.3, 2.3),
      notches: [],
      shelves: [],
      corner: rng.range(-0.6, 0.6),
      top: h,
      depth: rng.next(),
    };
    if (kind === 'spire') {
      m.left.upper = m.right.upper = rng.range(0.05, 0.1);
      m.talus = rng.range(1.1, 1.6);
    }
    const span = wl + wr;
    // Rim features in proportion to the top's length, spread along it so no stretch runs level.
    const nn = kind === 'fin' ? 3 + rng.int(3) : kind === 'spire' ? 0 : Math.min(9, Math.ceil(span / Math.min(h * 1.6, 2.2)) + rng.int(2));
    for (let i = 0; i < nn; i++) {
      const slot = (i + rng.range(0.15, 0.85)) / nn;
      m.notches.push({
        x: (-wl + span * slot) * 0.85,
        w: kind === 'fin' ? h * rng.range(0.06, 0.16) : Math.max(h * rng.range(0.05, 0.3), 0.12),
        // Never shallower than about two pixels at the game's field of view.
        d: kind === 'fin' ? rng.range(0.08, 0.3) : Math.max(rng.range(0.03, 0.13), 0.1 / h),
        slot: rng.next() < 0.5 ? rng.range(0.6, 1) : 0,
      });
    }
    spaceNotches(m);
    if (kind === 'mesa' || kind === 'butte') {
      for (let i = Math.min(3, rng.int(2 + Math.round(span / (h * 3)))); i > 0; i--) {
        const sd = rng.next() < 0.5 ? -1 : 1;
        m.shelves.push({ x: sd * (sd > 0 ? wr : wl) * rng.range(0.25, 0.8), side: sd, d: Math.max(rng.range(0.03, 0.11), 0.08 / h) });
      }
    }
    return m;
  };
  for (let g = 0; g < groups; g++) {
    // Spread around the compass (each group in its own sector), so no quarter of the sky is empty.
    const a = o.focus !== undefined && g === 0
      ? o.focus + rng.range(-1, 1) * (o.spread ?? 0.4)
      : ((g + rng.range(0.1, 0.9)) / groups) * Math.PI * 2;
    const butte = rng.next() < o.buttes;
    const h = rng.range(o.hMin, o.hMax) * (butte ? 1.1 : 1);
    // Buttes are blocks, not spires: their tops are a good fraction of their height across.
    const w = butte ? h * rng.range(0.3, 0.75) : rng.range(o.wMin, o.wMax);
    const lean = rng.range(0.7, 1.3);
    const pieces: Mesa[] = [];
    if (butte || w * 2 < h * 4.5) pieces.push(base(butte ? 'butte' : 'mesa', a, h, w * lean, w / lean));
    else {
      // A long mesa is a chain of tables at different heights, cut by canyons or stepped down to
      // lower ones, never one slab: no table is more than about six times as wide as it is tall.
      const spans: { c: number; pw: number; ph: number }[] = [];
      let left = w * 2;
      let cursor = 0;
      while (left > 1e-6) {
        // A canyon between two tables, or the next one overlapping as a lower step.
        if (spans.length) cursor += h * rng.range(-0.45, 0.35);
        const ph = h * rng.range(0.6, 1);
        let pw = Math.min(left, ph * rng.range(2.6, 4.6));
        if (left - pw < ph * 1.2) pw = left;
        spans.push({ c: cursor + pw / 2, pw, ph });
        cursor += pw;
        left -= pw;
      }
      // The tallest table stands at the group's full height.
      const top = Math.max(...spans.map((sp) => sp.ph));
      for (const sp of spans) {
        const l = rng.range(0.85, 1.15);
        pieces.push(base('mesa', a + (sp.c - cursor / 2) * DEG, (sp.ph * h) / top, (sp.pw / 2) * l, sp.pw / 2 / l));
      }
    }
    out.push(...pieces);
    const main = pieces.reduce((p, q) => (q.h > p.h ? q : p));
    const mw = (main.wl + main.wr) / 2;
    // A higher tier on a broad top: the remnant of a bed the rest of the mesa has lost.
    if (!butte && mw > h * 0.9 && rng.next() < 0.55) {
      const th = h * rng.range(0.1, 0.24);
      const tw = Math.min(mw * rng.range(0.15, 0.4), h * 1.2);
      const room = Math.max(0, Math.min(main.wl, main.wr) - tw - th * 0.4);
      const tier = base('tier', main.a + rng.range(-1, 1) * room * DEG, h + th, tw * rng.range(0.8, 1.2), tw * rng.range(0.8, 1.2));
      tier.foot = h / (h + th);
      tier.benchLo = tier.benchHi = 0.5;
      tier.left.bench = tier.right.bench = 0;
      tier.talus = 0;
      tier.dip = main.dip;
      tier.cap = 1 - (1 - main.cap) * h / (h + th);
      main.top = tier.top = h + th;
      tier.depth = main.depth + 1;
      // The tier stands on whole rock, not over a notch in the rim below it.
      const tx = (tier.a - main.a) / DEG;
      main.notches = main.notches.filter((n) => n.x + n.w < tx - tier.wl || n.x - n.w > tx + tier.wr);
      out.push(tier);
    }
    // A spire, a fin, or a small butte off one end, standing in the talus.
    const extras = (rng.next() < o.spires ? 1 : 0) + (rng.next() < o.spires * 0.5 ? 1 : 0);
    for (let e = 0; e < extras; e++) {
      const sd = rng.next() < 0.5 ? -1 : 1;
      const end = sd > 0 ? pieces[pieces.length - 1] : pieces[0];
      const edge = (sd > 0 ? end.wr : end.wl) + h * rng.range(0.35, 1.3);
      const pick = rng.next();
      const kind: MesaKind = pick < 0.45 ? 'spire' : pick < 0.75 ? 'fin' : 'butte';
      const sh = h * (kind === 'spire' ? rng.range(0.5, 0.95) : rng.range(0.4, 0.75));
      const sw = kind === 'spire' ? sh * rng.range(0.05, 0.12) : kind === 'fin' ? sh * rng.range(0.2, 0.45) : sh * rng.range(0.3, 0.6);
      out.push(base(kind, end.a + sd * (edge + sw) * DEG, sh, sw * rng.range(0.8, 1.2), sw * rng.range(0.8, 1.2)));
    }
  }
  return out;
}

/**
 * Rock left standing between two notches, or between a notch and the rim's end, is a pillar; one
 * narrower than a few pixels reads as a needle, not rock. Such notches merge or move in from the
 * end. Uses no random draws, so every other form is unchanged.
 */
function spaceNotches(m: Mesa): void {
  if (!m.notches.length) return;
  const gap = Math.max(0.3, m.h * 0.06);
  // The rim's end wanders in by up to this much (mesaShape).
  const wob = Math.min(Math.max(m.wl, m.wr) * 0.18, m.h * 0.1);
  const lo = -m.wl + wob + gap;
  const hi = m.wr - wob - gap;
  const kept: Mesa['notches'] = [];
  for (const n of [...m.notches].sort((p, q) => p.x - q.x)) {
    // Notches barely apart leave a needle between them: the later one runs into the first, and
    // the two are one broader cut.
    const prev = kept[kept.length - 1];
    if (prev) {
      const between = n.x - n.w - (prev.x + prev.w);
      const overlap = 0.5 * Math.min(n.w, prev.w);
      if (between < gap && between > -overlap) n.x = prev.x + prev.w - overlap + n.w;
    }
    // Clear of the ends, by moving in; a notch with no room goes.
    n.x = Math.min(hi - n.w, Math.max(lo + n.w, n.x));
    if (n.x - n.w < lo - 1e-9 || n.x + n.w > hi + 1e-9) continue;
    if (prev) {
      const between = n.x - n.w - (prev.x + prev.w);
      if (between < gap && between > 1e-6 - 0.5 * Math.min(n.w, prev.w)) continue;
    }
    kept.push(n);
  }
  m.notches = kept;
}

/* ───────────────────────────── Coast ───────────────────────────── */

/** A headland where the coast turns to the horizon: a grassy top, a landward flank, a sea cliff. */
export interface Headland {
  /** Azimuth of the coast's turn from the course's center (radians). */
  at: number;
  /** The side the sea is on: +1 toward higher azimuth. */
  sea: number;
  /** Distance from the course's center (m). */
  r: number;
  /** Height above the sea (m). */
  h: number;
  /** Top width, landward flank, and how far the cliff stands out to sea (degrees). */
  top: number;
  slope: number;
  out: number;
}

/** A rocky island or a sea stack out in open water. */
export interface Island {
  at: number;
  r: number;
  /** Height above the sea (m) and half-width (degrees). */
  h: number;
  w: number;
  /** -1..1: where the crown sits across it. */
  crown: number;
  stack: boolean;
}

/** Azimuths (radians) where a ring of this radius crosses the coast, and which side is sea. */
export function coastTurns(inSea: (a: number) => boolean, steps = 720): { at: number; sea: number }[] {
  const mask = Array.from({ length: steps }, (_, i) => inSea((i / steps) * Math.PI * 2));
  const out: { at: number; sea: number }[] = [];
  for (let i = 0; i < steps; i++) {
    const s0 = mask[i];
    const s1 = mask[(i + 1) % steps];
    if (s0 === s1) continue;
    // Skip slivers: a crossing must hold for a few degrees on each side.
    let held = true;
    for (let k = 1; k <= 4 && held; k++) {
      if (mask[(i - k + 1 + steps) % steps] !== s0 || mask[(i + 1 + k) % steps] !== s1) held = false;
    }
    if (!held) continue;
    out.push({ at: ((i + 0.5) / steps) * Math.PI * 2, sea: s1 ? 1 : -1 });
  }
  return out;
}

/** Height and bands of one headland at an azimuth, in meters above the sea; null where it is not. */
export function headlandAt(hd: Headland, a: number, jag: (a: number) => number): Column | null {
  // d > 0 runs out to sea, d < 0 back over the land.
  const d = (angleDelta(a, hd.at) / DEG) * hd.sea - hd.out;
  const deg = (hd.h / hd.r) / DEG;
  // The sea face falls steeply but not plumb: a rounded shoulder, then rock to the water.
  const cliffW = deg * 0.45;
  if (d > cliffW || d < -hd.top - hd.slope) return null;
  let el: number;
  // Turf everywhere (all "talus" in the shader) except the seaward face, where bare rock shows
  // from the waterline up to a turf lip.
  let cliff = 1;
  let cap = 1;
  let face = 0;
  if (d > 0) {
    const t = d / cliffW;
    el = hd.h * (1 - t * t * (1.6 - 0.6 * t));
    cliff = 0.04;
    cap = 0.8 + 0.12 * (1 - t);
    // The face turns from the crown's to the sea cliff's over the shoulder, not at a seam.
    face = hd.sea * 0.8 * smooth01(t * 3);
  } else if (d >= -hd.top) {
    // The top swells to a crown and rolls over toward the sea.
    const u = 1 + d / hd.top;
    el = hd.h * (0.72 + 0.28 * Math.sin(Math.min(1, u * 1.15) * Math.PI * 0.62) / Math.sin(Math.PI * 0.62));
    // Near the sea end the cliff's edge shows below the crown.
    const k = smooth01((u - 0.7) / 0.3);
    cliff = 1 - 0.96 * k;
    cap = 1 - 0.2 * k;
  } else {
    const t = (-d - hd.top) / hd.slope;
    el = hd.h * 0.72 * (1 - smooth01(t));
    face = -hd.sea * 0.3 * smooth01(t * 4);
  }
  el += jag(a) * hd.h * 0.04;
  // Over the land the foot sinks into low haze, so the near ground's far edge does not cut it
  // off in a ruler-straight line.
  const mist = smooth01((-d - hd.top * 0.3) / (hd.top * 0.7 + 1));
  return { el, top: hd.h, cliff, face, cap, u: texU(Math.round(hd.at / DEG), d), mist };
}

/** Height and bands of one island at an azimuth, in meters above the sea; null where it is not. */
export function islandAt(is: Island, a: number, jag: (a: number) => number): Column | null {
  const x = angleDelta(a, is.at) / DEG / is.w;
  if (Math.abs(x) >= 1) return null;
  // Cliffs on both ends under a rounded crown; a stack is nearly all cliff.
  const edge = is.stack ? 0.8 : 0.6;
  const ax = Math.abs(x);
  const crown = 1 - 0.35 * Math.min(1, Math.abs(x - is.crown * 0.5)) ** 1.5;
  let el = is.h * crown;
  // The end cliffs turn away over the shoulder above them, not at a facet edge.
  const face = mix((x - is.crown * 0.5) * 0.5, Math.sign(x) * 0.85, smooth01((ax - edge + 0.2) / (1.2 - edge)));
  if (ax > edge) {
    const t = (ax - edge) / (1 - edge);
    el *= 1 - t * t * (1.6 - 0.6 * t);
  }
  el += jag(a) * is.h * 0.1;
  return { el: Math.max(0, el), top: is.h, cliff: 0.03, face, cap: is.stack ? 0.93 : 0.78, u: texU(Math.round(is.at / DEG), x * is.w) };
}

/* ───────────────────────────── Loop noise ───────────────────────────── */

/**
 * Value noise on a loop of lattice points around the horizon, by azimuth in degrees: seamless,
 * smooth (Catmull-Rom), and far cheaper than simplex at the thousands of columns a layer needs.
 * About -1..1.
 */
export function loopNoise(rng: Rng, cells: number): (deg: number) => number {
  const t = new Float32Array(cells);
  for (let i = 0; i < cells; i++) t[i] = rng.next() * 2 - 1;
  const k = cells / 360;
  return (deg) => {
    let x = (deg * k) % cells;
    if (x < 0) x += cells;
    const i = Math.floor(x);
    const f = x - i;
    const p0 = t[(i + cells - 1) % cells];
    const p1 = t[i % cells];
    const p2 = t[(i + 1) % cells];
    const p3 = t[(i + 2) % cells];
    return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  };
}

/** A stable 0..1 hash of an integer cell under a seed. */
export function cellHash(seed: number, i: number): number {
  let h = Math.imul((i | 0) ^ seed, 0x27d4eb2d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Degrees between two azimuths in degrees, wrapped to -180..180. */
export function degDelta(a: number, b: number): number {
  return angleDelta(a * DEG, b * DEG) / DEG;
}

/* ───────────────────── Far scenery for the town and the moor ───────────────────── */

/** What a far piece is, so the shader knows how to dress it. */
export const FAR_WALL = 0;
export const FAR_BLANK = 1;
export const FAR_ROOF = 2;
export const FAR_TREES = 3;
export const FAR_HILL = 4;

type Rgb = [number, number, number];
type Quad = [number, number, number, number];

/**
 * One flat face of a far building at infinity: a quad (a triangle when two top corners meet).
 * Corners run bottom-left, bottom-right, top-right, top-left.
 */
export interface FarPiece {
  /** Azimuth and elevation of each corner (degrees). */
  az: Quad;
  el: Quad;
  /** Each corner on the face in meters: along it from its left end, and up from the foot. */
  u: Quad;
  v: Quad;
  kind: number;
  /** Heading (radians) the face looks toward, and how far its normal tips up from level (radians). */
  normal: number;
  up: number;
  /** Meters away: sets the haze. */
  dist: number;
  alb: Rgb;
  /**
   * Windows: storey height and bay width (m), and the window's share of each; storey 0 has none,
   * and then the second value is where soot starts on a blank face (m up, 0 for none).
   */
  win: Quad;
  /** Window rows run from v0 to v1 (m up the face). */
  rows: [number, number];
  /** 0..1, for per-building variety. */
  seed: number;
}

/**
 * A run of columns standing from below the horizon to a silhouette (degrees): a tree line or a
 * range of hills. `col` carries four values a column, `col2` four more, by kind:
 * trees: albedo and a seed, then nothing; hills: albedo and a seed, then facing (-1..1, toward
 * lower or higher azimuth), the loch's surface (degrees, -1 for none), the top of the layer in
 * front (degrees), and the layer's top for zoning.
 */
export interface FarStrip {
  kind: number;
  dist: number;
  az: Float32Array;
  top: Float32Array;
  col: Float32Array;
  col2: Float32Array;
}

export type FarItem = ({ strip: false } & FarPiece) | ({ strip: true } & FarStrip);

/** Elevation (degrees) of a height (m) at a distance (m): small-angle, so faces stay flat. */
const elOf = (h: number, dist: number) => h / dist / DEG;
/** Where a building's foot is drawn: below the horizon, under the trees and the haze. */
const FOOT_EL = -1.2;

/** Albedos (linear): soot-dark and clean brick, sandstones, render, concrete, slate, tile. */
const BRICK: Rgb[] = [
  [0.17, 0.075, 0.052], [0.13, 0.068, 0.052], [0.19, 0.095, 0.064], [0.11, 0.065, 0.052], [0.2, 0.085, 0.058],
];
const STONE: Rgb[] = [[0.24, 0.11, 0.075], [0.3, 0.23, 0.15], [0.19, 0.155, 0.11]];
const RENDER: Rgb[] = [[0.4, 0.37, 0.31], [0.33, 0.3, 0.26]];
const CONCRETE: Rgb[] = [[0.27, 0.26, 0.24], [0.21, 0.2, 0.185], [0.16, 0.1, 0.07]];
const SLATE: Rgb[] = [
  [0.05, 0.055, 0.065], [0.07, 0.075, 0.082], [0.045, 0.048, 0.05], [0.058, 0.06, 0.066], [0.064, 0.066, 0.07],
  [0.052, 0.056, 0.06], [0.06, 0.064, 0.072], [0.047, 0.05, 0.056], [0.066, 0.07, 0.075], [0.12, 0.06, 0.042],
];

function jitter(rng: Rng, c: Rgb, amt = 0.12): Rgb {
  const k = 1 + rng.range(-amt, amt);
  return [c[0] * k * rng.range(0.95, 1.05), c[1] * k, c[2] * k * rng.range(0.95, 1.05)];
}
const pickOf = <T>(rng: Rng, list: T[]): T => list[rng.int(list.length)];

/** A face from x0..x1 (degrees) at the bottom and tx0..tx1 at the top, from foot height to top height (m). */
interface FaceArgs {
  x0: number; x1: number; tx0?: number; tx1?: number;
  /** Bottom and top heights (m) of each side, left then right (a gable's are uneven). */
  b: number; t: number; tl?: number; tr?: number;
  /** Face length (m) at the bottom: u runs 0..len. */
  len: number; tlen0?: number; tlen1?: number;
}

/** Builds pieces for one far town, nearest last so later pieces cover earlier ones. */
class TownBuilder {
  readonly items: FarItem[] = [];
  constructor(private rng: Rng) {}

  face(f: FaceArgs, o: { dist: number; kind: number; normal: number; up?: number; alb: Rgb; win?: Quad; rows?: [number, number]; seed: number }): FarPiece {
    const d = o.dist;
    const tl = f.tl ?? f.t;
    const tr = f.tr ?? f.t;
    // The foot runs on down below the horizon, so trees and haze meet it, never a cut edge.
    const footM = Math.min(f.b, FOOT_EL * DEG * d);
    const p: FarPiece & { strip: false } = {
      strip: false,
      az: [f.x0, f.x1, f.tx1 ?? f.x1, f.tx0 ?? f.x0],
      el: [elOf(footM, d), elOf(footM, d), elOf(tr, d), elOf(tl, d)],
      u: [0, f.len, f.tlen1 ?? f.len, f.tlen0 ?? 0],
      v: [footM, footM, tr, tl],
      kind: o.kind, normal: o.normal, up: o.up ?? 0, dist: d, alb: o.alb,
      win: o.win ?? [0, 0, 0, 0], rows: o.rows ?? [0, 0], seed: o.seed,
    };
    // A face that starts above the ground (a gable, a stack, a spire) keeps its own foot.
    if (f.b > 0) {
      p.el[0] = p.el[1] = elOf(f.b, d);
      p.v[0] = p.v[1] = f.b;
    }
    this.items.push(p);
    return p;
  }

  /**
   * A pitched-roof or flat-topped block seen corner-on. `a` is its center azimuth (degrees); the
   * left face is `lenL` long and the right `lenR`, turned so the left shows cos(turn) of its length.
   * The ridge runs along the left face when `ridgeL`, else the right; `pitch` 0 is a flat top,
   * which may carry a parapet `parapet` m high. A block on a roof stands from `base` m up.
   * Returns its span and the ridge's top (m).
   */
  block(o: {
    a: number; dist: number; lenL: number; lenR: number; turn: number; eave: number; pitch: number; ridgeL: boolean;
    wall: Rgb; roof: Rgb; win: Quad | null; gableWin: boolean; rowsFrom?: number; stacks?: number; seed: number;
    base?: number; parapet?: number;
  }): { x0: number; x2: number; ridge: number } {
    const d = o.dist;
    const s = (m: number) => elOf(m, d);
    const W1 = o.lenL * Math.cos(o.turn);
    const W2 = o.lenR * Math.sin(o.turn);
    const x0 = o.a - s(W1 + W2) / 2;
    const x1 = x0 + s(W1);
    const x2 = x1 + s(W2);
    // The viewer looks along heading a; a face toward lower azimuth looks back and to the left.
    const back = (o.a * DEG) + Math.PI;
    const nL = back + o.turn;
    const nR = back + o.turn - Math.PI / 2;
    const rows: [number, number] = [o.rowsFrom ?? 0.6, o.eave - 0.5];
    const winOf = (len: number): Quad | undefined => {
      if (!o.win) return undefined;
      // A whole number of bays, so windows sit evenly between the corners.
      const bays = Math.max(1, Math.round(len / o.win[1]));
      return [o.win[0], len / bays, o.win[2], o.win[3]];
    };
    const gutterLen = o.ridgeL ? o.lenR : o.lenL;
    const rise = o.pitch > 0 ? (gutterLen / 2) * Math.tan(o.pitch) : 0;
    const parapet = rise > 0 ? 0 : o.parapet ?? 0;
    const ridge = o.eave + rise + parapet;
    const foot = o.base ?? 0;
    const kindL = o.win && (o.ridgeL || o.gableWin) ? FAR_WALL : FAR_BLANK;
    const kindR = o.win && (!o.ridgeL || o.gableWin) ? FAR_WALL : FAR_BLANK;
    if (W1 > 1e-3) this.face({ x0, x1, b: foot, t: o.eave, len: o.lenL }, { dist: d, kind: kindL, normal: nL, alb: o.wall, win: winOf(o.lenL), rows, seed: o.seed });
    if (W2 > 1e-3) {
      this.face({ x0: x1, x1: x2, b: foot, t: o.eave, len: o.lenR }, { dist: d, kind: kindR, normal: nR, alb: shade(o.wall, 0.97), win: winOf(o.lenR), rows, seed: o.seed });
    }
    if (parapet > 0) {
      // A stone coping and cornice along a flat roof's edge, paler than the brick under it.
      const cope: Rgb = [o.wall[0] * 0.45 + 0.11, o.wall[1] * 0.45 + 0.09, o.wall[2] * 0.45 + 0.07];
      if (W1 > 1e-3) this.face({ x0, x1, b: o.eave, t: ridge, len: o.lenL }, { dist: d, kind: FAR_BLANK, normal: nL, alb: cope, seed: o.seed });
      if (W2 > 1e-3) this.face({ x0: x1, x1: x2, b: o.eave, t: ridge, len: o.lenR }, { dist: d, kind: FAR_BLANK, normal: nR, alb: shade(cope, 0.97), seed: o.seed });
    }
    if (rise > 0) {
      const up = Math.PI / 2 - o.pitch;
      if (o.ridgeL) {
        const sh = s(W2) / 2;
        this.face({ x0, x1, tx0: x0 + sh, tx1: x1 + sh, b: o.eave, t: ridge, len: o.lenL }, { dist: d, kind: FAR_ROOF, normal: nL, up, alb: o.roof, seed: o.seed });
        if (W2 > 1e-3) this.face({ x0: x1, x1: x2, tx0: x1 + sh, tx1: x1 + sh, b: o.eave, t: ridge, len: o.lenR, tlen0: o.lenR / 2, tlen1: o.lenR / 2 }, { dist: d, kind: FAR_BLANK, normal: nR, alb: shade(o.wall, 0.97), seed: o.seed });
      } else {
        const sh = s(W1) / 2;
        this.face({ x0: x1, x1: x2, tx0: x1 - sh, tx1: x2 - sh, b: o.eave, t: ridge, len: o.lenR }, { dist: d, kind: FAR_ROOF, normal: nR, up, alb: o.roof, seed: o.seed });
        if (W1 > 1e-3) this.face({ x0, x1, tx0: x0 + sh, tx1: x0 + sh, b: o.eave, t: ridge, len: o.lenL, tlen0: o.lenL / 2, tlen1: o.lenL / 2 }, { dist: d, kind: FAR_BLANK, normal: nL, alb: o.wall, seed: o.seed });
      }
      // Chimney stacks along the ridge, at party walls and on the gable's apex.
      const n = o.stacks ?? 0;
      if (n > 0) {
        const len = o.ridgeL ? o.lenL : o.lenR;
        const scale = o.ridgeL ? Math.cos(o.turn) : Math.sin(o.turn);
        const start = o.ridgeL ? x0 + s(W2) / 2 : x1 - s(W1) / 2;
        const stackAlb = shade(o.wall, 0.8);
        for (let k = 0; k <= n; k++) {
          const at = start + s((len * k * scale) / n);
          const w = s(this.rng.range(0.9, 1.4)) / 2;
          const h = this.rng.range(1.1, 1.8);
          if (this.rng.next() < 0.2 && k > 0 && k < n) continue;
          this.face({ x0: at - w, x1: at + w, b: ridge - 0.9, t: ridge + h, len: 1.2 }, { dist: d, kind: FAR_BLANK, normal: back, alb: stackAlb, seed: o.seed });
        }
      }
    }
    return { x0, x2, ridge };
  }

  /** A pyramid (a tower's cap or a broach spire) over a block's top, apex `h` m above `base`. */
  pyramid(o: { a: number; dist: number; side: number; turn: number; base: number; h: number; alb: Rgb; seed: number }): number {
    const s = (m: number) => elOf(m, o.dist);
    const W1 = o.side * Math.cos(o.turn);
    const W2 = o.side * Math.sin(o.turn);
    const x0 = o.a - s(W1 + W2) / 2;
    const x1 = x0 + s(W1);
    const x2 = x1 + s(W2);
    const back = o.a * DEG + Math.PI;
    const up = Math.atan2(o.side / 2, o.h);
    const top = o.base + o.h;
    const mid = o.a;
    this.face({ x0, x1, tx0: mid, tx1: mid, b: o.base, t: top, len: o.side, tlen0: o.side / 2, tlen1: o.side / 2 }, { dist: o.dist, kind: FAR_ROOF, normal: back + o.turn, up, alb: o.alb, seed: o.seed });
    this.face({ x0: x1, x1: x2, tx0: mid, tx1: mid, b: o.base, t: top, len: o.side, tlen0: o.side / 2, tlen1: o.side / 2 }, { dist: o.dist, kind: FAR_ROOF, normal: back + o.turn - Math.PI / 2, up, alb: shade(o.alb, 0.95), seed: o.seed });
    return top;
  }

  /** A square shaft, tapering from `w0` at its foot to `w1` at its top (m), with a cap band. */
  shaft(o: { a: number; dist: number; w0: number; w1: number; h: number; turn: number; alb: Rgb; cap: number; seed: number }): void {
    const s = (m: number) => elOf(m, o.dist);
    const d = o.dist;
    const back = o.a * DEG + Math.PI;
    const footM = FOOT_EL * DEG * d;
    // The taper runs on below the horizon at the same rate.
    const wAt = (v: number) => o.w0 + (o.w1 - o.w0) * (v / o.h);
    const sides = (w: number) => {
      const W1 = w * Math.cos(o.turn);
      const W2 = w * Math.sin(o.turn);
      const x0 = o.a - s(W1 + W2) / 2;
      return [x0, x0 + s(W1), x0 + s(W1 + W2)];
    };
    const band = (v0: number, v1: number, wb: number, wt: number, kind: number, soot: number) => {
      const b = sides(wb);
      const t = sides(wt);
      const left = this.face({ x0: b[0], x1: b[1], tx0: t[0], tx1: t[1], b: v0, t: v1, len: wb }, { dist: d, kind, normal: back + o.turn, alb: o.alb, win: [0, soot, 0, 0], seed: o.seed });
      const right = this.face({ x0: b[1], x1: b[2], tx0: t[1], tx1: t[2], b: v0, t: v1, len: wb }, { dist: d, kind, normal: back + o.turn - Math.PI / 2, alb: o.alb, win: [0, soot, 0, 0], seed: o.seed });
      if (v0 <= 0) {
        // Shafts stand from below the horizon: set the true foot.
        for (const p of [left, right]) {
          p.el[0] = p.el[1] = elOf(footM, d);
          p.v[0] = p.v[1] = footM;
        }
        const fb = sides(wAt(footM));
        left.az[0] = fb[0];
        left.az[1] = right.az[0] = fb[1];
        right.az[1] = fb[2];
      }
    };
    const capAt = o.h - o.cap;
    band(0, capAt, o.w0, wAt(capAt), FAR_BLANK, o.h - 9);
    // The cap: a corbelled band a little wider than the shaft.
    band(capAt, o.h, o.w1 + 0.7, o.w1 + 0.7, FAR_BLANK, capAt - 1);
  }

  strip(st: FarStrip): void {
    this.items.push({ strip: true, ...st });
  }
}

function shade(c: Rgb, k: number): Rgb {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export interface TownOptions {
  /** Headings (degrees) of the hole's first leg from each tee: the works chimney stands clear of them. */
  legs: number[];
}

export interface Town {
  /** Far first: each item covers those before it. */
  items: FarItem[];
  /** The works chimney: its azimuth and the elevation of its top (degrees). */
  chimney: { az: number; top: number };
  spire: { az: number; top: number };
  /** Highest top of anything but the chimney (degrees). */
  skyline: number;
  /** Built sectors around the compass (degrees), start and width. */
  sectors: { a: number; w: number }[];
}

/** Columns in the park's tree line, and in the far street trees. */
const PARK_COLS = 2560;
const STREET_COLS = 768;

/** Park greens (linear): oak, lime, birch, beech, a copper beech, sycamore. */
const CROWNS: Rgb[] = [
  [0.045, 0.07, 0.026], [0.06, 0.088, 0.03], [0.075, 0.095, 0.036], [0.05, 0.075, 0.03], [0.04, 0.062, 0.028],
  [0.052, 0.078, 0.03], [0.066, 0.083, 0.032], [0.058, 0.05, 0.034],
];

/**
 * A city over a park's trees: brick terraces and mills three to five storeys high with slate
 * roofs and rows of windows, a few taller blocks farther off, one church spire, and one tall works
 * chimney that stands over everything, clear of the hole's first leg.
 */
export function makeTown(rng: Rng, o: TownOptions): Town {
  const b = new TownBuilder(rng.fork('pieces'));
  const r = rng.fork('layout');
  // Built sectors and park gaps all the way round, a different turn on every hole.
  const sectors: { a: number; w: number }[] = [];
  let at = r.range(0, 360);
  const end = at + 360;
  while (at < end - 20) {
    const w = Math.min(r.range(30, 85), end - at - 8);
    sectors.push({ a: at, w });
    at += w + r.range(8, 30);
  }
  const built = (deg: number) => sectors.some((s) => {
    const d = (((deg - s.a) % 360) + 360) % 360;
    return d < s.w;
  });

  // The far town: a continuous, hazy skyline of blocks.
  const far = rng.fork('far');
  {
    let x = r.range(0, 1);
    const start = x;
    while (x < start + 360) {
      const dist = far.range(1500, 2000);
      const lenL = far.range(30, 110);
      const inTown = built(x);
      const storeys = inTown ? 3 + far.int(5) : 2 + far.int(3);
      const eave = storeys * 3.1 + far.range(-0.5, 1);
      const pitch = far.next() < 0.35 ? far.range(0.45, 0.65) : 0;
      const turn = far.range(0.15, 1.3);
      const lenR = far.range(10, 24);
      const tone = jitter(far, pickOf(far, far.next() < 0.6 ? BRICK : CONCRETE), 0.2);
      const span = elOf(lenL * Math.cos(turn) + lenR * Math.sin(turn), dist);
      if (inTown || far.next() < 0.45) {
        b.block({
          a: x + span / 2, dist, lenL, lenR, turn, eave, pitch, ridgeL: far.next() < 0.5,
          wall: tone, roof: pickOf(far, SLATE), win: [3.1, 3.4, 0.5, 0.45], gableWin: false, seed: far.next(),
        });
      }
      x += span * far.range(0.55, 1.05) + (inTown ? 0 : far.range(0, 2.5));
    }
  }

  const legs = o.legs;
  const clearOfLegs = (deg: number, margin: number) => legs.every((h) => Math.abs(degDelta(deg, h)) > margin && Math.abs(degDelta(deg, h + 180)) > margin);
  // The works chimney: from the hole's seed, well off the line of the first leg either way.
  const cr = rng.fork('chimney');
  let chimneyAz = legs[0] ?? 0;
  for (let k = 0; k < 40; k++) {
    chimneyAz = (legs[0] ?? 0) + (cr.next() < 0.5 ? -1 : 1) * cr.range(40, 140);
    if (clearOfLegs(chimneyAz, 38)) break;
  }
  chimneyAz = ((chimneyAz % 360) + 360) % 360;
  const tr = rng.fork('tall');
  const mid = rng.fork('mid');
  const near = rng.fork('near');
  // Taller blocks farther off: a few, in the built sectors.
  const pending: { dist: number; draw: () => number }[] = [];
  for (const sec of sectors) {
    const n = tr.next() < 0.55 ? 1 + tr.int(2) : 0;
    for (let k = 0; k < n; k++) {
      const dist = tr.range(800, 1250);
      const a = sec.a + tr.range(0.1, 0.9) * sec.w;
      const storeys = 10 + tr.int(9);
      const eave = storeys * 3 + 1.2;
      const lenL = tr.range(18, 40);
      const lenR = tr.range(14, 24);
      const turn = tr.range(0.2, 1.35);
      const seed = tr.next();
      const wall = jitter(tr, pickOf(tr, CONCRETE), 0.15);
      pending.push({
        dist,
        draw: () => {
          const top = b.block({ a, dist, lenL, lenR, turn, eave, pitch: 0, ridgeL: true, wall, roof: wall, win: [3, 3.2, 0.66, 0.5], gableWin: true, rowsFrom: 3.5, seed }).ridge;
          // A plant room on the roof, set back.
          b.block({ a: a + 0.05, dist: dist + 6, lenL: lenL * 0.35, lenR: lenR * 0.4, turn, eave: eave + 3.2, base: eave, pitch: 0, ridgeL: true, wall: shade(wall, 0.85), roof: wall, win: null, gableWin: false, seed });
          return elOf(top + 3.2, dist);
        },
      });
    }
  }
  // One church: a tower with a broach spire beside its nave.
  const ch = rng.fork('church');
  const churchSec = sectors.filter((s) => Math.abs(degDelta(s.a + s.w / 2, chimneyAz)) > 40);
  const cs = churchSec.length ? pickOf(ch, churchSec) : sectors[0];
  const spireAz = cs.a + ch.range(0.2, 0.8) * cs.w;
  const spireDist = ch.range(380, 480);
  let spireTop = 0;
  pending.push({
    dist: spireDist,
    draw: () => {
      const stone = jitter(ch, pickOf(ch, STONE), 0.1);
      const sooty = shade(stone, ch.range(0.45, 0.75));
      const side = ch.range(6.5, 8.5);
      const tower = ch.range(22, 28);
      const turn = ch.range(0.35, 1.2);
      const naveSide = ch.next() < 0.5 ? -1 : 1;
      // The nave first, behind the tower.
      b.block({
        a: spireAz + naveSide * elOf(side * 1.4, spireDist), dist: spireDist + 10, lenL: ch.range(24, 34), lenR: ch.range(11, 14), turn,
        eave: ch.range(8, 10), pitch: ch.range(0.8, 0.95), ridgeL: ch.next() < 0.5, wall: sooty, roof: pickOf(ch, SLATE),
        win: [ch.range(7, 8), 4.2, 0.32, 0.72], gableWin: false, rowsFrom: 1.5, seed: ch.next(),
      });
      b.block({ a: spireAz, dist: spireDist, lenL: side, lenR: side, turn, eave: tower, pitch: 0, ridgeL: true, wall: sooty, roof: sooty, win: [3.6, side / 2, 0.3, 0.75], gableWin: true, rowsFrom: tower - 4.2, seed: ch.next() });
      spireTop = elOf(b.pyramid({ a: spireAz, dist: spireDist, side, turn, base: tower, h: ch.range(24, 32), alb: shade(pickOf(ch, SLATE), 1.1), seed: ch.next() }), spireDist);
      return spireTop;
    },
  });

  // Mills: long blocks of many tall windows, some with a stair tower at one end.
  for (const sec of sectors) {
    const n = mid.next() < 0.75 ? 1 + mid.int(2) : 0;
    for (let k = 0; k < n; k++) {
      const dist = mid.range(400, 620);
      const a = sec.a + mid.range(0.1, 0.9) * sec.w;
      pending.push({ dist, draw: () => mill(b, mid.fork(k + sec.a), a, dist) });
    }
  }
  // The near row: terraces and the odd mill, along each built sector with small gaps.
  for (const sec of sectors) {
    let x = sec.a + near.range(-1, 2);
    while (x < sec.a + sec.w) {
      const dist = near.range(230, 380);
      const isMill = near.next() < 0.18;
      const fr = near.fork(x);
      // Each building's own random stream, so its width is known before it is drawn.
      const plan = isMill ? null : terracePlan(fr, dist);
      const span = plan ? plan.span : elOf(fr.range(50, 90), dist);
      const a = x + span / 2;
      pending.push({ dist, draw: () => (plan ? terrace(b, fr, a, dist, plan) : mill(b, fr, a, dist)) });
      x += span + near.range(-0.6, 2.4);
    }
  }
  pending.sort((p, q) => q.dist - p.dist);
  // The street trees stand between the far blocks and the mills.
  const streetDist = 700;
  let chimneyAt = -1;
  let skyline = 0;
  let streetDone = false;
  const chimneyDist = cr.range(430, 600);
  for (const p of pending) {
    if (!streetDone && p.dist < streetDist) {
      b.strip(treeLine(rng.fork('street'), STREET_COLS, streetDist, built, 0.45, 1.0, 0.45));
      streetDone = true;
    }
    if (chimneyAt < 0 && p.dist < chimneyDist) chimneyAt = b.items.length;
    skyline = Math.max(skyline, p.draw());
  }
  if (!streetDone) b.strip(treeLine(rng.fork('street'), STREET_COLS, streetDist, built, 0.45, 1.0, 0.45));
  if (chimneyAt < 0) chimneyAt = b.items.length;
  // The chimney goes in among the rest by distance, tall enough to stand over all of them.
  const tail = b.items.splice(chimneyAt);
  const h = Math.max(cr.range(62, 78), (skyline + cr.range(1.2, 2)) * DEG * chimneyDist);
  b.shaft({ a: chimneyAz, dist: chimneyDist, w0: cr.range(5.2, 6.4), w1: cr.range(3, 3.6), h, turn: cr.range(0.3, 1.25), alb: jitter(cr, BRICK[cr.int(3)], 0.08), cap: 1.6, seed: cr.next() });
  b.items.push(...tail);
  // The park's own trees in front of everything, hiding the town's feet.
  b.strip(treeLine(rng.fork('park'), PARK_COLS, 220, built, 0.45, 1.15, 0.35));
  return { items: b.items, chimney: { az: chimneyAz, top: elOf(h, chimneyDist) }, spire: { az: spireAz, top: spireTop }, skyline, sectors };
}

interface TerracePlan {
  span: number;
  segs: { len: number; eave: number; houses: number; wall: Rgb; win: Quad; roof: Rgb }[];
  dep: number;
  turn: number;
  ridgeL: boolean;
  pitch: number;
  roof: Rgb;
  win: Quad;
}

/** A terrace's size and its run of houses, before it is drawn, so the row can be laid out. */
function terracePlan(r: Rng, dist: number): TerracePlan {
  const storeys = 3 + r.int(3);
  const storey = r.range(2.9, 3.4);
  const houseW = r.range(5, 7.5);
  const kind = r.next();
  const base = kind < 0.55 ? pickOf(r, BRICK) : kind < 0.88 ? pickOf(r, STONE) : pickOf(r, RENDER);
  const segs: TerracePlan['segs'] = [];
  const nSeg = 1 + r.int(4);
  let len = 0;
  const roof0 = pickOf(r, SLATE);
  const win0 = [storey, houseW / 2, r.range(0.38, 0.5), r.range(0.42, 0.55)] as Quad;
  for (let k = 0; k < nSeg; k++) {
    const houses = 2 + r.int(5);
    // Each run of houses built on its own: often a storey higher or lower than the last, its own
    // batch of brick (now and then stone or render), its own windows and slates, so a street
    // reads as houses of different builds rather than one block with one grid.
    const eave = (storeys + (r.next() < 0.5 ? (r.next() < 0.5 ? -1 : 1) : 0)) * storey + r.range(-0.6, 0.8);
    const own = r.next() < 0.25;
    const wall = jitter(r, own ? pickOf(r, r.next() < 0.6 ? STONE : RENDER) : base, 0.16);
    const win: Quad = [storey, win0[1] * r.range(0.85, 1.2), win0[2] * r.range(0.8, 1.15), win0[3] * r.range(0.85, 1.15)];
    segs.push({ len: houses * houseW, eave: Math.max(2.2 * storey, Math.min(5.3 * storey, eave)), houses, wall, win, roof: r.next() < 0.3 ? jitter(r, pickOf(r, SLATE), 0.1) : roof0 });
    len += houses * houseW;
  }
  const dep = r.range(9, 13);
  const ridgeL = r.next() < 0.5;
  // The long front square on to within about 45 degrees, the gable end in the rest.
  const turn = ridgeL ? r.range(0.1, 0.75) : r.range(0.82, 1.47);
  const lenL = ridgeL ? len : dep;
  const lenR = ridgeL ? dep : len;
  return {
    span: elOf(lenL * Math.cos(turn) + lenR * Math.sin(turn), dist),
    segs, dep, turn, ridgeL, pitch: r.range(0.6, 0.75), roof: jitter(r, pickOf(r, SLATE), 0.1),
    win: [storey, houseW / 2, r.range(0.38, 0.5), r.range(0.42, 0.55)],
  };
}

function terrace(b: TownBuilder, r: Rng, a: number, dist: number, p: TerracePlan): number {
  const s = (m: number) => elOf(m, dist);
  const scale = p.ridgeL ? Math.cos(p.turn) : Math.sin(p.turn);
  // Where the long front starts, in degrees.
  const spanAll = p.span;
  const frontStart = p.ridgeL ? a - spanAll / 2 : a - spanAll / 2 + s(p.dep * Math.cos(p.turn));
  let top = 0;
  // Ridge along the left face: houses run left to right and each covers the last one's gable.
  // Along the right: the gable shows on the left, so they draw right to left.
  const order = p.ridgeL ? p.segs.map((_, i) => i) : p.segs.map((_, i) => p.segs.length - 1 - i);
  for (const i of order) {
    const sg = p.segs[i];
    const before = p.segs.slice(0, i).reduce((k, x) => k + x.len, 0);
    const lenL = p.ridgeL ? sg.len : p.dep;
    const lenR = p.ridgeL ? p.dep : sg.len;
    const W = lenL * Math.cos(p.turn) + lenR * Math.sin(p.turn);
    const x0 = p.ridgeL ? frontStart + s(before * scale) : frontStart + s(before * scale) - s(p.dep * Math.cos(p.turn));
    const res = b.block({
      a: x0 + s(W) / 2, dist, lenL, lenR, turn: p.turn, eave: sg.eave, pitch: p.pitch, ridgeL: p.ridgeL,
      wall: sg.wall, roof: sg.roof, win: sg.win, gableWin: false, stacks: Math.max(1, Math.round(sg.houses / 2)), seed: r.next(),
    });
    top = Math.max(top, elOf(res.ridge + 1.8, dist));
  }
  return top;
}

/** A mill: long, four or five tall storeys, many windows, and sometimes a stair tower at one end. */
function mill(b: TownBuilder, r: Rng, a: number, dist: number): number {
  const storeys = 4 + r.int(2);
  const storey = r.range(3.6, 4.1);
  const eave = storeys * storey + r.range(0.5, 1.5);
  const len = r.range(50, 100);
  const dep = r.range(15, 22);
  const ridgeL = r.next() < 0.5;
  const turn = ridgeL ? r.range(0.15, 0.7) : r.range(0.87, 1.42);
  const wall = jitter(r, pickOf(r, BRICK), 0.12);
  const pitched = r.next() < 0.7;
  const res = b.block({
    a, dist, lenL: ridgeL ? len : dep, lenR: ridgeL ? dep : len, turn, eave, pitch: pitched ? r.range(0.35, 0.45) : 0, ridgeL,
    wall, roof: pickOf(r, SLATE), win: [storey, r.range(3.1, 3.8), r.range(0.5, 0.6), r.range(0.55, 0.65)], gableWin: true, rowsFrom: 1.2, seed: r.next(),
    parapet: r.range(0.9, 1.4),
  });
  let top = elOf(res.ridge, dist);
  const tower = r.next() < (pitched ? 0.45 : 0.65);
  if (!pitched && !tower && r.next() < 0.8) {
    // A flat roof carries a water tank or a lift room, set back from the front.
    const along = r.range(0.15, 0.85) * (res.x2 - res.x0);
    const tH = r.range(3, 5.5);
    b.block({
      a: res.x0 + along, dist: dist + 5, lenL: r.range(5, 8), lenR: r.range(4, 6), turn, eave: res.ridge + tH, base: res.ridge, pitch: 0, ridgeL: true,
      wall: r.next() < 0.5 ? shade(wall, 0.8) : [0.05, 0.05, 0.05], roof: wall, win: null, gableWin: false, seed: r.next(),
    });
    top = Math.max(top, elOf(res.ridge + tH, dist + 5));
  }
  if (tower) {
    // The stair and hoist tower stands flush with the front at the gable end.
    const side = r.range(6.5, 8.5);
    const tEave = res.ridge + r.range(3, 7);
    const s = (m: number) => elOf(m, dist);
    const W = side * (Math.cos(turn) + Math.sin(turn));
    const center = ridgeL ? res.x2 - s(dep * Math.sin(turn)) - s(side * Math.cos(turn)) + s(W) / 2 : res.x0 + s(dep * Math.cos(turn)) + s(side * Math.sin(turn)) - s(W) / 2;
    const seed = r.next();
    b.block({ a: center, dist: dist - 2, lenL: side, lenR: side, turn, eave: tEave, pitch: 0, ridgeL: true, wall: shade(wall, 0.95), roof: wall, win: [storey, side / 2, 0.4, 0.5], gableWin: true, rowsFrom: 1.2, seed });
    const capH = r.next() < 0.6 ? r.range(2.5, 4) : 0;
    top = Math.max(top, elOf(capH ? b.pyramid({ a: center, dist: dist - 2, side, turn, base: tEave, h: capH, alb: pickOf(r, SLATE), seed }) : tEave, dist - 2));
  }
  return top;
}

/**
 * A line of rounded deciduous crowns of uneven size in uneven stands: low where the town shows
 * over it, higher in the park's own gaps between the built sectors.
 */
function treeLine(r: Rng, cols: number, dist: number, built: (deg: number) => boolean, lo: number, hi: number, crown: number): FarStrip {
  const az = new Float32Array(cols + 1);
  const top = new Float32Array(cols + 1);
  const col = new Float32Array((cols + 1) * 4);
  const col2 = new Float32Array((cols + 1) * 4);
  const stand = loopNoise(r.fork('stand'), 48);
  const warp = loopNoise(r.fork('warp'), 300);
  const leaf = loopNoise(r.fork('leaf'), 4000);
  // Three rows of crowns of different sizes, so no two neighbors repeat a shape. Each row a whole
  // number of crowns round the circle, so it closes on itself at north.
  const rows = [0, 1, 2].map((k) => {
    const seed = (r.next() * 4294967296) | 0;
    const n = Math.max(3, Math.round(360 / elOf(r.range(9, 13) * [1, 0.62, 1.55][k], dist)));
    return { seed, n, cell: 360 / n, off: r.next(), h: [1, 0.7, 1.15][k], b: [0.8, 0.95, 0.62][k] };
  });
  const openAt = new Float32Array(73);
  for (let i = 0; i <= 72; i++) openAt[i] = built(i * 5) ? 0 : 1;
  for (let i = 0; i <= cols; i++) {
    // The last column is the first again.
    const deg = ((i % cols) / cols) * 360;
    // Higher where the park runs on, lower over the town; eased across the change.
    const j = deg / 5;
    const j0 = Math.floor(j) % 72;
    const open = openAt[j0] + (openAt[j0 + 1] - openAt[j0]) * smooth01(j - Math.floor(j));
    const base = lo + (hi - lo) * (0.5 * open + 0.5 * (0.5 + 0.5 * stand(deg)));
    let best = -Infinity;
    let bestH = 0;
    let bestRow = 0;
    const wp = 0.45 * warp(deg);
    for (let k = 0; k < 3; k++) {
      const rw = rows[k];
      const x = deg / rw.cell + rw.off + wp * (1 - 0.3 * k);
      const cIdx = Math.floor(x);
      // Crowns of uneven width, overlapping their neighbors, so they meet in notches, not steps.
      // A crown reaches at most a third of a cell past its own, so only the nearer neighbor counts.
      const other = x - cIdx < 0.5 ? cIdx - 1 : cIdx + 1;
      let e = -Infinity;
      let eh = 0;
      for (let pass = 0; pass < 2; pass++) {
        const ci = pass === 0 ? cIdx : other;
        const cw = ((ci % rw.n) + rw.n) % rw.n;
        const fl = 1.1 + 0.5 * cellHash(rw.seed + 1, cw);
        const t = (x - ci - 0.5) * 2 / fl;
        if (Math.abs(t) >= 1) continue;
        const hn = cellHash(rw.seed, cw);
        // Round crowns: as tall as about half their width.
        const ec = base * rw.b * (0.8 + 0.4 * hn) + (crown + rw.cell * 0.12 * fl) * rw.h * (0.45 + 0.55 * hn) * Math.sqrt(1 - t * t);
        if (ec > e) {
          e = ec;
          eh = hn;
        }
      }
      if (e > best) {
        best = e;
        bestH = eh;
        bestRow = k;
      }
    }
    if (best === -Infinity) best = base * 0.7;
    az[i] = (i / cols) * 360;
    // A ragged leafy edge.
    top[i] = best + 0.035 * crown * leaf(deg);
    const c = CROWNS[Math.floor(bestH * 997 + bestRow * 3) % CROWNS.length];
    const k = 0.85 + 0.3 * cellHash(rows[bestRow].seed + 2, Math.floor(bestH * 1e6));
    col[i * 4] = c[0] * k;
    col[i * 4 + 1] = c[1] * k;
    col[i * 4 + 2] = c[2] * k;
    col[i * 4 + 3] = 0.37;
  }
  return { kind: FAR_TREES, dist, az, top, col, col2 };
}

/* ───────────────────────────── Mountains ───────────────────────────── */

/** One mountain: long rounded shoulders rising to a craggy top, in degrees at infinity. */
export interface Massif {
  /** Center azimuth and half-width of the shoulders (degrees). */
  c: number;
  w: number;
  /** Summit elevation (degrees). */
  h: number;
  /** 0.2..0.4: how broad the top is (higher is a broader, heavier dome). */
  summit: number;
  /** -0.4..0.4: one flank steeper than the other. */
  skew: number;
  /** Crag height as a share of h. */
  crag: number;
}

/**
 * Elevation of one massif's smooth form at an azimuth (degrees), or -Infinity where it is not:
 * broad shoulders under a narrower summit, one flank steeper than the other. Crags come after.
 */
export function massifAt(m: Massif, deg: number): number {
  let dx = deg - m.c;
  dx -= 360 * Math.round(dx / 360);
  if (Math.abs(dx) > m.w * 2.2) return -Infinity;
  const x = Math.abs((dx / m.w) * (dx > 0 ? 1 + m.skew : 1 - m.skew));
  // A heavy convex body that steepens down its flanks, a top standing a little proud of it,
  // then long low tails into the moor.
  const body = x < 1 ? Math.pow(1 - Math.pow(x, 2.2 + m.summit * 4), 1.2) : 0;
  return m.h * (0.8 * body + 0.08 * Math.exp(-(x * x) / 0.05) + 0.12 * Math.exp(-2.2 * x * x));
}

export interface MoorLayer {
  dist: number;
  /** Column azimuths and tops (degrees), and the same without crags, for facing. */
  az: Float32Array;
  top: Float32Array;
  smooth: Float32Array;
  /** Loch surface (degrees) per column, -1 where there is none. */
  loch: Float32Array;
  massifs: Massif[];
}

export interface Moor {
  /** Far first. */
  items: FarItem[];
  layers: MoorLayer[];
  lochs: { az: number; half: number; level: number }[];
}

/** Columns per step of a mountain layer's smooth form. */
const ENVELOPE_STEP = 5;

/** Heather over peat (linear), a little greener far off where grass and moss take over. */
const HEATHER: Rgb[] = [[0.08, 0.054, 0.04], [0.078, 0.056, 0.04], [0.078, 0.062, 0.046]];

/**
 * Bare mountains in layers: a far range pale with distance, the main range of big rounded
 * mountains with craggy tops in a few directions, and low heather hills in front, opening into a
 * glen where a long loch lies.
 */
export function makeMoor(rng: Rng): Moor {
  const lochs: Moor['lochs'] = [];
  const lr = rng.fork('lochs');
  const nLoch = lr.next() < 0.7 ? 1 + (lr.next() < 0.25 ? 1 : 0) : 0;
  for (let k = 0; k < nLoch; k++) {
    const az = k === 0 ? lr.range(0, 360) : lochs[0].az + 180 + lr.range(-60, 60);
    lochs.push({ az: ((az % 360) + 360) % 360, half: lr.range(8, 17), level: lr.range(0.4, 0.6) });
  }
  // 1 inside a glen, easing to 0 on its flanks.
  const glen = (deg: number) => {
    let g = 0;
    for (const l of lochs) g = Math.max(g, 1 - smooth01((Math.abs(degDelta(deg, l.az)) - (l.half - 2)) / 7));
    return g;
  };
  const lochAt = (deg: number) => {
    for (const l of lochs) if (Math.abs(degDelta(deg, l.az)) < l.half + 5) return l.level;
    return -1;
  };

  const massifs = (r: Rng, n: number, o: { hMin: number; hMax: number; wMin: number; wMax: number; crag: number; arcs?: { c: number; spread: number }[] }) => {
    const out: Massif[] = [];
    for (let i = 0; i < n; i++) {
      const arc = o.arcs ? o.arcs[i % o.arcs.length] : null;
      const c = arc ? arc.c + r.range(-1, 1) * arc.spread : ((i + r.range(0.1, 0.9)) / n) * 360;
      out.push({ c, w: r.range(o.wMin, o.wMax), h: r.range(o.hMin, o.hMax), summit: r.range(0.22, 0.4), skew: r.range(-0.4, 0.4), crag: o.crag * r.range(0.6, 1.3) });
    }
    return out;
  };
  const layer = (r: Rng, cols: number, dist: number, ms: Massif[], base: [number, number], shape: (deg: number, el: number) => number): MoorLayer => {
    const low = loopNoise(r.fork('low'), 14);
    const mid = loopNoise(r.fork('mid'), 70);
    const wob = loopNoise(r.fork('wob'), 160);
    const mid2 = loopNoise(r.fork('mid2'), 120);
    const c1 = loopNoise(r.fork('c1'), 900);
    const c2 = loopNoise(r.fork('c2'), 2600);
    const az = new Float32Array(cols + 1);
    const top = new Float32Array(cols + 1);
    const smoothTop = new Float32Array(cols + 1);
    const loch = new Float32Array(cols + 1);
    const es = new Float64Array(ms.length);
    const k = 0.25;
    // The smooth form changes over degrees, not columns: work it out on a coarser step and run a
    // line between, then add the crags column by column. A hole load builds thousands of columns.
    // Every value by azimuth closes on itself: the last step and column are the first again.
    const nC = Math.max(2, Math.round(cols / ENVELOPE_STEP));
    const env = new Float32Array(nC + 1);
    const cragAmp = new Float32Array(nC + 1);
    for (let jc = 0; jc <= nC; jc++) {
      const deg = ((jc % nC) / nC) * 360;
      // The long moorland ridge everything stands on, then each mountain, joined in rounded cols.
      const ridge = base[0] + (base[1] - base[0]) * (0.5 + 0.5 * low(deg)) + 0.15 * (base[1] - base[0]) * mid(deg);
      let mx = ridge;
      let crag = 0;
      for (let q = 0; q < ms.length; q++) {
        const m = ms[q];
        const raw = massifAt(m, deg);
        // Shoulders swell and dip along their length, so no two flanks match.
        const e = raw === -Infinity ? raw : raw * (1 + 0.09 * wob(deg + q * 37) + 0.05 * mid2(deg + q * 53));
        es[q] = e;
        if (e > mx) mx = e;
        // Frost-broken crags, only near the tops.
        if (e > 0) crag = Math.max(crag, m.crag * m.h * (e / m.h) ** 3);
      }
      let sum = Math.exp((ridge - mx) / k);
      for (let q = 0; q < ms.length; q++) if (es[q] > mx - 6 * k) sum += Math.exp((es[q] - mx) / k);
      env[jc] = mx + k * Math.log(sum) - k * 0.35;
      cragAmp[jc] = crag;
    }
    for (let i = 0; i <= cols; i++) {
      const deg = ((i % cols) / cols) * 360;
      const x = (i / cols) * nC;
      const jc = Math.min(nC - 1, Math.floor(x));
      const f = x - jc;
      const sm = env[jc] + (env[jc + 1] - env[jc]) * f;
      const crag = cragAmp[jc] + (cragAmp[jc + 1] - cragAmp[jc]) * f;
      // Ridged noise: sharp crests and notches.
      const rough = 0.65 * (1 - Math.abs(c1(deg))) + 0.35 * (1 - Math.abs(c2(deg))) - 0.6;
      az[i] = (i / cols) * 360;
      smoothTop[i] = shape(deg, sm);
      top[i] = shape(deg, sm + crag * rough * 1.1);
      loch[i] = -1;
    }
    return { dist, az, top, smooth: smoothTop, loch, massifs: ms };
  };

  // The near hills first: the layers behind need to know where they stand.
  const nr = rng.fork('near');
  const near = layer(nr, 1536, 2500, massifs(nr, 9, { hMin: 0.9, hMax: 2.4, wMin: 7, wMax: 16, crag: 0.02 }), [0.2, 0.75], (deg, el) => {
    const g = glen(deg);
    return el * (1 - g) - 0.6 * g;
  });
  const mr = rng.fork('main');
  const arcs = Array.from({ length: 2 + (mr.next() < 0.4 ? 1 : 0) }, (_, i) => ({ c: mr.range(0, 360) + i * 120, spread: mr.range(18, 40) }));
  const mainForms = massifs(mr, 7 + mr.int(3), { hMin: 4.6, hMax: 7.0, wMin: 7, wMax: 15, crag: 0.06, arcs });
  // One mountain stands over the rest: the biggest 750 to 900 m above the moor.
  mainForms.reduce((a, b) => (b.h > a.h ? b : a)).h = mr.range(7.1, 7.8);
  const main = layer(mr, 3072, 6000, mainForms, [0.9, 2.6], (deg, el) => {
    const lv = lochAt(deg);
    // The far shore rises from the water; a glen's head runs lower than the range around it.
    return lv > 0 ? Math.max(el * (1 - 0.25 * glen(deg)), lv + 0.6) : el;
  });
  for (let i = 0; i < main.az.length; i++) main.loch[i] = lochAt(main.az[i]);
  // Swells, crags, and a glen's head move the top: scale the range so the biggest stands 730 to
  // 890 m above the moor at 6 km.
  const mainPeak = main.top.reduce((a, b) => Math.max(a, b), 0);
  const fit = Math.min(8.5, Math.max(7, mainPeak)) / mainPeak;
  if (fit !== 1) {
    for (let i = 0; i < main.top.length; i++) {
      main.top[i] *= fit;
      main.smooth[i] *= fit;
    }
  }
  const fr = rng.fork('far');
  const far = layer(fr, 1280, 11000, massifs(fr, 11, { hMin: 2.3, hMax: 4.3, wMin: 5, wMax: 11, crag: 0.05 }), [0.7, 1.7], (_deg, el) => el);

  const sample = (L: MoorLayer, deg: number) => {
    const n = L.az.length - 1;
    const x = ((((deg % 360) + 360) % 360) / 360) * n;
    const i = Math.min(n - 1, Math.floor(x));
    return L.top[i] + (L.top[i + 1] - L.top[i]) * (x - i);
  };
  const items: FarItem[] = [];
  const toStrip = (L: MoorLayer, front: MoorLayer[], alb: Rgb, seed: number): FarStrip => {
    const n = L.az.length;
    const col = new Float32Array(n * 4);
    const col2 = new Float32Array(n * 4);
    const step = 360 / (n - 1);
    const face = new Float32Array(n);
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, L.top[i]);
    // Facing from the smooth form over about a degree each way: crags must not flip it column by column.
    const w = Math.max(1, Math.round(1 / step));
    for (let i = 0; i < n; i++) {
      const prev = L.smooth[(i - w + (n - 1) * 2) % (n - 1)];
      const next = L.smooth[(i + w) % (n - 1)];
      col[i * 4] = alb[0];
      col[i * 4 + 1] = alb[1];
      col[i * 4 + 2] = alb[2];
      col[i * 4 + 3] = seed;
      // A flank rising toward higher azimuth faces back toward lower azimuth.
      face[i] = -(next - prev) / (2 * w * step);
      col2[i * 4 + 1] = L.loch[i];
      let fe = 0;
      for (const F of front) fe = Math.max(fe, sample(F, L.az[i]));
      col2[i * 4 + 2] = fe;
      col2[i * 4 + 3] = peak;
    }
    // Broad flanks turn gradually: average the facing over a few degrees more.
    const wf = Math.max(1, Math.round(2.5 / step));
    let acc = 0;
    for (let i = -wf; i <= wf; i++) acc += face[(i + (n - 1) * 2) % (n - 1)];
    for (let i = 0; i < n; i++) {
      col2[i * 4] = Math.max(-1, Math.min(1, (acc / (2 * wf + 1)) * 0.9));
      acc += face[(i + wf + 1) % (n - 1)] - face[(i - wf + (n - 1) * 2) % (n - 1)];
    }
    return { kind: FAR_HILL, dist: L.dist, az: L.az, top: L.top, col, col2 };
  };
  items.push({ strip: true, ...toStrip(far, [main, near], HEATHER[2], 0.31) });
  items.push({ strip: true, ...toStrip(main, [near], HEATHER[1], 0.57) });
  items.push({ strip: true, ...toStrip(near, [], HEATHER[0], 0.83) });
  return { items, layers: [far, main, near], lochs };
}
