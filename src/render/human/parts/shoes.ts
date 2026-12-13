/**
 * Shoes and socks (appearance.shoes; style runner, trail, canvas, or boot; color, accent, sole).
 *
 * Each style is a MakeHuman CC0 shoe from proxies.bin, fitted to this golfer's feet through the
 * tights helper (fit.ts), skinned like the body, with the foot hidden under it by the shoe's own
 * delete list (hide.ts). The pack's shoes come with a crew sock modeled up the shin; it stays, in
 * the sock color, and is the sock above the shoe.
 *
 *   runner  the sneaker: foam midsole (accent) on an outsole (sole), side stripe and heel tab
 *   trail   the sneaker on a wider, lugged sole: toe guard and heel counter, accent eyelets
 *   canvas  the low derby as a canvas shoe: rubber sidewall with a fox stripe, toe cap, laces
 *   boot    the low derby, leather, its sock's lower part turned into a boot shaft with a collar
 *
 * The parts of a shoe are its UV islands (outsole, upper, sock), told apart by where they sit; the
 * style's colors and details are drawn per fragment from the island and the point's place on the
 * foot (height, length, side), over a gray detail map from the source texture (stitching, grain).
 * Without proxies.bin the shoes fall back to paint (two skin layers, as before).
 */
import * as THREE from 'three';
import type { ShoeStyle } from '../../../core/types';
import { loadFittedTexture } from '../asset';
import { fitProxy } from './fit';
import { createHideMask, hideBodyVertices } from './hide';
import type { SkinLayer } from './layers';
import { createSkinnedMesh, skinnedGeometry } from './skinned';
import type { PartContext, PartResult } from './types';

