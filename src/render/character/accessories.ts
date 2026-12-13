/**
 * Headwear and eyewear as small parametric meshes in canonical head space. They ride the head bone
 * rigidly. Sizes leave room for hair, which hair.ts clips to the same crown volume. The flat cap,
 * fedora, and sun hat live in hats.ts.
 */
import * as THREE from 'three';
import type { FrameStyle, GolferAppearance, Headwear } from '../../core/types';
import { buildFedora, buildFlatCap, buildSunHat, NEW_HAT_CUT, type HatMat, type HatPart, type HatRole } from './hats';
import type { Rig } from './rig';

/** Where the crown's lower edge sits: height at the front (z = -0.1) and the back (z = 0.11). */
export const HAT_CUT: Record<Exclude<Headwear, 'none'>, [number, number]> = {
  cap: [0.042, 0.0],
  capBackward: [0.03, 0.006],
  beanie: [0.03, -0.022],
  bucket: [0.048, 0.048],
  visor: [0.03, 0.0],
  headband: [0.05, 0.02],
  ...NEW_HAT_CUT,
};

/** Canonical eye height; photo faces are fitted so their eyes land here (face.ts CANON.eyeY). */
const EYE_Y = 0;

const CROWN: Record<string, [number, number, number, number]> = {
  // rx, ry, rz, center y
  cap: [0.095, 0.1, 0.116, 0.03],
  capBackward: [0.095, 0.1, 0.116, 0.03],
  beanie: [0.093, 0.112, 0.114, 0.026],
};

function cutY(style: Exclude<Headwear, 'none'>, z: number): number {
  const [f, b] = HAT_CUT[style];
  return f + ((z + 0.1) / 0.21) * (b - f);
}

