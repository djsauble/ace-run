/**
 * Tee furniture and course markers: concrete pads sized to each TeePlacement, a tee sign with the
 * hole number, par, length, and a small map, a bench, mando posts with arrows toward the side to
 * pass, painted mando lines, and drop zone markers.
 */
import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  type Material,
  type Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { headingToDir } from '../../core/math';
import type { HoleWorld, MandoGate, TeeId, TeePlacement, TreeInstance, Vec2 } from '../../core/types';
import type { HoleMapOptions } from '../../course/holemap';
import { drawHoleMap, giveHoleMapGround, hasHoleMapGround, holeMapGroundSteps } from '../../course/holemap';
import { job } from '../jobs';
import { pace, paced } from '../pace';
import type { AceRenderer } from '../renderer';
import { triplanarMaterial } from './rocks';
import { ownShadowDepth } from './shadowDepth';
import { SIGN_H, SIGN_MAP, SIGN_PANEL, SIGN_W } from './signMap';
import { acquireSet, trySet, type SetRef } from './textures';

export interface TeeKit {
  readonly object: Group;
  dispose(): void;
}

const FT = 3.28084;

interface Bag {
  geos: BufferGeometry[];
  mats: Material[];
  texs: Texture[];
}

function canvas(w: number, h: number): { c: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, ctx: c.getContext('2d')! };
}

function texture(c: HTMLCanvasElement, bag: Bag): CanvasTexture {
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  bag.texs.push(t);
  return t;
}

const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

async function signFace(world: HoleWorld, tee: TeeId, bag: Bag): Promise<CanvasTexture> {
  const map = { ...SIGN_MAP, tee };
  // The map's ground is the slow part: the worker's, or made here a few rows at a time. The face is
  // then drawn in one go, as before.
  try {
    if (!hasHoleMapGround(world, map, SIGN_W, SIGN_H)) giveHoleMapGround(world, await paced('build: sign map', holeMapGroundSteps(world, map, SIGN_W, SIGN_H)));
  } catch (err) {
    console.warn('Tee sign: hole map failed.', err);
  }
  return job('build: sign face', () => drawSignFace(world, map, bag));
}

function drawSignFace(world: HoleWorld, map: HoleMapOptions, bag: Bag): CanvasTexture {
  const W = SIGN_W;
  const H = SIGN_H;
  const tee = map.tee ?? 'pro';
  const { c, ctx } = canvas(W, H);
  ctx.fillStyle = '#2e2a26';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#d9d2c3';
  ctx.lineWidth = 6;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  ctx.fillStyle = '#faf9f6';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `bold 220px ${SERIF}`;
  ctx.textAlign = 'left';
  ctx.fillText(String(world.number), 46, 230);
  ctx.font = `600 64px ${SERIF}`;
  ctx.fillText(`PAR ${world.par}`, 52, 330);
  const len = world.lengthM[tee];
  ctx.font = `48px ${SERIF}`;
  ctx.fillText(`${Math.round(len * FT)} FT`, 52, 410);
  ctx.fillText(`${Math.round(len)} M`, 52, 470);
  ctx.font = `italic 34px ${SERIF}`;
  const name = world.name.length > 22 ? `${world.name.slice(0, 21)}…` : world.name;
  ctx.fillText(name, 52, 545);
  // The hole map on the right, as on real tee signs.
  ctx.fillStyle = '#e8e4da';
  ctx.fillRect(SIGN_PANEL.x, SIGN_PANEL.y, SIGN_PANEL.w, SIGN_PANEL.h);
  try {
    drawHoleMap(ctx, world, map);
  } catch (err) {
    console.warn('Tee sign: hole map failed.', err);
  }
  return texture(c, bag);
}

function arrowFace(pass: 'left' | 'right', bag: Bag): CanvasTexture {
  const { c, ctx } = canvas(512, 384);
  ctx.fillStyle = '#f4f1e8';
  ctx.fillRect(0, 0, 512, 384);
  ctx.strokeStyle = '#2e2a26';
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 492, 364);
  ctx.fillStyle = '#c42a1c';
  ctx.save();
  ctx.translate(256, 170);
  if (pass === 'left') ctx.scale(-1, 1);
  ctx.beginPath();
  ctx.moveTo(-170, -38);
  ctx.lineTo(40, -38);
  ctx.lineTo(40, -100);
  ctx.lineTo(170, 0);
  ctx.lineTo(40, 100);
  ctx.lineTo(40, 38);
  ctx.lineTo(-170, 38);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#2e2a26';
  ctx.font = `bold 56px ${SERIF}`;
  ctx.textAlign = 'center';
  ctx.fillText('MANDO', 256, 345);
  return texture(c, bag);
}