function luminance(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  return (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255;
}

const SHOE_CODE: Record<ShoeStyle, number> = { runner: 0, trail: 1, canvas: 2, boot: 3 };
const MESH: Record<ShoeStyle, string> = { runner: 'shoes/shoes02', trail: 'shoes/shoes02', canvas: 'shoes/shoes01', boot: 'shoes/shoes01' };

/** Dark socks under dark shoes with long bottoms, or with dark trail shoes and boots; light otherwise. */
function sockColor(app: PartContext['app']): string {
  const style = app.shoes.style ?? 'runner';
  const lum = luminance(app.shoes.color);
  const dark = (lum < 0.2 && app.bottom.style !== 'shorts') || ((style === 'trail' || style === 'boot') && lum < 0.35);
  return dark ? '#2A2A2C' : '#EDEBE6';
}

/* ───────────────────────────── Painted fallback ───────────────────────────── */

function paintedLayers(ctx: PartContext): SkinLayer[] {
  const { app, rig, marks } = ctx;
  const H = rig.H;
  return [{
    stage: 'socks',
    name: 'shoesSock',
    pars: 'uniform vec3 shoesSockColor;\nuniform float shoesSockTop;',
    main: /* glsl */ `
  vec3 sv = vec3(p.rest.x >= 0.0 ? 1.0 : -1.0, 1.0, 1.0);
  float leg = p.region.y;
  float f = leg * (dot(p.rest - uHuHip * sv, uHuLegDir * sv) - shoesSockTop) - (1.0 - leg) * 0.05;
  float weave = 0.93 + 0.07 * huNoise(p.rest * 1600.0);
  huOver(s, shoesSockColor * weave, huCover(f), 0.86, 1.0);`,
    uniforms: {
      shoesSockColor: { value: new THREE.Color(sockColor(app)) },
      shoesSockTop: { value: rig.thigh + rig.shin - 0.07 * H },
    },
  }, {
    stage: 'shoes',
    name: 'shoesPainted',
    pars: 'uniform vec3 shoesUpper, shoesSole;\nuniform float shoesTopY;',
    main: /* glsl */ `
  float leg = p.region.y;
  float f = leg * (shoesTopY - p.rest.y) - (1.0 - leg) * 0.05;
  float sole = 1.0 - smoothstep(0.012, 0.016, p.rest.y);
  huOver(s, mix(shoesUpper, shoesSole, sole), huCover(f), 0.6, 0.0);`,
    uniforms: {
      shoesUpper: { value: new THREE.Color(app.shoes.color) },
      shoesSole: { value: new THREE.Color(app.shoes.sole ?? app.shoes.accent) },
      shoesTopY: { value: marks.ankleY + 0.004 * H },
    },
  }];
}

const smoothstep01 = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/* ───────────────────────────── Islands ───────────────────────────── */

/** Role per render vertex: 0 upper, 1 outsole, 2 sock. From the mesh's UV islands. */
function islandRoles(pos: Float32Array, index: ArrayLike<number>, n: number, ankleY: number): Uint8Array {
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  for (let i = 0; i < index.length; i += 3) {
    const a = find(index[i]), b = find(index[i + 1]), c = find(index[i + 2]);
    parent[b] = a;
    parent[find(c)] = a;
  }
  const stats = new Map<number, { n: number; y: number; lo: number; hi: number }>();
  for (let v = 0; v < n; v++) {
    const r = find(v);
    const y = pos[v * 3 + 1];
    const s = stats.get(r) ?? { n: 0, y: 0, lo: Infinity, hi: -Infinity };
    s.n++; s.y += y; s.lo = Math.min(s.lo, y); s.hi = Math.max(s.hi, y);
    stats.set(r, s);
  }
  const role = new Map<number, number>();
  for (const [r, s] of stats) {
    const mean = s.y / s.n;
    // The sock rises well above the ankle; the outsole lies flat at the ground.
    role.set(r, s.hi > ankleY + 0.06 ? 2 : s.hi - s.lo < 0.02 && mean < 0.02 ? 1 : 0);
  }
  const out = new Uint8Array(n);
  for (let v = 0; v < n; v++) out[v] = role.get(find(v))!;
  return out;
}

/* ───────────────────────────── Material ───────────────────────────── */

const SHOE_VERT = /* glsl */ `
attribute vec4 aShoe;
varying vec4 vShoe;
varying vec3 vShoeN;
`;

/*
 * vShoe: x role (0 upper, 1 outsole, 2 sock), y height above the ground, z along the foot (0 at the
 * heel, 1 at the toe), w across it (outward positive, meters). vShoeN: bind-space normal.
 */
const SHOE_FRAG = /* glsl */ `
varying vec4 vShoe;
varying vec3 vShoeN;
uniform sampler2D shoeDetail;
uniform vec3 shoeUpper, shoeAccent, shoeSole, shoeSock;
uniform int shoeStyle;
uniform float shoeK, shoeBoot;
const float BOOT_TOP = 0.165;
float shoeBand(float x, float w) { return 1.0 - smoothstep(w * 0.5, w * 0.5 + max(fwidth(x), 1e-5) * 1.5, abs(x)); }
float shoeHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
`;

const SHOE_MAIN = /* glsl */ `{
  float detail = texture2D(shoeDetail, vMapUv).r * 2.0;
  float role = vShoe.x, y = vShoe.y / shoeK, t = vShoe.z, side = vShoe.w / shoeK;
  vec3 c = shoeUpper;
  float rough = 0.6;
  float fabric = 0.0;
  if (role > 1.5) {
    // Sock, or a boot's shaft up to its collar.
    float shaft = shoeBoot > 0.5 ? 1.0 - smoothstep(BOOT_TOP - 0.002, BOOT_TOP + 0.002, y) : 0.0;
    float rib = 0.9 + 0.1 * sin(atan(vShoeN.x, vShoeN.z) * 60.0);
    c = mix(shoeSock * rib, shoeUpper, shaft);
    // A padded collar at the top, and the laces carried up the front of the shaft.
    c = mix(c, shoeAccent, shaft * shoeBand(y - (BOOT_TOP - 0.009), 0.016));
    float front = smoothstep(0.85, 0.97, -vShoeN.z);
    c = mix(c, shoeAccent * 0.8, shaft * front * step(0.5, fract(y * 55.0)) * step(y, BOOT_TOP - 0.02));
    rough = mix(0.9, 0.55, shaft);
    fabric = 1.0 - shaft;
    detail = mix(1.0, detail, shaft);
  } else if (role > 0.5) {
    // Outsole: the tread.
    c = shoeSole * 0.85;
    if (shoeStyle == 1) c *= 0.75 + 0.25 * step(0.5, fract(t * 26.0 + 0.5 * step(0.0, side)));
    rough = 0.9;
  } else {
    // Upper and sidewalls, by height off the ground and place along the foot.
    float toe = smoothstep(0.72, 0.86, t);
    float heel = 1.0 - smoothstep(0.1, 0.24, t);
    float topLine = y > 0.045 + 0.03 * heel ? 1.0 : 0.0;
    if (shoeStyle == 0) {
      // Runner: outsole, a foam midsole tapering heel to toe, a swept side stripe, heel tab.
      float mid = 0.03 - 0.012 * t;
      c = y < 0.008 ? shoeSole : y < mid ? shoeAccent : shoeUpper;
      float stripe = shoeBand(y - (0.034 + 0.03 * (1.0 - t) - 0.02 * t), 0.008) * step(0.004, side) * step(0.25, t) * step(t, 0.7);
      c = mix(c, shoeAccent, stripe);
      c = mix(c, shoeAccent, heel * smoothstep(0.06, 0.07, y));
      // Laces over the tongue.
      float lace = shoeBand(side, 0.026) * smoothstep(0.38, 0.42, t) * (1.0 - smoothstep(0.68, 0.72, t)) * step(0.045, y);
      c = mix(c, mix(shoeAccent, shoeUpper, 0.25), lace * step(0.42, fract(t * 24.0)));
      rough = y < mid ? 0.75 : 0.65;
      fabric = y < mid ? 0.0 : 0.6;
    } else if (shoeStyle == 1) {
      // Trail: a deep lugged sole, a rubber toe guard and heel counter, accent eyelets.
      float soleTop = 0.022 - 0.006 * t;
      c = y < soleTop ? shoeSole : shoeUpper;
      float guard = max(toe * (1.0 - smoothstep(0.035, 0.04, y)), heel * (1.0 - smoothstep(0.045, 0.05, y)));
      c = mix(c, shoeUpper * 0.45, guard * step(soleTop, y));
      float lace = shoeBand(side, 0.024) * smoothstep(0.35, 0.4, t) * (1.0 - smoothstep(0.66, 0.7, t)) * step(0.05, y);
      c = mix(c, shoeAccent, lace * step(0.5, fract(t * 22.0)));
      c = mix(c, shoeAccent, shoeBand(y - (soleTop + 0.004), 0.003));
      rough = y < soleTop ? 0.9 : 0.7;
      fabric = y < soleTop ? 0.0 : 0.5;
    } else if (shoeStyle == 2) {
      // Canvas: a rubber sidewall with a fox stripe, a rubber toe cap, laces up the front.
      float wall = 0.016 + 0.004 * toe;
      c = y < wall ? shoeSole : shoeUpper;
      c = mix(c, shoeAccent, shoeBand(y - 0.008, 0.0025) * (1.0 - toe));
      c = mix(c, shoeSole, smoothstep(0.885, 0.9, t) * (1.0 - smoothstep(0.034, 0.038, y)));
      float lace = shoeBand(side, 0.022) * smoothstep(0.42, 0.46, t) * (1.0 - smoothstep(0.7, 0.74, t)) * step(0.03, y);
      c = mix(c, shoeAccent, lace * step(0.45, fract(t * 26.0)));
      rough = y < wall ? 0.8 : 0.88;
      fabric = y < wall ? 0.0 : 1.0;
      detail = mix(detail, 1.0, 0.4);
    } else {
      // Boot: leather on a heavy sole, laced up the front.
      float soleTop = 0.02;
      c = y < soleTop ? shoeSole : shoeUpper;
      float lace = shoeBand(side, 0.02) * smoothstep(0.4, 0.45, t) * step(0.035, y);
      c = mix(c, shoeAccent, lace * step(0.5, fract(t * 20.0 + y * 30.0)));
      rough = y < soleTop ? 0.85 : 0.5;
    }
    c *= 0.94 + 0.06 * topLine;
  }
  diffuseColor.rgb = c * mix(1.0, detail, 0.55);
  gShoeRough = rough;
  gShoeFabric = fabric;
}`;

function shoeMaterial(app: PartContext['app'], k: number): { mat: THREE.MeshPhysicalMaterial; uniforms: Record<string, THREE.IUniform> } {
  const style = app.shoes.style ?? 'runner';
  const uniforms: Record<string, THREE.IUniform> = {
    shoeDetail: { value: new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1) },
    shoeUpper: { value: new THREE.Color(app.shoes.color) },
    shoeAccent: { value: new THREE.Color(app.shoes.accent) },
    shoeSole: { value: new THREE.Color(app.shoes.sole ?? app.shoes.accent) },
    shoeSock: { value: new THREE.Color(sockColor(app)) },
    shoeStyle: { value: SHOE_CODE[style] },
    shoeK: { value: k },
    shoeBoot: { value: style === 'boot' ? 1 : 0 },
  };
  (uniforms.shoeDetail.value as THREE.DataTexture).needsUpdate = true;
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, roughness: 0.6, sheen: 1, sheenRoughness: 0.7, sheenColor: new THREE.Color(0.25, 0.25, 0.25),
    // A map so three passes UVs through; the detail map is our own uniform.
    map: uniforms.shoeDetail.value as THREE.Texture,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SHOE_VERT}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvShoe = aShoe;\nvShoeN = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${SHOE_FRAG}\nfloat gShoeRough = 0.6;\nfloat gShoeFabric = 0.0;`)
      .replace('#include <map_fragment>', SHOE_MAIN)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\nroughnessFactor = gShoeRough;`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
