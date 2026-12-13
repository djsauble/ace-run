/**
 * Scalp hair (appearance.hair: bald, buzz, short, medium, long, ponytail, bun, curly, afro, braids).
 *
 * Every style but bald and buzz is a MakeHuman CC0 hair mesh from proxies.bin, fitted to this skull
 * (fit.ts), skinned, and drawn as alpha-to-coverage strand cards tinted to hair.color
 * (hair-material.ts). Styles without a pack mesh are made from one: curly is the afro pulled in
 * close to the head, a bun is the ponytail's swept-back cap with a coiled bun in place of the tail.
 * A painted scalp (one skin layer, stage 'hair') sits under every mesh in the hair's color, so gaps
 * between cards read as hair, and alone is the buzz cut. Hair hides no body triangles.
 *
 * Long hair, ponytails, and braids hang and collide (hair-rig.ts): lower hair follows the upper back
 * rather than the head, tails swing back toward plumb when the head tilts, and capsules on the neck,
 * shoulders, upper arms, and back, plus an ellipsoid on the upper torso, push hair out of the body
 * (and a margin for clothes) in every pose.
 *
 * Hats, two ways, both live:
 *  1. Press. Hair under a hat band is pressed onto the scalp in the vertex shader, so it hugs the
 *     head below the band the way real hair does. By default the band comes from appearance.headwear
 *     (HAIR_CUTS below, canonical head space, the first renderer's hat bands). A headwear part that
 *     resizes or reshapes its hats calls setHairCut(ctx, cut) from buildHeadwear (it runs after this
 *     part, with the same ctx); null removes it. See HairCut. headwear.ts does this today.
 *  2. Cut. If the headwear part describes what its hat covers (headwear-fit.ts headwearCover(ctx):
 *     a signed field in bind space with GLSL), hair fragments inside it are discarded, in color and
 *     shadow, so no card can show through a crown or a band whatever the hair's volume.
 */
import * as THREE from 'three';
import type { HairStyle, Headwear } from '../../../core/types';
import { loadFittedTexture, type FittedProxy } from '../asset';
import { fitProxyPositions } from './fit';
import { createHairDepthMaterial, createHairMaterial, createHairUniforms, setHairCutUniform, type HairCover, type HairUniforms } from './hair-material';
import { placeEyewear } from './eyewear';
import { headwearCover } from './headwear-fit';
import { createHairRig } from './hair-rig';
import { HAIR_STYLES, type HairArrays, type HairRecipe } from './hair-styles';
import type { SkinLayer } from './layers';
import { createSkinnedMesh, skinnedGeometry, weightsFromRefs } from './skinned';
import type { PartContext, PartResult } from './types';

/* ───────────────────────────── Hat cut API ───────────────────────────── */

/**
 * Where a hat presses hair onto the head, in the first renderer's canonical head space (head.ts:
 * meters for an average head, origin at mid-eye level, -Z forward, +Y up; head.frame maps it onto
 * this skull per axis). The band's lower edge is a plane through y = `front` at z = -0.1 and
 * y = `back` at z = 0.11.
 *
 *  - 'crown' (cap, beanie, every brimmed hat): all hair above the edge, and a little below it, is
 *    pressed to within `press` of the scalp, so it stays inside any crown at least that loose.
 *  - 'band' (visor, headband): only hair between the edge and `band` above it is pressed; hair above
 *    the band stands as usual.
 */
export interface HairCut {
  kind: 'crown' | 'band';
  front: number;
  back: number;
  /** Band height above its lower edge ('band' only). Default 0.03. */
  band?: number;
  /** How far hair may stand off the scalp under the band. Default 0.004 (about 4 mm). */
  press?: number;
}

