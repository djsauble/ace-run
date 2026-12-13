/**
 * The flat cap, fedora, and sun hat. Crowns are distance fields meshed once (soft shapes, dents, and
 * pinches come cheaply that way); brims, the neck flap, and the chin cord are thin parametric sheets.
 * Canonical head space as in accessories.ts: meters for an average head, origin at mid-eye level in the
 * skull, -Z forward, +X the character's right.
 */
import * as THREE from 'three';
import { decimate } from './decimate';
import { FieldPrim, polygonize, Shape, smax, type MeshOut } from './sdf';

type V = [number, number, number];
export type HatMat = 'main' | 'accent' | 'under';
/** What a piece of a hat is, so a renderer fitting hats to other heads can treat each kind its own way. */
export type HatRole = 'crown' | 'band' | 'brim' | 'flap' | 'cord' | 'button';
export interface HatPart {
  geometry: THREE.BufferGeometry;
  mat: HatMat;
  role?: HatRole;
}

/** Crown lower edge for these hats: height at the front (z = -0.1) and the back (z = 0.11). */
export const NEW_HAT_CUT = {
  flatCap: [0.036, -0.006] as [number, number],
  fedora: [0.05, 0.04] as [number, number],
  sunHat: [0.046, 0.036] as [number, number],
};

function cutAt(style: keyof typeof NEW_HAT_CUT, z: number): number {
  const [f, b] = NEW_HAT_CUT[style];
  return f + ((z + 0.1) / 0.21) * (b - f);
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Ellipsoid distance bound (iq). */
function ell(x: number, y: number, z: number, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): number {
  const ax = (x - cx) / rx, ay = (y - cy) / ry, az = (z - cz) / rz;
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const k1 = Math.sqrt((ax / rx) ** 2 + (ay / ry) ** 2 + (az / rz) ** 2) || 1;
  return (k0 * (k0 - 1)) / k1;
}

/* ───────────────────────────── Crowns ───────────────────────────── */

const MESH_CACHE = new Map<string, MeshOut>();

function fieldMesh(key: string, f: (x: number, y: number, z: number) => number, lo: V, hi: V, budget: number): THREE.BufferGeometry {
  let m = MESH_CACHE.get(key);
  if (!m) {
    const c: V = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const p = new FieldPrim(c, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, f);
    p.k = 0;
    const raw = polygonize({ min: lo, max: hi, h: 0.0032, shape: new Shape([p]), lipschitz: 2.5, project: 2 });
    m = decimate(raw.positions, raw.normals, raw.indices, budget);
    MESH_CACHE.set(key, m);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions.slice(), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals.slice(), 3));
  g.setIndex(new THREE.BufferAttribute(m.indices.slice(), 1));
  return g;
}

/** Flat cap: a body that hugs the back of the skull, a top that slopes down and forward, and a front that rests on the brim. */
const BRIM_ROOT_Z = -0.105;
function flatCapField(x: number, y: number, z: number): number {
  // A boxy body, wide and flat, that reaches forward over the brim.
  // Narrower at the band than over the top, where the wool puffs out.
  const rx = 0.091 + 0.019 * smooth(0.0, 0.075, y);
  const ax = Math.abs(x / rx), ay = Math.abs((y - 0.042) / 0.094), az = Math.abs((z + 0.014) / 0.135);
  let d = (Math.pow(ax ** 2.4 + ay ** 2.4 + az ** 2.4, 1 / 2.4) - 1) * 0.094;
  // The top slopes down toward the front.
  const plane = (y - (0.129 + 0.42 * z)) / Math.hypot(1, 0.42);
  d = smax(d, plane, 0.03);
  // The band, continuing down the brim's slope in front.
  const cut = cutAt('flatCap', z) + Math.min(0, 0.3 * (z - BRIM_ROOT_Z)) + 0.004 * smooth(BRIM_ROOT_Z, BRIM_ROOT_Z - 0.02, z);
  return smax(d, cut - y, 0.006);
}

