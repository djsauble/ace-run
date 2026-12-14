import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { blendFromShortReach, blendSpec, reachBackTop, solveMotion } from '../motion';
import { createSolved, emptySpec, GRIPS, PoseSolver, type Foot, type PoseSpec } from '../pose';
import { golferById } from '../../../data/golfers';
import { throwMotion } from '../throws';
import { bothRigs } from './bodies';

/** A seeded spread of values, so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function randomSpec(r: () => number): PoseSpec {
  const s = emptySpec();
  const n = () => r() * 2 - 1;
  const v = (x: THREE.Vector3, k: number) => x.set(n() * k, n() * k, n() * k);
  v(s.pelvis, 0.3); v(s.hips, 60); v(s.chest, 60); v(s.look, 90);
  for (const f of [s.footL, s.footR]) Object.assign(f, { x: n(), z: n(), yaw: n() * 40, heel: n() * 30, lift: r() * 0.2 });
  for (const h of [s.handL, s.handR]) {
    v(h.p, 0.8);
    h.q.set(n(), n(), n(), n()).normalize();
  }
  v(s.poleL, 1).normalize(); v(s.poleR, 1).normalize();
  for (let i = 0; i < GRIPS.length; i++) { s.gripL[i] = r(); s.gripR[i] = r(); }
  s.clavL = [n() * 20, n() * 20]; s.clavR = [n() * 20, n() * 20];
  s.lookFix = r();
  return s;
}

function cloneSpec(s: PoseSpec): PoseSpec {
  const c = emptySpec();
  c.pelvis.copy(s.pelvis); c.hips.copy(s.hips); c.chest.copy(s.chest); c.look.copy(s.look);
  Object.assign(c.footL, s.footL); Object.assign(c.footR, s.footR);
  c.handL.p.copy(s.handL.p); c.handL.q.copy(s.handL.q);
  c.handR.p.copy(s.handR.p); c.handR.q.copy(s.handR.q);
  c.poleL.copy(s.poleL); c.poleR.copy(s.poleR);
  c.gripL.set(s.gripL); c.gripR.set(s.gripR);
  c.clavL = [...s.clavL]; c.clavR = [...s.clavR];
  c.lookFix = s.lookFix;
  return c;
}

/** The blend written out field by field, from untouched copies of both ends. */
function plainBlend(a: PoseSpec, b: PoseSpec, w: number): PoseSpec {
  const o = emptySpec();
  const lerp = (x: number, y: number) => x + (y - x) * w;
  const vec = (out: THREE.Vector3, x: THREE.Vector3, y: THREE.Vector3) => out.set(lerp(x.x, y.x), lerp(x.y, y.y), lerp(x.z, y.z));
  const foot = (out: Foot, x: Foot, y: Foot) => {
    out.x = lerp(x.x, y.x); out.z = lerp(x.z, y.z); out.yaw = lerp(x.yaw, y.yaw); out.heel = lerp(x.heel, y.heel); out.lift = lerp(x.lift, y.lift);
  };
  vec(o.pelvis, a.pelvis, b.pelvis); vec(o.hips, a.hips, b.hips); vec(o.chest, a.chest, b.chest); vec(o.look, a.look, b.look);
  foot(o.footL, a.footL, b.footL); foot(o.footR, a.footR, b.footR);
  vec(o.handL.p, a.handL.p, b.handL.p); vec(o.handR.p, a.handR.p, b.handR.p);
  o.handL.q.slerpQuaternions(a.handL.q.clone(), b.handL.q.clone(), w);
  o.handR.q.slerpQuaternions(a.handR.q.clone(), b.handR.q.clone(), w);
  vec(o.poleL, a.poleL, b.poleL).normalize(); vec(o.poleR, a.poleR, b.poleR).normalize();
  for (let i = 0; i < GRIPS.length; i++) { o.gripL[i] = lerp(a.gripL[i], b.gripL[i]); o.gripR[i] = lerp(a.gripR[i], b.gripR[i]); }
  o.clavL = [lerp(a.clavL[0], b.clavL[0]), lerp(a.clavL[1], b.clavL[1])];
  o.clavR = [lerp(a.clavR[0], b.clavR[0]), lerp(a.clavR[1], b.clavR[1])];
  o.lookFix = lerp(a.lookFix, b.lookFix);
  return o;
}