/** Default cuts by headwear, from the first renderer's hat bands (accessories.ts HAT_CUT, hats.ts). */
export const HAIR_CUTS: Record<Exclude<Headwear, 'none'>, HairCut> = {
  cap: { kind: 'crown', front: 0.042, back: 0.0 },
  capBackward: { kind: 'crown', front: 0.03, back: 0.006 },
  beanie: { kind: 'crown', front: 0.03, back: -0.022, press: 0.005 },
  bucket: { kind: 'crown', front: 0.048, back: 0.048 },
  flatCap: { kind: 'crown', front: 0.036, back: -0.006 },
  fedora: { kind: 'crown', front: 0.05, back: 0.04 },
  sunHat: { kind: 'crown', front: 0.046, back: 0.036 },
  visor: { kind: 'band', front: 0.03, back: 0.0, band: 0.032 },
  headband: { kind: 'band', front: 0.032, back: 0.002, band: 0.034, press: 0.003 },
};

const live = new WeakMap<PartContext, HairUniforms[]>();

/** Press this golfer's hair under a hat band (or release it with null). Safe before or after loading. */
export function setHairCut(ctx: PartContext, cut: HairCut | null): void {
  for (const u of live.get(ctx) ?? []) {
    setHairCutUniform(u, cut && {
      mode: cut.kind === 'crown' ? 1 : 2,
      front: cut.front,
      back: cut.back,
      band: cut.band ?? 0.03,
      press: cut.press ?? 0.004,
    });
  }
}

/* ───────────────────────────── Painted scalp ───────────────────────────── */

const PARS = /* glsl */ `
uniform vec3 hairScalpColor;
uniform float hairScalpBuzz, hairScalpLine, hairScalpRows;
/* How far down the sideburn a point lies: 0 at the temple's hairline, 1 at its tip. */
float gHairSideburn = 0.0;
/* Signed height above the hairline in meters, on a head scaled by uHuHeadK; fades off the head. */
float hairScalpField(vec3 q, float head) {
  vec3 u = (q - uHuEye) / uHuHeadK;
  float back = smoothstep(0.0, 0.17, u.z);
  float ax = abs(u.x);
  float temple = smoothstep(0.03, 0.06, ax) * (1.0 - back);
  float line = (0.062 + hairScalpLine) * (1.0 - back) - 0.085 * back - 0.02 * temple;
  // Sideburns reach down in front of the ear.
  float side = 0.03 * smoothstep(0.062, 0.07, ax) * smoothstep(0.035, 0.055, u.z) * huUnder(0.065, 0.085, u.z);
  gHairSideburn = side > 0.001 ? clamp((line - u.y) / side, 0.0, 1.0) : 0.0;
  line -= side;
  float f = u.y - line;
  float ear = min(min(ax - 0.064, 0.034 - abs(u.y + 0.021)), 0.026 - abs(u.z - 0.072));
  f = min(f, -ear * 1.5);
  return mix(-0.05, f * uHuHeadK, smoothstep(0.25, 0.6, head));
}
`;

const MAIN = /* glsl */ `
  // A soft, broken hairline rather than a painted edge.
  float g = huNoise(p.rest * 520.0);
  float fine = huNoise(p.rest * 2300.0);
  float hf = hairScalpField(p.rest, p.region.z) + (g - 0.5) * 0.003;
  // A sideburn thins toward its tip into single hairs, with a wider, broken edge, as a real one does;
  // painted dense to its point it read as a dark wedge below a hat.
  float tip = smoothstep(0.1, 0.95, gHairSideburn);
  float a = smoothstep(-0.003 - 0.005 * tip, 0.005 + 0.005 * tip, hf + (g - 0.5) * 0.006 * tip);
  // A buzz cut shows scalp between short stubs; under a mesh the scalp is dense and dark.
  float dens = mix(0.97, 0.62 + 0.3 * fine, hairScalpBuzz) * smoothstep(-0.003, 0.004 + 0.004 * hairScalpBuzz, hf);
  dens *= mix(1.0, 0.12 + 0.6 * smoothstep(0.3, 0.8, fine), tip);
  vec3 c = hairScalpColor * mix(0.55 + 0.35 * g, 0.75 + 0.5 * fine, hairScalpBuzz);
  if (hairScalpRows > 0.5) {
    // Cornrow parts under braids: thin lines of scalp between rows running front to back.
    vec3 u = (p.rest - uHuEye) / uHuHeadK;
    float az = atan(u.x, -(u.z - 0.01));
    float row = abs(fract(az * 8.0 / 2.5 * 0.5 + 0.5) - 0.5);
    c *= mix(0.6, 1.0, smoothstep(0.01, 0.04, row));
  }
  s.color = mix(s.color, c, a * dens);
  s.rough = mix(s.rough, 0.8, a);
  s.skin *= 1.0 - a * dens;
`;

