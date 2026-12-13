/**
 * How cloth hangs. Around an axis (the torso's vertical, a limb's bind direction) the body is
 * measured in cylindrical bins: the largest radius at each angle and station. Cloth does not follow
 * the body into its hollows; it falls from the widest point above (chest, shoulder blades, deltoid,
 * thigh) and comes in only slowly. The drape radius is that running maximum, reduced by a taper per
 * meter fallen, then blurred so the surface has no steps.
 */

export interface Axis {
  /** Origin, unit direction (stations increase along it), and the angle-zero direction. */
  o: [number, number, number];
  d: [number, number, number];
  e1: [number, number, number];
  e2: [number, number, number];
}

/** An axis with e1 made perpendicular to d, and e2 = d x e1. */
export function makeAxis(o: [number, number, number], d: [number, number, number], ref: [number, number, number]): Axis {
  const l = Math.hypot(d[0], d[1], d[2]);
  const D: [number, number, number] = [d[0] / l, d[1] / l, d[2] / l];
  const dot = ref[0] * D[0] + ref[1] * D[1] + ref[2] * D[2];
  const e = [ref[0] - D[0] * dot, ref[1] - D[1] * dot, ref[2] - D[2] * dot];
  const le = Math.hypot(e[0], e[1], e[2]);
  const e1: [number, number, number] = [e[0] / le, e[1] / le, e[2] / le];
  const e2: [number, number, number] = [D[1] * e1[2] - D[2] * e1[1], D[2] * e1[0] - D[0] * e1[2], D[0] * e1[1] - D[1] * e1[0]];
  return { o, d: D, e1, e2 };
}

export interface Cyl {
  /** Station along the axis, radius from it, angle from e1 toward e2. */
  s: number;
  r: number;
  th: number;
  /** Unit radial direction. */
  ux: number;
  uy: number;
  uz: number;
}

export function toCyl(a: Axis, x: number, y: number, z: number, out: Cyl): Cyl {
  const px = x - a.o[0], py = y - a.o[1], pz = z - a.o[2];
  const s = px * a.d[0] + py * a.d[1] + pz * a.d[2];
  const qx = px - a.d[0] * s, qy = py - a.d[1] * s, qz = pz - a.d[2] * s;
  const r = Math.hypot(qx, qy, qz) || 1e-9;
  out.s = s;
  out.r = r;
  out.th = Math.atan2(qx * a.e2[0] + qy * a.e2[1] + qz * a.e2[2], qx * a.e1[0] + qy * a.e1[1] + qz * a.e1[2]);
  out.ux = qx / r;
  out.uy = qy / r;
  out.uz = qz / r;
  return out;
}

export class DrapeTable {
  readonly nt: number;
  readonly ns: number;
  private readonly raw: Float32Array;
  private drape: Float32Array;

  constructor(readonly s0: number, readonly s1: number, readonly ds: number, nt = 64) {
    this.nt = nt;
    this.ns = Math.max(2, Math.ceil((s1 - s0) / ds) + 1);
    this.raw = new Float32Array(this.nt * this.ns);
    this.drape = new Float32Array(this.nt * this.ns);
  }

  private ti(th: number): number {
    const u = ((th / (2 * Math.PI)) % 1 + 1) % 1;
    return Math.min(this.nt - 1, Math.floor(u * this.nt));
  }

  /** Record a body point's radius. */
  add(c: Cyl): void {
    const si = Math.round((c.s - this.s0) / this.ds);
    if (si < 0 || si >= this.ns) return;
    const i = si * this.nt + this.ti(c.th);
    if (c.r > this.raw[i]) this.raw[i] = c.r;
  }

  /**
   * Fill the drape: the largest radius met so far going down the stations, less `taper` per meter,
   * from station `from` on (above it the cloth follows the body). Then blur.
   */
  finish(taper: number | ((s: number) => number), from: number, blurT = 2, blurS = 2, hull = 0): void {
    const rate = typeof taper === 'number' ? () => taper : taper;
    const { nt, ns, raw, ds } = this;
    const fromI0 = Math.max(0, Math.round((from - this.s0) / ds));
    if (hull > 0) this.hull(hull, fromI0);
    // Empty angle bins take their neighbours' radius so a sparse ring does not read as a hollow.
    for (let si = 0; si < ns; si++) {
      for (let pass = 0; pass < 3; pass++) {
        for (let ti = 0; ti < nt; ti++) {
          const i = si * nt + ti;
          if (raw[i] > 0) continue;
          const l = raw[si * nt + (ti + nt - 1) % nt], r = raw[si * nt + (ti + 1) % nt];
          if (l > 0 || r > 0) raw[i] = l > 0 && r > 0 ? (l + r) / 2 : Math.max(l, r);
        }
      }
    }
    const fromI = Math.max(0, Math.round((from - this.s0) / ds));
    const d = this.drape;
    for (let ti = 0; ti < nt; ti++) {
      let run = 0;
      for (let si = 0; si < ns; si++) {
        const i = si * nt + ti;
        if (si < fromI) {
          d[i] = raw[i];
          continue;
        }
        run = Math.max(raw[i], run - rate(this.s0 + si * ds) * ds);
        d[i] = run;
      }
    }
    const tmp = new Float32Array(d.length);
    for (let it = 0; it < blurT; it++) {
      for (let si = 0; si < ns; si++) {
        for (let ti = 0; ti < nt; ti++) {
          const i = si * nt + ti;
          tmp[i] = 0.25 * d[si * nt + (ti + nt - 1) % nt] + 0.5 * d[i] + 0.25 * d[si * nt + (ti + 1) % nt];
        }
      }
      d.set(tmp);
    }
    for (let it = 0; it < blurS; it++) {
      for (let si = 0; si < ns; si++) {
        for (let ti = 0; ti < nt; ti++) {
          const i = si * nt + ti;
          const up = si > 0 ? d[i - nt] : d[i], dn = si < ns - 1 ? d[i + nt] : d[i];
          tmp[i] = 0.25 * up + 0.5 * d[i] + 0.25 * dn;
        }
      }
      d.set(tmp);
    }
  }

