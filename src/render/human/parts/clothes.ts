/**
 * Tops, bottoms, and the hood (appearance.top, appearance.bottom), as real garments.
 *
 * Each garment is a shell grown from the body (clothes-shell.ts): the skin inside the garment's
 * edges, cut cleanly along them and moved off the body to where cloth hangs (clothes-drape.ts),
 * keeping the body's weights so it deforms with the skin through every throw. Shells split into
 * panels along real seams so patterns and weave follow the grain, and every open edge is rolled so
 * the cloth has thickness. Trims are their own small meshes (clothes-trim.ts): collars that stand
 * and fold, plackets and buttons, a hoodie's pouch, cords, and hood (clothes-hood.ts). The shader
 * (clothes-material.ts) draws weave, plaid and stripes, ribbing, stitching, and accent trims.
 *
 * The body under a garment is hidden (hide.ts) except a margin inside each opening, so skin shows
 * where you look into a sleeve or under a hem but never pokes through cloth. Garments are built on
 * a lightly blurred copy of the body (clothBody), so they skim nipples, ribs, and the spine.
 *
 * Socks are the shoes part's (shoes.ts models a crew sock with each shoe and picks its color); the
 * bottoms only make room for them: trousers break over the shoe, and a jogger's cuff stands off far
 * enough to cover the sock's top. No painted fallback remains here: if this part fails, the golfer
 * is drawn without clothes and the failure is logged by view.ts.
 */
import * as THREE from 'three';
import { createHideMask, hideWhere } from './hide';
import { createClothMaterial, KIND, PANEL, type ClothMaterialOptions } from './clothes-material';
import { buildHoodUp } from './clothes-hood';
import { headwearCover } from './headwear-fit';
import { appendSurf, buildButtons, buildCollar, buildCords, buildRoll, liftPatch, sampleLoop } from './clothes-trim';
import { blendWeights, boundaryLoops, surfCount, type Surf } from './clothes-mesh';
import {
  ARM_R, bottomFields, bottomSpec, C, clothBody, growShell, K, LEG_R, LimbDrape, limbUV, locate, measureBody, necklineY, rims, setCoords, split, topFields, topSpec, torsoUV, TorsoDrape,
  type BottomSpec, type ClothBody, type SurfPoint, type TopSpec,
} from './clothes-shell';
import { toCyl, type Cyl } from './clothes-drape';
import { extendLegs } from './clothes-legs';
import { createSkinnedMesh, skinnedGeometry } from './skinned';
import type { PartContext, PartResult } from './types';

type V3 = [number, number, number];

/** Debug: build times of the last few golfers, by stage (ms), for the debug scenes. */
export const clothesDebug: { times?: unknown[] } = {};