/** A dome on an ellipsoid, from the top down to the cut plane. */
function dome(style: 'cap' | 'capBackward' | 'beanie', grow = 0): THREE.BufferGeometry {
  const [rx0, ry0, rz0, cy] = CROWN[style];
  const rx = rx0 + grow, ry = ry0 + grow, rz = rz0 + grow;
  const segU = 48, segV = 18;
  const pos: number[] = [];
  const uv: number[] = [];
  const P = (theta: number, phi: number): [number, number, number] => [
    rx * Math.sin(phi) * Math.sin(theta),
    cy + ry * Math.cos(phi),
    0.01 - rz * Math.sin(phi) * Math.cos(theta),
  ];
  for (let i = 0; i <= segU; i++) {
    const theta = (i / segU) * Math.PI * 2;
    // Find where this meridian meets the cut plane.
    let lo = 0, hi = Math.PI;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      const p = P(theta, mid);
      if (p[1] > cutY(style, p[2])) lo = mid;
      else hi = mid;
    }
    for (let j = 0; j <= segV; j++) {
      const phi = (j / segV) * lo;
      pos.push(...P(theta, phi));
      uv.push(i / segU, j / segV);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < segU; i++) {
    for (let j = 0; j < segV; j++) {
      const a = i * (segV + 1) + j, b = (i + 1) * (segV + 1) + j;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Lower edge of a dome at an azimuth. */
function domeEdge(style: 'cap' | 'capBackward' | 'beanie', theta: number): [number, number, number] {
  const [rx, ry, rz, cy] = CROWN[style];
  const P = (phi: number): [number, number, number] => [
    rx * Math.sin(phi) * Math.sin(theta), cy + ry * Math.cos(phi), 0.01 - rz * Math.sin(phi) * Math.cos(theta),
  ];
  let lo = 0, hi = Math.PI;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    const p = P(mid);
    if (p[1] > cutY(style, p[2])) lo = mid;
    else hi = mid;
  }
  return P(lo);
}

/** A thin curved plate from an inner edge outward, with top, bottom, and rim. */
function plate(inner: [number, number, number][], outer: [number, number, number][], thick: number): THREE.BufferGeometry {
  const n = inner.length;
  const rows = 6;
  const pos: number[] = [];
  const surf = (offset: number) => {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= rows; j++) {
        const t = j / rows;
        const a = inner[i], b = outer[i];
        const sag = Math.sin(t * Math.PI) * 0.0;
        pos.push(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + offset - sag, a[2] + (b[2] - a[2]) * t);
      }
    }
  };
  surf(0);
  surf(-thick);
  const idx: number[] = [];
  const base = n * (rows + 1);
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j, b = (i + 1) * (rows + 1) + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
      idx.push(base + a, base + a + 1, base + b, base + b, base + a + 1, base + b + 1);
    }
  }
  // Outer rim.
  for (let i = 0; i < n - 1; i++) {
    const a = i * (rows + 1) + rows, b = (i + 1) * (rows + 1) + rows;
    idx.push(a, b, base + a, b, base + b, base + a);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** An elliptical band hugging the head between two heights (each may tilt front to back). */
function band(rx: number, rz: number, y0f: number, y0b: number, y1f: number, y1b: number, bulge = 0): THREE.BufferGeometry {
  const seg = 56, rows = 5;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * Math.PI * 2;
    const back = (1 - Math.cos(th)) / 2;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const ya = y0f + (y0b - y0f) * back, yb = y1f + (y1b - y1f) * back;
      const r = 1 + bulge * Math.sin(t * Math.PI);
      pos.push(rx * r * Math.sin(th), ya + (yb - ya) * t, 0.01 - rz * r * Math.cos(th));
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

function capBrim(style: 'cap' | 'capBackward' | 'visor', backward: boolean): THREE.BufferGeometry {
  const inner: [number, number, number][] = [];
  const outer: [number, number, number][] = [];
  const n = 25;
  for (let i = 0; i < n; i++) {
    const th = (-1 + (2 * i) / (n - 1)) * 1.25;
    let e: [number, number, number];
    if (style === 'visor') {
      const y = cutY('visor', -0.1) + 0.004;
      e = [0.093 * Math.sin(th), y, 0.01 - 0.113 * Math.cos(th)];
    } else {
      e = domeEdge(style, th + (backward ? Math.PI : 0));
      if (backward) e = [e[0], e[1], e[2]];
    }
    inner.push(e);
    const len = 0.066 * Math.pow(Math.cos(th * 0.92), 0.8);
    const dx = Math.sin(th + (backward ? Math.PI : 0)), dz = -Math.cos(th + (backward ? Math.PI : 0));
    const droop = 0.014 + 0.012 * Math.sin(th) * Math.sin(th);
    outer.push([e[0] + dx * len, e[1] - droop - 0.004, e[2] + dz * len]);
  }
  return plate(inner, outer, 0.004);
}

export interface AccessoryBuild {
  group: THREE.Group;
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
  triangles: number;
}

function fabric(hex: string): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: hex, roughness: 0.82, sheen: 0.8, sheenRoughness: 0.7, sheenColor: new THREE.Color(0.3, 0.3, 0.3), side: THREE.DoubleSide,
  });
}

/**
 * Builds hat and glasses meshes in canonical head space. The caller scales and places the group.
 * `eyeX` is the head's eye offset (body.ts), so glasses center on the eyes a photo face is fitted to.
 */
