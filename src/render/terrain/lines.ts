/**
 * Boundary markings: painted lines with stakes along OB (white, red caps) and hazard (yellow)
 * polygons, and stakes along the hole's own bounds, past which everything is OB. Paint lies 2 cm
 * over the mesh's own triangles, so it never sinks into the ground or floats off it. Mando posts,
 * mando lines, and drop zones belong to the props (tee kit).
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type Material,
} from 'three';
import type { HoleWorld, Vec2 } from '../../core/types';
import { meshHeightAt } from './splat';

const PAINT_OB = new Color(0.82, 0.82, 0.8);
const PAINT_HAZARD = new Color(0.85, 0.62, 0.05);
const CAP_OB = new Color(0.75, 0.05, 0.03);
const LIFT = 0.02;

interface Ribbon {
  pos: number[];
  col: number[];
  idx: number[];
}

function inside(world: HoleWorld, x: number, z: number, pad: number): boolean {
  const b = world.bounds;
  return x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad;
}

/** A painted strip along a polyline, resampled every half meter so it follows the ground. */
function addRibbon(r: Ribbon, world: HoleWorld, pts: Vec2[], closed: boolean, width: number, color: Color): void {
  const seq = closed ? [...pts, pts[0]] : pts;
  const samples: Vec2[] = [];
  for (let i = 0; i < seq.length - 1; i++) {
    const a = seq[i];
    const b = seq[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.5));
    for (let k = 0; k < n; k++) samples.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
  }
  samples.push(seq[seq.length - 1]);
  let run: number[] = [];
  const flush = () => {
    if (run.length >= 2) {
      for (let j = 0; j < run.length - 1; j++) {
        const a = run[j];
        const b = run[j + 1];
        r.idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    run = [];
  };
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i];
    const on = inside(world, p.x, p.z, 0) && world.waterLevelAt(p.x, p.z) === -Infinity;
    if (!on) {
      flush();
      continue;
    }
    const q = samples[Math.min(samples.length - 1, i + 1)];
    const o = samples[Math.max(0, i - 1)];
    let tx = q.x - o.x;
    let tz = q.z - o.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const nx = -tz * (width / 2);
    const nz = tx * (width / 2);
    const base = r.pos.length / 3;
    for (const s of [-1, 1]) {
      const x = p.x + nx * s;
      const z = p.z + nz * s;
      r.pos.push(x, meshHeightAt(world, x, z) + LIFT, z);
      r.col.push(color.r, color.g, color.b);
    }
    run.push(base);
  }
  flush();
}

/** Points every `step` meters along a polyline. */
function every(pts: Vec2[], closed: boolean, step: number): Vec2[] {
  const seq = closed ? [...pts, pts[0]] : pts;
  const out: Vec2[] = [];
  let carry = 0;
  for (let i = 0; i < seq.length - 1; i++) {
    const a = seq[i];
    const b = seq[i + 1];
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    let d = carry;
    while (d < L) {
      out.push({ x: a.x + ((b.x - a.x) * d) / L, z: a.z + ((b.z - a.z) * d) / L });
      d += step;
    }
    carry = d - L;
  }
  return out;
}

function stakeGeometry(body: Color, cap: Color, height: number, side: number): BufferGeometry {
  const g = new BoxGeometry(side, height, side, 1, 6, 1);
  g.translate(0, height / 2 - 0.15, 0);
  const pos = g.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = pos.getY(i) > height - 0.15 - 0.16 ? cap : body;
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new BufferAttribute(col, 3));
  return g;
}

export interface LinesView {
  object: Group;
  dispose(): void;
}

export function createLines(world: HoleWorld): LinesView {
  const group = new Group();
  group.name = 'ace-lines';
  const paint: Ribbon = { pos: [], col: [], idx: [] };
  const obStakes: Vec2[] = [];
  const hzStakes: Vec2[] = [];

  for (const reg of world.obRegions) {
    const hazard = reg.kind === 'hazard';
    addRibbon(paint, world, reg.polygon, true, 0.14, hazard ? PAINT_HAZARD : PAINT_OB);
    for (const p of every(reg.polygon, true, 7)) {
      if (inside(world, p.x, p.z, 0) && world.waterLevelAt(p.x, p.z) === -Infinity) (hazard ? hzStakes : obStakes).push(p);
    }
  }
  // The hole's bounds: stakes only, a little inside so they stand on drawn ground.
  const b = world.bounds;
  const inset = 1.5;
  const rect: Vec2[] = [
    { x: b.minX + inset, z: b.minZ + inset }, { x: b.maxX - inset, z: b.minZ + inset },
    { x: b.maxX - inset, z: b.maxZ - inset }, { x: b.minX + inset, z: b.maxZ - inset },
  ];
  for (const p of every(rect, true, 14)) if (world.waterLevelAt(p.x, p.z) === -Infinity) obStakes.push(p);

  const materials: Material[] = [];
  const geometries: BufferGeometry[] = [];
  if (paint.idx.length) {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(paint.pos), 3));
    geo.setAttribute('color', new BufferAttribute(new Float32Array(paint.col), 3));
    const nrm = new Float32Array(paint.pos.length);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
    geo.setAttribute('normal', new BufferAttribute(nrm, 3));
    geo.setIndex(paint.idx);
    geo.computeBoundingSphere();
    const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    mat.name = 'ace-paint';
    const mesh = new Mesh(geo, mat);
    mesh.name = 'ace-paint';
    mesh.receiveShadow = true;
    group.add(mesh);
    materials.push(mat);
    geometries.push(geo);
  }

  const stakeMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0 });
  stakeMat.name = 'ace-stake';
  materials.push(stakeMat);
  const m4 = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const one = new Vector3(1, 1, 1);
  const v = new Vector3();
  const addStakes = (list: Vec2[], body: Color, cap: Color) => {
    if (!list.length) return;
    const geo = stakeGeometry(body, cap, 0.95, 0.05);
    geometries.push(geo);
    const inst = new InstancedMesh(geo, stakeMat, list.length);
    inst.name = 'ace-stakes';
    list.forEach((p, i) => {
      q.setFromAxisAngle(up, (p.x * 12.9898 + p.z * 78.233) % (Math.PI * 2));
      m4.compose(v.set(p.x, meshHeightAt(world, p.x, p.z), p.z), q, one);
      inst.setMatrixAt(i, m4);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = true;
    inst.receiveShadow = true;
    group.add(inst);
  };
  addStakes(obStakes, new Color(0.8, 0.8, 0.78), CAP_OB);
  addStakes(hzStakes, PAINT_HAZARD, new Color(0.05, 0.05, 0.05));

  return {
    object: group,
    dispose() {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
