/**
 * A flying disc: a lathe profile per class from the DiscDef's diameter, height, and rim width (tall
 * and blunt for putters, wide and sharp for drivers), plastic with a little light through it, the
 * catalog color, and a foil stamp with the disc's name.
 */
import {
  CanvasTexture,
  Color,
  Group,
  LatheGeometry,
  Mesh,
  MeshPhysicalMaterial,
  Quaternion,
  ShaderChunk,
  SRGBColorSpace,
  Vector2,
  type BufferGeometry,
} from 'three';
import type { DiscClass, DiscDef, DiscView, Quat, ThrowResult, Vec3 } from '../../core/types';

interface Shape {
  /** Dome rise of the flight plate, as a fraction of height. */
  dome: number;
  /** Nose height as a fraction of height. */
  nose: number;
  /** Rim-top exponent: 1 is round, lower slopes straight down to a sharp nose. */
  shoulder: number;
  /** Where the rim's underside reaches the ground plane, as a fraction of rim width in from the edge. */
  under: number;
}

const SHAPES: Record<DiscClass, Shape> = {
  putter: { dome: 0.1, nose: 0.5, shoulder: 1, under: 0.62 },
  midrange: { dome: 0.1, nose: 0.48, shoulder: 0.85, under: 0.6 },
  fairway: { dome: 0.09, nose: 0.4, shoulder: 0.65, under: 0.5 },
  distance: { dome: 0.08, nose: 0.34, shoulder: 0.55, under: 0.42 },
};

/**
 * Cross-section as (radius, height) points, split where the top surface meets the nose. Heights are
 * from the rim's bottom; the caller centers the disc on its middle.
 */
export function discProfile(d: Pick<DiscDef, 'class' | 'diameterM' | 'heightM' | 'rimWidthM'>): { top: Vector2[]; under: Vector2[] } {
  const s = SHAPES[d.class];
  const R = d.diameterM / 2;
  const h = d.heightM;
  const w = d.rimWidthM;
  const dome = s.dome * h;
  const plate = 0.0022;
  const yn = s.nose * h;
  const rs = R - w * 0.72;
  const top: Vector2[] = [];
  // Flight plate, center to shoulder.
  for (let i = 0; i <= 8; i++) {
    const r = (i / 8) * rs;
    top.push(new Vector2(r, h - dome * (r / rs) * (r / rs)));
  }
  // Shoulder over the rim to the nose.
  for (let i = 1; i <= 10; i++) {
    const a = (i / 10) * (Math.PI / 2);
    const r = rs + (R - rs) * Math.pow(Math.sin(a), 0.85);
    const y = yn + (h - dome - yn) * Math.pow(Math.cos(a), s.shoulder);
    top.push(new Vector2(r, y));
  }
  const under: Vector2[] = [new Vector2(R, yn)];
  // Nose round to the rim's bottom.
  const rb = R - w * s.under;
  for (let i = 1; i <= 8; i++) {
    const a = (i / 8) * (Math.PI / 2);
    under.push(new Vector2(rb + (R - rb) * Math.cos(a), yn * (1 - Math.sin(a))));
  }
  under.push(new Vector2(R - w + 0.002, 0));
  under.push(new Vector2(R - w, 0.0025));
  // Inner rim wall, then under the flight plate back to the center.
  under.push(new Vector2(R - w - 0.0006, h - dome - plate - 0.002));
  for (let i = 0; i <= 8; i++) {
    const r = (R - w - 0.0015) * (1 - i / 8);
    const t = Math.min(1, r / rs);
    under.push(new Vector2(Math.max(r, 0.0001), h - plate - dome * t * t));
  }
  // Lathe faces point to the right of the profile's direction of travel; both runs go the other way.
  top.reverse();
  under.reverse();
  return { top, under };
}

function stampTextures(d: DiscDef): { color: CanvasTexture; pbr: CanvasTexture } {
  const S = 512;
  const mk = () => {
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    return c;
  };
  const cc = mk();
  const pc = mk();
  const c = cc.getContext('2d')!;
  const p = pc.getContext('2d')!;
  c.fillStyle = d.color;
  c.fillRect(0, 0, S, S);
  // Rim of the top surface in the rim color, faded in.
  const R = d.diameterM / 2;
  const inner = ((R - d.rimWidthM * 0.8) / d.diameterM) * S;
  const grad = c.createRadialGradient(S / 2, S / 2, inner * 0.92, S / 2, S / 2, S / 2);
  grad.addColorStop(0, d.color);
  grad.addColorStop(1, d.rimColor);
  c.fillStyle = grad;
  c.fillRect(0, 0, S, S);
  // Plastic: G = roughness, B = metalness. Premium is glossier.
  const rough = d.plastic === 'premium' ? 92 : 128;
  p.fillStyle = `rgb(0,${rough},0)`;
  p.fillRect(0, 0, S, S);

  const draw = (ctx: CanvasRenderingContext2D, style: string) => {
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.fillStyle = style;
    ctx.strokeStyle = style;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // A ring and a mark, then the name across the middle.
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, S * 0.27, Math.PI * 0.12, Math.PI * 0.88);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, S * 0.27, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
    const name = d.name.toUpperCase();
    const size = Math.min(76, (S * 0.62) / Math.max(4, name.length * 0.62));
    ctx.font = `italic bold ${size}px "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`;
    ctx.fillText(name, 0, 4);
    ctx.font = `600 26px "Iowan Old Style", Palatino, Georgia, serif`;
    ctx.fillText(d.maker.toUpperCase(), 0, -S * 0.17);
    ctx.font = `600 28px "Iowan Old Style", Palatino, Georgia, serif`;
    ctx.fillText(`${d.speed}  |  ${d.glide}  |  ${d.turn}  |  ${d.fade}`, 0, S * 0.17);
    ctx.restore();
  };
  draw(c, d.stampColor);
  draw(p, 'rgb(0,52,255)');
  const color = new CanvasTexture(cc);
  color.colorSpace = SRGBColorSpace;
  color.anisotropy = 4;
  const pbr = new CanvasTexture(pc);
  pbr.anisotropy = 4;
  return { color, pbr };
}

