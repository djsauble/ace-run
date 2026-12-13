/**
 * Assembles a golfer's skinned geometry: the dressed body meshed in regions (coarser on the body,
 * finer on the face, ears, and hands; regions overlap a little and share one field, so seams vanish),
 * then hair, collar, and accessories.
 */
import * as THREE from 'three';
import type { GolferDef } from '../../core/types';
import { buildAccessories, poloCollar, shirtCollar, type AccessoryBuild } from './accessories';
import { buildBodyShape, computeVertexData, type BodyShape } from './body';
import { beardMask, buildHair, facialLength, scalpHairMask } from './hair';
import { buildHood } from './hood';
import { createBodyMaterial, createHairMaterial, type BodyMaterialHandle } from './materials';
import { bi, buildRig, type Rig, type V3 } from './rig';
import { decimate } from './decimate';
import { polygonize, type MeshOut } from './sdf';

export interface CharacterBuild {
  rig: Rig;
  body: BodyShape;
  geometry: THREE.BufferGeometry;
  bodyMat: BodyMaterialHandle;
  hairMat: THREE.MeshPhysicalMaterial | null;
  accessories: AccessoryBuild;
  /** Body plus hair plus accessories. */
  triangles: number;
  /** Head center in root bind space, for the hair shader. */
  headCenter: THREE.Vector3;
}

interface Part {
  mesh: MeshOut;
  aoStep: number;
  /** Inside a finer region's overlap when >= 0; such vertices sink so the finer mesh wins the depth test. */
  under?: (x: number, y: number, z: number) => number;
  sink?: number;
}

/** Triangle budget per meshing region; the field is meshed finer and simplified down to these. */
export const BUDGET = { body: 18000, headCoarse: 4200, headFine: 9000, hand: 3200, hair: 9000, hood: 6000 };

function reduce(m: MeshOut, target: number): MeshOut {
  return decimate(m.positions, m.normals, m.indices, target);
}

/** One occlusion step everywhere, so overlapping meshing regions shade the same. */
const AO_STEP = 0.006;
const SOCK_LIGHT = '#EDEBE6';
const SOCK_DARK = '#2A2A2C';

