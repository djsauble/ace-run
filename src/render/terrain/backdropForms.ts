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