material.sheenColor *= gShoeFabric;
material.specularColor *= mix(1.0, 0.4, gShoeFabric);
material.specularColorBlended *= mix(1.0, 0.4, gShoeFabric);`);
  };
  mat.customProgramCacheKey = () => 'human-shoe-v1';
  return { mat, uniforms };
}

/* ───────────────────────────── Build ───────────────────────────── */

export function buildShoes(ctx: PartContext): PartResult {
  const { app, rig } = ctx;
  const style: ShoeStyle = app.shoes.style ?? 'runner';
  const proxy = ctx.asset.fitted.get(MESH[style]);
  if (!proxy) return { layers: paintedLayers(ctx), dispose() {} };

  const a = fitProxy(ctx, proxy);
  const n = a.position.length / 3;
  const pos = a.position;
  const H = rig.H;
  const k = H / 1.75;
  const ankleR = rig.bind[ctx.boneIndex('foot_R')], ankleL = rig.bind[ctx.boneIndex('foot_L')];
  // Foot frame per side: heel to toe along the foot, measured on the fitted shoe itself.
  const zMin = [Infinity, Infinity], zMax = [-Infinity, -Infinity];
  for (let v = 0; v < n; v++) {
    const s = pos[v * 3] >= 0 ? 0 : 1;
    if (pos[v * 3 + 1] > 0.05 * k) continue;
    zMin[s] = Math.min(zMin[s], pos[v * 3 + 2]);
    zMax[s] = Math.max(zMax[s], pos[v * 3 + 2]);
  }
  const roles = islandRoles(pos, a.index, n, Math.max(ankleR[1], ankleL[1]));
  if (style === 'trail') {
    // A wider sole: what sits near the ground steps out a little.
    for (let v = 0; v < n; v++) {
      const y = pos[v * 3 + 1];
      if (roles[v] === 2 || y > 0.03 * k) continue;
      const s = pos[v * 3] >= 0 ? 0 : 1;
      const ax = s ? ankleL[0] : ankleR[0];
      pos[v * 3] = ax + (pos[v * 3] - ax) * (1 + 0.07 * (1 - y / (0.03 * k)));
    }
  }
  if (style === 'boot') {
    // The sock's lower part becomes a boot shaft: stood off the leg a little, like leather.
    const nrm = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)).setIndex(new THREE.BufferAttribute(a.index, 1));
    nrm.computeVertexNormals();
    const nn = nrm.getAttribute('normal') as THREE.BufferAttribute;
    for (let v = 0; v < n; v++) {
      if (roles[v] !== 2) continue;
      const y = pos[v * 3 + 1] / k;
      // Flared at the base to fill the shoe's opening, so shoe and shaft read as one boot.
      const f = k * (0.005 + 0.008 * (1 - smoothstep01((y - 0.07) / 0.045))) * (1 - smoothstep01((y - 0.15) / 0.02));
      pos[v * 3] += nn.getX(v) * f;
      pos[v * 3 + 2] += nn.getZ(v) * f;
    }
    nrm.dispose();
  }
  const info = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const s = x >= 0 ? 0 : 1;
    const ax = s ? ankleL[0] : ankleR[0];
    info[v * 4] = roles[v];
    info[v * 4 + 1] = y;
    // 0 at the heel (max z, behind), 1 at the toe (min z, forward).
    info[v * 4 + 2] = (zMax[s] - z) / Math.max(1e-3, zMax[s] - zMin[s]);
    info[v * 4 + 3] = (x - ax) * (s ? -1 : 1);
  }
  const geo = skinnedGeometry(ctx, a);
  geo.setAttribute('aShoe', new THREE.BufferAttribute(info, 4));
  const { mat, uniforms } = shoeMaterial(app, k);
  const mesh = createSkinnedMesh(ctx, geo, mat, { name: `shoes:${style}` });
  const hide = proxy.deleteVerts ? hideBodyVertices(ctx, createHideMask(ctx), proxy.deleteVerts) : undefined;
  const file = proxy.textures.detail;
  const ready = file
    ? loadFittedTexture(file, false).then((t) => {
      uniforms.shoeDetail.value = t;
    })
    : Promise.resolve();
  return {
    objects: [mesh],
    hide,
    ready,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