  /**
   * Cloth spans a hollow in a cross-section (between the breasts, the spine's groove, the inner
   * thigh's curve) rather than following the skin into it: each station's ring moves toward its
   * convex hull by `k`.
   */
  private hull(k: number, fromI: number): void {
    const { nt, ns, raw } = this;
    const px: number[] = [], py: number[] = [];
    const ang = (ti: number) => ((ti + 0.5) / nt) * 2 * Math.PI;
    // Above the station where cloth starts to hang, it follows the body.
    for (let si = fromI; si < ns; si++) {
      const pts: [number, number][] = [];
      for (let ti = 0; ti < nt; ti++) {
        const r = raw[si * nt + ti];
        if (r > 0) pts.push([r * Math.cos(ang(ti)), r * Math.sin(ang(ti))]);
      }
      if (pts.length < 8) continue;
      // Monotone chain.
      pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lower: number[][] = [], upper: number[][] = [];
      for (const q of pts) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
        lower.push(q);
      }
      for (let i = pts.length - 1; i >= 0; i--) {
        const q = pts[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
        upper.push(q);
      }
      const h = lower.slice(0, -1).concat(upper.slice(0, -1));
      px.length = 0; py.length = 0;
      for (const q of h) { px.push(q[0]); py.push(q[1]); }
      for (let ti = 0; ti < nt; ti++) {
        const i = si * nt + ti;
        if (raw[i] <= 0) continue;
        const dx = Math.cos(ang(ti)), dy = Math.sin(ang(ti));
        // Distance along the ray from the axis to the hull's edge.
        let best = raw[i];
        for (let e = 0; e < px.length; e++) {
          const ax = px[e], ay = py[e], bx = px[(e + 1) % px.length], by = py[(e + 1) % px.length];
          const ex = bx - ax, ey = by - ay;
          const den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const t = (ax * ey - ay * ex) / den;
          const u = (ax * dy - ay * dx) / den;
          if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) best = Math.max(best, Math.min(t, raw[i] * 1.6));
        }
        raw[i] += (best - raw[i]) * k;
      }
    }
  }

  /** Bilinear drape radius at a point; 0 outside the table. */
  at(c: Cyl): number {
    return this.sample(this.drape, c);
  }

  /**
   * Arc length around a station's drape ring from the angle-zero direction (or, with `back`, from
   * the opposite one) to the point's angle, signed: the across-grain distance on cloth that wraps the
   * ring, so a stripe stays a straight line and a plaid stays square however wide the body gets.
   */
  arc(c: Cyl, back = false): number {
    const { nt, ns } = this;
    const si = Math.max(0, Math.min(ns - 1, Math.round((c.s - this.s0) / this.ds)));
    const step = (2 * Math.PI) / nt;
    let th = back ? c.th - Math.PI : c.th;
    th = Math.atan2(Math.sin(th), Math.cos(th));
    const dir = th >= 0 ? 1 : -1;
    const start = back ? nt / 2 : 0;
    let acc = 0, a = 0;
    for (let k = 0; a < Math.abs(th) && k < nt; k++) {
      const da = Math.min(step, Math.abs(th) - a);
      const ti = ((start + dir * k) % nt + nt) % nt;
      acc += Math.max(0.02, this.drape[si * nt + ti]) * da;
      a += da;
    }
    return dir * acc;
  }

  /** The ring itself, hollows bridged but not hanging: how far cloth must stand off to span them. */
  span(c: Cyl): number {
    return this.sample(this.raw, c);
  }

  private sample(d: Float32Array, c: Cyl): number {
    const { nt, ns } = this;
    const fs = (c.s - this.s0) / this.ds;
    if (fs < 0 || fs > ns - 1) return 0;
    const s0 = Math.floor(fs), s1 = Math.min(ns - 1, s0 + 1), ws = fs - s0;
    const u = (((c.th / (2 * Math.PI)) % 1 + 1) % 1) * nt - 0.5;
    const t0 = ((Math.floor(u) % nt) + nt) % nt, t1 = (t0 + 1) % nt, wt = u - Math.floor(u);
    const a = d[s0 * nt + t0] * (1 - wt) + d[s0 * nt + t1] * wt;
    const b = d[s1 * nt + t0] * (1 - wt) + d[s1 * nt + t1] * wt;
    return a * (1 - ws) + b * ws;
  }
}
