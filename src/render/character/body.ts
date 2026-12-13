/**
 * The dressed body as one signed distance field: skin primitives, shoes, and garment offsets that push
 * the surface out where clothes cover it. Also the skin-weight chains and the per-vertex data the
 * body shader reads (garment fields, face UVs, ambient occlusion).
 */
import type { BottomStyle, GolferAppearance, TopStyle } from '../../core/types';
import { createRng, hashSeed } from '../../core/rng';
import { bi, FINGERS, type Rig, type V3, v3 } from './rig';
import { axesFromY, Ellipsoid, FieldPrim, Prim, RoundBox, RoundCone, Shape, type Zone } from './sdf';

const { add, sub, mul, norm } = v3;

/* ───────────────────────────── Garments ───────────────────────────── */

export interface Garments {
  top: TopStyle;
  bottom: BottomStyle;
  /** Meters along the arm from the shoulder joint where the sleeve ends; <0 for sleeveless. */
  sleeveEnd: number;
  topHemY: number;
  waistY: number;
  /** Meters along the leg from the hip joint where the bottoms end. */
  legHem: number;
  /** Meters along the leg from the hip joint where the sock starts. */
  sockTop: number;
  topThick: number;
  neckBase: V3;
  /** Cached joints so field evaluation never looks bones up by name. Index 0 is right, 1 left. */
  sho: [V3, V3];
  armDir: [V3, V3];
  hip: [V3, V3];
  legDir: [V3, V3];
  pelvisY: number;
}

export function garmentsFor(rig: Rig): Garments {
  const a = rig.app;
  const H = rig.H;
  const top = a.top.style;
  const sleeve: Record<TopStyle, number> = {
    tee: 0.5 * rig.upperArm,
    polo: 0.52 * rig.upperArm,
    jersey: 0.56 * rig.upperArm,
    longSleeve: rig.upperArm + rig.forearm * 0.96,
    buttonUp: rig.upperArm + rig.forearm * 0.97,
    hoodie: rig.upperArm + rig.forearm * 0.95,
    tank: -1,
  };
  const thick: Record<TopStyle, number> = { tee: 0.007, polo: 0.008, jersey: 0.01, longSleeve: 0.006, buttonUp: 0.008, hoodie: 0.014, tank: 0.005 };
  const legHem = a.bottom.style === 'shorts' ? 0.8 * rig.thigh : rig.thigh + rig.shin * 0.985;
  return {
    top,
    bottom: a.bottom.style,
    sleeveEnd: sleeve[top],
    // A button-up hangs untucked, a little longer than a tee.
    topHemY: rig.sole + H * (top === 'hoodie' ? 0.488 : top === 'buttonUp' ? 0.486 : top === 'tank' ? 0.5 : 0.493),
    waistY: rig.sole + H * 0.575,
    legHem,
    sockTop: rig.thigh + rig.shin - 0.085 * H,
    topThick: thick[top],
    neckBase: [0, rig.neckBaseY, 0.012 * H],
    sho: [rig.bind[bi('upperarm_R')], rig.bind[bi('upperarm_L')]],
    armDir: [rig.armDirR, [-rig.armDirR[0], rig.armDirR[1], rig.armDirR[2]]],
    hip: [rig.bind[bi('thigh_R')], rig.bind[bi('thigh_L')]],
    legDir: [norm(sub(rig.bind[bi('foot_R')], rig.bind[bi('thigh_R')])), norm(sub(rig.bind[bi('foot_L')], rig.bind[bi('thigh_L')]))],
    pelvisY: rig.bind[bi('pelvis')][1],
  };
}

/* ───────────────────────────── Chains ───────────────────────────── */

export type ChainKind = 'torso' | 'neck' | 'head' | 'arm' | 'hand' | 'finger' | 'leg' | 'foot';

export interface Chain {
  kind: ChainKind;
  side: 1 | -1 | 0;
  /** Polyline for projection (arm, leg, finger, neck). */
  pts: V3[];
  /** (polyline parameter, bone index) stations; weights interpolate linearly between them. */
  stations: [number, number][];
  /** Bones a chain needs by role (clavicles for the torso; foot, toe, shin for shoes). */
  ids?: number[];
}

export interface BodyShape {
  shape: Shape;
  chains: Chain[];
  garments: Garments;
  /** Region tests: >= 0 inside. */
  headCutY: number;
  wristR: V3;
  wristL: V3;
  handAxisR: V3;
  handAxisL: V3;
  /** Bounds for each region's mesher. */
  bounds: { body: [V3, V3]; head: [V3, V3]; handR: [V3, V3]; handL: [V3, V3] };
  softness: number;
  /** Eye center offset from the midline, canonical head space. */
  eyeX: number;
  /** Height of the nostrils as seen from the front, canonical head space. */
  noseY: number;
}

const SIDE_SUFFIX = (s: number) => (s > 0 ? 'R' : 'L');

/** Polyline projection: returns segment index + local t, extended past the ends. */
export function projectPolyline(pts: V3[], x: number, y: number, z: number): { s: number; dist: number } {
  let best = Infinity;
  let bestS = 0;
  const n = pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[i + 1];
    const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
    const px = x - a[0], py = y - a[1], pz = z - a[2];
    const l2 = bx * bx + by * by + bz * bz;
    let t = (px * bx + py * by + pz * bz) / l2;
    const lo = i === 0 ? -0.6 : 0;
    const hi = i === n - 1 ? 1.6 : 1;
    t = Math.max(lo, Math.min(hi, t));
    const dx = px - bx * t, dy = py - by * t, dz = pz - bz * t;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < best) {
      best = d;
      bestS = i + t;
    }
  }
  return { s: bestS, dist: Math.sqrt(best) };
}