/** Fedora: a tapered crown with a center crease, two front pinches, and a rounded top edge. */
function fedoraField(x: number, y: number, z: number): number {
  const h = Math.max(0, Math.min(1, (y - 0.045) / 0.105));
  const rx = 0.099 - 0.024 * h, rz = 0.12 - 0.03 * h, zc = 0.014;
  const side = (Math.hypot(x / rx, (z - zc) / rz) - 1) * Math.min(rx, rz);
  // A center crease, deepest just forward of the middle.
  const crease = 0.032 * Math.exp(-((x / 0.027) ** 2)) * smooth(0.12, 0.03, z) * smooth(-0.12, -0.06, z);
  const top = y - (0.153 - crease);
  let d = smax(side, top, 0.022);
  // Two pinches at the front, where a hand takes the hat off.
  for (const s of [1, -1]) {
    d = smax(d, -ell(x, y, z, s * 0.064, 0.138, -0.07, 0.026, 0.05, 0.03), 0.014);
  }
  return Math.max(d, cutAt('fedora', z) - 0.003 - y);
}

/** Sun hat: a soft, rounded crown with shallow folds in the fabric. */
function sunHatField(x: number, y: number, z: number): number {
  const h = Math.max(0, Math.min(1, (y - 0.04) / 0.09));
  const rx = 0.104 - 0.014 * h, rz = 0.124 - 0.016 * h;
  const side = (Math.hypot(x / rx, (z - 0.012) / rz) - 1) * Math.min(rx, rz);
  let d = smax(side, y - 0.131, 0.05);
  const az = Math.atan2(x, -z);
  d += 0.0012 * Math.sin(5 * az + 0.6) * smooth(0.06, 0.11, y) + 0.001 * Math.sin(x * 45 + z * 30 + 1.3);
  return Math.max(d, cutAt('sunHat', z) - 0.003 - y);
}

/* ───────────────────────────── Sheets ───────────────────────────── */

/**
 * A sheet through rows of points, with a top side and an under side `thick` apart along the sheet
 * normal, and a rim. Rows run from the inner edge (row 0) outward; columns run around.
 */