function scalpLayer(color: string, buzz: boolean, line: number, rows: boolean): SkinLayer {
  return {
    stage: 'hair',
    name: 'hairScalp',
    pars: PARS,
    main: MAIN,
    uniforms: {
      hairScalpColor: { value: new THREE.Color(color) },
      hairScalpBuzz: { value: buzz ? 1 : 0 },
      hairScalpLine: { value: line },
      hairScalpRows: { value: rows ? 1 : 0 },
    },
  };
}

/* ───────────────────────────── Meshes ───────────────────────────── */

export interface HairMesh {
  mesh: THREE.Mesh;
  uniforms: HairUniforms;
  ready: Promise<void>;
  update(dt: number): void;
  dispose(): void;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Fit a proxy, render vertices with their scalp roots; offsets scaled by `offsetScale`. */
export function fitHair(ctx: PartContext, p: FittedProxy, offsetScale = 1): HairArrays {
  const src = offsetScale === 1 ? p : { ...p, off: p.off.map((x) => x * offsetScale) };
  const vp = fitProxyPositions(src, ctx.body.pos);
  const w = weightsFromRefs(ctx, p.ref, p.w, 3);
  const R = p.rIdx.length;
  const pos = new Float32Array(R * 3);
  const bones = new Uint16Array(R * 4), weights = new Float32Array(R * 4);
  for (let r = 0; r < R; r++) {
    const v = p.rIdx[r];
    for (let c = 0; c < 3; c++) pos[r * 3 + c] = vp[v * 3 + c];
    for (let k = 0; k < 4; k++) {
      bones[r * 4 + k] = w.bones[v * 4 + k];
      weights[r * 4 + k] = w.weights[v * 4 + k];
    }
  }
  return { pos, root: scalpRoots(ctx, pos), uv: p.uv, index: p.index, bones, weights };
}

/**
 * The skin under each point: the mean of its nearest head and neck vertices. Some pack hairs hang
 * from MakeHuman's hair helper (a shell around the head) rather than the scalp, so their mhclo
 * references are no root to press toward.
 */
export function scalpRoots(ctx: PartContext, pts: Float32Array): Float32Array {
  const { pos, nBody, head } = ctx.body;
  const neck = ctx.boneIndex('neck');
  const cell = 0.02;
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number, z: number) => ((Math.floor(x / cell) + 512) * 1024 + (Math.floor(y / cell) + 512)) * 1024 + Math.floor(z / cell) + 512;
  for (let v = 0; v < nBody; v++) {
    if (head[v] < 0.3 && ctx.boneWeight(v, [neck]) < 0.3) continue;
    const k = key(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    let c = grid.get(k);
    if (!c) grid.set(k, (c = []));
    c.push(v);
  }
  const n = pts.length / 3;
  const out = new Float32Array(n * 3);
  const best: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
    best.length = 0;
    for (let r = 1; r <= 4 && best.length < 3; r++) {
      best.length = 0;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= r; c++) {
        for (const v of grid.get(((cx + a + 512) * 1024 + (cy + b + 512)) * 1024 + cz + c + 512) ?? []) {
          best.push([v, (pos[v * 3] - x) ** 2 + (pos[v * 3 + 1] - y) ** 2 + (pos[v * 3 + 2] - z) ** 2]);
        }
      }
    }
    if (!best.length) {
      out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
      continue;
    }
    best.sort((p, q) => p[1] - q[1]);
    const k = Math.min(3, best.length);
    for (let j = 0; j < k; j++) for (let c = 0; c < 3; c++) out[i * 3 + c] += pos[best[j][0] * 3 + c] / k;
  }
  return out;
}