export function buildCharacter(def: GolferDef): CharacterBuild {
  const app = def.appearance;
  const rig = buildRig(app);
  const bs = buildBodyShape(rig, def.id);
  const H = rig.H;
  const hs = rig.headScale, ho = rig.headOrigin;
  const cut = bs.headCutY;
  const q = (x: number, y: number, z: number): V3 => [(x - ho[0]) / hs, (y - ho[1]) / hs, (z - ho[2]) / hs];
  const along = (w: V3, a: V3, x: number, y: number, z: number) => (x - w[0]) * a[0] + (y - w[1]) * a[1] + (z - w[2]) * a[2];
  // The hand region: past the wrist plane and near the hand.
  const handR = rig.handLen;
  const inHand = (w: V3, a: V3, x: number, y: number, z: number) => {
    const al = along(w, a, x, y, z);
    const cx = w[0] + a[0] * handR * 0.5, cy = w[1] + a[1] * handR * 0.5, cz = w[2] + a[2] * handR * 0.5;
    return Math.min(al, handR * 0.95 - Math.hypot(x - cx, y - cy, z - cz));
  };
  const fine = (x: number, y: number, z: number) => {
    const [qx, qy, qz] = q(x, y, z);
    const front = -(qz + 0.014);
    const ears = Math.min(Math.abs(qx) - 0.058, 0.036 - Math.abs(qy + 0.013), 0.034 - Math.abs(qz - 0.01));
    return Math.min(Math.max(front, ears), qy + 0.15, 0.108 - qy);
  };

  // Above a plane tilted up toward the nape, and close to the neck axis.
  const neckZ = rig.bind[bi('neck')][2];
  const headRegion = (x: number, y: number, z: number) =>
    Math.min(y - (cut + (z - neckZ) * 0.35), Math.max(0.08 * hs - Math.hypot(x, z - neckZ), y - (cut + 0.02)));
  const scale = (H / 1.8) * (1 + 0.18 * (app.build - 0.5));
  const parts: Part[] = [];
  parts.push({
    mesh: reduce(polygonize({
      min: bs.bounds.body[0], max: bs.bounds.body[1], h: 0.012 * scale, shape: bs.shape,
      region: (x, y, z) => Math.min(0.014 - headRegion(x, y, z), 0.009 - inHand(bs.wristR, bs.handAxisR, x, y, z), 0.009 - inHand(bs.wristL, bs.handAxisL, x, y, z)),
    }), BUDGET.body),
    aoStep: AO_STEP,
    under: (x, y, z) => Math.max(headRegion(x, y, z) + 0.012, inHand(bs.wristR, bs.handAxisR, x, y, z) + 0.018, inHand(bs.wristL, bs.handAxisL, x, y, z) + 0.018),
    sink: 0.0016,
  });
  parts.push({
    mesh: reduce(polygonize({
      min: bs.bounds.head[0], max: bs.bounds.head[1], h: 0.0065 * hs, shape: bs.shape,
      region: (x, y, z) => Math.min(headRegion(x, y, z) + 0.008, 0.005 - fine(x, y, z)),
    }), BUDGET.headCoarse),
    aoStep: AO_STEP,
    under: (x, y, z) => fine(x, y, z) + 0.009,
    sink: 0.0012,
  });
  parts.push({
    mesh: reduce(polygonize({
      min: bs.bounds.head[0], max: bs.bounds.head[1], h: 0.0036 * hs, shape: bs.shape,
      region: (x, y, z) => Math.min(headRegion(x, y, z) + 0.008, fine(x, y, z) + 0.007),
    }), BUDGET.headFine),
    aoStep: AO_STEP,
  });
  for (const [w, a, b] of [[bs.wristR, bs.handAxisR, bs.bounds.handR], [bs.wristL, bs.handAxisL, bs.bounds.handL]] as const) {
    parts.push({
      mesh: reduce(polygonize({
        min: b[0], max: b[1], h: 0.0045 * (H / 1.8), shape: bs.shape,
        region: (x, y, z) => inHand(w, a, x, y, z) + 0.016,
      }), BUDGET.hand),
      aoStep: AO_STEP,
    });
  }

  // Per-vertex data for each part, then merge.
  const flen = facialLength(app.facialHair);
  const chunks: { pos: Float32Array; nrm: Float32Array; idx: Uint32Array; si: Uint16Array; sw: Float32Array; fields: Float32Array; face: Float32Array; misc: Float32Array; color?: Float32Array; hair?: Float32Array }[] = [];
  for (const p of parts) {
    const vd = computeVertexData(rig, bs, p.mesh.positions, p.mesh.normals, p.aoStep);
    if (p.under) {
      const P = p.mesh.positions, N = p.mesh.normals;
      for (let v = 0; v < P.length / 3; v++) {
        if (p.under(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]) < 0) continue;
        P[v * 3] -= N[v * 3] * p.sink!;
        P[v * 3 + 1] -= N[v * 3 + 1] * p.sink!;
        P[v * 3 + 2] -= N[v * 3 + 2] * p.sink!;
      }
    }
    const n = p.mesh.positions.length / 3;
    for (let v = 0; v < n; v++) {
      const [qx, qy, qz] = q(p.mesh.positions[v * 3], p.mesh.positions[v * 3 + 1], p.mesh.positions[v * 3 + 2]);
      if (qy < -0.25) continue;
      vd.misc[v * 4 + 1] = scalpHairMask(qx, qy, qz, app.hair.style);
      vd.misc[v * 4 + 2] = beardMask(qx, qy, qz, app.facialHair.style, flen);
    }
    chunks.push({ pos: p.mesh.positions, nrm: p.mesh.normals, idx: p.mesh.indices, si: vd.skinIndex, sw: vd.skinWeight, fields: vd.fields, face: vd.face, misc: vd.misc });
  }
  if (app.top.style === 'polo' || app.top.style === 'buttonUp') {
    const [pos, nrmIn, idxF] = app.top.style === 'polo' ? poloCollar(rig) : shirtCollar(rig);
    let nrm = nrmIn;
    if (app.top.style === 'buttonUp') {
      // The open collar folds flat over the chest; take normals from its shape.
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setIndex(Array.from(idxF));
      g.computeVertexNormals();
      nrm = g.getAttribute('normal').array as Float32Array;
    }
    const n = pos.length / 3;
    const vd = computeVertexData(rig, bs, pos, nrm, AO_STEP);
    for (let v = 0; v < n; v++) {
      vd.fields.set([0.05, -0.05, -0.05, -0.05], v * 4);
      vd.face[v * 3 + 2] = 0;
      // A button-up's collar lies open and faces the sky; shade it like the cloth around it.
      vd.misc.set([app.top.style === 'polo' ? 1 : 0.72, 0, 0, 1], v * 4);
      // The collar rides the upper chest and neck.
      vd.skinIndex.set([bi('spine3'), bi('neck'), 0, 0], v * 4);
      vd.skinWeight.set([0.6, 0.4, 0, 0], v * 4);
    }
    chunks.push({ pos, nrm, idx: Uint32Array.from(idxF), si: vd.skinIndex, sw: vd.skinWeight, fields: vd.fields, face: vd.face, misc: vd.misc });
  }
  if (app.top.style === 'hoodie' && app.top.hoodUp) {
    const hood = buildHood(rig, BUDGET.hood);
    const n = hood.positions.length / 3;
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    const fields = new Float32Array(n * 4), misc = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      const f = hood.bodyFollow[v];
      si.set([bi('head'), bi('spine3'), bi('neck'), 0], v * 4);
      sw.set([1 - f, f * 0.7, f * 0.3, 0], v * 4);
      // Shirt-colored, well clear of the hoodie's cord and hem trims.
      fields.set([0.3, -0.05, -0.05, -0.05], v * 4);
      misc.set([hood.ao[v], 0, 0, 1], v * 4);
    }
    chunks.push({ pos: hood.positions, nrm: hood.normals, idx: hood.indices, si, sw, fields, face: new Float32Array(n * 3), misc });
  }
  const headPrims = bs.shape.prims.filter((p) => p.zone === 'head' || p.zone === 'neck');
  const hair = buildHair(rig, app, headPrims, def.id, BUDGET.hair);
  if (hair) {
    const n = hair.positions.length / 3;
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      const f = hair.bodyFollow[v];
      si[v * 4] = bi('head');
      si[v * 4 + 1] = bi('spine3');
      si[v * 4 + 2] = bi('neck');
      sw[v * 4] = 1 - f;
      sw[v * 4 + 1] = f * 0.7;
      sw[v * 4 + 2] = f * 0.3;
    }
    chunks.push({
      pos: hair.positions, nrm: hair.normals, idx: hair.indices, si, sw,
      fields: new Float32Array(n * 4), face: new Float32Array(n * 3), misc: new Float32Array(n * 4).fill(1),
      color: hair.colors, hair: hair.hair,
    });
  }

  let nv = 0, ni = 0;
  for (const c of chunks) {
    nv += c.pos.length / 3;
    ni += c.idx.length;
  }
  const position = new Float32Array(nv * 3), normal = new Float32Array(nv * 3);
  const skinIndex = new Uint16Array(nv * 4), skinWeight = new Float32Array(nv * 4);
  const aFields = new Float32Array(nv * 4), aFace = new Float32Array(nv * 3), aMisc = new Float32Array(nv * 4);
  const color = new Float32Array(nv * 3), aHair = new Float32Array(nv * 2);
  const index = new Uint32Array(ni);
  let vo = 0, io = 0;
  const geometry = new THREE.BufferGeometry();
  let hairStart = -1;
  for (const c of chunks) {
    const n = c.pos.length / 3;
    if (c.hair) hairStart = io;
    position.set(c.pos, vo * 3); normal.set(c.nrm, vo * 3);
    skinIndex.set(c.si, vo * 4); skinWeight.set(c.sw, vo * 4);
    aFields.set(c.fields, vo * 4); aFace.set(c.face, vo * 3); aMisc.set(c.misc, vo * 4);
    if (c.color) color.set(c.color, vo * 3);
    if (c.hair) aHair.set(c.hair, vo * 2);
    for (let i = 0; i < c.idx.length; i++) index[io + i] = c.idx[i] + vo;
    vo += n;
    io += c.idx.length;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  geometry.setAttribute('aFields', new THREE.BufferAttribute(aFields, 4));
  geometry.setAttribute('aFace', new THREE.BufferAttribute(aFace, 3));
  geometry.setAttribute('aMisc', new THREE.BufferAttribute(aMisc, 4));
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geometry.setAttribute('aHair', new THREE.BufferAttribute(aHair, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  if (hairStart >= 0) {
    geometry.addGroup(0, hairStart, 0);
    geometry.addGroup(hairStart, ni - hairStart, 1);
  } else {
    geometry.addGroup(0, ni, 0);
  }
  // Skinned poses reach well past the bind pose; never cull a golfer that is on screen.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, H * 0.5, 0), H * 2.2);
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-H * 1.5, -0.2, -H * 2.2), new THREE.Vector3(H * 1.5, H * 1.6, H * 1.5));

  const bodyMat = createBodyMaterial(rig, app, sockColor(app));
  const headCenter = new THREE.Vector3(ho[0], ho[1] + 0.012 * hs, ho[2] + 0.01 * hs);
  const hairMat = hair ? createHairMaterial(headCenter) : null;
  const accessories = buildAccessories(app, bs.eyeX);
  return {
    rig, body: bs, geometry, bodyMat, hairMat, accessories,
    triangles: ni / 3 + accessories.triangles,
    headCenter,
  };
}

/** Dark socks under dark shoes with long pants, or under dark trail shoes and boots; light otherwise. */
function sockColor(app: GolferDef['appearance']): string {
  const style = app.shoes.style ?? 'runner';
  const lum = luminance(app.shoes.color);
  const dark = (lum < 0.2 && app.bottom.style !== 'shorts') || ((style === 'trail' || style === 'boot') && lum < 0.35);
  return dark ? SOCK_DARK : SOCK_LIGHT;
}

function luminance(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  return (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255;
}

/** A new view of a cached build: cloned geometry, fresh materials and accessories. */
export function buildCharacterShell(def: GolferDef, base: CharacterBuild): CharacterBuild {
  const app = def.appearance;
  const accessories = buildAccessories(app, base.body.eyeX);
  return {
    rig: base.rig,
    body: base.body,
    geometry: base.geometry.clone(),
    bodyMat: createBodyMaterial(base.rig, app, sockColor(app)),
    hairMat: base.hairMat ? createHairMaterial(base.headCenter) : null,
    accessories,
    triangles: base.triangles - base.accessories.triangles + accessories.triangles,
    headCenter: base.headCenter,
  };
}