export function buildAccessories(app: GolferAppearance, eyeX = 0.031): AccessoryBuild {
  const group = new THREE.Group();
  const mats: THREE.Material[] = [];
  const geos: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, m: THREE.Material) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    geos.push(g);
    if (!mats.includes(m)) mats.push(m);
    return mesh;
  };
  const hw = app.headwear.style;
  if (hw !== 'none') {
    const main = fabric(app.headwear.color);
    const accent = fabric(app.headwear.accent);
    const under = app.headwear.under ? fabric(app.headwear.under) : main;
    const addParts = (parts: HatPart[]) => {
      const pick: Record<HatMat, THREE.Material> = { main, accent, under };
      for (const p of parts) add(p.geometry, pick[p.mat]);
    };
    switch (hw) {
      case 'flatCap':
        addParts(buildFlatCap());
        break;
      case 'fedora':
        addParts(buildFedora());
        break;
      case 'sunHat':
        addParts(buildSunHat());
        break;
      case 'cap':
      case 'capBackward': {
        const back = hw === 'capBackward';
        const crown = dome(hw);
        if (back) crown.rotateY(Math.PI);
        add(crown, main);
        add(capBrim(hw, back), main);
        const underBrim = capBrim(hw, back);
        underBrim.translate(0, -0.0045, 0);
        add(underBrim, under);
        const btn = new THREE.SphereGeometry(0.0075, 12, 8);
        btn.scale(1, 0.45, 1);
        btn.translate(0, 0.03 + 0.1, 0.01);
        add(btn, accent);
        break;
      }
      case 'beanie': {
        add(dome('beanie'), main);
        const [f, b] = HAT_CUT.beanie;
        add(band(0.098, 0.119, f - 0.001, b - 0.001, f + 0.028, b + 0.028, 0.02), accent);
        break;
      }
      case 'bucket': {
        const [f, b] = HAT_CUT.bucket;
        // Crown: a soft drum with a domed top.
        const prof: THREE.Vector2[] = [];
        for (let i = 0; i <= 10; i++) {
          const t = i / 10;
          prof.push(new THREE.Vector2(1.0 - 0.06 * t, t * 0.085));
        }
        for (let i = 1; i <= 8; i++) {
          const a = (i / 8) * (Math.PI / 2);
          prof.push(new THREE.Vector2(0.94 * Math.cos(a), 0.085 + 0.022 * Math.sin(a)));
        }
        const crown = new THREE.LatheGeometry(prof, 48);
        crown.scale(0.1, 1, 0.12);
        crown.translate(0, (f + b) / 2 - 0.004, 0.01);
        add(crown, main);
        const brimProf = [new THREE.Vector2(0.99, 0), new THREE.Vector2(1.28, -0.01), new THREE.Vector2(1.5, -0.024)];
        const brim = new THREE.LatheGeometry(brimProf, 48);
        brim.scale(0.1, 1, 0.12);
        brim.translate(0, (f + b) / 2 - 0.004, 0.01);
        add(brim, main);
        add(band(0.101, 0.121, (f + b) / 2 - 0.003, (f + b) / 2 - 0.003, (f + b) / 2 + 0.012, (f + b) / 2 + 0.012), accent);
        break;
      }
      case 'visor': {
        const [f, b] = HAT_CUT.visor;
        add(band(0.091, 0.111, f - 0.002, b - 0.002, f + 0.03, b + 0.024, 0.02), main);
        add(capBrim('visor', false), main);
        const underBrim = capBrim('visor', false);
        underBrim.translate(0, -0.0045, 0);
        add(underBrim, under);
        break;
      }
      case 'headband': {
        const [f, b] = HAT_CUT.headband;
        add(band(0.089, 0.109, f - 0.016, b - 0.016, f + 0.014, b + 0.014, 0.05), main);
        add(band(0.0905, 0.1105, f - 0.004, b - 0.004, f + 0.002, b + 0.002, 0.05), accent);
        break;
      }
    }
  }

  const ew = app.eyewear.style;
  if (ew !== 'none') addEyewear(app.eyewear.style === 'sunglasses', app.eyewear.frame ?? 'full', app.eyewear.color, eyeX, add);
  let triangles = 0;
  for (const g of geos) triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
  return { group, materials: mats, geometries: geos, triangles };
}

/** One piece of a hat in canonical head space, with its material slot and what it is. */
export interface HeadwearPiece {
  geometry: THREE.BufferGeometry;
  mat: HatMat;
  role: HatRole;
}

