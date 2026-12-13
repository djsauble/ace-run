/**
 * Signed distance primitives and a narrow-band surface-nets mesher. The body, head, hands, and hair are
 * all built as smooth unions of these, so joints blend without seams and one field gives both the
 * shape and the normals.
 */

export type Zone =
  | 'torso' | 'neck' | 'head' | 'hood'
  | 'upperArm' | 'forearm' | 'hand' | 'finger'
  | 'hip' | 'thigh' | 'shin' | 'foot'
  | 'hair' | 'facialHair';

/** Common state for every primitive. `t` is the axis parameter of the last `d` call, where it means anything. */
export abstract class Prim {
  /** Bounding sphere of the shape, for culling. */
  cx = 0; cy = 0; cz = 0; br = 0;
  /** Smooth-union radius with what came before. */
  k = 0.01;
  sub = false;
  zone: Zone = 'torso';
  /** -1 left, 0 center, 1 right (character side). */
  side = 0;
  /** Index into the owner's chain table, for skin weights. */
  chain = 0;
  /** Extra tag: finger index, shoe part, hair part. */
  tag = 0;
  t = 0;
  /** Garment offset at a point, given the axis parameter. Pushes the surface out. */
  offset: ((x: number, y: number, z: number, t: number) => number) | null = null;
  abstract d(x: number, y: number, z: number): number;
}

/** A cone with rounded ends (two spheres joined by their tangent cone). */
export class RoundCone extends Prim {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  r1: number; r2: number;
  private l2: number; private rr: number; private a2: number; private il2: number;
  private bax: number; private bay: number; private baz: number;
  constructor(a: ArrayLike<number>, b: ArrayLike<number>, r1: number, r2: number) {
    super();
    this.ax = a[0]; this.ay = a[1]; this.az = a[2];
    this.bx = b[0]; this.by = b[1]; this.bz = b[2];
    this.r1 = r1; this.r2 = r2;
    this.bax = this.bx - this.ax; this.bay = this.by - this.ay; this.baz = this.bz - this.az;
    this.l2 = this.bax * this.bax + this.bay * this.bay + this.baz * this.baz;
    this.rr = r1 - r2;
    this.a2 = this.l2 - this.rr * this.rr;
    this.il2 = 1 / this.l2;
    this.cx = (this.ax + this.bx) / 2; this.cy = (this.ay + this.by) / 2; this.cz = (this.az + this.bz) / 2;
    this.br = Math.sqrt(this.l2) / 2 + Math.max(r1, r2);
  }
  d(x: number, y: number, z: number): number {
    const pax = x - this.ax, pay = y - this.ay, paz = z - this.az;
    const l2 = this.l2;
    const yy = pax * this.bax + pay * this.bay + paz * this.baz;
    this.t = yy * this.il2;
    const zz = yy - l2;
    const qx = pax * l2 - this.bax * yy, qy = pay * l2 - this.bay * yy, qz = paz * l2 - this.baz * yy;
    const x2 = qx * qx + qy * qy + qz * qz;
    const y2 = yy * yy * l2;
    const z2 = zz * zz * l2;
    const rr = this.rr;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(zz) * this.a2 * z2 > k) return Math.sqrt(x2 + z2) * this.il2 - this.r2;
    if (Math.sign(yy) * this.a2 * y2 < k) return Math.sqrt(x2 + y2) * this.il2 - this.r1;
    return (Math.sqrt(x2 * this.a2 * this.il2) + yy * rr) * this.il2 - this.r1;
  }
}