function sheet(rows: V[][], thick: number, closed: boolean): { top: THREE.BufferGeometry; under: THREE.BufferGeometry } {
  const nr = rows.length, nc = rows[0].length;
  const top: number[] = [];
  for (const r of rows) for (const p of r) top.push(p[0], p[1], p[2]);
  const idx: number[] = [];
  const cols = closed ? nc : nc - 1;
  for (let i = 0; i < nr - 1; i++) {
    for (let j = 0; j < cols; j++) {
      const j1 = (j + 1) % nc;
      const a = i * nc + j, b = i * nc + j1, c = (i + 1) * nc + j, d = (i + 1) * nc + j1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const gTop = new THREE.BufferGeometry();
  gTop.setAttribute('position', new THREE.Float32BufferAttribute(top, 3));
  gTop.setIndex(idx);
  gTop.computeVertexNormals();
  // The under side: offset along the normal, wound the other way, plus the outer rim.
  const n = gTop.getAttribute('normal');
  const under: number[] = [];
  for (let v = 0; v < nr * nc; v++) {
    under.push(top[v * 3] - n.getX(v) * thick, top[v * 3 + 1] - n.getY(v) * thick, top[v * 3 + 2] - n.getZ(v) * thick);
  }
  const uIdx: number[] = [];
  for (let k = 0; k < idx.length; k += 3) uIdx.push(idx[k], idx[k + 2], idx[k + 1]);
  // Rim along the outer row, joining the two sides.
  const base = nr * nc;
  const rim: number[] = [];
  for (let j = 0; j < nc; j++) {
    const v = (nr - 1) * nc + j;
    rim.push(top[v * 3], top[v * 3 + 1], top[v * 3 + 2]);
  }
  for (let j = 0; j < cols; j++) {
    const j1 = (j + 1) % nc;
    const a = (nr - 1) * nc + j, b = (nr - 1) * nc + j1;
    const ra = base + j, rb = base + j1;
    uIdx.push(a, b, ra, b, rb, ra);
  }
  const gUnder = new THREE.BufferGeometry();
  gUnder.setAttribute('position', new THREE.Float32BufferAttribute([...under, ...rim], 3));
  gUnder.setIndex(uIdx);
  gUnder.computeVertexNormals();
  return { top: gTop, under: gUnder };
}

/** Rows of a brim around a crown base: the inner ring, then outward by `width(θ)`, lifted by `lift(θ, t)`. */
function brimRows(rx: number, rz: number, zc: number, y0: (z: number) => number, th0: number, th1: number, cols: number, rowsN: number,
  width: (th: number) => number, lift: (th: number, t: number) => number): V[][] {
  const rows: V[][] = [];
  for (let i = 0; i <= rowsN; i++) {
    const t = i / rowsN;
    const row: V[] = [];
    for (let j = 0; j < cols; j++) {
      const th = th0 + ((th1 - th0) * j) / (th1 - th0 >= Math.PI * 2 - 1e-6 ? cols : cols - 1);
      const sx = Math.sin(th), cz = -Math.cos(th);
      const ex = rx * sx, ez = zc + rz * cz;
      // Outward along the ellipse normal.
      let nx = sx / rx, nz = cz / rz;
      const nl = Math.hypot(nx, nz);
      nx /= nl; nz /= nl;
      const w = width(th) * t;
      row.push([ex + nx * w, y0(ez) + lift(th, t), ez + nz * w]);
    }
    rows.push(row);
  }
  return rows;
}

function tube(points: V[], radius: number, segs = 48): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, segs, radius, 6, false);
}

/* ───────────────────────────── Hats ───────────────────────────── */

export function buildFlatCap(): HatPart[] {
  const parts: HatPart[] = [];
  parts.push({ geometry: fieldMesh('flatCap', flatCapField, [-0.12, -0.03, -0.17], [0.12, 0.16, 0.14], 5200), mat: 'main', role: 'crown' });
  // A short, stiff brim under the front of the crown, angled down.
  const len = (th: number) => 0.05 * Math.pow(Math.max(0, Math.cos(th * 1.25)), 0.7);
  const rows = brimRows(0.096, 0.114, 0.006, (z) => cutAt('flatCap', z) - 0.001, -1.0, 1.0, 33, 6,
    len, (th, t) => -0.3 * len(th) * t - 0.004 * t * t * Math.sin(th) ** 2);
  const b = sheet(rows, 0.0038, false);
  parts.push({ geometry: b.top, mat: 'main', role: 'brim' }, { geometry: b.under, mat: 'under', role: 'brim' });
  return parts;
}

export function buildFedora(): HatPart[] {
  const parts: HatPart[] = [];
  parts.push({ geometry: fieldMesh('fedora', fedoraField, [-0.12, 0.02, -0.13], [0.12, 0.18, 0.15], 5200), mat: 'main', role: 'crown' });
  // Ribbon band around the base of the crown.
  const [f, bk] = NEW_HAT_CUT.fedora;
  parts.push({ geometry: hatBand(0.1, 0.1215, 0.012, f - 0.001, bk - 0.001, f + 0.023, bk + 0.023, 0.04), mat: 'accent', role: 'band' });
  // A short snap brim: down in front, up behind, the edge curled up a little at the sides.
  const rows = brimRows(0.096, 0.117, 0.012, (z) => cutAt('fedora', z) + 0.001, 0, Math.PI * 2, 64, 6,
    (th) => 0.047 + 0.005 * Math.max(0, Math.cos(th)),
    (th, t) => {
      const front = Math.max(0, Math.cos(th)), back = Math.max(0, -Math.cos(th));
      return -0.028 * front * front * Math.pow(t, 1.2) + 0.022 * back * back * t * t + 0.007 * Math.sin(th) ** 2 * t * t;
    });
  const b = sheet(rows, 0.003, true);
  parts.push({ geometry: b.top, mat: 'main', role: 'brim' }, { geometry: b.under, mat: 'under', role: 'brim' });
  return parts;
}

