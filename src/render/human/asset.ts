/**
 * Loads the MakeHuman-derived runtime asset written by tools/human-import.mjs, once per page.
 * Everything is in meters, +Y up, facing -Z, the golfer's right on +X (rig.ts conventions).
 *
 * Morph vertices: per-vertex data is indexed body vertices first (0..counts.body-1, the same as
 * base.obj), then kept helper vertices (eyes, lashes, and the whole tights, skirt, and hair helpers),
 * then joint points from jointBase. Body and helpers carry weights (counts.skinned of them).
 *
 * An optional second file pair, proxies.json and proxies.bin (tools/human-import-proxies.mjs),
 * carries fitted meshes such as hair and shoes. It loads with the main asset when present and is
 * simply empty when not; see FittedProxy for its format.
 */
import * as THREE from 'three';

export interface Section {
  type: string;
  offset: number;
  length: number;
}

export interface TargetData {
  name: string;
  idx: Uint16Array;
  delta: Int16Array;
  scale: number;
}

export interface MhBone {
  name: string;
  parent: number;
  /** Joint point indices (offset by jointBase in the morph arrays). */
  head: number;
  tail: number;
}

export interface ProxyData {
  /** Per proxy vertex: three morph-vertex references, weights, and an offset (scaled per axis). */
  ref: Uint16Array;
  w: Float32Array;
  off: Float32Array;
  rIdx: Uint16Array;
  uv: Float32Array;
  index: Uint16Array;
  /** Axis scale references: [morph a, morph b, rest distance]. */
  scale: Record<'x' | 'y' | 'z', [number, number, number]>;
}

/**
 * A fitted mesh from proxies.bin: a ProxyData (references in morph-vertex space) plus what the
 * fitter and the part need to dress it.
 *
 * proxies.json, written by tools/human-import-proxies.mjs:
 *   { format: 1, bytes, sections: { <name>: { type, offset, length } },
 *     proxies: { <key>: { kind, scale: { x: [morphA, morphB, restMeters], y, z },
 *                         textures?: { <role>: <file in public/assets/human/> },
 *                         meta?: { ... } } } }
 * and proxies.bin holds, per <key>, the sections `<key>.ref` (Uint16, three morph vertices per proxy
 * vertex), `<key>.w` (Float32, three weights), `<key>.off` (Float32, offset in meters, our axes),
 * `<key>.rIdx` (Uint16, render vertex to proxy vertex), `<key>.uv` (Float32), `<key>.index`
 * (Uint16 triangles), and optionally `<key>.delete` (Uint16 body vertices MakeHuman hides under it).
 * Keys are like 'hair/short02' or 'shoes/shoes01'. Map a base.obj vertex to its morph vertex with
 * human.json `extraVerts` (see tools/human-import.mjs).
 */
export interface FittedProxy extends ProxyData {
  key: string;
  kind: string;
  /** Body vertices (morph indices below counts.body) to hide under this mesh, if the source lists any. */
  deleteVerts: Uint16Array | null;
  /** Texture files by role (e.g. diffuse, normal, alpha); load with loadFittedTexture. */
  textures: Record<string, string>;
  meta: Record<string, unknown>;
}

/** A helper surface of the base mesh (tights, skirt, hair), laid out like a proxy's render data. */
export interface HelperSurface {
  /** Render vertex -> morph vertex. */
  rIdx: Uint16Array;
  uv: Float32Array;
  index: Uint16Array;
}

export type SkinKey = 'lightMale' | 'lightFemale' | 'darkMale' | 'darkFemale';
export type HelperKey = 'tights' | 'skirt' | 'hair';

export interface HumanAsset {
  /** `skinned` = body + extra: the morph vertices with weights. */
  counts: { body: number; extra: number; skinned: number; joints: number; morph: number; render: number; triangles: number };
  jointBase: number;
  /** Rest positions of every morph vertex: body, kept helpers, then joint points. */
  pos: Float32Array;
  /** MakeHuman bone index and byte weight, four per body vertex. */
  skinIdx: Uint8Array;
  skinW: Uint8Array;
  rIdx: Uint16Array;
  uv: Float32Array;
  index: Uint16Array;
  targets: Map<string, TargetData>;
  bones: MhBone[];
  boneIndex: Map<string, number>;
  proxies: Record<'eyes' | 'brows' | 'lashes', ProxyData>;
  helpers: Record<HelperKey, HelperSurface>;
  /** Fitted meshes from proxies.bin by key; empty when that file is absent. */
  fitted: Map<string, FittedProxy>;
  skins: Record<SkinKey, { texture: THREE.Texture; mean: THREE.Color }>;
  eye: THREE.Texture;
  brows: { masc: THREE.Texture; fem: THREE.Texture };
  lashes: { masc: THREE.Texture; fem: THREE.Texture };
  bytes: number;
}