/** Every number in a spec, labelled, so a mismatch names its field. */
function fields(s: PoseSpec): [string, number][] {
  const out: [string, number][] = [];
  const v = (k: string, x: THREE.Vector3) => out.push([`${k}.x`, x.x], [`${k}.y`, x.y], [`${k}.z`, x.z]);
  const q = (k: string, x: THREE.Quaternion) => out.push([`${k}.x`, x.x], [`${k}.y`, x.y], [`${k}.z`, x.z], [`${k}.w`, x.w]);
  v('pelvis', s.pelvis); v('hips', s.hips); v('chest', s.chest); v('look', s.look);
  for (const [k, f] of [['footL', s.footL], ['footR', s.footR]] as const) for (const n of ['x', 'z', 'yaw', 'heel', 'lift'] as const) out.push([`${k}.${n}`, f[n]]);
  v('handL.p', s.handL.p); q('handL.q', s.handL.q); v('handR.p', s.handR.p); q('handR.q', s.handR.q);
  v('poleL', s.poleL); v('poleR', s.poleR);
  for (let i = 0; i < GRIPS.length; i++) out.push([`gripL${i}`, s.gripL[i]], [`gripR${i}`, s.gripR[i]]);
  out.push(['clavL0', s.clavL[0]], ['clavL1', s.clavL[1]], ['clavR0', s.clavR[0]], ['clavR1', s.clavR[1]], ['lookFix', s.lookFix]);
  return out;
}

function expectSame(got: PoseSpec, want: PoseSpec, what: string): void {
  const g = fields(got), w = fields(want);
  for (let i = 0; i < g.length; i++) {
    if (Math.abs(g[i][1] - w[i][1]) > 1e-9) expect.fail(`${what}: ${g[i][0]} is ${g[i][1]}, the plain blend gives ${w[i][1]}`);
  }
}

/** Pairs to blend: random specs, and a real case (a short reach-back into the full forward swing). */
function pairs(): [string, PoseSpec, PoseSpec][] {
  const r = rng(7);
  const out: [string, PoseSpec, PoseSpec][] = [];
  for (let i = 0; i < 6; i++) out.push([`random ${i}`, randomSpec(r), randomSpec(r)]);
  const rig = bothRigs()[1][1](golferById('dane'));
  const solver = new PoseSolver(rig);
  const scale = rig.H / 1.8;
  const m = throwMotion('backhand', 'drive');
  const a = emptySpec(), b = emptySpec();
  solveMotion(m, 0.5, scale, solver, a, createSolved());
  solveMotion(m, 1.15, scale, solver, b, createSolved());
  out.push(['backhand drive, 50% reach-back into forward 0.15', a, b]);
  return out;
}

describe('blendSpec', () => {
  const W = [0, 0.5, 1];
  for (const [name, a0, b0] of pairs()) {
    for (const w of W) {
      it(`${name}, w = ${w}: out as a, as b, or separate all give the plain blend`, () => {
        const want = plainBlend(a0, b0, w);

        const sep = emptySpec();
        const a1 = cloneSpec(a0), b1 = cloneSpec(b0);
        expect(blendSpec(a1, b1, w, sep)).toBe(sep);
        expectSame(sep, want, 'separate out');
        expectSame(a1, a0, 'separate out leaves a');
        expectSame(b1, b0, 'separate out leaves b');

        const a2 = cloneSpec(a0), b2 = cloneSpec(b0);
        expect(blendSpec(a2, b2, w, a2)).toBe(a2);
        expectSame(a2, want, 'out === a');
        expectSame(b2, b0, 'out === a leaves b');

        const a3 = cloneSpec(a0), b3 = cloneSpec(b0);
        expect(blendSpec(a3, b3, w, b3)).toBe(b3);
        expectSame(b3, want, 'out === b');
        expectSame(a3, a0, 'out === b leaves a');
      });
    }
  }

  it('a spec blended with itself at 0 is a copy (the renderers copy specs this way)', () => {
    const s = randomSpec(rng(11));
    const out = emptySpec();
    blendSpec(s, s, 0, out);
    expectSame(out, s, 'copy');
  });

});