function stationWeights(st: [number, number][], s: number, scale: number, out: Map<number, number>): void {
  if (s <= st[0][0]) {
    out.set(st[0][1], (out.get(st[0][1]) ?? 0) + scale);
    return;
  }
  for (let i = 0; i < st.length - 1; i++) {
    const [s0, b0] = st[i];
    const [s1, b1] = st[i + 1];
    if (s <= s1) {
      let t = (s - s0) / (s1 - s0);
      t = t * t * (3 - 2 * t);
      out.set(b0, (out.get(b0) ?? 0) + scale * (1 - t));
      out.set(b1, (out.get(b1) ?? 0) + scale * t);
      return;
    }
  }
  const last = st[st.length - 1][1];
  out.set(last, (out.get(last) ?? 0) + scale);
}

/* ───────────────────────────── Builder ───────────────────────────── */

export function buildBodyShape(rig: Rig, seedId: string): BodyShape {
  const a = rig.app;
  const H = rig.H;
  const b = rig.bind;
  const P = (n: string) => b[bi(n)];
  const y = (f: number) => f * H + rig.sole;
  const g = garmentsFor(rig);
  // An explicit frame wins over what chest alone suggests.
  const soft = a.frame === 'masc' ? 0 : a.frame === 'fem' ? Math.max(0.7, smooth(0.28, 0.45, a.chest)) : smooth(0.28, 0.45, a.chest);
  const rng = createRng(hashSeed('face', seedId));
  const vary = (amt: number) => 1 + (rng.next() * 2 - 1) * amt;

  const prims: Prim[] = [];
  const chains: Chain[] = [];
  const chainIndex = new Map<string, number>();
  const addChain = (key: string, c: Chain) => {
    chainIndex.set(key, chains.length);
    chains.push(c);
    return chains.length - 1;
  };
  const push = <T extends Prim>(p: T, zone: Zone, chain: number, k: number, side = 0): T => {
    p.zone = zone;
    p.chain = chain;
    p.k = k;
    p.side = side;
    prims.push(p);
    return p;
  };

  const bd = a.build, mu = a.muscle, sh = a.shoulders, hp = a.hips, ch = a.chest;

  // Torso chain: weights by height between spine bones, and toward the clavicles near the shoulders.
  const torsoStations: [number, number][] = [
    [y(0.53), bi('pelvis')],
    [y(0.585), bi('pelvis')],
    [y(0.635), bi('spine1')],
    [y(0.7), bi('spine2')],
    [y(0.765), bi('spine3')],
    [y(0.83), bi('neck')],
  ];
  const torso = addChain('torso', { kind: 'torso', side: 0, pts: [], stations: torsoStations, ids: [bi('clavicle_R'), bi('clavicle_L'), bi('upperarm_R'), bi('upperarm_L')] });
  const neckC = addChain('neck', {
    kind: 'neck', side: 0, pts: [P('neck'), P('head')],
    stations: [[-0.5, bi('spine3')], [0.15, bi('neck')], [0.7, bi('neck')], [1.15, bi('head')]],
  });
  const headC = addChain('head', { kind: 'head', side: 0, pts: [], stations: [[0, bi('head')]], ids: [bi('head')] });

  /* Torso */
  const k1 = 0.03 * H;
  const pelvisW = (0.07 + 0.02 * hp + 0.012 * bd + 0.012 * soft) * H;
  push(new Ellipsoid([0, y(0.535), 0.004 * H], [pelvisW, 0.062 * H, (0.058 + 0.012 * bd) * H]), 'torso', torso, 0);
  push(new Ellipsoid([0, y(0.6), 0.004 * H], [(0.07 + 0.028 * bd + 0.006 * hp) * H, 0.06 * H, (0.05 + 0.03 * bd) * H]), 'torso', torso, k1);
  if (bd > 0.35) {
    const bb = (bd - 0.35) / 0.65;
    push(new Ellipsoid([0, y(0.59), (-0.012 - 0.02 * bb) * H], [(0.055 + 0.02 * bb) * H, 0.05 * H, (0.035 + 0.02 * bb) * H]), 'torso', torso, k1);
  }
  const ribW = (0.079 + 0.012 * sh + 0.012 * bd + 0.006 * mu - 0.006 * soft) * H;
  push(new Ellipsoid([0, y(0.685), 0.008 * H], [ribW, 0.078 * H, (0.057 + 0.01 * bd) * H]), 'torso', torso, k1);
  const chestW = (0.08 + 0.022 * sh + 0.01 * mu - 0.008 * soft) * H;
  push(new Ellipsoid([0, y(0.755), 0.01 * H], [chestW, 0.05 * H, (0.052 + 0.006 * mu) * H]), 'torso', torso, k1);
  // Lats give an athletic back its taper.
  for (const s of [1, -1]) {
    push(new Ellipsoid([s * 0.055 * H, y(0.715), 0.024 * H], [(0.038 + 0.012 * mu) * H, 0.07 * H, 0.03 * H]), 'torso', torso, k1, s);
  }
  // Glutes.
  for (const s of [1, -1]) {
    push(new Ellipsoid([s * 0.04 * H, y(0.505), 0.028 * H], [(0.044 + 0.01 * hp + 0.006 * bd) * H, 0.055 * H, (0.04 + 0.008 * bd + 0.006 * soft) * H]), 'torso', torso, 0.02 * H, s);
  }
  // Chest: breasts with `chest`, pecs with muscle on flatter chests.
  for (const s of [1, -1]) {
    if (ch > 0.3) {
      const c = (ch - 0.3) / 0.7;
      push(new Ellipsoid([s * 0.046 * H, y(0.703), (-0.03 - 0.008 * c) * H], [(0.036 + 0.008 * c) * H, (0.03 + 0.008 * c) * H, (0.02 + 0.014 * c) * H]), 'torso', torso, 0.014 * H, s);
    } else {
      const m = 0.5 + 0.5 * mu;
      push(new Ellipsoid([s * 0.044 * H, y(0.752), -0.028 * H], [0.05 * H * m, 0.028 * H * m, 0.008 * H * m]), 'torso', torso, 0.03 * H, s);
    }
  }
  // Trapezius slope from neck to shoulder.
  for (const s of [1, -1]) {
    const sx = P(`upperarm_${SIDE_SUFFIX(s)}`)[0];
    push(new RoundCone([s * 0.024 * H, y(0.81), 0.017 * H], [sx * 0.84, y(0.797), 0.012 * H], (0.024 + 0.005 * mu) * H, 0.018 * H), 'torso', torso, 0.022 * H, s);
  }
  // Cloth hangs from the chest instead of hugging the waist: a soft volume the shirt drapes over.
  if (g.top !== 'tank') {
    const bust = ch > 0.3 ? (ch - 0.3) / 0.7 : 0;
    const loose = g.top === 'hoodie' ? 1.06 : g.top === 'jersey' ? 1.03 : 1.0;
    const drape = push(new Ellipsoid([0, y(0.64), (0.004 - 0.008 * bust) * H], [ribW * 0.97 * loose, 0.125 * H, (0.056 + 0.012 * bd + 0.014 * bust) * H * loose]), 'torso', torso, 0.04 * H);
    drape.tag = 2;
  }
  // Hoodie hood, bunched behind the neck. A raised hood is its own mesh (hood.ts).
  if (g.top === 'hoodie' && !a.top.hoodUp) {
    const hood = push(new Ellipsoid([0, y(0.818), 0.05 * H], [0.07 * H, 0.03 * H, 0.03 * H], axesFromY(0, 1, 0.5)), 'hood', torso, 0.02 * H);
    hood.tag = 1;
  }

  /* Neck */
  const neckR = (0.035 + 0.006 * mu + 0.004 * bd - 0.005 * soft) * H;
  push(new RoundCone([0, y(0.795), 0.014 * H], [0, y(0.885), 0.012 * H], neckR, neckR * 0.9), 'neck', neckC, 0.025 * H);

  /* Arms and hands */
  const fingerChains: Record<string, number> = {};
  for (const s of [1, -1] as const) {
    const S = SIDE_SUFFIX(s);
    const sho = P(`upperarm_${S}`), elb = P(`forearm_${S}`), wri = P(`hand_${S}`);
    const clav = P(`clavicle_${S}`);
    const armC = addChain(`arm${S}`, {
      kind: 'arm', side: s, pts: [clav, sho, elb, wri],
      stations: [
        [0.55, bi('spine3')],
        [0.8, bi(`clavicle_${S}`)],
        [1.0, bi(`shoulderHelper_${S}`)],
        [1.14, bi(`upperarm_${S}`)],
        [1.36, bi(`upperarmTwist1_${S}`)],
        [1.66, bi(`upperarmTwist2_${S}`)],
        [1.88, bi(`upperarmFull_${S}`)],
        [2.0, bi(`elbowHelper_${S}`)],
        [2.12, bi(`forearm_${S}`)],
        [2.36, bi(`forearmTwist1_${S}`)],
        [2.66, bi(`forearmTwist2_${S}`)],
        [2.94, bi(`forearmTwist3_${S}`)],
        [3.06, bi(`hand_${S}`)],
      ],
    });
    const ad = norm(sub(elb, sho));
    // Deltoid.
    push(new Ellipsoid(add(sho, [s * 0.004 * H, 0.0, 0]), [(0.023 + 0.005 * mu) * H, (0.03 + 0.004 * mu) * H, (0.025 + 0.004 * mu) * H], axesFromY(...ad)), 'upperArm', armC, 0.02 * H, s);
    const uaR1 = (0.023 + 0.005 * mu + 0.007 * bd - 0.003 * soft) * H;
    const uaR2 = (0.019 + 0.003 * bd) * H;
    push(new RoundCone(sho, elb, uaR1, uaR2), 'upperArm', armC, 0.02 * H, s);
    push(new Ellipsoid(add(sho, mul(ad, rig.upperArm * 0.45)), [(0.02 + 0.007 * mu + 0.006 * bd) * H, 0.06 * H, (0.021 + 0.006 * mu + 0.006 * bd) * H], axesFromY(...ad)), 'upperArm', armC, 0.015 * H, s);
    const faR1 = (0.02 + 0.004 * mu + 0.003 * bd) * H;
    const faR2 = 0.0128 * H;
    push(new RoundCone(elb, wri, faR1, faR2), 'forearm', armC, 0.012 * H, s);
    // Forearm muscle mass sits on the thumb side near the elbow.
    const T = s > 0 ? rig.handT : ([rig.handT[0] * -1, rig.handT[1], rig.handT[2]] as V3);
    const Pm = s > 0 ? rig.handP : ([-rig.handP[0], rig.handP[1], rig.handP[2]] as V3);
    push(new Ellipsoid(add(add(elb, mul(ad, rig.forearm * 0.3)), mul(T, 0.004 * H)), [(0.021 + 0.004 * mu) * H, 0.055 * H, (0.018 + 0.003 * mu) * H], axesFromY(ad[0], ad[1], ad[2], T[0], T[1], T[2])), 'forearm', armC, 0.012 * H, s);

    // Hand.
    const A = ad;
    const L = rig.handLen;
    const handC = addChain(`hand${S}`, {
      kind: 'hand', side: s, pts: [sub(wri, mul(A, L * 0.3)), wri, add(wri, mul(A, L * 0.4))],
      stations: [[0.6, bi(`forearmTwist3_${S}`)], [1.12, bi(`hand_${S}`)]],
    });
    const at = (aa: number, tt: number, pp: number): V3 => add(wri, add(mul(A, aa * L), add(mul(T, tt * L), mul(Pm, pp * L))));
    const handAxes = (): number[] => {
      // Rows: X = T, Y = A, Z = P.
      return [T[0], T[1], T[2], A[0], A[1], A[2], Pm[0], Pm[1], Pm[2]];
    };
    push(new RoundBox(at(0.28, 0.0, 0.0), [0.15 * L, 0.15 * L, 0.012 * L], 0.075 * L, handAxes()), 'hand', handC, 0.012, s);
    push(new Ellipsoid(at(0.03, 0.0, 0.0), [0.14 * L, 0.1 * L, 0.095 * L], handAxes()), 'hand', handC, 0.012, s);
    push(new Ellipsoid(at(0.2, 0.1, 0.05), [0.1 * L, 0.16 * L, 0.075 * L], handAxes()), 'hand', handC, 0.01, s);
    push(new Ellipsoid(at(0.24, -0.13, 0.035), [0.075 * L, 0.17 * L, 0.06 * L], handAxes()), 'hand', handC, 0.01, s);
    const fr = rig.fingersR;
    const mir = (p: V3): V3 => (s > 0 ? p : [-p[0], p[1], p[2]]);
    push(new RoundCone(mir(fr.index.joints[0]), mir(fr.pinky.joints[0]), 0.058 * L, 0.05 * L), 'hand', handC, 0.008, s);
    for (const f of FINGERS) {
      const fj = fr[f].joints.map(mir);
      const rr = fr[f].radii;
      const fc = addChain(`${f}${S}`, {
        kind: 'finger', side: s, pts: fj,
        stations: f === 'thumb'
          ? [[-0.25, bi(`hand_${S}`)], [0.3, bi(`thumb1_${S}`)], [0.88, bi(`thumb1_${S}`)], [1.12, bi(`thumb2_${S}`)], [1.88, bi(`thumb2_${S}`)], [2.12, bi(`thumb3_${S}`)]]
          : [[-0.12, bi(`hand_${S}`)], [0.14, bi(`${f}1_${S}`)], [0.9, bi(`${f}1_${S}`)], [1.1, bi(`${f}2_${S}`)], [1.9, bi(`${f}2_${S}`)], [2.1, bi(`${f}3_${S}`)]],
      });
      fingerChains[`${f}${S}`] = fc;
      for (let i = 0; i < 3; i++) {
        const p = push(new RoundCone(fj[i], fj[i + 1], rr[i], rr[i + 1]), 'finger', fc, i === 0 ? 0.008 : 0.001, s);
        p.tag = FINGERS.indexOf(f);
      }
    }
  }

  /* Legs and shoes */
  for (const s of [1, -1] as const) {
    const S = SIDE_SUFFIX(s);
    const hip = P(`thigh_${S}`), knee = P(`shin_${S}`), ankle = P(`foot_${S}`), ball = P(`toe_${S}`);
    const legC = addChain(`leg${S}`, {
      kind: 'leg', side: s, pts: [add(hip, [0, 0.06 * H, 0]), hip, knee, ankle],
      stations: [
        [0.4, bi('pelvis')],
        [1.0, bi(`hipHelper_${S}`)],
        [1.14, bi(`thigh_${S}`)],
        [1.5, bi(`thighTwist1_${S}`)],
        [1.88, bi(`thighFull_${S}`)],
        [2.0, bi(`kneeHelper_${S}`)],
        [2.12, bi(`shin_${S}`)],
        [2.5, bi(`shinTwist1_${S}`)],
        [2.9, bi(`shinTwist2_${S}`)],
        [3.06, bi(`foot_${S}`)],
      ],
    });
    const ld = norm(sub(knee, hip));
    const thR1 = (0.043 + 0.014 * bd + 0.006 * hp + 0.004 * mu + 0.004 * soft) * H;
    const thR2 = (0.029 + 0.005 * bd) * H;
    push(new RoundCone(add(hip, [s * 0.004 * H, 0.01 * H, 0.002 * H]), knee, thR1, thR2), 'thigh', legC, 0.02 * H, s);
    // Quads in front, hamstrings behind.
    push(new Ellipsoid(add(add(hip, mul(ld, rig.thigh * 0.42)), [s * 0.006 * H, 0, -0.01 * H]), [(0.031 + 0.007 * mu + 0.008 * bd) * H, 0.095 * H, (0.033 + 0.007 * mu + 0.007 * bd) * H], axesFromY(...ld)), 'thigh', legC, 0.02 * H, s);
    push(new Ellipsoid(add(knee, [0, 0.004 * H, -0.004 * H]), [0.03 * H, 0.032 * H, 0.03 * H]), 'thigh', legC, 0.015 * H, s);
    const sd = norm(sub(ankle, knee));
    push(new RoundCone(knee, ankle, (0.03 + 0.004 * bd) * H, 0.0175 * H), 'shin', legC, 0.012 * H, s);
    push(new Ellipsoid(add(add(knee, mul(sd, rig.shin * 0.3)), [s * -0.002 * H, 0, 0.013 * H]), [(0.028 + 0.006 * mu + 0.006 * bd) * H, 0.075 * H, (0.026 + 0.006 * mu) * H], axesFromY(...sd)), 'shin', legC, 0.015 * H, s);

    // Shoe: sole slab, heel and toe volumes, and a collar around the ankle. Trail shoes sit on a wider
    // sole; canvas shoes are lower and flatter at the toe; boots add a shaft up the ankle.
    const footC = addChain(`foot${S}`, { kind: 'foot', side: s, pts: [ankle, ball], stations: [], ids: [bi(`foot_${S}`), bi(`toe_${S}`), bi(`shinTwist2_${S}`)] });
    const fx = ankle[0] + s * 0.003 * H;
    const zHeel = ankle[2] + 0.04 * H, zToe = ankle[2] - 0.122 * H;
    const midZ = (zHeel + zToe) / 2, halfL = (zHeel - zToe) / 2;
    const style = a.shoes.style ?? 'runner';
    const wide = style === 'trail' || style === 'boot' ? 1.08 : 1;
    const low = style === 'canvas' ? 0.86 : 1;
    // The sole follows the foot's outline (a rounded toe and heel), not a box.
    const sx = 0.03 * H * wide + 0.004, sz = halfL - 0.012 * H + 0.004, sy = rig.sole * 0.5;
    const sole = push(new FieldPrim([fx, sy, midZ], Math.hypot(sx, sy, sz), (x, yy, z) => {
      const plan = (Math.pow(Math.abs((x - fx) / sx) ** 3 + Math.abs((z - midZ) / sz) ** 3, 1 / 3) - 1) * sx;
      const a = plan + 0.004, b = Math.abs(yy - sy) - sy + 0.004 + 0.002;
      return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - 0.004;
    }), 'foot', footC, 0.0, s);
    sole.tag = 1;
    push(new Ellipsoid([fx, rig.sole + 0.03 * H * low, ankle[2] + 0.012 * H], [0.03 * H, 0.034 * H * low, 0.033 * H]), 'foot', footC, 0.012 * H, s);
    push(new RoundCone([fx, rig.sole + 0.028 * H * low, ankle[2] + 0.005 * H], [fx + s * 0.004 * H, rig.sole + 0.014 * H * low, zToe + 0.026 * H], 0.031 * H * low, 0.02 * H * low), 'foot', footC, 0.012 * H, s);
    push(new Ellipsoid([fx + s * 0.005 * H, rig.sole + 0.016 * H * low, zToe + 0.035 * H], [0.033 * H * wide, 0.019 * H * low, 0.04 * H]), 'foot', footC, 0.01 * H, s);
    if (style === 'boot') {
      push(new RoundCone([fx, rig.sole + 0.03 * H, ankle[2] + 0.008 * H], [ankle[0] + s * 0.001 * H, rig.sole + 0.085 * H, ankle[2] + 0.006 * H], 0.036 * H, 0.032 * H), 'foot', footC, 0.014 * H, s);
    }
  }

  /* Head (canonical head space, scaled and placed) */
  const hs = rig.headScale;
  const ho = rig.headOrigin;
  const hp3 = (x: number, yy: number, z: number): V3 => [ho[0] + x * hs, ho[1] + yy * hs, ho[2] + z * hs];
  const hr = (r: number) => r * hs;
  const headPush = <T extends Prim>(p: T, k: number, sub = false): T => {
    p.sub = sub;
    return push(p, 'head', headC, hr(k));
  };
  const jawW = vary(0.06) * (1 - 0.09 * soft) * (1 + 0.04 * (bd - 0.5));
  const noseL = vary(0.1) * (1 - 0.06 * soft);
  const noseW = vary(0.1) * (1 - 0.08 * soft);
  const browS = (1 - 0.35 * soft) * vary(0.1);
  const lipF = (1 + 0.15 * soft) * vary(0.1);
  const cheek = vary(0.12);
  const eyeX = 0.031 * vary(0.035);
  headPush(new Ellipsoid(hp3(0, 0.026, 0.01), [hr(0.075), hr(0.093), hr(0.097)]), 0);
  headPush(new Ellipsoid(hp3(0, 0.042, -0.044), [hr(0.062), hr(0.052), hr(0.05)]), 0.03);
  headPush(new Ellipsoid(hp3(0, -0.026, -0.036), [hr(0.06 * (0.6 + 0.4 * jawW)), hr(0.068), hr(0.056)]), 0.03);
  for (const s of [1, -1]) {
    headPush(new Ellipsoid(hp3(s * 0.047, -0.014, -0.059), [hr(0.021 * cheek), hr(0.016), hr(0.019)]), 0.02);
    // Cheek fat fills the hollow under the cheekbone.
    headPush(new Ellipsoid(hp3(s * 0.039, -0.042, -0.064), [hr(0.022), hr(0.024), hr(0.02)]), 0.022);
    headPush(new RoundCone(hp3(s * 0.054 * jawW, -0.058 - 0.006 * soft, 0.004), hp3(s * 0.02 * jawW, -0.1, -0.07), hr(0.017), hr(0.0135)), 0.025);
  }
  headPush(new Ellipsoid(hp3(0, -0.102, -0.073), [hr((0.022 - 0.004 * soft) * jawW), hr(0.016), hr(0.016)]), 0.02);
  headPush(new Ellipsoid(hp3(0, -0.064, -0.074), [hr(0.034), hr(0.03), hr(0.025)]), 0.02);
  headPush(new RoundCone(hp3(-0.046, 0.021, -0.08), hp3(0.046, 0.021, -0.08), hr(0.011 * browS), hr(0.011 * browS)), 0.02);
  for (const s of [1, -1]) {
    headPush(new Ellipsoid(hp3(s * eyeX, 0.002, -0.093), [hr(0.017), hr(0.012), hr(0.013)]), 0.012, true);
  }
  for (const s of [1, -1]) {
    headPush(new Ellipsoid(hp3(s * eyeX, 0, -0.073), [hr(0.0122), hr(0.0122), hr(0.0122)]), 0.004);
  }
  headPush(new RoundCone(hp3(0, 0.008, -0.086), hp3(0, -0.034 * noseL, -0.087 - 0.019 * noseL), hr(0.0066 * noseW), hr(0.0085 * noseW)), 0.008);
  headPush(new Ellipsoid(hp3(0, -0.038 * noseL, -0.087 - 0.018 * noseL), [hr(0.0115 * noseW), hr(0.0105), hr(0.011)]), 0.006);
  for (const s of [1, -1]) {
    headPush(new Ellipsoid(hp3(s * 0.0135 * noseW, -0.042 * noseL, -0.096), [hr(0.0085 * noseW), hr(0.0075), hr(0.009)]), 0.006);
  }
  for (const s of [1, -1]) {
    headPush(new RoundCone(hp3(s * 0.023, -0.061, -0.09), hp3(0, -0.06, -0.0975), hr(0.0052 * lipF), hr(0.0068 * lipF)), 0.006);
    headPush(new RoundCone(hp3(s * 0.02, -0.0725, -0.089), hp3(0, -0.073, -0.095), hr(0.0058 * lipF), hr(0.0076 * lipF)), 0.006);
  }
  for (const s of [1, -1]) {
    const earAxes = rowsFromEuler(-0.18, s * 0.35, 0);
    headPush(new Ellipsoid(hp3(s * 0.073, -0.013, 0.012), [hr(0.011), hr(0.03), hr(0.019)], earAxes), 0.004);
    headPush(new Ellipsoid(hp3(s * 0.0815, -0.016, 0.01), [hr(0.0055), hr(0.016), hr(0.011)], earAxes), 0.004, true);
  }

  /* Garment offsets */
  for (const p of prims) {
    if (p.zone === 'head' || p.zone === 'hand' || p.zone === 'finger' || p.zone === 'foot') continue;
    const zone = p.zone;
    const side = p.side;
    p.offset = (x, yy, z) => garmentOffset(rig, g, zone, side, x, yy, z);
  }

  // Region boundaries.
  const headCutY = y(0.842);
  const wristR = P('hand_R'), wristL = P('hand_L');
  const axR = rig.armDirR;
  const axL: V3 = [-axR[0], axR[1], axR[2]];
  const L = rig.handLen;
  const handBox = (w: V3, ax: V3): [V3, V3] => {
    const tip = add(w, mul(ax, L * 1.15));
    const lo: V3 = [Math.min(w[0], tip[0]) - 0.07, Math.min(w[1], tip[1]) - 0.07, Math.min(w[2], tip[2]) - 0.07];
    const hi: V3 = [Math.max(w[0], tip[0]) + 0.07, Math.max(w[1], tip[1]) + 0.07, Math.max(w[2], tip[2]) + 0.07];
    return [lo, hi];
  };
  const reachX = Math.abs(wristR[0]) + 0.05;
  return {
    shape: new Shape(prims),
    chains,
    garments: g,
    headCutY,
    wristR, wristL, handAxisR: axR, handAxisL: axL,
    bounds: {
      body: [[-reachX, -0.01, -0.22 * H], [reachX, headCutY + 0.03, 0.16 * H]],
      head: [hp3(-0.13, -0.2, -0.14), hp3(0.13, 0.14, 0.13)],
      handR: handBox(wristR, axR),
      handL: handBox(wristL, axL),
    },
    softness: soft,
    eyeX,
    noseY: -0.045 * noseL,
  };
}

