/**
 * The basket, built to BASKET in core/constants.ts: a galvanized pole, a wire tray, two tiers of
 * chain made of real links, a support ring, a lid, and a yellow band with the hole number.
 *
 * Each strand of chain is a spring: hit() pushes strands along the disc's travel, nearest strands
 * hardest; update() lets them swing and settle. Up close the strands are links; farther away they
 * are thin rods; past that a faint shell, since single links would only shimmer.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BASKET } from '../../core/constants';
import type { BasketView, Vec2 } from '../../core/types';
import { ownShadowDepth } from './shadowDepth';

const OUTER = 12;
const INNER = 12;
const STRANDS = OUTER + INNER;
const LINK_PITCH = 0.021;
/** Natural frequency (Hz) and damping ratio of a strand's swing. */
const SWING_HZ = 1.35;
const DAMPING = 0.2;
const MAX_SWING = 0.13;

export interface AceBasketView extends BasketView {
  /**
   * Pick the chain detail for a camera this far away (m). `metersPerPixel` there, when given, lets
   * a distant basket keep a readable pole and band instead of dissolving below a pixel.
   */
  setViewDistance(d: number, metersPerPixel?: number): void;
  /** True while any strand is still moving. */
  moving(): boolean;
  dispose(): void;
}

interface Strand {
  top: Vector3;
  bottom: Vector3;
  ctrl: Vector3;
  links: number;
  outer: boolean;
  /** Swing of the strand's middle (horizontal) and its velocity. */
  dx: number;
  dz: number;
  vx: number;
  vz: number;
  /** A fixed per-strand number for variety. */
  seed: number;
}

function rod(a: Vector3, b: Vector3, r: number, sides = 6): BufferGeometry {
  const len = a.distanceTo(b);
  const g = new CylinderGeometry(r, r, len, sides, 1, true);
  const dir = new Vector3().subVectors(b, a).normalize();
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir);
  g.applyQuaternion(q);
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}

function ring(radius: number, y: number, tube: number, seg = 48): BufferGeometry {
  const g = new TorusGeometry(radius, tube, 6, seg);
  g.rotateX(Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}

function bandTexture(hole: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#e8b400';
  ctx.fillRect(0, 0, 1024, 128);
  // Weathering: a few faint streaks, so the paint is not a flat sticker.
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `rgba(90,60,0,${0.03 + (i % 5) * 0.01})`;
    ctx.fillRect((i * 97) % 1024, 0, 2 + (i % 3), 128);
  }
  ctx.fillStyle = '#2a2620';
  ctx.fillRect(0, 0, 1024, 7);
  ctx.fillRect(0, 121, 1024, 7);
  ctx.font = 'bold 92px "Iowan Old Style", Palatino, Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let k = 0; k < 4; k++) ctx.fillText(String(hole), 128 + k * 256, 68);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** The frame's merged arrays, made once a page: the same for every hole. */
let rigidArrays: { name: string; array: Float32Array; itemSize: number; normalized: boolean }[] | null = null;

/** The pole, tray, collar, and lid as one geometry, over arrays shared by every hole's basket. */
function rigidGeometry(): BufferGeometry {
  if (!rigidArrays) {
    const B = BASKET;
    const parts: BufferGeometry[] = [];
    const poleTop = B.bandTop + 0.012;
    parts.push(rod(new Vector3(0, -0.3, 0), new Vector3(0, poleTop, 0), B.poleRadius, 14));
    // A sleeve where the pole meets the ground.
    parts.push(rod(new Vector3(0, -0.05, 0), new Vector3(0, 0.12, 0), B.poleRadius * 1.6, 14));
    const floorY = B.trayRimHeight - B.trayDepth;
    const floorR = B.trayRadius - 0.02;
    parts.push(ring(B.trayRadius, B.trayRimHeight, 0.0065));
    parts.push(ring((B.trayRadius + floorR) / 2, (B.trayRimHeight + floorY) / 2, 0.004));
    parts.push(ring(floorR, floorY, 0.0055));
    parts.push(ring(0.12, floorY, 0.0035, 24));
    parts.push(ring(0.22, floorY, 0.0035, 32));
    const BARS = 20;
    for (let i = 0; i < BARS; i++) {
      const a = (i / BARS) * Math.PI * 2;
      const cx = Math.cos(a);
      const sz = Math.sin(a);
      parts.push(rod(new Vector3(cx * floorR, floorY, sz * floorR), new Vector3(cx * B.trayRadius, B.trayRimHeight, sz * B.trayRadius), 0.0035, 5));
      parts.push(rod(new Vector3(cx * 0.03, floorY, sz * 0.03), new Vector3(cx * floorR, floorY, sz * floorR), 0.003, 5));
    }
    // Chain collar on the pole, and the hanging rings under the band.
    parts.push(ring(B.chainBottomRadius, B.chainBottomHeight, 0.007, 24));
    parts.push(rod(new Vector3(0, B.chainBottomHeight - 0.02, 0), new Vector3(0, B.chainBottomHeight + 0.02, 0), 0.03, 12));
    parts.push(ring(B.chainTopRadius, B.chainTopHeight, 0.006));
    parts.push(ring(B.innerChainTopRadius, B.chainTopHeight, 0.005, 32));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      parts.push(rod(new Vector3(0, B.chainTopHeight + 0.01, 0), new Vector3(Math.cos(a) * B.chainTopRadius, B.chainTopHeight, Math.sin(a) * B.chainTopRadius), 0.005, 5));
    }
    // Lid over the band.
    const lid = new CylinderGeometry(B.bandRadius * 0.35, B.bandRadius + 0.006, 0.035, 40, 1, false);
    lid.translate(0, B.bandTop + 0.0175, 0);
    parts.push(lid);
    const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    for (const g of parts) g.dispose();
    rigidArrays = Object.entries(merged.attributes).map(([name, a]) => ({ name, array: a.array as Float32Array, itemSize: a.itemSize, normalized: a.normalized }));
  }
  // Own attributes per hole, so each hole's buffers upload and free on their own.
  const g = new BufferGeometry();
  for (const a of rigidArrays) g.setAttribute(a.name, new BufferAttribute(a.array, a.itemSize, a.normalized));
  return g;
}