function lum(hex: string): number {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

/** Buttons: smooth, a little glossy, in the top's accent. */
function buttonMaterial(color: string): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({ color, roughness: 0.38, metalness: 0, clearcoat: 0.4, clearcoatRoughness: 0.3 });
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** A built garment surface: panels with cloth coordinates, ready for a geometry. */
interface Built {
  parts: Surf[];
}

interface TopBuild extends Built {
  /** The whole shell before it split into panels, its neckline loop, and the torso panels. */
  shell: Surf;
  neck: number[] | null;
  front: Surf;
  back: Surf;
}

function concat(list: Surf[]): Surf {
  const out: Surf = { k: K, pos: [], nrm: [], bones: [], wts: [], ch: [], index: [] };
  for (const s of list) {
    const off = surfCount(out);
    for (const x of s.pos) out.pos.push(x);
    for (const x of s.nrm) out.nrm.push(x);
    for (const x of s.bones) out.bones.push(x);
    for (const x of s.wts) out.wts.push(x);
    for (const x of s.ch) out.ch.push(x);
    for (const i of s.index) out.index.push(i + off);
  }
  return out;
}

function toGeometry(ctx: PartContext, s: Surf): THREE.BufferGeometry {
  const n = surfCount(s);
  const g = skinnedGeometry(ctx, {
    position: Float32Array.from(s.pos),
    normal: Float32Array.from(s.nrm),
    index: n > 65535 ? Uint32Array.from(s.index) : Uint16Array.from(s.index),
    bones: s.bones,
    weights: s.wts,
  });
  const cloth = new Float32Array(n * 2), edge = new Float32Array(n * 4), panel = new Float32Array(n), loose = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * K;
    cloth[i * 2] = s.ch[o + C.u];
    cloth[i * 2 + 1] = s.ch[o + C.v];
    for (let k = 0; k < 4; k++) edge[i * 4 + k] = Math.max(-0.05, Math.min(0.5, s.ch[o + C.e0 + k]));
    panel[i] = s.ch[o + C.panel];
    loose[i] = s.ch[o + C.loose];
  }
  g.setAttribute('aCloth', new THREE.BufferAttribute(cloth, 2));
  g.setAttribute('aEdge', new THREE.BufferAttribute(edge, 4));
  g.setAttribute('aPanel', new THREE.BufferAttribute(panel, 1));
  g.setAttribute('aLoose', new THREE.BufferAttribute(loose, 1));
  return g;
}

/* ───────────────────────────── Bottoms ───────────────────────────── */

interface BottomBuild extends Built {
  /** The bottoms' displacement at a body point, for layering the top over it. */
  offsetAt(p: V3, n: V3, arm: number, leg: number): number;
}

function legAxes(b: ClothBody): { o: [V3, V3]; d: [V3, V3]; ref: [V3, V3] } {
  return { o: b.hip, d: b.legDir, ref: [[0, 0, -1], [0, 0, -1]] };
}