/**
 * The same hats buildAccessories makes, as loose pieces tagged by role (crown, band, brim, flap,
 * cord, button), for a renderer that fits each kind of piece to a head of its own.
 */
export function headwearPieces(style: Headwear): HeadwearPiece[] {
  const out: HeadwearPiece[] = [];
  const put = (geometry: THREE.BufferGeometry, mat: HatMat, role: HatRole) => out.push({ geometry, mat, role });
  const fromParts = (parts: HatPart[]) => {
    parts.forEach((p, i) => put(p.geometry, p.mat, p.role ?? (i === 0 ? 'crown' : 'brim')));
  };
  switch (style) {
    case 'none':
      break;
    case 'flatCap':
      fromParts(buildFlatCap());
      break;
    case 'fedora':
      fromParts(buildFedora());
      break;
    case 'sunHat':
      fromParts(buildSunHat());
      break;
    case 'cap':
    case 'capBackward': {
      const back = style === 'capBackward';
      const crown = dome(style);
      if (back) crown.rotateY(Math.PI);
      put(crown, 'main', 'crown');
      put(capBrim(style, back), 'main', 'brim');
      const underBrim = capBrim(style, back);
      underBrim.translate(0, -0.0045, 0);
      put(underBrim, 'under', 'brim');
      const btn = new THREE.SphereGeometry(0.0075, 12, 8);
      btn.scale(1, 0.45, 1);
      btn.translate(0, 0.03 + 0.1, 0.01);
      put(btn, 'accent', 'button');
      break;
    }
    case 'beanie': {
      put(dome('beanie'), 'main', 'crown');
      const [f, b] = HAT_CUT.beanie;
      put(band(0.098, 0.119, f - 0.001, b - 0.001, f + 0.028, b + 0.028, 0.02), 'accent', 'band');
      break;
    }
    case 'bucket': {
      const [f, b] = HAT_CUT.bucket;
      const prof: THREE.Vector2[] = [];
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        prof.push(new THREE.Vector2(1.0 - 0.06 * t, t * 0.085));
      }
      for (let i = 1; i <= 8; i++) {
        const a = (i / 8) * (Math.PI / 2);
        prof.push(new THREE.Vector2(0.94 * Math.cos(a), 0.085 + 0.022 * Math.sin(a)));
      }
      const crown = new THREE.LatheGeometry(prof, 48);
      crown.scale(0.1, 1, 0.12);
      crown.translate(0, (f + b) / 2 - 0.004, 0.01);
      put(crown, 'main', 'crown');
      const brimProf = [new THREE.Vector2(0.99, 0), new THREE.Vector2(1.28, -0.01), new THREE.Vector2(1.5, -0.024)];
      const brim = new THREE.LatheGeometry(brimProf, 48);
      brim.scale(0.1, 1, 0.12);
      brim.translate(0, (f + b) / 2 - 0.004, 0.01);
      put(brim, 'main', 'brim');
      put(band(0.101, 0.121, (f + b) / 2 - 0.003, (f + b) / 2 - 0.003, (f + b) / 2 + 0.012, (f + b) / 2 + 0.012), 'accent', 'band');
      break;
    }
    case 'visor': {
      const [f, b] = HAT_CUT.visor;
      put(band(0.091, 0.111, f - 0.002, b - 0.002, f + 0.03, b + 0.024, 0.02), 'main', 'band');
      put(capBrim('visor', false), 'main', 'brim');
      const underBrim = capBrim('visor', false);
      underBrim.translate(0, -0.0045, 0);
      put(underBrim, 'under', 'brim');
      break;
    }
    case 'headband': {
      const [f, b] = HAT_CUT.headband;
      put(band(0.089, 0.109, f - 0.016, b - 0.016, f + 0.014, b + 0.014, 0.05), 'main', 'band');
      put(band(0.0905, 0.1105, f - 0.004, b - 0.004, f + 0.002, b + 0.002, 0.05), 'accent', 'band');
      break;
    }
  }
  return out;
}