/**
 * Volume normals, strand directions, and occlusion. Cards are lit as one soft volume: each vertex
 * takes the direction out from the head's center (or, below the ears, out from its vertical axis),
 * a little of its card's own normal, and an occlusion that darkens cards with other hair outside them.
 */
function shading(ctx: PartContext, a: HairArrays, depth: number, axis: 'u' | 'v', cardMix: number) {
  const n = a.pos.length / 3;
  const f = ctx.head.frame;
  const cx = f.origin.x, cy = f.origin.y + 0.02 * f.scale3.y, cz = f.origin.z + 0.008;
  const card = new Float32Array(n * 3), strand = new Float32Array(n * 3);
  const idx = a.index;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i], i1 = idx[i + 1], i2 = idx[i + 2];
    const p0 = [a.pos[i0 * 3], a.pos[i0 * 3 + 1], a.pos[i0 * 3 + 2]];
    const e1 = [a.pos[i1 * 3] - p0[0], a.pos[i1 * 3 + 1] - p0[1], a.pos[i1 * 3 + 2] - p0[2]];
    const e2 = [a.pos[i2 * 3] - p0[0], a.pos[i2 * 3 + 1] - p0[1], a.pos[i2 * 3 + 2] - p0[2]];
    const du1 = a.uv[i1 * 2] - a.uv[i0 * 2], dv1 = a.uv[i1 * 2 + 1] - a.uv[i0 * 2 + 1];
    const du2 = a.uv[i2 * 2] - a.uv[i0 * 2], dv2 = a.uv[i2 * 2 + 1] - a.uv[i0 * 2 + 1];
    const det = du1 * dv2 - du2 * dv1;
    const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
    // dP/dv (strands along the map's v) or dP/du (braids, along u).
    let tx = 0, ty = 0, tz = 0;
    if (Math.abs(det) > 1e-12) {
      if (axis === 'v') { tx = (du1 * e2[0] - du2 * e1[0]) / det; ty = (du1 * e2[1] - du2 * e1[1]) / det; tz = (du1 * e2[2] - du2 * e1[2]) / det; }
      else { tx = (dv2 * e1[0] - dv1 * e2[0]) / det; ty = (dv2 * e1[1] - dv1 * e2[1]) / det; tz = (dv2 * e1[2] - dv1 * e2[2]) / det; }
      const l = Math.hypot(tx, ty, tz) || 1;
      tx /= l; ty /= l; tz /= l;
      // Point every strand the same way (downward), so neighbors average instead of cancelling.
      if (ty > 0) { tx = -tx; ty = -ty; tz = -tz; }
    }
    for (const v of [i0, i1, i2]) {
      card[v * 3] += nx; card[v * 3 + 1] += ny; card[v * 3 + 2] += nz;
      strand[v * 3] += tx; strand[v * 3 + 1] += ty; strand[v * 3 + 2] += tz;
    }
  }
  const normal = new Float32Array(n * 3);
  const radial = new Float32Array(n);
  const below = ctx.marks.eye.y - 0.04;
  // Occlusion: radius against the outermost hair in nearby directions (spherical bins up top,
  // cylindrical bins of height below the ears; each bin looks at its neighbors too, so the
  // darkening follows the hair's shape and not the bins).
  const AZ = 48, EL = 24, HB = 40;
  const binOf = (x: number, y: number, z: number): [number, number, number] => {
    const az = Math.floor(((Math.atan2(x - cx, z - cz) / Math.PI + 1) / 2) * AZ) % AZ;
    if (y >= below) return [0, az, Math.min(EL - 1, Math.floor((Math.atan2(y - cy, Math.hypot(x - cx, z - cz)) / Math.PI + 0.5) * EL))];
    return [1, az, Math.min(HB - 1, Math.floor((below - y) / 0.012))];
  };
  const key = (k: number, az: number, e: number) => k * 100000 + (((az % AZ) + AZ) % AZ) * 100 + e;
  const rOf = (x: number, y: number, z: number) => (y >= below ? Math.hypot(x - cx, y - cy, z - cz) : Math.hypot(x - cx, z - cz));
  const maxR = new Map<number, number>();
  const bins: [number, number, number][] = [];
  for (let v = 0; v < n; v++) {
    const x = a.pos[v * 3], y = a.pos[v * 3 + 1], z = a.pos[v * 3 + 2];
    const r = rOf(x, y, z);
    radial[v] = r;
    const b = binOf(x, y, z);
    bins.push(b);
    const k = key(b[0], b[1], b[2]);
    maxR.set(k, Math.max(maxR.get(k) ?? 0, r));
  }
  const ao = new Float32Array(n);
  // Strands comb out from the crown and fall: the direction highlights run across.
  const crown = f.toBind(0, 0.12, 0.035);
  for (let v = 0; v < n; v++) {
    const x = a.pos[v * 3], y = a.pos[v * 3 + 1], z = a.pos[v * 3 + 2];
    const [bk, baz, be] = bins[v];
    let top = radial[v];
    for (let da = -1; da <= 1; da++) for (let de = -1; de <= 1; de++) top = Math.max(top, (maxR.get(key(bk, baz + da, be + de)) ?? 0) - 0.002 * (Math.abs(da) + Math.abs(de)));
    ao[v] = 1 - smooth(0, depth, top - radial[v]);
    // Volume direction.
    const vy = y >= below ? y - cy : 0;
    let ox = x - cx, oy = vy, oz = z - cz;
    const ol = Math.hypot(ox, oy, oz) || 1;
    ox /= ol; oy /= ol; oz /= ol;
    let kx = card[v * 3], ky = card[v * 3 + 1], kz = card[v * 3 + 2];
    const kl = Math.hypot(kx, ky, kz) || 1;
    kx /= kl; ky /= kl; kz /= kl;
    if (kx * ox + ky * oy + kz * oz < 0) { kx = -kx; ky = -ky; kz = -kz; }
    let mx = ox * (1 - cardMix) + kx * cardMix, my = oy * (1 - cardMix) + ky * cardMix, mz = oz * (1 - cardMix) + kz * cardMix;
    const ml = Math.hypot(mx, my, mz) || 1;
    mx /= ml; my /= ml; mz /= ml;
    normal[v * 3] = mx; normal[v * 3 + 1] = my; normal[v * 3 + 2] = mz;
    // Combed: away from the crown and down, in the volume's tangent plane.
    let gx = x - crown.x, gy = y - crown.y - 0.06, gz = z - crown.z;
    const gn = gx * mx + gy * my + gz * mz;
    gx -= gn * mx; gy -= gn * my; gz -= gn * mz;
    const gl = Math.hypot(gx, gy, gz);
    if (gl > 1e-5) { gx /= gl; gy /= gl; gz /= gl; } else { gx = 0; gy = -1; gz = 0; }
    let sx = strand[v * 3], sy = strand[v * 3 + 1], sz = strand[v * 3 + 2];
    const sl = Math.hypot(sx, sy, sz);
    if (sl > 1e-6) { sx /= sl; sy /= sl; sz /= sl; } else { sx = gx; sy = gy; sz = gz; }
    if (sx * gx + sy * gy + sz * gz < 0) { sx = -sx; sy = -sy; sz = -sz; }
    const own = axis === 'u' ? 1 : 0.3;
    let tx = gx * (1 - own) + sx * own, ty = gy * (1 - own) + sy * own, tz = gz * (1 - own) + sz * own;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    strand[v * 3] = tx; strand[v * 3 + 1] = ty; strand[v * 3 + 2] = tz;
  }
  return { normal, strand, ao };
}