function buildBottom(ctx: PartContext, b: ClothBody, spec: BottomSpec): BottomBuild {
  const H = b.H;
  const la = legAxes(b);
  const legs = new LimbDrape(ctx, la.o, la.d, la.ref, ctx.body.leg, 0.6, 0, b.ankleS + 0.06, b.hip[0][1] - b.crotchY + 0.02 * H, spec.taper, spec.round);
  const c: Cyl = { s: 0, r: 0, th: 0, ux: 0, uy: 0, uz: 0 };
  const f = [0, 0, 0, 0];
  const move = (p: V3, n: V3, arm: number, leg: number, out: V3): number => {
    bottomFields(spec, b, p[0], p[1], p[2], arm, f);
    let t = spec.thick + 0.0015 * smooth(0.05, 0.03, f[0]);
    // Joggers: a snug cuff, and the leg bunched above it.
    let extra = 0;
    const si = p[0] >= 0 ? 0 : 1;
    const D = legs.at(si, p[0], p[1], p[2], c);
    const wl = smooth(0.35, 0.85, leg);
    const below = smooth(b.hip[si][1] - b.crotchY - 0.01 * H, b.hip[si][1] - b.crotchY + 0.04 * H, c.s);
    let hang = Math.max(spec.ease * below, (D - c.r) * spec.loose) * wl;
    if (spec.style === 'joggers') {
      // The cuff hugs the ankle over a crew sock (the shoe's own), so it stands off a little.
      const cuff = smooth(0.06, 0.045, f[1]);
      // Snug, but spanning the hollow behind the ankle as a ribbed cuff does.
      hang = hang * (1 - cuff) + cuff * Math.max(0, legs.tables[si].span(c) - c.r) * wl;
      extra = 0.008 * smooth(0.05, 0.08, f[1]) * smooth(0.2, 0.1, f[1]) * wl;
      // A little more behind the ankle, where the sock's top rides up the Achilles and would prick
      // through the cuff's back seam as a white speck.
      t = spec.thick + (0.0075 + 0.0035 * smooth(0.2, 0.8, c.uz)) * cuff;
    }
    hang += extra;
    out[0] = n[0] * t + c.ux * hang;
    out[1] = n[1] * t + c.uy * hang;
    out[2] = n[2] * t + c.uz * hang;
    // The two legs never cross the midline into each other.
    const lim = Math.max(0.004 * H, Math.abs(p[0]) * 0.6);
    if (Math.abs(p[0] + out[0]) < lim && Math.abs(p[0]) >= lim) out[0] = Math.sign(p[0]) * lim - p[0];
    return hang;
  };
  const k = H / 1.8;
  const extend = spec.style === 'pants'
    ? (sf: Surf) => extendLegs(sf, b, legs, spec.cutS, {
      heelY: 0.028 * k, instepY: 0.06 * k, hemR: 0.057 * k, breakOut: 0.009 * k, rings: 6,
      footBone: [ctx.boneIndex('foot_R'), ctx.boneIndex('foot_L')],
    })
    : undefined;
  const s = growShell(ctx, (x, y, z, arm, _leg, out) => bottomFields(spec, b, x, y, z, arm, out), (p, n, ch, out) => move(p, n, ch[C.arm], ch[C.leg], out), 3, extend);
  const loops = boundaryLoops(s);
  const rim = rims(s, loops, 0.003);
  for (let i = 0; i < surfCount(rim); i++) {
    const x = rim.pos[i * 3], y = rim.pos[i * 3 + 1], z = rim.pos[i * 3 + 2];
    const [u, v] = y > b.crotchY + 0.02 * H ? torsoUV(b, z > b.z0)(x, y, z) : limbUV(legs, x >= 0 ? 0 : 1, LEG_R, 0)(x, y, z);
    rim.ch[i * K + C.u] = u;
    rim.ch[i * K + C.v] = v;
  }
  // Panels: pelvis (front, back) above the crotch, each leg below.
  const cut = b.crotchY + 0.025 * H;
  const [pelvis, legsS] = split(s, (i) => s.pos[i * 3 + 1] - cut);
  const [pf, pb] = split(pelvis, (i) => b.z0 - pelvis.pos[i * 3 + 2]);
  setCoords(pf, PANEL.pelvis, torsoUV(b, false));
  setCoords(pb, PANEL.back, torsoUV(b, true));
  const [lr, ll] = split(legsS, (i) => legsS.pos[i * 3]);
  const parts = [pf, pb, rim];
  for (const [side, ls] of [[0, lr], [1, ll]] as const) {
    const halves = split(ls, (i) => Math.sin(legs.cyl(side, ls.pos[i * 3], ls.pos[i * 3 + 1], ls.pos[i * 3 + 2], c).th));
    halves.forEach((half, h) => parts.push(setCoords(half, PANEL.leg, limbUV(legs, side, LEG_R, h === 0 ? 1 : -1))));
  }
  const tmp: V3 = [0, 0, 0];
  return {
    parts,
    offsetAt(p, n, arm, leg) {
      move(p, n, arm, leg, tmp);
      return tmp[0] * n[0] + tmp[1] * n[1] + tmp[2] * n[2];
    },
  };
}

/* ───────────────────────────── Tops ───────────────────────────── */

function armSeam(b: ClothBody, x: number, y: number): number {
  const H = b.H;
  const si = x >= 0 ? 0 : 1, sg = x >= 0 ? 1 : -1;
  const sho = b.sho[si];
  // A line from the shoulder point to the armpit, in the frontal plane; positive on the arm side.
  const tx = sho[0] + sg * 0.012 * H, ty = sho[1] + 0.022 * H;
  const px = sho[0] - sg * 0.02 * H, py = b.pitY - 0.004 * H;
  const lx = tx - px, ly = ty - py;
  const l = Math.hypot(lx, ly);
  const nx = (sg * ly) / l, ny = (-sg * lx) / l;
  // Past the line, and outboard of the armpit: below it is the side of the torso, not the sleeve.
  return Math.min((x - px) * nx + (y - py) * ny, sg * (x - px));
}