export function buildSunHat(): HatPart[] {
  const parts: HatPart[] = [];
  parts.push({ geometry: fieldMesh('sunHat', sunHatField, [-0.12, 0.01, -0.13], [0.12, 0.155, 0.15], 4600), mat: 'main', role: 'crown' });
  const [f, bk] = NEW_HAT_CUT.sunHat;
  parts.push({ geometry: hatBand(0.1045, 0.1245, 0.012, f - 0.001, bk - 0.001, f + 0.015, bk + 0.015, 0.02), mat: 'accent', role: 'band' });
  // A wide, floppy brim that droops more toward its edge.
  const rows = brimRows(0.1, 0.12, 0.012, (z) => cutAt('sunHat', z) + 0.001, 0, Math.PI * 2, 72, 8,
    (th) => 0.084 - 0.01 * Math.max(0, -Math.cos(th)),
    (th, t) => -0.03 * Math.pow(t, 1.6) - 0.007 * t * t * (1 + Math.sin(3 * th + 0.7)));
  const b = sheet(rows, 0.0025, true);
  parts.push({ geometry: b.top, mat: 'main', role: 'brim' }, { geometry: b.under, mat: 'under', role: 'brim' });
  // Neck flap: hangs from under the brim around the back, longest at the nape, flaring out.
  const flapRows: V[][] = [];
  const span = 1.82;
  const N = 9, C = 40;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const row: V[] = [];
    for (let j = 0; j <= C; j++) {
      const a = -span + (2 * span * j) / C; // angle from the back
      const th = Math.PI + a;
      const side = Math.abs(a) / span;
      const yTop = cutAt('sunHat', 0.012 - 0.12 * Math.cos(th)) - 0.004;
      const yBot = -0.168 + 0.075 * side * side;
      const y = yTop + (yBot - yTop) * t;
      const flare = 1 + 0.26 * t * t + 0.03 * Math.sin(Math.PI * t);
      row.push([0.101 * flare * Math.sin(th), y, 0.012 - 0.121 * flare * Math.cos(th)]);
    }
    flapRows.push(row);
  }
  const fl = sheet(flapRows, 0.0016, false);
  parts.push({ geometry: fl.top, mat: 'main', role: 'flap' }, { geometry: fl.under, mat: 'under', role: 'flap' });
  // Chin cord from the band at each temple, down the cheeks, and under the chin.
  const cord: V[] = [];
  for (const s of [1, -1]) {
    const side: V[] = [[s * 0.099, 0.038, -0.004], [s * 0.091, -0.02, -0.03], [s * 0.076, -0.085, -0.058], [s * 0.044, -0.132, -0.078]];
    if (s > 0) cord.push(...side);
    else cord.push([0, -0.148, -0.082], ...side.reverse());
  }
  parts.push({ geometry: tube(cord, 0.0015, 80), mat: 'accent', role: 'cord' });
  return parts;
}

/** An elliptical band around a crown base, between two heights that may tilt front to back, narrowing by `taper` toward the top. */
function hatBand(rx: number, rz: number, zc: number, y0f: number, y0b: number, y1f: number, y1b: number, taper: number): THREE.BufferGeometry {
  const seg = 64, rows = 4;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * Math.PI * 2;
    const back = (1 - Math.cos(th)) / 2;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const ya = y0f + (y0b - y0f) * back, yb = y1f + (y1b - y1f) * back;
      const k = 1 - taper * t;
      pos.push(rx * k * Math.sin(th), ya + (yb - ya) * t, zc - rz * k * Math.cos(th));
    }
  }
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j, b = (i + 1) * (rows + 1) + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