/**
 * 1 inside the hair, falling toward 0 on the mesh's own edge where it meets the face and the
 * temples: the hairline thins out over a few millimeters instead of ending in a cut. With
 * `sideburnFade`, it falls on to -1 at the sideburns' tips, where the strands are gone.
 */
function hairlineEdge(ctx: PartContext, a: HairArrays, sideburnFade = 0): Float32Array {
  const n = a.pos.length / 3;
  const edgeCount = new Map<number, number>();
  const idx = a.index;
  // Boundary edges are used by one triangle; render vertices split on UV seams, so key by position.
  // Positions on a 0.05 mm grid, offset positive, packed into one exact number.
  const key = (v: number) => Math.round(a.pos[v * 3] * 2e4 + 4e4) + Math.round(a.pos[v * 3 + 1] * 2e4 + 4e4) * 1e5 + Math.round(a.pos[v * 3 + 2] * 2e4 + 4e4) * 1e10;
  const ids = new Map<number, number>();
  const pid = new Int32Array(n);
  for (let v = 0; v < n; v++) {
    const k = key(v);
    let i = ids.get(k);
    if (i === undefined) ids.set(k, (i = ids.size));
    pid[v] = i;
  }
  const ek = (p: number, q: number) => (p < q ? p * 1048576 + q : q * 1048576 + p);
  for (let i = 0; i < idx.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const k = ek(pid[idx[i + e]], pid[idx[i + (e + 1) % 3]]);
      edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
    }
  }
  const onEdge = new Uint8Array(ids.size);
  for (let i = 0; i < idx.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const p = pid[idx[i + e]], q = pid[idx[i + (e + 1) % 3]];
      if (edgeCount.get(ek(p, q)) === 1) { onEdge[p] = 1; onEdge[q] = 1; }
    }
  }
  const f = ctx.head.frame;
  const qv = new THREE.Vector3();
  const out = new Float32Array(n).fill(1);
  for (let v = 0; v < n; v++) {
    if (!onEdge[pid[v]]) continue;
    // Only edges lying on the skin at the face and temples; tips of long cards keep their own taper.
    const d = Math.hypot(a.pos[v * 3] - a.root[v * 3], a.pos[v * 3 + 1] - a.root[v * 3 + 1], a.pos[v * 3 + 2] - a.root[v * 3 + 2]);
    f.toCanonical(qv.set(a.pos[v * 3], a.pos[v * 3 + 1], a.pos[v * 3 + 2]), qv);
    if (d < 0.015 && qv.z < 0.06 && qv.y > -0.06) out[v] = 0;
  }
  if (sideburnFade > 0) {
    // Sideburns: hair on the side of the head in front of the ear (the painted scalp's frame: meters
    // from the eyes over the head's size; the ear sits near z = 0.072), below the temples. Each side
    // thins from its lowest point up over `sideburnFade`.
    const m = ctx.marks;
    const c = new Float32Array(n * 3);
    const low = [Infinity, Infinity];
    const inZone = (x: number, y: number, z: number) => Math.abs(x) > 0.055 && z > 0.0 && z < 0.07 && y < 0.03;
    for (let v = 0; v < n; v++) {
      const x = (a.pos[v * 3] - m.eye.x) / m.headK, y = (a.pos[v * 3 + 1] - m.eye.y) / m.headK, z = (a.pos[v * 3 + 2] - m.eye.z) / m.headK;
      c[v * 3] = x; c[v * 3 + 1] = y; c[v * 3 + 2] = z;
      if (inZone(x, y, z)) low[x > 0 ? 0 : 1] = Math.min(low[x > 0 ? 0 : 1], y);
    }
    for (let v = 0; v < n; v++) {
      const x = c[v * 3], y = c[v * 3 + 1], z = c[v * 3 + 2];
      const y0 = low[x > 0 ? 0 : 1];
      if (!Number.isFinite(y0)) continue;
      // Soft at the zone's sides too, so the fade leaves no seam in the cards.
      const w = smoothstep01((Math.abs(x) - 0.05) / 0.01) * smoothstep01((0.08 - z) / 0.015) * smoothstep01((z + 0.01) / 0.015);
      if (w <= 0) continue;
      // -1 at the tip (no strands left) up to 1 (untouched); 0..1 is the hairline's own thinning.
      out[v] = Math.min(out[v], 1 - 2 * w * (1 - smoothstep01((y - y0) / sideburnFade)));
    }
  }
  return out;
}