describe('blendFromShortReach', () => {
  it('out as a, as b, or separate agree, and the ends are a and b', () => {
    const r = rng(23);
    for (let k = 0; k < 6; k++) {
      const a0 = randomSpec(r), b0 = randomSpec(r), top = randomSpec(r);
      for (const w of [0, 0.25, 0.5, 0.75, 1]) {
        const sep = emptySpec();
        blendFromShortReach(cloneSpec(a0), cloneSpec(b0), w, sep, top);
        const a2 = cloneSpec(a0), b2 = cloneSpec(b0), a3 = cloneSpec(a0), b3 = cloneSpec(b0);
        expect(blendFromShortReach(a2, b2, w, a2, top)).toBe(a2);
        expect(blendFromShortReach(a3, b3, w, b3, top)).toBe(b3);
        expectSame(a2, sep, `out === a, w ${w}`);
        expectSame(b3, sep, `out === b, w ${w}`);
        expectSame(b2, b0, 'out === a leaves b');
        expectSame(a3, a0, 'out === b leaves a');
        // Everything but the arms is the plain blend.
        const plain = plainBlend(a0, b0, w);
        for (const s of [sep, plain]) for (const h of [s.handL, s.handR]) { h.p.set(0, 0, 0); h.q.identity(); }
        for (const s of [sep, plain]) { s.poleL.set(0, 0, 1); s.poleR.set(0, 0, 1); }
        expectSame(sep, plain, `body, w ${w}`);
      }
      const at0 = blendFromShortReach(cloneSpec(a0), cloneSpec(b0), 0, emptySpec(), top);
      for (const [g, want] of [[at0.handL, a0.handL], [at0.handR, a0.handR]] as const) {
        expect(g.p.distanceTo(want.p)).toBeLessThan(1e-9);
        expect(turn(g.q, want.q)).toBeLessThan(1e-4);
      }
      expect(at0.poleL.distanceTo(a0.poleL)).toBeLessThan(1e-9);
      const b4 = cloneSpec(b0);
      blendFromShortReach(cloneSpec(a0), b4, 1, b4, top);
      expectSame(b4, b0, 'w 1 is b');
    }
  });

  it('carries the hands round with the pelvis\'s turn instead of cutting across', () => {
    // The same hand, 0.4 m out in front of the pelvis, before and after a quarter turn.
    const a = emptySpec(), b = emptySpec(), out = emptySpec();
    a.handL.p.set(0, 1, -0.4);
    b.hips.x = 90;
    b.handL.p.set(0, 1, -0.4).applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    blendFromShortReach(a, b, 0.5, out, a);
    expect(Math.hypot(out.handL.p.x, out.handL.p.z)).toBeCloseTo(0.4, 9);
    // The plain blend takes the chord, 0.28 m from the pelvis.
    const chord = blendSpec(a, b, 0.5, emptySpec()).handL.p;
    expect(Math.hypot(chord.x, chord.z)).toBeLessThan(0.3);
  });

  it('a hand turning past half a turn from the start blends without flipping', () => {
    // a is fixed; b turns about one axis from 150 to 210 degrees away from a, so the shortest arc
    // from a to b swaps sides at 180. The top sits partway along b's path.
    const axis = new THREE.Vector3(0.3, 1, -0.2).normalize();
    const a = emptySpec(), b = emptySpec(), top = emptySpec(), out = emptySpec(), last = new THREE.Quaternion();
    top.handR.q.setFromAxisAngle(axis, Math.PI / 2);
    let worstVia = 0, worstPlain = 0;
    const plain = emptySpec(), lastPlain = new THREE.Quaternion();
    for (let i = 0; i <= 120; i++) {
      b.handR.q.setFromAxisAngle(axis, ((150 + i * 0.5) * Math.PI) / 180);
      blendFromShortReach(a, b, 0.5, out, top);
      blendSpec(a, b, 0.5, plain);
      if (i > 0) {
        worstVia = Math.max(worstVia, turn(out.handR.q, last));
        worstPlain = Math.max(worstPlain, turn(plain.handR.q, lastPlain));
      }
      last.copy(out.handR.q);
      lastPlain.copy(plain.handR.q);
    }
    // Each step turns b by half a degree, so the blend at 0.5 turns a quarter of a degree a step.
    expect(worstVia).toBeLessThan(0.3);
    expect(worstPlain).toBeGreaterThan(90);
  });

  it('a forehand drive out of a half reach-back keeps the hand from flipping over', () => {
    const rig = bothRigs()[1][1](golferById('dane'));
    const solver = new PoseSolver(rig);
    const scale = rig.H / 1.8;
    const m = throwMotion('forehand', 'drive');
    const a = emptySpec(), b = emptySpec(), sol = createSolved(), last = new THREE.Quaternion();
    solveMotion(m, 0.5, scale, solver, a, sol);
    const worst = (guided: boolean) => {
      let w = 0;
      for (let i = 0; i <= 320; i++) {
        const t = i / 1000;
        solveMotion(m, 1 + t, scale, solver, b, sol);
        const x = t / 0.32, k = x * x * (3 - 2 * x);
        if (guided) blendFromShortReach(a, b, k, b, reachBackTop(m, scale, solver));
        else blendSpec(a, b, k, b);
        if (i > 0) w = Math.max(w, turn(b.handR.q, last));
        last.copy(b.handR.q);
      }
      return w;
    };
    // Steps of a thousandth of the forward swing: the hand turns a few degrees a step at most.
    expect(worst(true)).toBeLessThan(5);
    expect(worst(false)).toBeGreaterThan(60);
  });
});

/** Angle between two rotations (deg). */
function turn(p: THREE.Quaternion, q: THREE.Quaternion): number {
  return (2 * Math.acos(Math.min(1, Math.abs(p.dot(q)))) * 180) / Math.PI;
}