function buildTop(ctx: PartContext, b: ClothBody, spec: TopSpec, under: BottomBuild | null): TopBuild {
  const H = b.H;
  const torso = new TorsoDrape(ctx, b, spec.taper, b.neck[1] + 0.03 * H);
  const ref: [V3, V3] = [[-b.armDir[0][1], b.armDir[0][0], 0], [b.armDir[1][1], -b.armDir[1][0], 0]];
  const sleeves = spec.sleeveEnd > 0
    ? new LimbDrape(ctx, b.sho, b.armDir, ref, ctx.body.arm, 0.75, -0.04, spec.sleeveEnd + 0.06, 0.035, spec.sleeveTaper, 0.35)
    : null;
  const c: Cyl = { s: 0, r: 0, th: 0, ux: 0, uy: 0, uz: 0 };
  const c2: Cyl = { s: 0, r: 0, th: 0, ux: 0, uy: 0, uz: 0 };
  const move = (p: V3, n: V3, ch: number[], out: V3): number => {
    const arm = ch[C.arm];
    const t = spec.thick;
    const wT = 1 - smooth(0.3, 0.8, arm);
    toCyl(torso.axis, p[0], p[1], p[2], c);
    // Under the arms the cloth keeps closer, or a lowered arm would sink into it.
    const sideK = 1 - 0.6 * Math.abs(Math.sin(c.th)) ** 2 * smooth(b.pitY - 0.12 * H, b.pitY - 0.02 * H, p[1]);
    // Hollows across a ring (the spine's groove, the cleavage) are spanned taut; only the fall
    // below a widest point is eased by how loose the garment is.
    const spanT = Math.max(0, torso.table.span(c) - c.r);
    const hangT = (spanT + Math.max(0, torso.table.at(c) - Math.max(c.r, torso.table.span(c))) * spec.loose) * wT * sideK;
    let hangA = 0;
    if (sleeves) {
      const si = p[0] >= 0 ? 0 : 1;
      hangA = Math.max(0, sleeves.at(si, p[0], p[1], p[2], c2) - c2.r) * spec.sleeveLoose * smooth(0.3, 0.8, arm);
    }
    // Where the cloth stands off the skin it is thick along its own fall, not along the skin's
    // normal, which in a groove points across at the other wall.
    const kr = smooth(0, 0.01, hangT);
    const tx = n[0] * (1 - kr) + c.ux * kr, ty = n[1] * (1 - kr) + c.uy * kr, tz = n[2] * (1 - kr) + c.uz * kr;
    out[0] = tx * t + c.ux * hangT + c2.ux * hangA;
    out[1] = ty * t + c.uy * hangT + c2.uy * hangA;
    out[2] = tz * t + c.uz * hangT + c2.uz * hangA;
    if (under && p[1] < b.waistY + 0.1 * H) {
      // Over the bottoms wherever they overlap, by a little more than their own ease.
      const ob = under.offsetAt(p, n, arm, ch[C.leg]);
      const ot = out[0] * n[0] + out[1] * n[1] + out[2] * n[2];
      // The bottoms' own smoothing can grow them past this estimate, by up to about 9 mm at the hip
      // under a hoodie's hem band (they poked through it as dark specks), so keep a wider margin.
      const need = ob + 0.01 - ot;
      if (need > 0) {
        out[0] += n[0] * need; out[1] += n[1] * need; out[2] += n[2] * need;
      }
    }
    return hangT + hangA;
  };
  const s = growShell(ctx, (x, y, z, arm, _leg, out) => topFields(spec, b, x, y, z, arm, out), move);
  // Where the shirt spans the seat's cleft, its two sides would ride opposite buttocks and split
  // open as the legs part; there it takes most of its thigh weight from the pelvis instead. Away
  // from the cleft it keeps the skin's, so the hem moves with the hips over the bottoms.
  const thighs = new Set(['thigh', 'hipHelper', 'thighTwist1', 'thighFull'].flatMap((n) => [ctx.boneIndex(`${n}_R`), ctx.boneIndex(`${n}_L`)]));
  const pelvis = ctx.boneIndex('pelvis');
  const bb = [0, 0, 0, 0], ww = [0, 0, 0, 0];
  for (let i = 0; i < surfCount(s); i++) {
    const x = s.pos[i * 3], z = s.pos[i * 3 + 2];
    const f = 0.75 * smooth(0.045 * H, 0.015 * H, Math.abs(x)) * smooth(b.z0, b.z0 + 0.04 * H, z);
    if (f <= 0) continue;
    let moved = 0;
    for (let k = 0; k < 4; k++) if (thighs.has(s.bones[i * 4 + k])) moved += s.wts[i * 4 + k] * f;
    if (moved <= 0) continue;
    const b4 = s.bones.slice(i * 4, i * 4 + 4);
    const keep = s.wts.slice(i * 4, i * 4 + 4).map((w, k) => (thighs.has(b4[k]) ? w * (1 - f) : w));
    blendWeights([{ b: b4, w: keep, o: 0, f: 1 }, { b: [pelvis, 0, 0, 0], w: [moved, 0, 0, 0], o: 0, f: 1 }], bb, ww);
    for (let k = 0; k < 4; k++) {
      s.bones[i * 4 + k] = bb[k];
      s.wts[i * 4 + k] = ww[k];
    }
  }
  const loops = boundaryLoops(s);
  const rim = rims(s, loops, 0.0028);
  for (let i = 0; i < surfCount(rim); i++) {
    const x = rim.pos[i * 3], y = rim.pos[i * 3 + 1], z = rim.pos[i * 3 + 2];
    const arm = rim.ch[i * K + C.arm] > 0.5;
    const [u, v] = arm && sleeves ? limbUV(sleeves, x >= 0 ? 0 : 1, ARM_R, 0)(x, y, z) : torsoUV(b, z > b.z0)(x, y, z);
    rim.ch[i * K + C.u] = u;
    rim.ch[i * K + C.v] = v;
  }
  const parts: Surf[] = [rim];
  const [sl, tor] = sleeves ? split(s, (i) => armSeam(b, s.pos[i * 3], s.pos[i * 3 + 1])) : [null, s];
  const [tf, tb] = split(tor, (i) => b.z0 - tor.pos[i * 3 + 2]);
  const arcUV = (back: boolean) => (x: number, y: number, z: number): [number, number] => [torso.table.arc(toCyl(torso.axis, x, y, z, c), back), y];
  parts.push(setCoords(tf, PANEL.torso, arcUV(false)), setCoords(tb, PANEL.back, arcUV(true)));
  if (sl && sleeves) {
    const [sr, sll] = split(sl, (i) => sl.pos[i * 3]);
    for (const [side, ss] of [[0, sr], [1, sll]] as const) {
      const halves = split(ss, (i) => Math.sin(sleeves.cyl(side, ss.pos[i * 3], ss.pos[i * 3 + 1], ss.pos[i * 3 + 2], c).th));
      halves.forEach((half, h) => parts.push(setCoords(half, PANEL.sleeve, limbUV(sleeves, side, ARM_R, h === 0 ? 1 : -1))));
    }
  }
  const neck = loops.find((l) => l.every((i) => Math.abs(s.ch[i * K + C.e0]) < 0.004)) ?? null;
  return { parts, shell: s, neck, front: tf, back: tb };
}