/**
 * Where a pair of frames meets a head other than the canonical one, canonical head space. Without
 * it, buildEyewear uses the canonical head's own fit.
 */
export interface EyewearFit {
  /** Lens plane at the lens centers. */
  lensZ: number;
  /** Lens center height above the eye line (added to the frame style's own offset). */
  lensY?: number;
  /** The temple's path behind the hinge on the golfer's right (+X), mirrored for the left: over the ear and down behind it. */
  temple: [number, number, number][];
  /** How far the bridge arches in front of the lens plane (canonical frames use 0.004). */
  bridgeLift?: number;
}

/** Frames alone, canonical head space: a pair of glasses or sunglasses, fitted when `fit` is given. */
export function buildEyewear(eyewear: GolferAppearance['eyewear'], eyeX = 0.031, fit?: EyewearFit): AccessoryBuild {
  const group = new THREE.Group();
  const mats: THREE.Material[] = [];
  const geos: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, m: THREE.Material) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    geos.push(g);
    if (!mats.includes(m)) mats.push(m);
    return mesh;
  };
  if (eyewear.style !== 'none') addEyewear(eyewear.style === 'sunglasses', eyewear.frame ?? 'full', eyewear.color, eyeX, add, fit);
  let triangles = 0;
  for (const g of geos) triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
  return { group, materials: mats, geometries: geos, triangles };
}

/** Lens, rim, bridge, and temple sizes by frame style, canonical head space. */
const FRAME: Record<FrameStyle, { w: number; h: number; yc: number; dx: number; z: number; rim: number; ex: number; ey: number }> = {
  // Rounded lenses with a rim all around.
  full: { w: 0.025, h: 0.0175, yc: 0.002, dx: 0, z: -0.104, rim: 0.0014, ex: 0.7, ey: 0.55 },
  // Fine metal, wider and shallower, near-rectangular.
  thin: { w: 0.0265, h: 0.0135, yc: -0.0035, dx: 0.002, z: -0.102, rim: 0.0008, ex: 0.36, ey: 0.4 },
  // A browline bar over each lens; the lower edge is a fine nylon line.
  halfRim: { w: 0.0275, h: 0.0125, yc: -0.0045, dx: 0.0025, z: -0.102, rim: 0.0006, ex: 0.34, ey: 0.42 },
};

