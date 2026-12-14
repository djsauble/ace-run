/**
 * Baked photo faces. A friend's face fit (parts/face-shape.ts) and photo warp (parts/face-photo.ts)
 * cost most of a second of main-thread time the first time that friend is built in a session, which
 * froze the loading bar. tools/bake-faces.mjs (npm run faces) runs the same fit and warp once per
 * friend in headless Chrome and saves the results beside the photo:
 *
 *   golfers/<id>/face-bake.json  the solved fit (weights, warp, pose) and the photo's UV box
 *   golfers/<id>/face-bake.png   the warped photo in the head's UV space, unpremultiplied RGBA
 *
 * The game fetches the JSON with the human asset (preloadHumans) and uses a bake only when its key
 * matches the golfer as built now: the face definition, the skin tone, and everything else the fit
 * or the warp reads (body shape, glasses, beard). Anything else, or a missing file, is computed as
 * before. The fit and warp code itself is not in the key: __tests__/face-bake.test.ts fails when
 * FACE_BAKE_SOURCES changed after the bakes were made, so run npm run faces then.
 *
 * Photos are of private people: bakes are derived from them, live only beside them, and leave the
 * build with them (vite.config.ts PHOTO_FILES).
 */
import type { FaceTextureDef, GolferDef } from '../../core/types';
import type { HumanAsset } from './asset';
import type { FaceFit } from './parts/face-shape';
import { facialLength } from './parts/facialHair-masks';
import { shapeParams } from './shape';

/** Bump when the bake's meaning changes in a way the sources' hash would not show. */
export const FACE_BAKE_FORMAT = 2;
export const FACE_BAKE_JSON = 'face-bake.json';
export const FACE_BAKE_PNG = 'face-bake.png';
/** The fit and the warp (and its skin retouch), repo-relative: a bake records their hash when it is made. */
export const FACE_BAKE_SOURCES = [
  'src/render/human/parts/face-shape.ts', 'src/render/human/parts/face-photo.ts', 'src/render/human/parts/face-deblotch.ts',
  // Where facial hair grows: the warp flattens the photo's own beard there.
  'src/render/human/parts/facialHair-masks.ts',
];

export interface FaceBakePhoto {
  file: string;
  width: number;
  height: number;
  /** UV box the texture covers: u0, v0, u1, v1 (MakeHuman UV, v up). */
  box: [number, number, number, number];
  coverage: number;
  grain: number;
  /** How open the photographed mouth read, and the drawn lips' height over the head's (the beard grows to them). */
  mouthOpen: number;
  lipScale: number;
}

export interface FaceBake {
  format: number;
  key: string;
  /** sha-256 of FACE_BAKE_SOURCES when baked (hex), checked by the unit test. */
  sources: string;
  fit: FaceFit;
  photo: FaceBakePhoto;
}

let enabled = true;
const fetched = new Map<string, Promise<FaceBake | null>>();
const loaded = new Map<string, FaceBake | null>();
const bitmaps = new Map<string, Promise<ImageBitmap>>();
const warned = new Set<string>();

/** Debug scenes and the bake tool compute faces instead (false), to see or bake the live code. */
export function setFaceBakes(on: boolean): void {
  enabled = on;
}

/** A file beside the face photo. */
export function besidePhoto(face: FaceTextureDef, file: string): string {
  return face.url.replace(/[^/?#]*([?#].*)?$/, file);
}

/** 53-bit string hash (cyrb53), hex: collisions here only cost a recompute, never a wrong face. */
function hash53(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * Fractions to 1e-9 before hashing. shapeParams draws Gaussians through Math.log, sin, and cos,
 * whose last bit can differ between Node's V8 and Chrome's, so unrounded, the unit test and the bake
 * tool disagree on some golfers' keys and npm run faces never turns the test green for them.
 */
const settle = (_key: string, v: unknown): unknown => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e9) / 1e9 : v);

/**
 * What a bake must match: the face definition (its photo by file name, not by the site's base
 * path), the skin tone, and the rest of what the fit and the warp read.
 */
export function faceBakeKey(def: GolferDef, asset: HumanAsset): string {
  const app = def.appearance;
  const f = app.face;
  if (!f) return '';
  const photo = f.url.split(/[?#]/)[0].split('/').slice(-2).join('/');
  return hash53(JSON.stringify([
    FACE_BAKE_FORMAT,
    photo, f.leftEye, f.rightEye, f.mouth, f.chin, f.contour ?? [],
    app.skinTone,
    // The head the fit starts from, and what the warp paints around.
    app.heightM, shapeParams(app, def.id), app.eyewear.style === 'glasses', app.facialHair.style, facialLength(app.facialHair),
    asset.counts.body, asset.targets.size,
  ], settle));
}

async function fetchBake(url: string): Promise<FaceBake | null> {
  try {
    const res = await fetch(url);
    // The dev server answers a missing file with index.html.
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    const b = (await res.json()) as FaceBake;
    return b.format === FACE_BAKE_FORMAT && b.fit && b.photo ? b : null;
  } catch {
    return null;
  }
}

/** Fetch the bakes of every golfer here with a photo face. Never rejects; missing bakes are null. */
export function preloadFaceBakes(defs: readonly GolferDef[]): Promise<void> {
  if (typeof fetch === 'undefined') return Promise.resolve();
  const jobs: Promise<unknown>[] = [];
  for (const d of defs) {
    const f = d.appearance.face;
    if (!f) continue;
    const url = besidePhoto(f, FACE_BAKE_JSON);
    let p = fetched.get(url);
    if (!p) {
      p = fetchBake(url).then((b) => {
        loaded.set(url, b);
        return b;
      });
      fetched.set(url, p);
    }
    jobs.push(p);
  }
  return Promise.all(jobs).then(() => undefined);
}

/** The bake for this golfer as built now, or null (none loaded, turned off, or out of date). */
export function faceBakeFor(def: GolferDef, asset: HumanAsset): FaceBake | null {
  const f = def.appearance.face;
  if (!enabled || !f) return null;
  const b = loaded.get(besidePhoto(f, FACE_BAKE_JSON));
  if (!b) return null;
  if (b.key !== faceBakeKey(def, asset)) {
    if (!warned.has(def.id)) {
      warned.add(def.id);
      console.info(`face bake for ${def.id} does not match its data; computing the face (npm run faces bakes it again)`);
    }
    return null;
  }
  return b;
}

/**
 * The baked photo, decoded off the main thread: unpremultiplied (transparent texels keep the skin
 * color the warp gave them) and flipped for a texture with flipY off. Shared by every view of it.
 */
export function bakedPhoto(face: FaceTextureDef, bake: FaceBake): Promise<ImageBitmap> {
  const url = besidePhoto(face, bake.photo.file);
  let p = bitmaps.get(url);
  if (!p) {
    p = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`face bake photo missing: ${url.slice(0, 80)}`);
      return createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'flipY' });
    })();
    p.catch(() => bitmaps.delete(url));
    bitmaps.set(url, p);
  }
  return p;
}