/** The shirt under an open collar: a short crew (or V) shell across the upper chest. */
function underFields(b: ClothBody, spec: TopSpec, vee: boolean) {
  return (x: number, y: number, z: number, arm: number, out: number[]) => {
    // Only what the open collar can show, so it never meets the shirt's shoulders.
    out[0] = necklineY(vee ? 'underV' : 'under', b, x, z) - y;
    out[1] = y - (spec.vBottom - 0.05 * b.H);
    out[2] = Math.min(0.45 - arm, 0.052 * b.H - Math.abs(x));
    out[3] = b.neck[2] + 0.03 * b.H - z;
  };
}

function buildUnder(ctx: PartContext, b: ClothBody, spec: TopSpec, vee: boolean): Built {
  const f = underFields(b, spec, vee);
  const s = growShell(ctx, (x, y, z, arm, _leg, out) => f(x, y, z, arm, out), (_p, n, _ch, out) => {
    out[0] = n[0] * 0.0028; out[1] = n[1] * 0.0028; out[2] = n[2] * 0.0028;
    return 0;
  }, 1);
  const rim = rims(s, boundaryLoops(s), 0.002);
  const [uf, ub] = split(s, (i) => b.z0 - s.pos[i * 3 + 2]);
  setCoords(uf, PANEL.torso, torsoUV(b, false));
  setCoords(ub, PANEL.back, torsoUV(b, true));
  setCoords(rim, PANEL.rim, torsoUV(b, false));
  return { parts: [uf, ub, rim] };
}