function smoothstep01(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

/** Weights by height: the head above the nape, blending to neck and upper back below it. */
function followWeights(ctx: PartContext, a: HairArrays, follow: (v: number) => number): void {
  const head = ctx.boneIndex('head'), neck = ctx.boneIndex('neck'), back = ctx.boneIndex('spine3');
  const n = a.pos.length / 3;
  for (let v = 0; v < n; v++) {
    const f = follow(v);
    if (f <= 0) continue;
    const o = v * 4;
    const hw = 1 - f;
    a.bones[o] = head; a.weights[o] = hw;
    a.bones[o + 1] = neck; a.weights[o + 1] = f * 0.35;
    a.bones[o + 2] = back; a.weights[o + 2] = f * 0.65;
    a.bones[o + 3] = 0; a.weights[o + 3] = 0;
  }
}

/**
 * Glasses hold a fringe up. Hair that would hang in front of a lens (a side-swept bang over one eye)
 * gathers instead just above the frame's top bar, as it does on a real face once glasses go on;
 * hair beside the frame, at the temples and cheeks, is left where it falls.
 */
function clearEyewear(ctx: PartContext, a: HairArrays): void {
  const ew = ctx.app.eyewear;
  if (ew.style === 'none') return;
  const sun = ew.style === 'sunglasses';
  const place = placeEyewear(ctx, sun);
  const s = place.scale;
  // Lens extents in the frames' canonical space (character/accessories.ts FRAME), the widest style.
  const halfW = (sun ? 0.0285 : 0.0275) + 0.0025;
  const top = place.origin.y + (sun ? 0.022 : 0.0195) * s + 0.003;
  const lensZ = place.origin.z + place.fit.lensZ * s;
  const cx = place.origin.x, ex = place.eyeX * s;
  const n = a.pos.length / 3;
  // Gather from a little above the frame, so strands bunch over the bar rather than fold at it.
  const y0 = top + 0.012, D = y0 - top;
  for (let v = 0; v < n; v++) {
    const x = a.pos[v * 3], y = a.pos[v * 3 + 1], z = a.pos[v * 3 + 2];
    if (y >= y0) continue;
    // In front of the face, over either lens (soft at the lens's outer and inner edges).
    const dx = Math.abs(Math.abs(x - cx) - ex);
    const over = smooth(halfW * s + 0.006, halfW * s - 0.002, dx);
    const front = smooth(lensZ + 0.022, lensZ + 0.012, z);
    const m = over * front;
    if (m <= 0) continue;
    // Never below the bar's top, so nothing threads through the frame.
    const lifted = y0 - D * Math.tanh((y0 - y) / D);
    a.pos[v * 3 + 1] = y + (lifted - y) * m;
  }
}

/** Build one hair mesh from a recipe. Exported for the debug scenes. */
export function buildHairMesh(ctx: PartContext, recipe: HairRecipe, color: string, cover?: HairCover): HairMesh | null {
  const proxy = ctx.asset.fitted.get(recipe.key);
  if (!proxy) return null;
  let a = fitHair(ctx, proxy, recipe.offsetScale ?? 1);
  if (recipe.edit) a = recipe.edit(ctx, a) ?? a;
  clearEyewear(ctx, a);
  const n = a.pos.length / 3;
  const braid = recipe.braid ?? 0;
  const sh = shading(ctx, a, recipe.depth ?? 0.012, braid ? 'u' : 'v', braid ? 0.7 : 0.25);
  const m = ctx.marks;
  const hang = new Float32Array(n), collide = new Float32Array(n);
  const followAt = (y: number) => 1 - smooth(m.neckBase.y - 0.03 * m.H, m.eye.y - 0.06, y);
  if (recipe.follow) followWeights(ctx, a, (v) => followAt(a.pos[v * 3 + 1]) * recipe.follow!);
  if (recipe.hang) recipe.hang(ctx, a, hang);
  if (recipe.collide) for (let v = 0; v < n; v++) collide[v] = smooth(m.eye.y - 0.02, m.eye.y - 0.08, a.pos[v * 3 + 1]);
  // Hair resting on the back rests on the shirt: its colliders are measured on the skin, and a
  // loose top's drape stood through long hair in mid-swing.
  const top = ctx.app.top.style;
  const clothAllowance = top === 'hoodie' ? 0.012 : top === 'longSleeve' || top === 'buttonUp' ? 0.007 : 0.004;
  const info = new Float32Array(n * 4);
  // Strands collide by their axis: tubes by their centerline (recipe), cards by themselves.
  const axis = a.axis ?? a.pos;
  for (let v = 0; v < n; v++) {
    info[v * 4] = sh.ao[v];
    info[v * 4 + 1] = hang[v];
    info[v * 4 + 2] = collide[v];
    info[v * 4 + 3] = a.axis ? Math.hypot(a.pos[v * 3] - axis[v * 3], a.pos[v * 3 + 1] - axis[v * 3 + 1], a.pos[v * 3 + 2] - axis[v * 3 + 2]) : recipe.margin === undefined ? 0.002 : recipe.margin + clothAllowance;
  }
  const geo = skinnedGeometry(ctx, { position: a.pos, normal: sh.normal, uv: a.uv, index: a.index, bones: a.bones, weights: a.weights });
  geo.setAttribute('aEdge', new THREE.BufferAttribute(hairlineEdge(ctx, a, recipe.sideburnFade), 1));
  geo.setAttribute('aStrand', new THREE.BufferAttribute(sh.strand, 3));
  geo.setAttribute('aHair', new THREE.BufferAttribute(info, 4));
  geo.setAttribute('aRoot', new THREE.BufferAttribute(a.root, 3));
  geo.setAttribute('aAxis', new THREE.BufferAttribute(axis, 3));
  const u = createHairUniforms(ctx, color);
  u.hairContrast.value = recipe.contrast ?? 1;
  u.hairAlphaCut.value = recipe.alphaCut ?? 0.42;
  u.hairDetail.value = recipe.detail ?? 600;
  u.hairBraid.value = braid;
  const key = recipe.key.replace(/\W/g, '_');
  const mat = createHairMaterial(ctx, u, key, cover);
  const depth = createHairDepthMaterial(ctx, u, key, cover);
  const mesh = createSkinnedMesh(ctx, geo, mat, { name: `hair:${recipe.key}`, depthMaterial: depth });
  mesh.visible = false;
  const rig = createHairRig(ctx, mesh, u, recipe.pivot?.(ctx) ?? null, !!recipe.collide);
  // Braids are shaded from their own coordinates and need no map.
  const file = braid ? undefined : proxy.textures.strands;
  const ready = file
    ? loadFittedTexture(file, false).then((t) => {
      u.hairStrands.value = t;
      mesh.visible = true;
    })
    : Promise.resolve().then(() => void (mesh.visible = true));
  return {
    mesh,
    uniforms: u,
    ready,
    update() {},
    dispose() {
      geo.dispose();
      mat.dispose();
      depth.dispose();
      rig.dispose();
    },
  };
}

export function buildHair(ctx: PartContext): PartResult {
  const { hair } = ctx.app;
  if (hair.style === 'bald') return { dispose() {} };
  const fem = ctx.params.frame === 'fem';
  const recipe = HAIR_STYLES[hair.style as Exclude<HairStyle, 'bald'>](fem);
  const layers = [scalpLayer(hair.color, hair.style === 'buzz', recipe?.hairline ?? 0, !!recipe?.rows)];
  if (!recipe) return { layers, dispose() {} };
  // The headwear part's fitted hat, if any: cards it covers are cut away (see HairCover).
  let cover: HairCover | undefined;
  try {
    cover = headwearCover(ctx)?.glsl;
  } catch (err) {
    console.error(`hair: no hat cover for ${ctx.def.id}`, err);
  }
  const built = buildHairMesh(ctx, recipe, hair.color, cover);
  if (!built) return { layers, dispose() {} };
  live.set(ctx, [built.uniforms]);
  const hw = ctx.app.headwear.style;
  setHairCut(ctx, hw === 'none' ? null : HAIR_CUTS[hw]);
  return {
    objects: [built.mesh],
    layers,
    ready: built.ready,
    update: built.update,
    dispose: built.dispose,
  };
}