/** Plastic lets some light through: a backlit disc glows in its own color. */
function translucent(m: MeshPhysicalMaterial, amount: number): void {
  const k = { value: amount };
  const RE = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
  const add = /* glsl */ `
  reflectedLight.directDiffuse += directLight.color * material.diffuseColor * RECIPROCAL_PI * uAceTransl
    * saturate( -dot( geometryNormal, directLight.direction ) );`;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uAceTransl = k;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uAceTransl;')
      .replace('#include <lights_fragment_begin>', ShaderChunk.lights_fragment_begin.split(RE).join(RE + add));
  };
  m.customProgramCacheKey = () => 'ace-disc-plastic';
}

export function createDiscMesh(def: DiscDef): { object: Group; dispose(): void } {
  const { top, under } = discProfile(def);
  const h = def.heightM;
  // Center the body on its middle; physics tracks the disc's center.
  const lift = -h * 0.5;
  const topGeo = new LatheGeometry(top, 64);
  const underGeo = new LatheGeometry(under, 64);
  for (const g of [topGeo, underGeo]) g.translate(0, lift, 0);
  planarUv(topGeo, def.diameterM);
  const tex = stampTextures(def);
  const premium = def.plastic === 'premium';
  const topMat = new MeshPhysicalMaterial({
    name: `ace-disc-${def.id}-top`,
    map: tex.color,
    roughnessMap: tex.pbr,
    metalnessMap: tex.pbr,
    roughness: 1,
    metalness: 1,
    clearcoat: premium ? 0.5 : 0.15,
    clearcoatRoughness: 0.35,
  });
  const underMat = new MeshPhysicalMaterial({
    name: `ace-disc-${def.id}-under`,
    color: new Color(def.rimColor).lerp(new Color(def.color), 0.5),
    roughness: premium ? 0.36 : 0.5,
    clearcoat: premium ? 0.4 : 0.1,
    clearcoatRoughness: 0.4,
  });
  translucent(topMat, premium ? 0.45 : 0.25);
  translucent(underMat, premium ? 0.45 : 0.25);
  const group = new Group();
  group.name = `ace-disc-${def.id}`;
  for (const [g, m] of [[topGeo, topMat], [underGeo, underMat]] as const) {
    const mesh = new Mesh(g, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return {
    object: group,
    dispose() {
      topGeo.dispose();
      underGeo.dispose();
      topMat.dispose();
      underMat.dispose();
      tex.color.dispose();
      tex.pbr.dispose();
    },
  };
}

/** Top-down UVs, so the stamp reads right way up looking down with -Z at the top of the screen. */
function planarUv(g: BufferGeometry, diameter: number): void {
  const pos = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / diameter + 0.5, 0.5 - pos.getZ(i) / diameter);
  uv.needsUpdate = true;
}

export function createDiscView(def: DiscDef): DiscView {
  const mesh = createDiscMesh(def);
  const root = new Group();
  root.name = `ace-disc-view-${def.id}`;
  root.add(mesh.object);
  const qa = new Quaternion();
  const qb = new Quaternion();
  let disposed = false;
  return {
    object: root,
    setPose(position: Vec3, orientation: Quat) {
      root.position.set(position.x, position.y, position.z);
      root.quaternion.set(orientation.x, orientation.y, orientation.z, orientation.w);
    },
    setFromThrow(result: ThrowResult, t: number) {
      const n = result.count;
      if (n <= 0) return;
      const s = result.samples;
      const f = Math.max(0, t) * result.sampleHz;
      const i0 = Math.min(n - 1, Math.floor(f));
      const i1 = Math.min(n - 1, i0 + 1);
      const a = i1 === i0 ? 0 : Math.min(1, f - i0);
      const o0 = i0 * 7;
      const o1 = i1 * 7;
      root.position.set(
        s[o0] + (s[o1] - s[o0]) * a,
        s[o0 + 1] + (s[o1 + 1] - s[o0 + 1]) * a,
        s[o0 + 2] + (s[o1 + 2] - s[o0 + 2]) * a,
      );
      qa.set(s[o0 + 3], s[o0 + 4], s[o0 + 5], s[o0 + 6]);
      qb.set(s[o1 + 3], s[o1 + 4], s[o1 + 5], s[o1 + 6]);
      root.quaternion.slerpQuaternions(qa, qb, a);
    },
    setVisible(v: boolean) {
      root.visible = v;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      mesh.dispose();
    },
  };
}