function addEyewear(sun: boolean, frame: FrameStyle, color: string, eyeX: number, add: (g: THREE.BufferGeometry, m: THREE.Material) => THREE.Mesh, fit?: EyewearFit): void {
  const F = FRAME[frame];
  const metal = frame !== 'full';
  const frameMat = new THREE.MeshPhysicalMaterial({ color, roughness: sun ? 0.25 : metal ? 0.3 : 0.35, metalness: metal ? 0.55 : 0.1, clearcoat: 0.5 });
  const lensMat = sun
    ? new THREE.MeshPhysicalMaterial({ color: 0x0b0d10, roughness: 0.06, metalness: 0.5, transparent: true, opacity: 0.94, envMapIntensity: 1.6, side: THREE.DoubleSide })
    : new THREE.MeshPhysicalMaterial({ color: 0xdfe8f0, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide });
  const nylon = new THREE.MeshPhysicalMaterial({ color: 0xc8ccd0, roughness: 0.3, transparent: true, opacity: 0.35, depthWrite: false });
  const w = sun ? 0.0285 : F.w, h = sun ? 0.022 : F.h;
  const z = fit ? fit.lensZ : F.z, yc = EYE_Y + (sun ? 0 : F.yc) + (fit?.lensY ?? 0);
  const lift = fit?.bridgeLift ?? 0.004;
  const lensShape = (cx: number): THREE.Vector3[] => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      // Superellipse with a flatter top; smaller exponents read as rectangular frames.
      const c = Math.cos(a), s = Math.sin(a);
      const px = Math.sign(c) * Math.pow(Math.abs(c), F.ex) * w;
      const py = Math.sign(s) * Math.pow(Math.abs(s), s > 0 ? F.ey : F.ey + 0.3) * h;
      // Wrap toward the temples.
      const zz = z + 0.004 * Math.pow((px * Math.sign(cx) + w) / (2 * w), 2) * 2;
      pts.push(new THREE.Vector3(cx + px, yc + py, zz));
    }
    return pts;
  };
  const rimR = sun ? 0.0022 : F.rim;
  for (const s of [1, -1]) {
    const cx = s * (eyeX + F.dx);
    const ring = lensShape(cx);
    if (frame === 'halfRim' && !sun) {
      // The bar follows the top half of the lens, a little heavier at the outer corner.
      const top = ring.filter((p) => p.y >= yc - h * 0.15);
      top.sort((p, q) => (p.x - q.x) * s);
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(top), 40, 0.0017, 6, false), frameMat);
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, true), 48, F.rim, 4, true), nylon);
    } else {
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, true), 64, rimR, 6, true), frameMat);
    }
    const shape = new THREE.Shape(ring.map((p) => new THREE.Vector2(p.x, p.y)));
    const lens = new THREE.ShapeGeometry(shape, 8);
    lens.translate(0, 0, z + 0.0015);
    add(lens, lensMat);
    const outerX = cx + s * w;
    const after = fit
      ? fit.temple.map((p) => new THREE.Vector3(s * p[0], p[1], p[2]))
      : [
        new THREE.Vector3(s * 0.07, yc + 0.006, -0.06),
        new THREE.Vector3(s * 0.078, 0.008, -0.01),
        new THREE.Vector3(s * 0.08, 0.0, 0.02),
        new THREE.Vector3(s * 0.077, -0.02, 0.03),
      ];
    const temple = new THREE.CatmullRomCurve3([new THREE.Vector3(outerX, yc + h * 0.55, z + 0.003), ...after]);
    add(new THREE.TubeGeometry(temple, fit ? 32 : 20, sun ? 0.0018 : metal ? 0.0009 : 0.0012, 5, false), frameMat);
  }
  const inner = eyeX + F.dx - w;
  const bridge = new THREE.CatmullRomCurve3([
    new THREE.Vector3(inner, yc + h * 0.3, z),
    new THREE.Vector3(0, yc + h * 0.55, z - lift),
    new THREE.Vector3(-inner, yc + h * 0.3, z),
  ]);
  add(new THREE.TubeGeometry(bridge, 10, sun ? 0.002 : metal ? 0.0009 : 0.0013, 5, false), frameMat);
}

/**
 * A button-up's collar: a band that stands up the neck, then folds over, open at the throat with its
 * points spread down the open neck. Root bind space.
 */