/** Oriented ellipsoid. `m` holds the local axes as rows (world to local). Distance is iq's bound. */
export class Ellipsoid extends Prim {
  rx: number; ry: number; rz: number;
  m: number[];
  constructor(c: ArrayLike<number>, r: ArrayLike<number>, axes?: number[]) {
    super();
    this.cx = c[0]; this.cy = c[1]; this.cz = c[2];
    this.rx = r[0]; this.ry = r[1]; this.rz = r[2];
    this.m = axes ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    this.br = Math.max(this.rx, this.ry, this.rz);
  }
  d(x: number, y: number, z: number): number {
    const px = x - this.cx, py = y - this.cy, pz = z - this.cz;
    const m = this.m;
    const lx = m[0] * px + m[1] * py + m[2] * pz;
    const ly = m[3] * px + m[4] * py + m[5] * pz;
    const lz = m[6] * px + m[7] * py + m[8] * pz;
    this.t = ly / this.ry;
    const ax = lx / this.rx, ay = ly / this.ry, az = lz / this.rz;
    const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
    const bx = ax / this.rx, by = ay / this.ry, bz = az / this.rz;
    const k1 = Math.sqrt(bx * bx + by * by + bz * bz);
    if (k1 < 1e-9) return -Math.min(this.rx, this.ry, this.rz);
    return (k0 * (k0 - 1)) / k1;
  }
}

/** Oriented rounded box. Half extents exclude the rounding radius. */
export class RoundBox extends Prim {
  hx: number; hy: number; hz: number; r: number;
  m: number[];
  constructor(c: ArrayLike<number>, half: ArrayLike<number>, r: number, axes?: number[]) {
    super();
    this.cx = c[0]; this.cy = c[1]; this.cz = c[2];
    this.hx = half[0]; this.hy = half[1]; this.hz = half[2]; this.r = r;
    this.m = axes ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    this.br = Math.sqrt(this.hx * this.hx + this.hy * this.hy + this.hz * this.hz) + r;
  }
  d(x: number, y: number, z: number): number {
    const px = x - this.cx, py = y - this.cy, pz = z - this.cz;
    const m = this.m;
    const lx = Math.abs(m[0] * px + m[1] * py + m[2] * pz) - this.hx;
    const ly = Math.abs(m[3] * px + m[4] * py + m[5] * pz) - this.hy;
    const lz = Math.abs(m[6] * px + m[7] * py + m[8] * pz) - this.hz;
    this.t = (m[3] * px + m[4] * py + m[5] * pz) / (this.hy + this.r);
    const ox = Math.max(lx, 0), oy = Math.max(ly, 0), oz = Math.max(lz, 0);
    return Math.sqrt(ox * ox + oy * oy + oz * oz) + Math.min(Math.max(lx, ly, lz), 0) - this.r;
  }
}

/** A user-defined field with an explicit bounding sphere. */
export class FieldPrim extends Prim {
  fn: (x: number, y: number, z: number) => number;
  constructor(c: ArrayLike<number>, br: number, fn: (x: number, y: number, z: number) => number) {
    super();
    this.cx = c[0]; this.cy = c[1]; this.cz = c[2]; this.br = br;
    this.fn = fn;
  }
  d(x: number, y: number, z: number): number {
    return this.fn(x, y, z);
  }
}

export function smin(a: number, b: number, k: number): number {
  if (k <= 0) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

export function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

/** Rows of a rotation that maps world to a local frame whose +Y is `axis`. */
export function axesFromY(ax: number, ay: number, az: number, hintX = 1, hintY = 0, hintZ = 0): number[] {
  const l = Math.hypot(ax, ay, az);
  const yx = ax / l, yy = ay / l, yz = az / l;
  // x = normalize(hint - (hint·y) y)
  const dp = hintX * yx + hintY * yy + hintZ * yz;
  let xx = hintX - dp * yx, xy = hintY - dp * yy, xz = hintZ - dp * yz;
  let xl = Math.hypot(xx, xy, xz);
  if (xl < 1e-6) {
    xx = 0; xy = 0; xz = 1;
    const d2 = xz * yz;
    xx -= d2 * yx; xy -= d2 * yy; xz -= d2 * yz;
    xl = Math.hypot(xx, xy, xz);
  }
  xx /= xl; xy /= xl; xz /= xl;
  // z = x × y
  const zx = xy * yz - xz * yy, zy = xz * yx - xx * yz, zz = xx * yy - xy * yx;
  return [xx, xy, xz, yx, yy, yz, zx, zy, zz];
}

/** Rows for a frame rotated by Euler angles (radians, applied Y then X then Z to the local axes). */
export function axesFromEuler(rx: number, ry: number, rz: number): number[] {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // Local-to-world R = Ry * Rx * Rz; rows of R^T are its columns.
  const r00 = cy * cz + sy * sx * sz, r01 = -cy * sz + sy * sx * cz, r02 = sy * cx;
  const r10 = cx * sz, r11 = cx * cz, r12 = -sx;
  const r20 = -sy * cz + cy * sx * sz, r21 = sy * sz + cy * sx * cz, r22 = cy * cx;
  return [r00, r10, r20, r01, r11, r21, r02, r12, r22];
}

/**
 * An ordered list of primitives combined with smooth unions, then smooth subtractions.
 * Evaluation can be restricted to the primitives near a point for speed.
 */
export class Shape {
  prims: Prim[];
  constructor(prims: Prim[]) {
    this.prims = prims;
  }

  /** Primitives whose bounds come within `reach` of the sphere (x, y, z, r). */
  near(x: number, y: number, z: number, r: number, reach: number): Prim[] {
    const out: Prim[] = [];
    for (const p of this.prims) {
      const dx = p.cx - x, dy = p.cy - y, dz = p.cz - z;
      const lim = p.br + r + reach + p.k;
      if (dx * dx + dy * dy + dz * dz <= lim * lim) out.push(p);
    }
    return out;
  }

  static evalList(list: Prim[], x: number, y: number, z: number): number {
    let d = 1e3;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      let v = p.d(x, y, z);
      if (p.offset) v -= p.offset(x, y, z, p.t);
      if (p.sub) d = smax(d, -v, p.k);
      else d = smin(d, v, p.k);
    }
    return d;
  }

  eval(x: number, y: number, z: number): number {
    return Shape.evalList(this.prims, x, y, z);
  }
}