/* ───────────────────────────── Hiding ───────────────────────────── */

function hideUnder(ctx: PartContext, mask: Uint8Array, fields: (x: number, y: number, z: number, arm: number, out: number[]) => void, margins: [number, number, number, number]): void {
  const { arm, nSkinned } = ctx.body;
  const pos = clothBody(ctx);
  const ok = new Uint8Array(nSkinned);
  const f = [0, 0, 0, 0];
  for (let v = 0; v < ctx.body.nBody; v++) {
    fields(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], arm[v], f);
    ok[v] = f[0] > margins[0] && f[1] > margins[1] && f[2] > margins[2] && f[3] > margins[3] ? 1 : 0;
  }
  hideWhere(ctx, mask, (a, b, c) => !!(ok[a] && ok[b] && ok[c]));
}

/* ───────────────────────────── The part ───────────────────────────── */

export function buildClothes(ctx: PartContext): PartResult {
  const t0 = performance.now();
  const lap: Record<string, number> = {};
  let tl = t0;
  const mark = (k: string) => {
    const t = performance.now();
    lap[k] = Math.round((t - tl) * 10) / 10;
    tl = t;
  };
  const { app } = ctx;
  const b = measureBody(ctx);
  clothBody(ctx);
  mark('measure');
  const H = b.H;
  const meshes: THREE.Mesh[] = [];
  const hide = createHideMask(ctx);
  const seed = (ctx.def.id.length * 7.31) % 10;

  const bs = bottomSpec(app.bottom.style, b);
  const bottom = buildBottom(ctx, b, bs);
  mark('bottomShell');
  const bottomMat = createClothMaterial({ kind: KIND[app.bottom.style], color: app.bottom.color, H, neckY: bs.waistY, waistY: b.crotchY + 0.06 * H, fold: 0.7, seed });
  meshes.push(createSkinnedMesh(ctx, toGeometry(ctx, concat(bottom.parts)), bottomMat, { name: 'bottom' }));
  hideUnder(ctx, hide, (x, y, z, arm, out) => bottomFields(bs, b, x, y, z, arm, out), [0.025, 0.035, 0, 0]);

  mark('bottomMesh');
  const ts = topSpec(app.top.style, b);
  const top = buildTop(ctx, b, ts, bottom);
  mark('topShell');
  const style = app.top.style;
  const cloth = (kind: number, color: string, extra: Partial<ClothMaterialOptions> = {}) => createClothMaterial({
    kind, color, accent: app.top.accent, pattern: app.top.pattern, patternColor: app.top.patternColor,
    H, neckY: b.neck[1], vBottom: ts.vBottom, fold: 1, seed: seed + 1, z0: b.z0, pitY: b.pitY, ...extra,
  });
  const add = (name: string, surf: Surf, mat: THREE.Material) => {
    if (surf.index.length) meshes.push(createSkinnedMesh(ctx, toGeometry(ctx, surf), mat, { name }));
  };
  add('top', concat(top.parts), cloth(KIND[style], app.top.color));
  hideUnder(ctx, hide, (x, y, z, arm, out) => topFields(ts, b, x, y, z, arm, out), [0.012, 0.045, 0.035, 0.02]);

  // Trims are extras: if one fails, the garment still stands.
  const trim = (what: string, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      console.error(`clothes trim ${what} failed for ${ctx.def.id}`, err);
    }
  };
  const k = H / 1.8;
  const headBone = ctx.boneIndex('neck');
  const frontNeckY = necklineY(style, b, 0, b.neck[2] - 0.06 * H);
  if (style === 'polo' && top.neck) {
    trim('polo collar', () => {
      add('collar', buildCollar(top.shell, top.neck!, { from: 0.03, to: 0.97, stand: 0.022 * k, fall: 0.016 * k, spread: 0.02 * k, point: 0.02 * k, pointSpread: 0.012 * k, hug: 0.002, headBone, rows: 10 }),
        cloth(KIND.band, app.top.color, { pattern: 'solid' }));
    });
    trim('polo buttons', () => {
      const pts = [0.022, 0.05].map((d) => locate(top.front, 0, frontNeckY - d * k)).filter((p): p is SurfPoint => !!p);
      add('buttons', buildButtons(pts, 0.0048 * k, 0.0018), buttonMaterial(app.top.accent));
    });
  }
  if (style === 'buttonUp') {
    if (top.neck) {
      trim('shirt collar', () => {
        const { pts } = sampleLoop(top.shell, top.neck!, 72);
        // The collar covers the loop where it rounds the neck, not the open V below it.
        const vTop = b.neck[1] - 0.02 * H;
        const up = pts.map((q) => q.p[1] > vTop);
        let from = up.indexOf(true), to = up.lastIndexOf(true);
        if (from < 0) [from, to] = [6, 66];
        add('collar', buildCollar(top.shell, top.neck!, { from: (from - 1) / 72, to: (to + 1) / 72, stand: 0.03 * k, fall: 0.012 * k, spread: 0.016 * k, point: 0.05 * k, pointSpread: 0.014 * k, hug: 0.002, headBone, rows: 12 }),
          cloth(KIND.collar, app.top.color));
      });
    }
    trim('shirt buttons', () => {
      const list: SurfPoint[] = [];
      for (let y = ts.vBottom - 0.012 * k; y > ts.hemY + 0.05 * k; y -= 0.085 * k) {
        const p = locate(top.front, 0, y);
        if (p) list.push(p);
      }
      add('buttons', buildButtons(list, 0.0052 * k, 0.0016), buttonMaterial(app.top.accent));
    });
    trim('undershirt', () => {
      const vee = lum(app.top.under ?? app.top.color) > 0.6;
      const under = buildUnder(ctx, b, ts, vee);
      add('undershirt', concat(under.parts), createClothMaterial({ kind: KIND.under, color: app.top.under ?? app.top.color, H, neckY: b.neck[1], fold: 0.3, seed: seed + 2 }));
      hideUnder(ctx, hide, (x, y, z, arm, out) => underFields(b, ts, vee)(x, y, z, arm, out), [0.012, 0.02, 0.0, 0]);
    });
  }
  if (style === 'hoodie') {
    trim('hoodie pocket', () => {
      const vBot = ts.hemY + 0.068 * k, vTop = vBot + 0.165 * k;
      const f = (u: number, v: number) => {
        const t = Math.max(0, Math.min(1, (v - vBot) / (vTop - vBot)));
        const w = 0.13 * k - 0.045 * k * t * t;
        return Math.min(v - vBot, vTop - v, w - Math.abs(u));
      };
      add('pocket', liftPatch(top.front, f, (d) => 0.0035 + 0.004 * smooth(0, 0.04, d), 0.003), cloth(KIND.pocket, app.top.color));
    });
    if (!app.top.hoodUp) {
      trim('hood', () => {
        // Lying down: a folded pouch over the upper back, its opening rolled round the neck. Soft as
        // a cushion of cloth: corners rounded (a smooth min of the edges), the fold rising gently
        // over several centimeters, on a finer mesh than the body's; a flat slab on the body's own
        // triangles with steep sides read as blocky.
        const neckV = b.neck[1] + 0.02 * H, vBot = b.neck[1] - 0.27 * k;
        const R = 0.025 * k;
        const smin = (x: number, y: number) => {
          const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (y - x)) / R));
          return y + (x - y) * h - R * h * (1 - h);
        };
        const f = (u: number, v: number) => {
          const t = Math.max(0, Math.min(1, (v - vBot) / (0.16 * k)));
          return smin(smin(0.15 * k * Math.sqrt(t) - Math.abs(u), v - vBot), neckV - v);
        };
        const lift = (d: number, v: number, up: number) => {
          const e = smooth(0, 1, d / (0.05 * k));
          // Thin where it lies over the tops of the shoulders, so it drapes there instead of standing as a shelf.
          const over = 1 - 0.75 * smooth(0.25, 0.75, up);
          return 0.003 + 0.026 * k * Math.sqrt(1 - (1 - e) * (1 - e)) * (0.35 + 0.65 * smooth(vBot, b.neck[1] - 0.02 * H, v)) * over;
        };
        const hood = liftPatch(top.back, f, lift, 0.004, 1);
        if (top.neck) appendSurf(hood, buildRoll(top.shell, top.neck, 0.13, 0.87, (t) => (0.007 + 0.016 * Math.sin(Math.PI * t) ** 0.7) * k));
        add('hood', hood, cloth(KIND.hood, app.top.color));
      });
    }
    if (app.top.hoodUp && top.neck) {
      trim('hood up', () => {
        const big = ['afro', 'curly', 'bun'].includes(app.hair.style) ? 0.03 : ['long', 'medium', 'braids', 'ponytail'].includes(app.hair.style) ? 0.008 : 0;
        const clearance = (app.headwear.style === 'beanie' ? 0.026 : app.headwear.style === 'none' || app.headwear.style === 'headband' ? 0.014 : 0.03) * ctx.head.frame.scale + big;
        // The front comes in snug below a hat's lower edge at the temple (or the brow, bare-headed).
        const fr = ctx.head.frame;
        const eye = fr.eyeL.clone().add(fr.eyeR).multiplyScalar(0.5);
        const hat = headwearCover(ctx);
        const temple = (sx: number) => hat ? hat.bandY(eye.x + sx * fr.halfWidth * 0.9, eye.z + 0.03 * fr.scale) : eye.y + 0.02 * fr.scale;
        const snugTop = Math.min(temple(1), temple(-1));
        add('hood', buildHoodUp(ctx, b, top.shell, top.neck!, { clearance, snugTop }), cloth(KIND.hood, app.top.color));
      });
    }
    trim('cords', () => {
      add('cords', buildCords(top.front, [-0.026 * k, 0.026 * k], frontNeckY - 0.004, frontNeckY - 0.2 * k, 0.0026), cloth(KIND.cord, app.top.accent, { pattern: 'solid', fold: 0 }));
    });
  }

  mark('trims');
  const times = (clothesDebug.times ??= []) as unknown[];
  times.push({ id: ctx.def.id, total: Math.round(performance.now() - t0), ...lap });
  if (times.length > 32) times.shift();
  return {
    objects: meshes,
    hide,
    dispose() {
      for (const m of meshes) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    },
  };
}
