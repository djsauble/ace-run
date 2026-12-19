/**
 * Deadfall (DESIGN §11, Trees and props): the fallen trunks, limbs, and stumps of a hole, drawn from
 * its `log` wall boxes so what shows is what stops a disc. A run of boxes is one log lying along
 * the ground; a single square box is a stump. Each is a round of wood inside its box, in old bark
 * with moss along the top, a paler broken or sawn end, and a stump's rings.
 *
 * One merged mesh a hole. buildDeadfall is node-safe, so tests can check every vertex against its box.
 */
import { BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { createRng, hashSeed } from '../../core/rng';
import type { HoleWorld, WallBox } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { acquireSet, trySet, type SetRef } from './textures';

export interface DeadfallSystem {
  readonly object: Group;
  /** Logs and stumps drawn. */
  readonly count: number;
  dispose(): void;
}

export interface DeadfallArrays {
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  /** Linear tint: bark, moss, or bare wood. */
  color: Float32Array;
  index: Uint32Array;
  /** Per vertex, the index into `boxes` of the box it belongs to (tests). */
  owner: Int32Array;
  /** Logs and stumps. */
  count: number;
}

/** Radial segments of a log and of a stump. */
const SIDES = 10;
/** How far a round of wood is let into the ground (m). */
const SUNK_M = 0.06;
/** Bark repeats every this many meters. */
const TILE_M = 0.9;

const BARK: [number, number, number] = [0.62, 0.58, 0.5];
const MOSS: [number, number, number] = [0.34, 0.5, 0.16];
const WOOD: [number, number, number] = [1.9, 1.5, 0.95];
const HEART: [number, number, number] = [1.25, 0.9, 0.52];

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  own: number[] = [];
  owner = 0;

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, c: [number, number, number]): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(c[0], c[1], c[2]);
    this.own.push(this.owner);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }
}

const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];

/** A stump: a flared round of wood from under the ground to the box's top, sawn off level. */
function stump(B: Builder, b: WallBox, rng: ReturnType<typeof createRng>): void {
  const R = b.halfThickness;
  const top = b.y + b.top;
  // Lumps round the foot, the same up the whole stump so the bark runs straight.
  const lump: number[] = [];
  for (let k = 0; k < SIDES; k++) lump.push(rng.range(0.9, 1));
  const turn = rng.range(0, Math.PI * 2);
  const rows: [number, number][] = [[b.y - 0.3, 1], [b.y + 0.02, 1], [b.y + b.top * 0.35, 0.88], [top, 0.84]];
  const ring: number[][] = [];
  rows.forEach(([y, k], ri) => {
    const row: number[] = [];
    for (let s = 0; s <= SIDES; s++) {
      const a = turn + (s / SIDES) * Math.PI * 2;
      const r = R * k * lump[s % SIDES];
      const moss = ri === 3 ? 0.35 : ri === 0 ? 0 : 0.12;
      row.push(B.vert(b.x + Math.cos(a) * r, y, b.z + Math.sin(a) * r, Math.cos(a), 0.15, Math.sin(a), (s / SIDES) * Math.max(1, Math.round((2 * Math.PI * R) / TILE_M)), y / TILE_M, mix(BARK, MOSS, moss)));
    }
    ring.push(row);
  });
  for (let ri = 0; ri + 1 < ring.length; ri++) {
    for (let s = 0; s < SIDES; s++) {
      const a = ring[ri][s], c = ring[ri][s + 1], d = ring[ri + 1][s], e = ring[ri + 1][s + 1];
      B.tri(a, d, c);
      B.tri(c, d, e);
    }
  }
  // The sawn top: pale wood, darker at the heart, a touch of moss creeping in from the bark.
  const mid = B.vert(b.x, top, b.z, 0, 1, 0, 0.5, 0.5, HEART);
  const cap: number[] = [];
  for (let s = 0; s <= SIDES; s++) {
    const a = turn + (s / SIDES) * Math.PI * 2;
    const r = R * 0.84 * lump[s % SIDES];
    cap.push(B.vert(b.x + Math.cos(a) * r, top, b.z + Math.sin(a) * r, 0, 1, 0, 0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a), mix(WOOD, MOSS, 0.2)));
  }
  for (let s = 0; s < SIDES; s++) B.tri(mid, cap[s + 1], cap[s]);
}