function plainFace(text: string, sub: string, bag: Bag): CanvasTexture {
  const { c, ctx } = canvas(512, 256);
  ctx.fillStyle = '#f4f1e8';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#2e2a26';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 240);
  ctx.fillStyle = '#2e2a26';
  ctx.textAlign = 'center';
  ctx.font = `bold 92px ${SERIF}`;
  ctx.fillText(text, 256, 130);
  ctx.font = `40px ${SERIF}`;
  ctx.fillText(sub, 256, 205);
  return texture(c, bag);
}

/** A tee label: the hole number large, what the tee is beside it, and the distance beneath. */
function teeFace(number: string, label: [string, string], sub: string, bag: Bag): CanvasTexture {
  const { c, ctx } = canvas(512, 256);
  ctx.fillStyle = '#f4f1e8';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#2e2a26';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 240);
  ctx.fillStyle = '#2e2a26';
  ctx.textAlign = 'center';
  ctx.font = `bold 150px ${SERIF}`;
  ctx.fillText(number, 118, 168);
  ctx.fillRect(214, 40, 5, 136);
  ctx.textAlign = 'left';
  // As large as fits between the rule and the border.
  let px = 60;
  const fits = () => Math.max(ctx.measureText(label[0]).width, ctx.measureText(label[1]).width) <= 250;
  for (ctx.font = `bold ${px}px ${SERIF}`; px > 24 && !fits(); ) ctx.font = `bold ${(px -= 2)}px ${SERIF}`;
  ctx.fillText(label[0], 236, 100);
  ctx.fillText(label[1], 236, 160);
  ctx.textAlign = 'center';
  ctx.font = `34px ${SERIF}`;
  ctx.fillText(sub, 256, 224);
  return texture(c, bag);
}

/** A flat mesh that drapes over the ground, for paint. */
function groundDecal(world: HoleWorld, cx: number, cz: number, w: number, h: number, angle: number, segs: number): PlaneGeometry {
  const g = new PlaneGeometry(w, h, segs, segs);
  g.rotateX(-Math.PI / 2);
  g.rotateY(angle);
  const pos = g.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + cx;
    const z = pos.getZ(i) + cz;
    pos.setXYZ(i, x, world.heightAt(x, z) + 0.025, z);
  }
  g.computeVertexNormals();
  return g;
}