export function shirtCollar(rig: Rig): Float32Array[] {
  const H = rig.H;
  const nb: [number, number, number] = [0, rig.neckBaseY, 0.012 * H];
  const r0 = (0.034 + 0.006 * rig.app.muscle + 0.004 * rig.app.build - 0.004 * Math.min(1, Math.max(0, (rig.app.chest - 0.28) / 0.17))) * H + 0.009;
  const seg = 48, rows = 8;
  const pos: number[] = [];
  const nrm: number[] = [];
  const open = 0.5;
  for (let i = 0; i <= seg; i++) {
    const phi = open + (i / seg) * (Math.PI * 2 - 2 * open);
    const dx = Math.sin(phi), dz = -Math.cos(phi);
    const front = Math.max(0, -dz);
    const f4 = front ** 4;
    // Lower and flatter toward the open front, where the points lie on the chest.
    const yBase = nb[1] + 0.005 * H - 0.012 * H * front * front - 0.016 * H * f4;
    const stand = 0.022 * (1 - 0.55 * front * front);
    const fall = 0.03 + 0.026 * f4;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const up = t < 0.4 ? t / 0.4 : 1;
      const fold = t < 0.4 ? 0 : (t - 0.4) / 0.6;
      const r = r0 + 0.003 + fall * 0.8 * fold + 0.012 * front * fold;
      const y = yBase + stand * up - (stand + 0.004 + fall * 0.25 * (1 - f4)) * fold * fold - 0.022 * f4 * fold;
      pos.push(nb[0] + dx * r, y, nb[2] + dz * r);
      nrm.push(dx, 0.35 * fold, dz);
    }
  }
  const count = pos.length / 3;
  const outPos = pos.slice(), outNrm = nrm.slice();
  for (let v = 0; v < count; v++) {
    const nx = nrm[v * 3], ny = nrm[v * 3 + 1], nz = nrm[v * 3 + 2];
    const l = Math.hypot(nx, ny, nz) || 1;
    outPos.push(pos[v * 3] - (nx / l) * 0.0028, pos[v * 3 + 1] - (ny / l) * 0.0028, pos[v * 3 + 2] - (nz / l) * 0.0028);
    outNrm.push(-nx / l, -ny / l, -nz / l);
  }
  const idx: number[] = [];
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j, b = (i + 1) * (rows + 1) + j;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
      idx.push(count + a, count + b, count + a + 1, count + b, count + b + 1, count + a + 1);
    }
  }
  return [new Float32Array(outPos), new Float32Array(outNrm), new Float32Array(idx)];
}

/** A folded polo collar around the neck base, open at the front. Root bind space. */
export function poloCollar(rig: Rig): Float32Array[] {
  const H = rig.H;
  const nb: [number, number, number] = [0, rig.neckBaseY, 0.012 * H];
  const r0 = (0.034 + 0.006 * rig.app.muscle + 0.004 * rig.app.build - 0.004 * Math.min(1, Math.max(0, (rig.app.chest - 0.28) / 0.17))) * H + 0.008;
  const seg = 40, rows = 6;
  const pos: number[] = [];
  const nrm: number[] = [];
  const open = 0.32;
  for (let i = 0; i <= seg; i++) {
    const phi = open + (i / seg) * (Math.PI * 2 - 2 * open);
    const dx = Math.sin(phi), dz = -Math.cos(phi);
    const front = Math.max(0, -dz);
    const yBase = nb[1] + 0.004 * H - 0.016 * H * front * front;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      // Up the neck, then folded out and down.
      const up = t < 0.45 ? t / 0.45 : 1;
      const fold = t < 0.45 ? 0 : (t - 0.45) / 0.55;
      const r = r0 + 0.003 + 0.022 * fold + 0.006 * front * fold;
      const y = yBase + 0.02 * up - 0.026 * fold * fold - 0.006 * front * fold;
      pos.push(nb[0] + dx * r, y, nb[2] + dz * r);
      nrm.push(dx, 0.3 * fold, dz);
    }
  }
  // Two skins, wound opposite ways and pushed apart, so the collar reads from inside and out.
  const count = pos.length / 3;
  const outPos = pos.slice(), outNrm = nrm.slice();
  for (let v = 0; v < count; v++) {
    const nx = nrm[v * 3], ny = nrm[v * 3 + 1], nz = nrm[v * 3 + 2];
    const l = Math.hypot(nx, ny, nz) || 1;
    outPos.push(pos[v * 3] - (nx / l) * 0.0025, pos[v * 3 + 1] - (ny / l) * 0.0025, pos[v * 3 + 2] - (nz / l) * 0.0025);
    outNrm.push(-nx / l, -ny / l, -nz / l);
  }
  const idx: number[] = [];
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j, b = (i + 1) * (rows + 1) + j;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
      idx.push(count + a, count + b, count + a + 1, count + b, count + b + 1, count + a + 1);
    }
  }
  return [new Float32Array(outPos), new Float32Array(outNrm), new Float32Array(idx)];
}