/** A log: one tube through its boxes, lying on the ground under each, with a broken end at each end. */
function log(B: Builder, boxes: WallBox[], first: number, heightAt: (x: number, z: number) => number, rng: ReturnType<typeof createRng>): void {
  // Stations: the two ends of every box, joined where boxes meet.
  const pts: { x: number; z: number; box: number }[] = [];
  boxes.forEach((b, k) => {
    const sx = Math.sin(b.heading);
    const sz = -Math.cos(b.heading);
    if (k === 0) pts.push({ x: b.x - sx * b.halfLength, z: b.z - sz * b.halfLength, box: first });
    pts.push({ x: b.x + sx * b.halfLength, z: b.z + sz * b.halfLength, box: first + k });
  });
  // A station in the middle of a long single box, so the log can sag to the ground there.
  if (pts.length === 2) pts.splice(1, 0, { x: (pts[0].x + pts[1].x) / 2, z: (pts[0].z + pts[1].z) / 2, box: first });
  const b0 = boxes[0];
  const R0 = Math.min(b0.halfThickness, b0.top / 2);
  const taper = rng.range(0.72, 0.92);
  const flip = rng.next() < 0.5;
  const mossSide = rng.range(0.35, 0.9);
  const n = pts.length;
  const rings: number[][] = [];
  let along = 0;
  const centers: [number, number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0;
    const r = R0 * (1 - (1 - taper) * (flip ? 1 - t : t));
    const p = pts[i];
    if (i > 0) along += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
    centers.push([p.x, heightAt(p.x, p.z) + r - SUNK_M, p.z, r]);
  }
  for (let i = 0; i < n; i++) {
    const a = centers[Math.max(0, i - 1)];
    const c = centers[Math.min(n - 1, i + 1)];
    let dx = c[0] - a[0], dy = c[1] - a[1], dz = c[2] - a[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    // Across the log, level; and the third axis, up and square to both.
    const hl = Math.hypot(dx, dz) || 1;
    const ax = -dz / hl, az = dx / hl;
    const ux = -dy * az, uy = dz * ax - dx * az, uz = dy * ax;
    const [cx, cy, cz, r] = centers[i];
    B.owner = pts[i].box;
    const v = (i === 0 ? 0 : Math.hypot(centers[i][0] - centers[0][0], centers[i][2] - centers[0][2])) / TILE_M;
    const row: number[] = [];
    for (let s = 0; s <= SIDES; s++) {
      const ang = (s / SIDES) * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const nx = ax * ca + ux * sa, ny = uy * sa, nz = az * ca + uz * sa;
      // Moss on the upper side, heavier along one flank.
      const moss = Math.max(0, sa) * mossSide * (0.6 + 0.4 * Math.max(0, ca));
      row.push(B.vert(cx + nx * r, cy + ny * r, cz + nz * r, nx, ny, nz, (s / SIDES) * Math.max(1, Math.round((2 * Math.PI * R0) / TILE_M)), v, mix(BARK, MOSS, moss)));
    }
    rings.push(row);
  }
  for (let i = 0; i + 1 < n; i++) {
    for (let s = 0; s < SIDES; s++) {
      const a = rings[i][s], c = rings[i][s + 1], d = rings[i + 1][s], e = rings[i + 1][s + 1];
      B.tri(a, c, d);
      B.tri(c, e, d);
    }
  }
  // Ends: bare, weathered wood.
  for (const end of [0, n - 1]) {
    const o = centers[end];
    const q = centers[end === 0 ? 1 : n - 2];
    let dx = o[0] - q[0], dy = o[1] - q[1], dz = o[2] - q[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    B.owner = pts[end].box;
    const mid = B.vert(o[0], o[1], o[2], dx, dy, dz, 0.5, 0.5, HEART);
    const rim: number[] = [];
    for (let s = 0; s <= SIDES; s++) {
      const k = rings[end][s] * 3;
      const ang = (s / SIDES) * Math.PI * 2;
      rim.push(B.vert(B.pos[k], B.pos[k + 1], B.pos[k + 2], dx, dy, dz, 0.5 + 0.5 * Math.cos(ang), 0.5 + 0.5 * Math.sin(ang), WOOD));
    }
    for (let s = 0; s < SIDES; s++) {
      if (end === 0) B.tri(mid, rim[s + 1], rim[s]);
      else B.tri(mid, rim[s], rim[s + 1]);
    }
  }
}

/** The hole's deadfall as plain arrays, in world coordinates. Boxes of other kinds are ignored. */
export function buildDeadfall(boxes: WallBox[], heightAt: (x: number, z: number) => number): DeadfallArrays {
  const B = new Builder();
  let count = 0;
  let i = 0;
  while (i < boxes.length) {
    const b = boxes[i];
    if (b.kind !== 'log') { i++; continue; }
    let j = i + 1;
    while (j < boxes.length && boxes[j].kind === 'log' && boxes[j].wall === b.wall) j++;
    const rng = createRng(hashSeed('deadfall', b.wall, Math.round(b.x * 10), Math.round(b.z * 10)));
    B.owner = i;
    if (j - i === 1 && Math.abs(b.halfLength - b.halfThickness) < 1e-6) stump(B, b, rng);
    else log(B, boxes.slice(i, j), i, heightAt, rng);
    count++;
    i = j;
  }
  return {
    position: Float32Array.from(B.pos), normal: Float32Array.from(B.nor), uv: Float32Array.from(B.uv), color: Float32Array.from(B.col),
    index: Uint32Array.from(B.idx), owner: Int32Array.from(B.own), count,
  };
}

/** Null on a hole with no deadfall. */
export async function createDeadfall(ace: AceRenderer, world: Pick<HoleWorld, 'walls' | 'heightAt'>): Promise<DeadfallSystem | null> {
  if (!world.walls.some((b) => b.kind === 'log')) return null;
  const arrays = buildDeadfall(world.walls, (x, z) => world.heightAt(x, z));
  const ref: SetRef = acquireSet(ace, 'props/bark/brown');
  const set = await trySet(ref);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(arrays.position, 3));
  geo.setAttribute('normal', new BufferAttribute(arrays.normal, 3));
  geo.setAttribute('uv', new BufferAttribute(arrays.uv, 2));
  geo.setAttribute('color', new BufferAttribute(arrays.color, 3));
  geo.setIndex(new BufferAttribute(arrays.index, 1));
  geo.computeBoundingSphere();
  const mat = new MeshStandardMaterial({
    name: 'ace-deadfall', color: set ? '#ffffff' : '#6f5c44', map: set?.albedo ?? null, normalMap: set?.normal ?? null,
    roughnessMap: set?.roughness ?? null, roughness: 1, metalness: 0, vertexColors: true,
  });
  const mesh = new Mesh(geo, mat);
  mesh.name = 'ace-deadfall';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const root = new Group();
  root.name = 'ace-deadfall';
  root.add(mesh);
  return {
    object: root,
    count: arrays.count,
    dispose() {
      root.removeFromParent();
      geo.dispose();
      mat.dispose();
      ref.release();
    },
  };
}