function paintMaterial(map: Texture | null, color: string, bag: Bag): MeshStandardMaterial {
  const m = new MeshStandardMaterial({
    map,
    color: new Color(color),
    roughness: 0.85,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  bag.mats.push(m);
  return m;
}

export async function createTeeKit(ace: AceRenderer, world: HoleWorld): Promise<TeeKit> {
  const bag: Bag = { geos: [], mats: [], texs: [] };
  const concreteRef = acquireSet(ace, 'props/concrete');
  const woodRef = acquireSet(ace, 'props/wood');
  const free = () => {
    for (const g of bag.geos) g.dispose();
    for (const m of bag.mats) m.dispose();
    for (const t of bag.texs) t.dispose();
    concreteRef.release();
    woodRef.release();
  };
  try {
    return await buildTeeKit(world, bag, concreteRef, woodRef, free);
  } catch (err) {
    free();
    throw err;
  }
}

async function buildTeeKit(
  world: HoleWorld, bag: Bag, concreteRef: SetRef, woodRef: SetRef, free: () => void,
): Promise<TeeKit> {
  const root = new Group();
  root.name = 'ace-tee-kit';
  const [concrete, wood] = await Promise.all([trySet(concreteRef), trySet(woodRef)]);

  const padMat = triplanarMaterial({ name: 'ace-tee-pad', map: concrete?.albedo ?? null, normalMap: concrete?.normal ?? null, roughnessMap: concrete?.roughness ?? null, color: concrete ? '#ffffff' : '#a8a49c', tileM: 1.8 });
  padMat.color.multiplyScalar(1.35);
  const woodMat = triplanarMaterial({ name: 'ace-wood', map: wood?.albedo ?? null, normalMap: wood?.normal ?? null, roughnessMap: wood?.roughness ?? null, color: wood ? '#c8b8a4' : '#6a5440', tileM: 1.2 });
  const steel = new MeshStandardMaterial({ name: 'ace-post-steel', color: '#9aa0a4', metalness: 0.8, roughness: 0.45 });
  bag.mats.push(padMat, woodMat, steel);

  const add = (g: BufferGeometry, m: Material | Material[], shadows = true): Mesh => {
    bag.geos.push(g);
    const mesh = new Mesh(g, m);
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  };

  const place = (mesh: Mesh, tee: TeePlacement, along: number, side: number, up: number, yaw = 0) => {
    const d = headingToDir(tee.heading);
    // Right of travel is (-dir.z, dir.x).
    const x = tee.x + d.x * along - d.z * side;
    const z = tee.z + d.z * along + d.x * side;
    mesh.position.set(x, world.heightAt(x, z) + up, z);
    mesh.rotation.y = -tee.heading + yaw;
    return mesh;
  };

  /* ── Pads, signs, and a bench. ── */
  const pro = world.tees.pro;
  const am = world.tees.am;
  const amSeparate = Math.hypot(am.x - pro.x, am.z - pro.z) > 1.5;
  for (const id of (amSeparate ? ['pro', 'am'] : ['pro']) as TeeId[]) {
    const t = world.tees[id];
    const slab = add(new RoundedBoxGeometry(t.width, 0.26, t.length, 2, 0.025), padMat, false);
    slab.position.set(t.x, t.y + 0.035 - 0.13, t.z);
    slab.rotation.y = -t.heading;
    slab.name = `ace-tee-pad-${id}`;

    // Sign: two posts and a board beside the back of the pad, out of the golfer's way, facing back
    // toward where the golfer walks up and turned a little toward the pad.
    const back = -t.length / 2 + 0.4;
    const side = -(t.width / 2 + 2.3);
    const boardW = id === 'pro' ? 0.9 : 0.6;
    const boardH = id === 'pro' ? 0.6 : 0.4;
    const top = id === 'pro' ? 1.25 : 0.95;
    for (const s of [-1, 1]) {
      const post = add(new BoxGeometry(0.09, top + 0.3, 0.09), woodMat);
      post.geometry.translate(0, (top + 0.3) / 2 - 0.3, 0);
      place(post, t, back, side, 0, 0.5);
      post.position.x += Math.cos(-t.heading + 0.5) * s * (boardW / 2 - 0.08);
      post.position.z -= Math.sin(-t.heading + 0.5) * s * (boardW / 2 - 0.08);
    }
    await pace();
    const face = id === 'pro' ? await signFace(world, 'pro', bag) : teeFace(String(world.number), ['AMATEUR', 'TEE'], `${Math.round(world.lengthM.am * FT)} FT · ${Math.round(world.lengthM.am)} M`, bag);
    const faceMat = new MeshStandardMaterial({ map: face, roughness: 0.7 });
    bag.mats.push(faceMat);
    // Box faces: +x, -x, +y, -y, +z (front), -z.
    const board = add(new BoxGeometry(boardW, boardH, 0.035), [woodMat, woodMat, woodMat, woodMat, faceMat, woodMat]);
    place(board, t, back, side, top - boardH / 2, 0.5);
    // In front of the posts.
    board.position.x += Math.sin(board.rotation.y) * 0.065;
    board.position.z += Math.cos(board.rotation.y) * 0.065;
    board.name = `ace-tee-sign-${id}`;

    if (id === 'pro') {
      // A plank bench behind the pad.
      const benchAlong = -t.length / 2 - 2.6;
      const benchSide = t.width / 2 + 1.1;
      for (const s of [-0.65, 0.65]) {
        const leg = add(new BoxGeometry(0.1, 0.75, 0.36), woodMat);
        leg.geometry.translate(0, 0.075, 0);
        place(leg, t, benchAlong, benchSide + s, 0, 0.15);
      }
      for (const off of [-0.13, 0, 0.13]) {
        const plank = add(new BoxGeometry(1.7, 0.045, 0.115), woodMat);
        place(plank, t, benchAlong + off, benchSide, 0.47, 0.15);
      }
    }
  }

  /* ── Mandos. ── */
  for (const m of world.mandos) {
    await pace();
    addMando(world, m, bag, steel, add);
  }
  await pace();

  /* ── Drop zones. ── */
  const zones: Vec2[] = [];
  if (world.dropZone) zones.push(world.dropZone);
  for (const m of world.mandos) if (m.dropZone) zones.push(m.dropZone);
  const dzTex = (() => {
    const { c, ctx } = canvas(512, 512);
    ctx.clearRect(0, 0, 512, 512);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.arc(256, 256, 230, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 150px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('DZ', 256, 262);
    return texture(c, bag);
  })();
  const dzMat = paintMaterial(dzTex, '#f2f0ea', bag);
  for (const z of zones) {
    const toBasket = Math.atan2(world.basket.x - z.x, world.basket.z - z.z);
    const g = groundDecal(world, z.x, z.z, 2.2, 2.2, toBasket + Math.PI, 8);
    const decal = add(g, dzMat, false);
    decal.receiveShadow = true;
    decal.name = 'ace-drop-zone';
    const post = add(new CylinderGeometry(0.03, 0.03, 1.1, 8), steel);
    post.position.set(z.x + 1.5, world.heightAt(z.x + 1.5, z.z) + 0.4, z.z);
    const plateMat = new MeshStandardMaterial({ map: plainFace('DZ', `Hole ${world.number}`, bag), roughness: 0.6 });
    bag.mats.push(plateMat);
    const plate = add(new BoxGeometry(0.4, 0.2, 0.02), [steel, steel, steel, steel, plateMat, plateMat]);
    plate.position.set(z.x + 1.5, post.position.y + 0.6, z.z);
    plate.rotation.y = toBasket + Math.PI;
  }

  bag.mats.push(ownShadowDepth(root));
  let disposed = false;
  return {
    object: root,
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      free();
    },
  };
}

function addMando(
  world: HoleWorld,
  m: MandoGate,
  bag: Bag,
  steel: MeshStandardMaterial,
  add: (g: BufferGeometry, m: Material | Material[], shadows?: boolean) => Mesh,
): void {
  let { x, z } = m.post;
  // The sign faces back along the path, toward the tee, so its arrow reads as the golfer sees it.
  const info = world.pathInfo(x, z);
  const i = Math.min(world.path.length - 2, Math.max(0, Math.round(info.along / 2)));
  const a = world.path[i];
  const b = world.path[i + 1];
  const travel = Math.atan2(b.x - a.x, b.z - a.z);
  // A mando is often a tree. Then the sign is nailed to the trunk's tee side instead of a post.
  const near: TreeInstance[] = [];
  const trunk = world.treesNear(x, z, 0.3, near).find((t) => t.archetype !== 'shrub' && Math.hypot(t.x - x, t.z - z) < t.trunkRadius + 0.3);
  if (trunk) {
    const r = trunk.trunkRadius * 1.04 + 0.03;
    x = trunk.x - Math.sin(travel) * r;
    z = trunk.z - Math.cos(travel) * r;
  } else {
    const post = add(new CylinderGeometry(0.045, 0.05, 2.4, 10), steel);
    post.position.set(x, world.heightAt(x, z) + 0.9, z);
    post.name = 'ace-mando-post';
  }
  const y = world.heightAt(x, z);
  const front = new MeshStandardMaterial({ map: arrowFace(m.pass, bag), roughness: 0.6 });
  const backFace = new MeshStandardMaterial({ map: arrowFace(m.pass === 'left' ? 'right' : 'left', bag), roughness: 0.6 });
  bag.mats.push(front, backFace);
  const sign = add(new BoxGeometry(0.56, 0.42, 0.02), [steel, steel, steel, steel, front, backFace]);
  sign.position.set(x, y + 1.95, z);
  // BoxGeometry's +z face looks along +z; turn it to look back toward the tee.
  sign.rotation.y = travel + Math.PI;
  sign.name = 'ace-mando-sign';

  // Paint the miss line in dashes that follow the ground.
  const [p0, p1] = m.missLine;
  const len = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  const dash = 1.2;
  const gapM = 0.8;
  const angle = Math.atan2(p1.x - p0.x, p1.z - p0.z);
  const mat = paintMaterial(null, '#f0d04a', bag);
  const parts: BufferGeometry[] = [];
  for (let s = 0; s < len; s += dash + gapM) {
    const e = Math.min(len, s + dash);
    const mid = (s + e) / 2 / len;
    const cx = p0.x + (p1.x - p0.x) * mid;
    const cz = p0.z + (p1.z - p0.z) * mid;
    parts.push(groundDecal(world, cx, cz, 0.12, e - s, angle, 2));
  }
  for (const g of parts) {
    const mesh = add(g, mat, false);
    mesh.name = 'ace-mando-line';
  }
}
