/**
 * Stand-in scenery for the camera and effects debug scenes while terrain and props are built
 * elsewhere: a plain ground from world.grid, a coarse skirt, posts with simple canopies for trees,
 * plain boxes for walls, a basket, a capsule golfer, and a disc. Also throws (real physics when it
 * runs, else a parabola) and previews built from them.
 */
import {
  BoxGeometry, BufferAttribute, CapsuleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Group, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, PlaneGeometry, Quaternion, SphereGeometry, TorusGeometry, Vector3, BufferGeometry,
} from 'three';
import { SURFACE_TYPES } from '../../core/constants';
import { dirToHeading } from '../../core/math';
import type { FlightPrediction, HoleWorld, ReleaseState, SurfaceType, ThrowResult, Vec3, WallKind, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { releaseFromAngles, simulateThrow } from '../../physics/sim';

const SURFACE_COLOR: Record<SurfaceType, string> = {
  tee: '#9a988f', fairway: '#58873a', green: '#6aa246', rough: '#4b7330', deepRough: '#6e7a3e', forestFloor: '#4a3e2b',
  dirt: '#8a6a4a', sand: '#d6c597', rock: '#7d7770', path: '#a08b6c', water: '#2f5d73',
};

export const CALM_WIND: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x, _y, _z, _t, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

export function buildWorldSet(world: HoleWorld): Group {
  const set = new Group();
  set.name = 'camera-debug-set';
  set.add(groundMesh(world), skirtMesh(world), treeMeshes(world), basketMesh(world));
  for (const w of world.water) set.add(waterMesh(world, w.polygon, w.level));
  if (world.rocks.length) set.add(rockMeshes(world));
  if (world.walls.length) set.add(wallMeshes(world));
  const tee = world.tees.pro;
  const pad = new Mesh(new PlaneGeometry(tee.width, tee.length), new MeshStandardMaterial({ color: '#a7a49b', roughness: 0.9 }));
  pad.rotation.set(-Math.PI / 2, 0, -tee.heading);
  pad.position.set(tee.x, tee.y + 0.03, tee.z);
  pad.receiveShadow = true;
  set.add(pad);
  return set;
}

function groundMesh(world: HoleWorld): Mesh {
  const g = world.grid;
  const geo = new PlaneGeometry(1, 1, g.cols - 1, g.rows - 1);
  const pos = geo.getAttribute('position') as BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const c = new Color();
  const colors = SURFACE_TYPES.map((s) => new Color(SURFACE_COLOR[s as SurfaceType]));
  for (let r = 0; r < g.rows; r++) {
    for (let k = 0; k < g.cols; k++) {
      const i = r * g.cols + k;
      pos.setXYZ(i, g.originX + k * g.cell, g.heights[i], g.originZ + r * g.cell);
      c.copy(colors[g.surface[i]] ?? colors[1]);
      // A little variation so slopes and distance read.
      const n = Math.sin(k * 0.37 + r * 0.11) * Math.cos(r * 0.29 - k * 0.07) * 0.06;
      col[i * 3] = c.r * (1 + n);
      col[i * 3 + 1] = c.g * (1 + n);
      col[i * 3 + 2] = c.b * (1 + n);
    }
  }
  geo.setAttribute('color', new BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const m = new Mesh(geo, new MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
  m.receiveShadow = true;
  m.name = 'debug-ground';
  return m;
}

function skirtMesh(world: HoleWorld): Mesh {
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const half = 450;
  const n = 90;
  const geo = new PlaneGeometry(1, 1, n, n);
  const pos = geo.getAttribute('position') as BufferAttribute;
  for (let r = 0; r <= n; r++) {
    for (let k = 0; k <= n; k++) {
      const i = r * (n + 1) + k;
      const x = cx - half + (2 * half * k) / n;
      const z = cz - half + (2 * half * r) / n;
      const inside = x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ;
      // Tucked under the detailed ground inside the bounds.
      pos.setXYZ(i, x, world.heightAt(x, z) - (inside ? 0.6 : 0.05), z);
    }
  }
  geo.computeVertexNormals();
  const color = world.theme === 'desert' ? '#8a6a4a' : world.theme === 'forest' ? '#3f4a2a' : '#6b7a3e';
  const m = new Mesh(geo, new MeshStandardMaterial({ color, roughness: 1 }));
  m.receiveShadow = true;
  return m;
}

function treeMeshes(world: HoleWorld): Group {
  const g = new Group();
  const trees = world.trees;
  if (!trees.length) return g;
  const trunkGeo = new CylinderGeometry(0.7, 1, 1, 8, 1);
  trunkGeo.translate(0, 0.5, 0);
  const coneGeo = new ConeGeometry(1, 1, 10, 1);
  coneGeo.translate(0, 0.5, 0);
  const ballGeo = new SphereGeometry(1, 12, 8);
  const trunks = new InstancedMesh(trunkGeo, new MeshStandardMaterial({ color: '#5a4332', roughness: 0.9 }), trees.length);
  const cones = new InstancedMesh(coneGeo, new MeshStandardMaterial({ color: '#2c4a26', roughness: 0.85 }), trees.length);
  const balls = new InstancedMesh(ballGeo, new MeshStandardMaterial({ color: '#46652b', roughness: 0.85 }), trees.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const s = new Vector3();
  const p = new Vector3();
  let nc = 0;
  let nb = 0;
  trees.forEach((t, i) => {
    m.compose(p.set(t.x, t.y - 0.2, t.z), q.identity(), s.set(t.trunkRadius, t.height, t.trunkRadius));
    trunks.setMatrixAt(i, m);
    if (t.archetype === 'snag' || t.canopyRadius <= 0) return;
    if (t.archetype === 'conifer') {
      m.compose(p.set(t.x, t.y + t.canopyBottom, t.z), q, s.set(t.canopyRadius, Math.max(0.5, t.height - t.canopyBottom), t.canopyRadius));
      cones.setMatrixAt(nc++, m);
    } else {
      const ry = Math.max(0.4, (t.height - t.canopyBottom) / 2);
      m.compose(p.set(t.x, t.y + t.canopyBottom + ry, t.z), q, s.set(t.canopyRadius, ry, t.canopyRadius));
      balls.setMatrixAt(nb++, m);
    }
  });
  cones.count = nc;
  balls.count = nb;
  for (const im of [trunks, cones, balls]) {
    im.castShadow = true;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    g.add(im);
  }
  return g;
}

function rockMeshes(world: HoleWorld): InstancedMesh {
  const im = new InstancedMesh(new SphereGeometry(1, 10, 8), new MeshStandardMaterial({ color: '#7a746c', roughness: 0.9 }), world.rocks.length);
  const m = new Matrix4();
  world.rocks.forEach((r, i) => {
    m.compose(new Vector3(r.x, r.y, r.z), new Quaternion(), new Vector3(r.radius, r.radius * r.squash, r.radius));
    im.setMatrixAt(i, m);
  });
  im.castShadow = true;
  return im;
}

const WALL_COLOR: Record<WallKind, string> = { brick: '#8e4a36', stone: '#8a877f', railing: '#1d1f22', post: '#2a2c30', log: '#6b523a' };

/** One box per wall box, as physics sees it, colored by kind. */
function wallMeshes(world: HoleWorld): InstancedMesh {
  const geo = new BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  const im = new InstancedMesh(geo, new MeshStandardMaterial({ roughness: 0.9 }), world.walls.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const c = new Color();
  world.walls.forEach((b, i) => {
    // A box standing on the ground is drawn down a little into it, as it is solid there.
    const lo = b.bottom > 0 ? b.bottom : -0.4;
    q.setFromAxisAngle(up, -b.heading);
    m.compose(new Vector3(b.x, b.y + lo, b.z), q, new Vector3(2 * b.halfThickness, b.top - lo, 2 * b.halfLength));
    im.setMatrixAt(i, m);
    im.setColorAt(i, c.set(WALL_COLOR[b.kind]));
  });
  im.castShadow = true;
  im.receiveShadow = true;
  im.computeBoundingSphere();
  return im;
}

function waterMesh(world: HoleWorld, poly: { x: number; z: number }[], level: number): Mesh {
  const pts = poly.map((p) => new Vector3(p.x, level, p.z));
  const geo = new BufferGeometry();
  const verts: number[] = [];
  for (let i = 1; i < pts.length - 1; i++) verts.push(...pts[0].toArray(), ...pts[i].toArray(), ...pts[i + 1].toArray());
  geo.setAttribute('position', new BufferAttribute(new Float32Array(verts), 3));
  geo.computeVertexNormals();
  void world;
  return new Mesh(geo, new MeshStandardMaterial({ color: '#2b5468', roughness: 0.15, metalness: 0.1, side: DoubleSide }));
}

function basketMesh(world: HoleWorld): Group {
  const g = new Group();
  const metal = new MeshStandardMaterial({ color: '#b9bcc0', metalness: 0.9, roughness: 0.35 });
  const pole = new Mesh(new CylinderGeometry(0.022, 0.022, 1.44, 10), metal);
  pole.position.y = 0.72;
  const tray = new Mesh(new CylinderGeometry(0.33, 0.3, 0.19, 24, 1, true), metal);
  tray.position.y = 0.72;
  const band = new Mesh(new TorusGeometry(0.28, 0.05, 6, 24), new MeshStandardMaterial({ color: '#f2c230', roughness: 0.5 }));
  band.rotation.x = Math.PI / 2;
  band.position.y = 1.39;
  const chains = new Mesh(new CylinderGeometry(0.27, 0.06, 0.63, 16, 1, true), new MeshStandardMaterial({ color: '#c9ccd0', metalness: 0.8, roughness: 0.4, transparent: true, opacity: 0.55 }));
  chains.position.y = 1.015;
  for (const m of [pole, tray, band, chains]) {
    m.castShadow = true;
    g.add(m);
  }
  g.position.set(world.basket.x, world.basket.y, world.basket.z);
  return g;
}

export function golferMesh(color = '#d9573b'): Group {
  const g = new Group();
  const body = new Mesh(new CapsuleGeometry(0.22, 1.2, 6, 12), new MeshStandardMaterial({ color, roughness: 0.7 }));
  body.position.y = 0.82;
  const head = new Mesh(new SphereGeometry(0.13, 16, 12), new MeshStandardMaterial({ color: '#b98a6a', roughness: 0.6 }));
  head.position.y = 1.68;
  body.castShadow = true;
  head.castShadow = true;
  g.add(body, head);
  return g;
}

export function discMesh(id = 'tempest'): Mesh {
  const d = discById(id);
  const m = new Mesh(new CylinderGeometry(d.diameterM / 2, d.diameterM / 2 * 0.92, d.heightM, 32), new MeshStandardMaterial({ color: d.color, roughness: 0.45 }));
  m.castShadow = true;
  return m;
}

export interface ThrowSpec {
  disc: string;
  from: Vec3;
  heading: number;
  speed: number;
  hyzerDeg: number;
  launchDeg: number;
  noseDeg?: number;
}

function release(spec: ThrowSpec): ReleaseState {
  return releaseFromAngles(discById(spec.disc), {
    position: { x: spec.from.x, y: spec.from.y + 1, z: spec.from.z },
    speed: spec.speed,
    heading: spec.heading,
    hyzerDeg: spec.hyzerDeg,
    launchDeg: spec.launchDeg,
    noseDeg: spec.noseDeg ?? -1,
    spinRatio: 0.5,
    spinSign: -1,
  });
}

/** A real simulated throw, or a parabola when the simulator is not available. */
export function makeThrow(world: HoleWorld, spec: ThrowSpec, ideal = false): { result: ThrowResult; real: boolean } {
  try {
    return { result: simulateThrow(world, CALM_WIND, discById(spec.disc), release(spec), { seed: 7, ideal }), real: true };
  } catch (err) {
    console.warn('simulateThrow failed; using a parabola', err);
    return { result: parabola(world, spec), real: false };
  }
}

function parabola(world: HoleWorld, spec: ThrowSpec): ThrowResult {
  const hz = 120;
  const dir = { x: Math.sin(spec.heading), z: -Math.cos(spec.heading) };
  const la = (spec.launchDeg * Math.PI) / 180;
  const vh = spec.speed * Math.cos(la) * 0.9;
  const vy = spec.speed * Math.sin(la) + 3;
  const out: number[] = [];
  let x = spec.from.x, y = spec.from.y + 1, z = spec.from.z;
  let t = 0;
  let landed = -1;
  for (let i = 0; i < hz * 12; i++) {
    t = i / hz;
    if (landed < 0) {
      x = spec.from.x + dir.x * vh * t;
      z = spec.from.z + dir.z * vh * t;
      y = spec.from.y + 1 + vy * t - 3.2 * t * t;
      const g = world.heightAt(x, z);
      if (y <= g) {
        y = g;
        landed = i;
      }
    } else {
      const ts = (i - landed) / hz;
      const slide = Math.min(6, 8 * ts - 2 * ts * ts);
      x += 0; z += 0;
      const px = out[landed * 7] + dir.x * Math.max(0, slide);
      const pz = out[landed * 7 + 2] + dir.z * Math.max(0, slide);
      out.push(px, world.heightAt(px, pz), pz, 0, 0, 0, 1);
      if (ts > 2) break;
      continue;
    }
    out.push(x, y, z, 0, 0, 0, 1);
  }
  const n = out.length / 7;
  const pos = (i: number) => ({ x: out[i * 7], y: out[i * 7 + 1], z: out[i * 7 + 2] });
  const rest = pos(n - 1);
  return {
    sampleHz: hz,
    count: n,
    samples: new Float32Array(out),
    events: [
      { type: 'release', t: 0, position: pos(0), speed: spec.speed, intensity: 0 },
      { type: 'ground', t: landed / hz, position: pos(landed), speed: vh, intensity: 0.5, surface: 'fairway' },
      { type: 'rest', t: (n - 1) / hz, position: rest, speed: 0, intensity: 0 },
    ],
    firstGround: landed,
    rest: { position: rest, orientation: { x: 0, y: 0, z: 0, w: 1 }, surface: world.surfaceAt(rest.x, rest.z), inBasket: false, inWater: false },
    stats: { releaseSpeed: spec.speed, spinRpm: 900, carry: 0, total: 0, apex: 0, airTime: landed / hz, totalTime: (n - 1) / hz },
  };
}

/** A preview built from an ideal throw, the way predictFlight describes it. */
export function predictionFrom(world: HoleWorld, result: ThrowResult): FlightPrediction {
  const s = result.samples;
  const blockedEv = result.events.find((e) => e.type === 'trunk' || e.type === 'rock' || e.type === 'wall');
  const end = result.firstGround >= 0 ? result.firstGround : result.count - 1;
  const blockedAt = blockedEv ? Math.min(end, Math.round(blockedEv.t * result.sampleHz)) : end;
  const count = Math.max(2, blockedAt + 1);
  const points = new Float32Array(count * 3);
  let apex = -Infinity;
  for (let i = 0; i < count; i++) {
    points[i * 3] = s[i * 7];
    points[i * 3 + 1] = s[i * 7 + 1];
    points[i * 3 + 2] = s[i * 7 + 2];
    apex = Math.max(apex, s[i * 7 + 1] - s[1]);
  }
  const li = end;
  const landing = { x: s[li * 7], y: s[li * 7 + 1], z: s[li * 7 + 2] };
  const rest = result.rest.position;
  return {
    points,
    count,
    landing,
    rest,
    restSurface: result.rest.surface,
    restOb: world.obAt(rest.x, rest.z) === 1,
    restInBasket: result.rest.inBasket,
    blocked: blockedEv ? { ...blockedEv.position } : null,
    apex,
    carry: Math.hypot(landing.x - s[0], landing.z - s[2]),
    total: Math.hypot(rest.x - s[0], rest.z - s[2]),
    airTime: li / result.sampleHz,
  };
}

/** Heading from the tee toward the fairway about `ahead` meters along the path. */
export function fairwayHeading(world: HoleWorld, ahead = 90): number {
  const tee = world.tees.pro;
  let best = world.path[world.path.length - 1];
  let acc = 0;
  for (let i = 1; i < world.path.length; i++) {
    acc += Math.hypot(world.path[i].x - world.path[i - 1].x, world.path[i].z - world.path[i - 1].z);
    if (acc >= ahead) {
      best = world.path[i];
      break;
    }
  }
  return dirToHeading(best.x - tee.x, best.z - tee.z);
}