function rowsFromEuler(rx: number, ry: number, rz: number): number[] {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // Local-to-world R = Ry * Rx * Rz; world-to-local rows are R's columns.
  const r00 = cy * cz + sy * sx * sz, r01 = -cy * sz + sy * sx * cz, r02 = sy * cx;
  const r10 = cx * sz, r11 = cx * cz, r12 = -sx;
  const r20 = -sy * cz + cy * sx * sz, r21 = sy * sz + cy * sx * cz, r22 = cy * cx;
  return [r00, r10, r20, r01, r11, r21, r02, r12, r22];
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/* ───────────────────────────── Garment fields ───────────────────────────── */

/** Signed fields, positive inside: top, bottom, sock, shoe, and a shirt under an open collar. */
export interface Fields {
  top: number;
  bottom: number;
  sock: number;
  shoe: number;
  under: number;
}

/** Height of the neckline at a point's azimuth around the neck. */
function necklineY(rig: Rig, g: Garments, x: number, z: number): number {
  const H = rig.H;
  const nb = g.neckBase;
  const dx = x - nb[0], dz = z - nb[2];
  const r = Math.hypot(dx, dz) || 1;
  const front = Math.max(0, -dz / r);
  const base = nb[1];
  switch (g.top) {
    case 'jersey': {
      const v = Math.max(0, 1 - Math.abs(dx) / (0.042 * H)) * smooth(0, -0.02 * H, dz);
      return base + 0.002 * H - 0.012 * H * front * front - 0.05 * H * v;
    }
    case 'tank':
      return base - 0.006 * H - 0.034 * H * Math.pow(front, 1.6) - 0.01 * H * Math.max(0, dz / r);
    case 'hoodie':
      return base + 0.004 * H - 0.012 * H * front * front;
    case 'polo':
      return base + 0.006 * H - 0.012 * H * front * front;
    case 'buttonUp': {
      // An open collar: a deep V down to the first fastened button.
      const v = Math.max(0, 1 - Math.abs(dx) / (0.036 * H)) * smooth(0, -0.02 * H, dz);
      return base + 0.006 * H - 0.012 * H * front * front - 0.09 * H * v * v * (3 - 2 * v);
    }
    default:
      return base + 0.003 * H - 0.016 * H * front * front;
  }
}

/** The crew neck of a shirt worn under an open collar. */
function underNecklineY(rig: Rig, g: Garments, x: number, z: number): number {
  const H = rig.H;
  const nb = g.neckBase;
  const dx = x - nb[0], dz = z - nb[2];
  const r = Math.hypot(dx, dz) || 1;
  const front = Math.max(0, -dz / r);
  return nb[1] + 0.002 * H - 0.02 * H * front * front;
}

export function zoneFields(rig: Rig, g: Garments, zone: Zone, side: number, x: number, y: number, z: number, out: Fields): Fields {
  out.top = -0.05;
  out.bottom = -0.05;
  out.sock = -0.05;
  out.shoe = -0.05;
  out.under = -0.05;
  const si = side > 0 ? 0 : 1;
  switch (zone) {
    case 'hood':
      out.top = 0.05;
      return out;
    case 'torso':
    case 'neck': {
      let t = Math.min(necklineY(rig, g, x, z) - y, y - g.topHemY);
      if (g.top === 'tank') t = Math.min(t, armhole(rig, g, x, y, z));
      out.top = t;
      if (g.top === 'buttonUp') out.under = Math.min(underNecklineY(rig, g, x, z) - y, y - g.topHemY);
      out.bottom = g.waistY - y;
      if (zone === 'torso' && y < g.pelvisY) out.bottom = Math.max(out.bottom, 0.01);
      return out;
    }
    case 'upperArm':
    case 'forearm': {
      if (g.top === 'tank') {
        // Sleeveless: the arm is bare; the armhole edge lives on the torso.
        out.top = Math.min(armhole(rig, g, x, y, z), -0.004);
      } else {
        const sho = g.sho[si], ad = g.armDir[si];
        const s = (x - sho[0]) * ad[0] + (y - sho[1]) * ad[1] + (z - sho[2]) * ad[2];
        out.top = g.sleeveEnd - s;
      }
      return out;
    }
    case 'thigh':
    case 'shin': {
      const hip = g.hip[si], ld = g.legDir[si];
      const s = (x - hip[0]) * ld[0] + (y - hip[1]) * ld[1] + (z - hip[2]) * ld[2];
      out.bottom = g.legHem - s;
      out.sock = s - g.sockTop;
      // A shirt hem below the hip joint still covers the top of the thigh.
      if (zone === 'thigh') out.top = Math.min(y - g.topHemY, necklineY(rig, g, x, z) - y);
      return out;
    }
    case 'foot':
      out.shoe = 0.05;
      out.sock = 0.02;
      return out;
    default:
      return out;
  }
}

function armhole(rig: Rig, g: Garments, x: number, y: number, z: number): number {
  const H = rig.H;
  const sho = g.sho[x >= 0 ? 0 : 1];
  const cx = sho[0] + Math.sign(x || 1) * 0.004 * H, cy = sho[1] - 0.034 * H, cz = sho[2];
  return Math.hypot((x - cx) * 1.15, (y - cy) * 0.7, (z - cz) * 1.05) - 0.05 * H;
}

const _f: Fields = { top: 0, bottom: 0, sock: 0, shoe: 0, under: 0 };

function garmentOffset(rig: Rig, g: Garments, zone: Zone, side: number, x: number, y: number, z: number): number {
  const f = zoneFields(rig, g, zone, side, x, y, z, _f);
  const H = rig.H;
  const arm = zone === 'upperArm' || zone === 'forearm';
  const leg = zone === 'thigh' || zone === 'shin';
  let o = 0;
  if (f.top > -0.003) {
    let t = g.topThick;
    if (arm) {
      // Short sleeves flare toward the hem; long sleeves bunch a little above the cuff.
      if (g.sleeveEnd < rig.upperArm) t += 0.005 * smooth(0.06, 0.0, f.top);
      else t += 0.003 * smooth(0.12, 0.04, f.top) - 0.003 * smooth(0.025, 0.0, f.top);
    } else {
      // The shirt hangs looser below the ribs and covers the waistband.
      t += 0.004 * smooth(g.waistY + 0.04 * H, g.topHemY, y);
    }
    o = Math.max(o, t * smooth(-0.012, 0.003, f.top));
  }
  if (f.under > -0.003) {
    o = Math.max(o, 0.006 * smooth(-0.012, 0.003, f.under));
  }
  if (f.bottom > -0.003) {
    let t = 0.008;
    if (leg) {
      const s = Math.max(0, Math.min(1, (g.legHem - f.bottom) / g.legHem));
      if (g.bottom === 'shorts') t = 0.008 + 0.016 * Math.pow(s, 1.5);
      else if (g.bottom === 'pants') t = 0.009 + 0.008 * s;
      else t = 0.011 - 0.006 * smooth(0.12, 0.035, f.bottom) + 0.003 * smooth(0.03, 0.012, f.bottom);
    }
    o = Math.max(o, t * smooth(-0.012, 0.003, f.bottom));
  }
  if (f.sock > -0.003 && zone === 'shin') {
    o = Math.max(o, 0.0018 * smooth(-0.002, 0.002, f.sock));
  }
  return o;
}

/* ───────────────────────────── Vertex data ───────────────────────────── */

/** Face texture frame in head space (meters): u = 0.5 - x / FACE_W, v = 0.5 + (y - FACE_Y) / FACE_W. */
export const FACE_W = 0.26;
export const FACE_Y = -0.02;

export interface VertexData {
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  fields: Float32Array;
  face: Float32Array;
  misc: Float32Array;
}

export function computeVertexData(rig: Rig, bs: BodyShape, positions: Float32Array, normals: Float32Array, aoStep: number): VertexData {
  const n = positions.length / 3;
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  const fields = new Float32Array(n * 4);
  const face = new Float32Array(n * 3);
  const misc = new Float32Array(n * 4);
  const shape = bs.shape;
  const g = bs.garments;
  const chainW = new Float32Array(bs.chains.length);
  const bones = new Map<number, number>();
  const f: Fields = { top: 0, bottom: 0, sock: 0, shoe: 0, under: 0 };
  const hs = rig.headScale, ho = rig.headOrigin;

  for (let v = 0; v < n; v++) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const list = shape.near(x, y, z, 0.002, 0.02);
    let dmin = Infinity;
    const ds: number[] = [];
    for (const p of list) {
      let d = p.d(x, y, z);
      if (p.offset) d -= p.offset(x, y, z, p.t);
      ds.push(d);
      if (!p.sub && d < dmin) dmin = d;
    }
    chainW.fill(0);
    let wsum = 0;
    let ft = 0, fb = 0, fs = 0, fsh = 0, fu = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.sub) continue;
      const tau = Math.max(0.0025, p.k * 0.35);
      const e = (ds[i] - dmin) / tau;
      if (e > 6) continue;
      const m = Math.exp(-e);
      chainW[p.chain] += m;
      wsum += m;
      zoneFields(rig, g, p.zone, p.side, x, y, z, f);
      ft += m * f.top; fb += m * f.bottom; fs += m * f.sock; fu += m * f.under;
      fsh += m * (p.zone === 'foot' ? 0.02 : -0.02);
    }
    if (wsum <= 0) wsum = 1;
    fields[v * 4] = ft / wsum;
    fields[v * 4 + 1] = fb / wsum;
    fields[v * 4 + 2] = fs / wsum;
    fields[v * 4 + 3] = fsh / wsum;

    bones.clear();
    for (let c = 0; c < bs.chains.length; c++) {
      const w = chainW[c] / wsum;
      if (w < 0.01) continue;
      chainBones(rig, bs.chains[c], x, y, z, w, bones);
    }
    writeTop4(bones, skinIndex, skinWeight, v);

    // Face projection in head space.
    const hx = (x - ho[0]) / hs, hy = (y - ho[1]) / hs, hz = (z - ho[2]) / hs;
    face[v * 3] = 0.5 - hx / FACE_W;
    face[v * 3 + 1] = 0.5 + (hy - FACE_Y) / FACE_W;
    face[v * 3 + 2] = smooth(0.025, -0.035, hz) * smooth(-0.17, -0.13, hy);

    // Ambient occlusion from the field along the normal.
    const nx = normals[v * 3], ny = normals[v * 3 + 1], nz = normals[v * 3 + 2];
    let occ = 0;
    let wgt = 0.5;
    const aoList = shape.near(x, y, z, aoStep * 5, 0.02);
    for (let i = 1; i <= 5; i++) {
      const d = i * aoStep;
      const val = Shape.evalList(aoList, x + nx * d, y + ny * d, z + nz * d);
      occ += wgt * Math.max(0, d - val) / d;
      wgt *= 0.6;
    }
    misc[v * 4] = Math.max(0.35, 1 - occ * 0.9);
    misc[v * 4 + 3] = fu / wsum;
  }
  return { skinIndex, skinWeight, fields, face, misc };
}