export function createBasketView(hole: number): AceBasketView {
  const B = BASKET;
  const root = new Group();
  root.name = 'ace-basket';

  const steel = new MeshStandardMaterial({ name: 'ace-basket-steel', color: '#b8bcc0', metalness: 0.85, roughness: 0.4 });
  const chainMat = new MeshStandardMaterial({ name: 'ace-basket-chain', color: '#d0d3d6', metalness: 1, roughness: 0.28 });
  const bandTex = bandTexture(hole);
  const bandMat = new MeshStandardMaterial({ name: 'ace-basket-band', map: bandTex, roughness: 0.5, metalness: 0.05 });
  const shellMat = new MeshStandardMaterial({ name: 'ace-basket-chain-far', color: '#a8acb0', metalness: 0.6, roughness: 0.5, transparent: true, opacity: 0.4, depthWrite: false, side: DoubleSide });

  /* ── Rigid parts, merged into one mesh. ── */
  const rigid = new Mesh(rigidGeometry(), steel);
  rigid.castShadow = true;
  rigid.receiveShadow = true;
  rigid.name = 'ace-basket-frame';
  root.add(rigid);

  const band = new Mesh(new CylinderGeometry(B.bandRadius, B.bandRadius, B.bandTop - B.bandBottom, 48, 1, true), bandMat);
  band.position.y = (B.bandTop + B.bandBottom) / 2;
  band.castShadow = true;
  band.receiveShadow = true;
  band.name = 'ace-basket-band';
  root.add(band);
  const bandInner = new Mesh(band.geometry, steel);
  bandInner.position.copy(band.position);
  bandInner.scale.set(0.985, 1, 0.985);
  (bandInner as Mesh).material = new MeshStandardMaterial({ color: '#8a8478', metalness: 0.5, roughness: 0.5, side: 1 /* BackSide */ });
  root.add(bandInner);

  // A stand-in pole for far views, thickened toward a pixel so the basket still reads.
  const farPole = new Mesh(rod(new Vector3(0, 0, 0), new Vector3(0, B.bandBottom, 0), B.poleRadius, 8), steel);
  farPole.visible = false;
  farPole.name = 'ace-basket-far-pole';
  root.add(farPole);
  bandMat.emissive.set('#e8b400');
  bandMat.emissiveMap = bandTex;
  bandMat.emissiveIntensity = 0;

  /* ── Chains. ── */
  const strands: Strand[] = [];
  for (let i = 0; i < STRANDS; i++) {
    const outer = i < OUTER;
    const k = outer ? i : i - OUTER;
    const a = ((k + (outer ? 0 : 0.5)) / (outer ? OUTER : INNER)) * Math.PI * 2;
    const rt = outer ? B.chainTopRadius : B.innerChainTopRadius;
    const top = new Vector3(Math.cos(a) * rt, B.chainTopHeight - 0.008, Math.sin(a) * rt);
    const bottom = new Vector3(Math.cos(a) * B.chainBottomRadius, B.chainBottomHeight + 0.006, Math.sin(a) * B.chainBottomRadius);
    // Slack: the middle bows outward and down, the way a hung chain does.
    const mid = top.clone().add(bottom).multiplyScalar(0.5);
    const along = new Vector3().subVectors(bottom, top).normalize();
    const out = new Vector3(Math.cos(a), 0, Math.sin(a));
    const perp = out.clone().addScaledVector(along, -out.dot(along)).normalize();
    const ctrl = mid.addScaledVector(perp, outer ? 0.035 : 0.025);
    const len = top.distanceTo(bottom) * 1.03;
    strands.push({ top, bottom, ctrl, links: Math.floor(len / LINK_PITCH), outer, dx: 0, dz: 0, vx: 0, vz: 0, seed: Math.sin(i * 91.7) * 0.5 + 0.5 });
  }
  const totalLinks = strands.reduce((n, s) => n + s.links, 0);
  const linkGeo = new TorusGeometry(0.0078, 0.0017, 5, 10);
  linkGeo.scale(1, 1.5, 1);
  const links = new InstancedMesh(linkGeo, chainMat, totalLinks);
  links.castShadow = true;
  links.receiveShadow = true;
  links.name = 'ace-basket-links';
  root.add(links);

  const SEG = 8;
  const rodGeo = new CylinderGeometry(0.0042, 0.0042, 1, 5, 1, true);
  rodGeo.translate(0, 0.5, 0);
  const rods = new InstancedMesh(rodGeo, chainMat, STRANDS * SEG);
  rods.castShadow = true;
  rods.receiveShadow = true;
  rods.name = 'ace-basket-strands';
  rods.visible = false;
  root.add(rods);

  const shellParts = [
    new CylinderGeometry(B.chainTopRadius, B.chainBottomRadius, B.chainTopHeight - B.chainBottomHeight, 24, 1, true),
    new CylinderGeometry(B.innerChainTopRadius, B.chainBottomRadius, B.chainTopHeight - B.chainBottomHeight, 16, 1, true),
  ];
  const shell = new Mesh(mergeGeometries(shellParts, false), shellMat);
  for (const g of shellParts) g.dispose();
  shell.position.y = (B.chainTopHeight + B.chainBottomHeight) / 2;
  shell.visible = false;
  shell.name = 'ace-basket-chain-shell';
  root.add(shell);

  const p = new Vector3();
  const p2 = new Vector3();
  const t = new Vector3();
  const qa = new Quaternion();
  const qb = new Quaternion();
  const m = new Matrix4();
  const one = new Vector3(1, 1, 1);
  const Y = new Vector3(0, 1, 0);
  const at = (s: Strand, u: number, out: Vector3) => {
    const a = 1 - u;
    out.set(
      a * a * s.top.x + 2 * a * u * s.ctrl.x + u * u * s.bottom.x,
      a * a * s.top.y + 2 * a * u * s.ctrl.y + u * u * s.bottom.y,
      a * a * s.top.z + 2 * a * u * s.ctrl.z + u * u * s.bottom.z,
    );
    const w = Math.sin(Math.PI * u);
    out.x += s.dx * w;
    out.z += s.dz * w;
    // Swinging out lifts the strand a little, as a chain shortens its drop.
    out.y += (s.dx * s.dx + s.dz * s.dz) * w * 1.5;
    return out;
  };
  let detail: 'links' | 'rods' | 'shell' = 'links';
  const layout = () => {
    let li = 0;
    let ri = 0;
    for (const s of strands) {
      if (detail === 'links') {
        for (let k = 0; k < s.links; k++) {
          const u = (k + 0.5) / s.links;
          at(s, u, p);
          at(s, Math.min(1, u + 0.01), p2);
          t.subVectors(p2, p).normalize();
          qa.setFromUnitVectors(Y, t);
          // Every other link turns a quarter about the chain's line.
          qb.setFromAxisAngle(Y, (k % 2) * Math.PI * 0.5 + s.seed);
          qa.multiply(qb);
          m.compose(p, qa, one);
          links.setMatrixAt(li++, m);
        }
      } else if (detail === 'rods') {
        for (let k = 0; k < SEG; k++) {
          at(s, k / SEG, p);
          at(s, (k + 1) / SEG, p2);
          t.subVectors(p2, p);
          const len = t.length();
          qa.setFromUnitVectors(Y, t.divideScalar(len));
          m.compose(p, qa, p2.set(1, len, 1));
          rods.setMatrixAt(ri++, m);
        }
      }
    }
    if (detail === 'links') {
      links.instanceMatrix.needsUpdate = true;
      links.computeBoundingSphere();
    } else if (detail === 'rods') {
      rods.instanceMatrix.needsUpdate = true;
      rods.computeBoundingSphere();
    }
  };
  layout();
  const depth = ownShadowDepth(root);

  let active = false;
  let dirty = false;
  let lastAdvance = -Infinity;
  const view: AceBasketView = {
    object: root,
    hit(kind: 'chains' | 'cage' | 'pole' | 'band', intensity: number, from: Vec2) {
      const k = Math.max(0, Math.min(1.5, intensity));
      if (k === 0) return;
      const len = Math.hypot(from.x, from.z);
      const fx = len > 1e-6 ? from.x / len : 1;
      const fz = len > 1e-6 ? from.z / len : 0;
      for (const s of strands) {
        const mx = (s.top.x + s.bottom.x) * 0.5;
        const mz = (s.top.z + s.bottom.z) * 0.5;
        const ml = Math.hypot(mx, mz) || 1;
        // Strands on the side the disc comes from take the hit; the far side gets what passes through.
        const facing = (-(mx / ml) * fx - (mz / ml) * fz) * 0.5 + 0.5;
        const j = s.seed - 0.5;
        let push: number;
        let side: number;
        if (kind === 'chains') {
          push = k * (0.35 + 0.95 * facing) * (s.outer ? 1 : 0.75) * (1 + j * 0.5);
          side = k * j * 0.5;
        } else {
          // A knock on the frame rattles every strand a little.
          const knock = kind === 'band' ? 0.3 : kind === 'pole' ? 0.22 : 0.15;
          push = k * knock * (0.5 + facing);
          side = k * knock * j;
        }
        s.vx += fx * push - fz * side;
        s.vz += fz * push + fx * side;
      }
      active = true;
    },
    update(dt: number) {
      // The director and the hole view may both call this in one frame; advance only once.
      const now = performance.now();
      if (now - lastAdvance < 2) return;
      lastAdvance = now;
      if (!active) return;
      const w = 2 * Math.PI * SWING_HZ;
      let energy = 0;
      let left = Math.min(0.1, Math.max(0, dt));
      while (left > 1e-6) {
        const h = Math.min(left, 1 / 120);
        left -= h;
        for (const s of strands) {
          const r = 0.92 + s.seed * 0.16;
          const ax = -w * w * r * r * s.dx - 2 * DAMPING * w * r * s.vx;
          const az = -w * w * r * r * s.dz - 2 * DAMPING * w * r * s.vz;
          s.vx += ax * h;
          s.vz += az * h;
          s.dx += s.vx * h;
          s.dz += s.vz * h;
          const d = Math.hypot(s.dx, s.dz);
          if (d > MAX_SWING) {
            s.dx *= MAX_SWING / d;
            s.dz *= MAX_SWING / d;
            s.vx *= 0.5;
            s.vz *= 0.5;
          }
        }
      }
      for (const s of strands) energy += s.dx * s.dx + s.dz * s.dz + (s.vx * s.vx + s.vz * s.vz) / (w * w);
      if (energy < 2e-7) {
        for (const s of strands) s.dx = s.dz = s.vx = s.vz = 0;
        active = false;
      }
      dirty = true;
      if (detail !== 'shell') {
        layout();
        dirty = false;
      }
    },
    setViewDistance(d: number, metersPerPixel = 0) {
      // Far away, thicken the pole and band toward a pixel or so, and let the band glow a touch.
      const poleK = Math.min(4, Math.max(1, (metersPerPixel * 1.1) / (2 * B.poleRadius)));
      const bandK = Math.min(3, Math.max(1, (metersPerPixel * 1.4) / (B.bandTop - B.bandBottom)));
      if (Math.abs(poleK - farPole.scale.x) > 0.01 || Math.abs(bandK - band.scale.y) > 0.01) {
        farPole.scale.set(poleK, 1, poleK);
        farPole.visible = poleK > 1.05;
        band.scale.set(1, bandK, 1);
        band.position.y = B.bandBottom + ((B.bandTop - B.bandBottom) * bandK) / 2;
        bandInner.scale.set(0.985, bandK, 0.985);
        bandInner.position.y = band.position.y;
      }
      const glow = Math.min(1, Math.max(0, (d - 40) / 110)) * 0.35;
      bandMat.emissiveIntensity = glow;
      const next = d < 9 ? 'links' : d < 40 ? 'rods' : 'shell';
      if (next === detail) return;
      detail = next;
      links.visible = detail === 'links';
      rods.visible = detail === 'rods';
      shell.visible = detail === 'shell';
      if (detail !== 'shell' || dirty) layout();
    },
    moving: () => active,
    dispose() {
      root.removeFromParent();
      rigid.geometry.dispose();
      band.geometry.dispose();
      linkGeo.dispose();
      rodGeo.dispose();
      shell.geometry.dispose();
      farPole.geometry.dispose();
      links.dispose();
      rods.dispose();
      for (const mat of [steel, chainMat, bandMat, shellMat, bandInner.material as MeshStandardMaterial, depth]) mat.dispose();
      bandTex.dispose();
    },
  };
  return view;
}