export interface MeshOut {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface PolyOptions {
  min: [number, number, number];
  max: [number, number, number];
  /** Cell size (m). */
  h: number;
  shape: Shape;
  /** Inside the region when >= 0. Quads outside are dropped. */
  region?: (x: number, y: number, z: number) => number;
  /** Lipschitz safety factor for skipping empty blocks. */
  lipschitz?: number;
  /** Newton steps that pull each vertex onto the surface. */
  project?: number;
}

const BLOCK = 4;

/**
 * Naive surface nets on a uniform grid. Blocks far from the surface (judged at a coarse grid with a
 * Lipschitz bound) are filled by interpolation instead of evaluated. Each block evaluates only the
 * primitives that can reach it.
 */
export function polygonize(o: PolyOptions): MeshOut {
  const h = o.h;
  const nx = Math.ceil((o.max[0] - o.min[0]) / h) + 1;
  const ny = Math.ceil((o.max[1] - o.min[1]) / h) + 1;
  const nz = Math.ceil((o.max[2] - o.min[2]) / h) + 1;
  const ox = o.min[0], oy = o.min[1], oz = o.min[2];
  const lip = o.lipschitz ?? 2;
  const shape = o.shape;

  const bx = Math.ceil((nx - 1) / BLOCK), by = Math.ceil((ny - 1) / BLOCK), bz = Math.ceil((nz - 1) / BLOCK);
  const cnx = bx + 1, cny = by + 1, cnz = bz + 1;
  const coarse = new Float32Array(cnx * cny * cnz);
  const bh = h * BLOCK;
  const all = shape.prims;
  for (let k = 0; k < cnz; k++) {
    for (let j = 0; j < cny; j++) {
      for (let i = 0; i < cnx; i++) {
        coarse[i + cnx * (j + cny * k)] = Shape.evalList(all, ox + i * bh, oy + j * bh, oz + k * bh);
      }
    }
  }

  const field = new Float32Array(nx * ny * nz);
  const blockDiag = bh * Math.sqrt(3);
  for (let kb = 0; kb < bz; kb++) {
    for (let jb = 0; jb < by; jb++) {
      for (let ib = 0; ib < bx; ib++) {
        const c000 = coarse[ib + cnx * (jb + cny * kb)];
        const c100 = coarse[ib + 1 + cnx * (jb + cny * kb)];
        const c010 = coarse[ib + cnx * (jb + 1 + cny * kb)];
        const c110 = coarse[ib + 1 + cnx * (jb + 1 + cny * kb)];
        const c001 = coarse[ib + cnx * (jb + cny * (kb + 1))];
        const c101 = coarse[ib + 1 + cnx * (jb + cny * (kb + 1))];
        const c011 = coarse[ib + cnx * (jb + 1 + cny * (kb + 1))];
        const c111 = coarse[ib + 1 + cnx * (jb + 1 + cny * (kb + 1))];
        const minAbs = Math.min(
          Math.abs(c000), Math.abs(c100), Math.abs(c010), Math.abs(c110),
          Math.abs(c001), Math.abs(c101), Math.abs(c011), Math.abs(c111),
        );
        const i0 = ib * BLOCK, j0 = jb * BLOCK, k0 = kb * BLOCK;
        const i1 = Math.min(i0 + BLOCK, nx - 1), j1 = Math.min(j0 + BLOCK, ny - 1), k1 = Math.min(k0 + BLOCK, nz - 1);
        // Every point of the block is within half a diagonal of some corner.
        const active = minAbs < (lip * blockDiag) / 2;
        if (!active) {
          for (let k = k0; k <= k1; k++) {
            const fz = (k - k0) / BLOCK;
            for (let j = j0; j <= j1; j++) {
              const fy = (j - j0) / BLOCK;
              for (let i = i0; i <= i1; i++) {
                const fx = (i - i0) / BLOCK;
                const a = c000 + (c100 - c000) * fx, b = c010 + (c110 - c010) * fx;
                const c = c001 + (c101 - c001) * fx, d = c011 + (c111 - c011) * fx;
                const e = a + (b - a) * fy, f = c + (d - c) * fy;
                field[i + nx * (j + ny * k)] = e + (f - e) * fz;
              }
            }
          }
          continue;
        }
        const cxw = ox + (i0 + BLOCK / 2) * h, cyw = oy + (j0 + BLOCK / 2) * h, czw = oz + (k0 + BLOCK / 2) * h;
        const list = shape.near(cxw, cyw, czw, blockDiag / 2, 0.002);
        for (let k = k0; k <= k1; k++) {
          for (let j = j0; j <= j1; j++) {
            for (let i = i0; i <= i1; i++) {
              field[i + nx * (j + ny * k)] = Shape.evalList(list, ox + i * h, oy + j * h, oz + k * h);
            }
          }
        }
      }
    }
  }

  // One vertex per cell that straddles the surface.
  const cellIndex = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const verts: number[] = [];
  const cidx = (i: number, j: number, k: number) => i + (nx - 1) * (j + (ny - 1) * k);
  const fidx = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const corner = new Float32Array(8);
  const EDGES = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = field[fidx(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))];
          corner[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, n = 0;
        for (const [a, b] of EDGES) {
          const va = corner[a], vb = corner[b];
          if ((va < 0) === (vb < 0)) continue;
          const t = va / (va - vb);
          sx += (a & 1) + (((b & 1) - (a & 1)) * t);
          sy += ((a >> 1) & 1) + ((((b >> 1) & 1) - ((a >> 1) & 1)) * t);
          sz += ((a >> 2) & 1) + ((((b >> 2) & 1) - ((a >> 2) & 1)) * t);
          n++;
        }
        cellIndex[cidx(i, j, k)] = verts.length / 3;
        verts.push(ox + (i + sx / n) * h, oy + (j + sy / n) * h, oz + (k + sz / n) * h);
      }
    }
  }

  // Quads across every grid edge with a sign change.
  const quads: number[] = [];
  const region = o.region;
  const pushQuad = (a: number, b: number, c: number, d: number, flip: boolean, mx: number, my: number, mz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (region && region(mx, my, mz) < 0) return;
    if (flip) quads.push(a, d, c, b);
    else quads.push(a, b, c, d);
  };
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const v0 = field[fidx(i, j, k)];
        const in0 = v0 < 0;
        if (i < nx - 1 && j > 0 && k > 0 && j < ny - 1 && k < nz - 1) {
          const v1 = field[fidx(i + 1, j, k)];
          if (in0 !== (v1 < 0)) {
            pushQuad(
              cellIndex[cidx(i, j - 1, k - 1)], cellIndex[cidx(i, j, k - 1)],
              cellIndex[cidx(i, j, k)], cellIndex[cidx(i, j - 1, k)], !in0,
              ox + (i + 0.5) * h, oy + j * h, oz + k * h,
            );
          }
        }
        if (j < ny - 1 && i > 0 && k > 0 && i < nx - 1 && k < nz - 1) {
          const v1 = field[fidx(i, j + 1, k)];
          if (in0 !== (v1 < 0)) {
            pushQuad(
              cellIndex[cidx(i - 1, j, k - 1)], cellIndex[cidx(i - 1, j, k)],
              cellIndex[cidx(i, j, k)], cellIndex[cidx(i, j, k - 1)], !in0,
              ox + i * h, oy + (j + 0.5) * h, oz + k * h,
            );
          }
        }
        if (k < nz - 1 && i > 0 && j > 0 && i < nx - 1 && j < ny - 1) {
          const v1 = field[fidx(i, j, k + 1)];
          if (in0 !== (v1 < 0)) {
            pushQuad(
              cellIndex[cidx(i - 1, j - 1, k)], cellIndex[cidx(i, j - 1, k)],
              cellIndex[cidx(i, j, k)], cellIndex[cidx(i - 1, j, k)], !in0,
              ox + i * h, oy + j * h, oz + (k + 0.5) * h,
            );
          }
        }
      }
    }
  }

  // Keep only vertices that some quad uses.
  const nv = verts.length / 3;
  const remap = new Int32Array(nv).fill(-1);
  let used = 0;
  for (const q of quads) if (remap[q] < 0) remap[q] = used++;
  const positions = new Float32Array(used * 3);
  for (let v = 0; v < nv; v++) {
    const r = remap[v];
    if (r < 0) continue;
    positions[r * 3] = verts[v * 3];
    positions[r * 3 + 1] = verts[v * 3 + 1];
    positions[r * 3 + 2] = verts[v * 3 + 2];
  }

  // Pull vertices onto the surface and take normals from the field gradient.
  const normals = new Float32Array(used * 3);
  const eps = h * 0.25;
  const steps = o.project ?? 1;
  for (let v = 0; v < used; v++) {
    let x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const list = shape.near(x, y, z, h * 2, 0.002);
    let gx = 0, gy = 0, gz = 0;
    for (let s = 0; s <= steps; s++) {
      const f = Shape.evalList(list, x, y, z);
      gx = Shape.evalList(list, x + eps, y, z) - Shape.evalList(list, x - eps, y, z);
      gy = Shape.evalList(list, x, y + eps, z) - Shape.evalList(list, x, y - eps, z);
      gz = Shape.evalList(list, x, y, z + eps) - Shape.evalList(list, x, y, z - eps);
      const gl = Math.hypot(gx, gy, gz) || 1;
      gx /= gl; gy /= gl; gz /= gl;
      if (s === steps) break;
      const step = Math.max(-h * 0.5, Math.min(h * 0.5, f));
      x -= gx * step; y -= gy * step; z -= gz * step;
    }
    positions[v * 3] = x; positions[v * 3 + 1] = y; positions[v * 3 + 2] = z;
    normals[v * 3] = gx; normals[v * 3 + 1] = gy; normals[v * 3 + 2] = gz;
  }

  // Split each quad along its shorter diagonal.
  const indices = new Uint32Array((quads.length / 4) * 6);
  let w = 0;
  for (let q = 0; q < quads.length; q += 4) {
    const a = remap[quads[q]], b = remap[quads[q + 1]], c = remap[quads[q + 2]], d = remap[quads[q + 3]];
    const dac = dist2(positions, a, c), dbd = dist2(positions, b, d);
    if (dac <= dbd) {
      indices[w++] = a; indices[w++] = b; indices[w++] = c;
      indices[w++] = a; indices[w++] = c; indices[w++] = d;
    } else {
      indices[w++] = a; indices[w++] = b; indices[w++] = d;
      indices[w++] = b; indices[w++] = c; indices[w++] = d;
    }
  }
  return { positions, normals, indices };
}

function dist2(p: Float32Array, a: number, b: number): number {
  const dx = p[a * 3] - p[b * 3], dy = p[a * 3 + 1] - p[b * 3 + 1], dz = p[a * 3 + 2] - p[b * 3 + 2];
  return dx * dx + dy * dy + dz * dz;
}