export function chainBones(rig: Rig, c: Chain, x: number, y: number, z: number, w: number, out: Map<number, number>): void {
  const H = rig.H;
  const ids = c.ids!;
  switch (c.kind) {
    case 'torso': {
      // Near the shoulders the torso follows the clavicles.
      const shR = rig.bind[ids[2]], shL = rig.bind[ids[3]];
      const dR = Math.hypot(x - shR[0], (y - shR[1]) * 1.2, z - shR[2]);
      const dL = Math.hypot(x - shL[0], (y - shL[1]) * 1.2, z - shL[2]);
      const cR = 0.75 * smooth(0.11 * H, 0.04 * H, dR);
      const cL = 0.75 * smooth(0.11 * H, 0.04 * H, dL);
      const rest = Math.max(0, 1 - cR - cL);
      if (cR > 0) out.set(ids[0], (out.get(ids[0]) ?? 0) + w * cR);
      if (cL > 0) out.set(ids[1], (out.get(ids[1]) ?? 0) + w * cL);
      stationWeights(c.stations, y, w * rest, out);
      return;
    }
    case 'head':
      out.set(ids[0], (out.get(ids[0]) ?? 0) + w);
      return;
    case 'foot': {
      const ankle = rig.bind[ids[0]], ball = rig.bind[ids[1]];
      const toe = smooth(ball[2] + 0.012 * H, ball[2] - 0.014 * H, z);
      const shin = smooth(ankle[1] + 0.005 * H, ankle[1] + 0.035 * H, y) * (1 - toe);
      const foot = 1 - toe - shin;
      out.set(ids[1], (out.get(ids[1]) ?? 0) + w * toe);
      out.set(ids[2], (out.get(ids[2]) ?? 0) + w * shin);
      out.set(ids[0], (out.get(ids[0]) ?? 0) + w * foot);
      return;
    }
    default: {
      const { s } = projectPolyline(c.pts, x, y, z);
      stationWeights(c.stations, s, w, out);
    }
  }
}

function writeTop4(bones: Map<number, number>, idx: Uint16Array, wt: Float32Array, v: number): void {
  const arr = [...bones.entries()].filter((e) => e[1] > 1e-4).sort((p, q) => q[1] - p[1]).slice(0, 4);
  let sum = 0;
  for (const e of arr) sum += e[1];
  if (sum <= 0) {
    idx[v * 4] = 0;
    wt[v * 4] = 1;
    return;
  }
  for (let i = 0; i < 4; i++) {
    if (i < arr.length) {
      idx[v * 4 + i] = arr[i][0];
      wt[v * 4 + i] = arr[i][1] / sum;
    } else {
      idx[v * 4 + i] = 0;
      wt[v * 4 + i] = 0;
    }
  }
}