interface Manifest {
  counts: Omit<HumanAsset['counts'], 'skinned'>;
  jointBase: number;
  sections: Record<string, Section>;
  helpers: Record<HelperKey, unknown>;
  targets: { name: string; start: number; count: number; scale: number }[];
  bones: { name: string; parent: string | null; head: number; tail: number }[];
  proxies: Record<string, { scale: Record<'x' | 'y' | 'z', [number, number, number]> }>;
  textures: Record<string, { file: string; mean?: [number, number, number] }>;
  bytes: number;
}

interface ProxyManifest {
  format: number;
  bytes: number;
  sections: Record<string, Section>;
  proxies: Record<string, { kind: string; scale: ProxyData['scale']; textures?: Record<string, string>; meta?: Record<string, unknown> }>;
}

const BASE = `${import.meta.env.BASE_URL}assets/human/`;
let pending: Promise<HumanAsset> | null = null;
const fittedTextures = new Map<string, Promise<THREE.Texture>>();

/** The shared asset. Safe to call many times; the first call fetches. */
export function loadHumanAsset(): Promise<HumanAsset> {
  if (!pending) {
    pending = load();
    pending.catch(() => (pending = null));
  }
  return pending;
}

/** A texture a fitted proxy names, loaded once per page. `srgb` for color maps, not for data. */
export function loadFittedTexture(file: string, srgb = true): Promise<THREE.Texture> {
  const key = `${file}:${srgb}`;
  let p = fittedTextures.get(key);
  if (!p) {
    p = loadTexture(file, srgb);
    p.catch(() => fittedTextures.delete(key));
    fittedTextures.set(key, p);
  }
  return p;
}

async function fetchMaybe(url: string): Promise<Response | null> {
  const res = await fetch(url);
  const type = res.headers.get('content-type') ?? '';
  // The dev server answers a missing file with index.html; treat that as missing too.
  return !res.ok || type.includes('text/html') ? null : res;
}

async function fetchOk(url: string): Promise<Response> {
  const res = await fetchMaybe(url);
  if (!res) throw new Error(`Human asset missing: ${url}. Run node tools/human-import.mjs.`);
  return res;
}

type SectionReader = <T>(name: string, Ctor: new (b: ArrayBuffer, o: number, n: number) => T) => T;

function sectionReader(file: string, buf: ArrayBuffer, sections: Record<string, Section>): SectionReader {
  return (name, Ctor) => {
    const s = sections[name];
    if (!s) throw new Error(`${file} has no section ${name}`);
    return new Ctor(buf, s.offset, s.length);
  };
}

/** proxies.json and proxies.bin, or an empty map when they are not there. */
async function loadFitted(): Promise<Map<string, FittedProxy>> {
  const out = new Map<string, FittedProxy>();
  const mres = await fetchMaybe(BASE + 'proxies.json');
  if (!mres) return out;
  const man = (await mres.json()) as ProxyManifest;
  const buf = await (await fetchOk(BASE + 'proxies.bin')).arrayBuffer();
  if (buf.byteLength !== man.bytes) throw new Error(`proxies.bin is ${buf.byteLength} bytes, manifest says ${man.bytes}`);
  const sec = sectionReader('proxies.bin', buf, man.sections);
  for (const [key, p] of Object.entries(man.proxies)) {
    out.set(key, {
      key,
      kind: p.kind,
      ref: sec(`${key}.ref`, Uint16Array),
      w: sec(`${key}.w`, Float32Array),
      off: sec(`${key}.off`, Float32Array),
      rIdx: sec(`${key}.rIdx`, Uint16Array),
      uv: sec(`${key}.uv`, Float32Array),
      index: sec(`${key}.index`, Uint16Array),
      scale: p.scale,
      deleteVerts: man.sections[`${key}.delete`] ? sec(`${key}.delete`, Uint16Array) : null,
      textures: p.textures ?? {},
      meta: p.meta ?? {},
    });
  }
  return out;
}

function loadTexture(file: string, srgb: boolean): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(
      BASE + file,
      (t) => {
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.anisotropy = 8;
        resolve(t);
      },
      undefined,
      () => reject(new Error(`Human texture missing: ${file}`)),
    );
  });
}

async function load(): Promise<HumanAsset> {
  const man = (await (await fetchOk(BASE + 'human.json')).json()) as Manifest;
  const fittedP = loadFitted();
  const buf = await (await fetchOk(BASE + 'human.bin')).arrayBuffer();
  if (buf.byteLength !== man.bytes) throw new Error(`human.bin is ${buf.byteLength} bytes, manifest says ${man.bytes}`);
  const sec = sectionReader('human.bin', buf, man.sections);

  const tIdx = sec('tIdx', Uint16Array);
  const tDelta = sec('tDelta', Int16Array);
  const targets = new Map<string, TargetData>();
  for (const t of man.targets) {
    targets.set(t.name, {
      name: t.name,
      idx: tIdx.subarray(t.start, t.start + t.count),
      delta: tDelta.subarray(t.start * 3, (t.start + t.count) * 3),
      scale: t.scale,
    });
  }
  const boneIndex = new Map(man.bones.map((b, i) => [b.name, i]));
  const bones: MhBone[] = man.bones.map((b) => ({ name: b.name, parent: b.parent ? boneIndex.get(b.parent)! : -1, head: b.head, tail: b.tail }));
  const proxy = (key: string): ProxyData => ({
    ref: sec(`${key}.ref`, Uint16Array),
    w: sec(`${key}.w`, Float32Array),
    off: sec(`${key}.off`, Float32Array),
    rIdx: sec(`${key}.rIdx`, Uint16Array),
    uv: sec(`${key}.uv`, Float32Array),
    index: sec(`${key}.index`, Uint16Array),
    scale: man.proxies[key].scale,
  });

  const tex = man.textures;
  const skinKeys: SkinKey[] = ['lightMale', 'lightFemale', 'darkMale', 'darkFemale'];
  const helper = (key: HelperKey): HelperSurface => {
    if (!man.helpers?.[key]) throw new Error(`human.json has no ${key} helper. Run node tools/human-import.mjs.`);
    return { rIdx: sec(`helper.${key}.rIdx`, Uint16Array), uv: sec(`helper.${key}.uv`, Float32Array), index: sec(`helper.${key}.index`, Uint16Array) };
  };
  const skinIdx = sec('skinIdx', Uint8Array);
  const skinned = skinIdx.length / 4;
  if (skinned !== man.counts.body + man.counts.extra) throw new Error('human.bin weights do not cover body and helpers. Run node tools/human-import.mjs.');

  const [skinTex, eye, browM, browF, lashM, lashF, fitted] = await Promise.all([
    Promise.all(skinKeys.map((k) => loadTexture(tex[k].file, true))),
    loadTexture(tex.eye.file, true),
    loadTexture(tex.browMasc.file, true),
    loadTexture(tex.browFem.file, true),
    loadTexture(tex.lashMasc.file, true),
    loadTexture(tex.lashFem.file, true),
    fittedP,
  ]);
  const skins = {} as HumanAsset['skins'];
  skinKeys.forEach((k, i) => {
    const m = tex[k].mean!;
    skins[k] = { texture: skinTex[i], mean: new THREE.Color(m[0], m[1], m[2]) };
  });

  return {
    counts: { ...man.counts, skinned },
    jointBase: man.jointBase,
    pos: sec('pos', Float32Array),
    skinIdx,
    skinW: sec('skinW', Uint8Array),
    rIdx: sec('rIdx', Uint16Array),
    uv: sec('uv', Float32Array),
    index: sec('index', Uint16Array),
    targets,
    bones,
    boneIndex,
    proxies: { eyes: proxy('eyes'), brows: proxy('brows'), lashes: proxy('lashes') },
    helpers: { tights: helper('tights'), skirt: helper('skirt'), hair: helper('hair') },
    fitted,
    skins,
    eye,
    brows: { masc: browM, fem: browF },
    lashes: { masc: lashM, fem: lashF },
    bytes: buf.byteLength,
  };
}
