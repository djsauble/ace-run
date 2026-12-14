/**
 * The photo face (appearance.face: a front-on crop with eye, mouth, and chin landmarks and a jaw
 * contour, under public/golfers/<id>/). Golfers without one keep the skin's own face.
 *
 * Two steps, in this order:
 *   1. Shape (face-shape.ts). The head is fitted to the photo's proportions: a mix of the asset's
 *      face targets, then a small bounded warp for what no target reaches (eye spacing, the mouth's
 *      height). This runs first among the parts and reshapes ctx.body.pos and the body geometry in
 *      place, so every part after it (hair, beards, hats, glasses) is built on the fitted head; the
 *      view's eyes, brows, and lashes are refitted to it as soon as the view has placed them.
 *   2. Paint (face-photo.ts). When the photo loads, it is warped into MakeHuman UV space through the
 *      fitted, posed head, cut to the jaw, tinted to appearance.skinTone, cleared of photographed
 *      glasses when 3D ones are worn, and feathered into the skin by one skin layer (stage 'face').
 *      `ready` resolves when it is on.
 * Both steps are baked per friend by tools/bake-faces.mjs (face-bake.ts); a bake that matches the
 * golfer replaces them (a replayed fit, a decoded texture), and anything else computes them here.
 *
 * Photos are of private people: load them only from the golfer's own url, keep them on this machine.
 */
import * as THREE from 'three';
import { loadImage } from '../../character/face';
import { bakedPhoto, faceBakeFor } from '../face-bake';
import { cachedUvPhoto } from '../game-face';
import { headShape, refreshHeadShape } from './face-measure';
import { photoToUv, type UvPhoto } from './face-photo';
import { applyFaceFit, fitFaceShape, refitHeadProxies, refreshBodyGeometry, type FaceFit } from './face-shape';
import type { SkinLayer } from './layers';
import type { PartContext, PartResult } from './types';

const PARS = /* glsl */ `
uniform sampler2D facePhotoMap;
uniform vec4 facePhotoBox;
uniform float facePhotoOn;
`;

const MAIN = /* glsl */ `
  if (facePhotoOn > 0.5) {
    vec2 t = (p.uv - facePhotoBox.xy) / facePhotoBox.zw;
    if (t.x > 0.0 && t.y > 0.0 && t.x < 1.0 && t.y < 1.0) {
      vec4 c = texture2D(facePhotoMap, t);
      // Only the head: nothing else in the atlas may borrow the face.
      float a = c.a * smoothstep(0.3, 0.6, p.region.z);
      s.color = mix(s.color, c.rgb, a);
    }
  }
`;

/** Photo brows instead of the brow cards (sharp photos only would earn it). */
const HIDE_BROWS = false;

const EMPTY = (() => {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  t.needsUpdate = true;
  return t;
})();

/** What the face part did, for debug scenes and reports. */
export interface FaceReport {
  fit: FaceFit | null;
  coverage: number;
  grain: number;
  ms: number;
  /** The photo in UV space, once computed here (debug; absent when baked). */
  canvas?: HTMLCanvasElement;
  /** The warped photo's pixels and size, once computed here (for the bake tool). */
  uv?: UvPhoto;
  /** True when the fit and the photo came from a bake. */
  baked: boolean;
  /** How open the photographed mouth read (face-photo.ts), once known. */
  mouthOpen?: number;
  /** The drawn lips' height over the head's (face-photo.ts): 1 until the photo is warped, unless baked. */
  lipScale: number;
  /** lipScale once known (the facial hair grows to the drawn lips). */
  lips: Promise<number>;
}

const REPORTS = new WeakMap<PartContext, FaceReport>();

/** The face fit of a context built with a photo (debug). */
export function faceReport(ctx: PartContext): FaceReport | undefined {
  return REPORTS.get(ctx);
}

/** Show or hide the view's brow cards (found by their proxy's index array); returns how many. */
function setBrowCards(ctx: PartContext, visible: boolean): number {
  let n = 0;
  ctx.head.bone.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry.index?.array === ctx.asset.proxies.brows.index) {
      m.visible = visible;
      n++;
    }
  });
  return n;
}

/**
 * The warped photo as a texture, from its own pixels: a canvas premultiplies, which loses the skin
 * color of transparent texels that the feathered edge filters toward. Rows flip to texture order.
 */
function uvTexture(uvp: UvPhoto): THREE.Texture {
  const { width: w, height: h, rgba } = uvp;
  const rows = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) rows.set(rgba.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
  const t = new THREE.DataTexture(rows, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

export function buildFace(ctx: PartContext): PartResult {
  const face = ctx.app.face;
  if (!face) return { dispose() {} };
  const t0 = performance.now();
  let fit: FaceFit | null = null;
  const bake = faceBakeFor(ctx.def, ctx.asset);
  try {
    if (bake) {
      applyFaceFit(ctx, bake.fit);
      fit = bake.fit;
    } else {
      // The golfer-face tool writes square crops; the photo itself is checked when it loads.
      fit = fitFaceShape(ctx, face, 1);
    }
    refreshBodyGeometry(ctx);
  } catch (err) {
    console.warn(`face fit failed for ${ctx.def.id}`, err);
  }
  const h = refreshHeadShape(ctx);
  // Keep the shared landmarks in step with the fitted head (the eyes may have moved).
  ctx.marks.eyeL.copy(h.eyeL);
  ctx.marks.eyeR.copy(h.eyeR);
  ctx.marks.eye.copy(h.eye);
  ctx.head.frame.eyeL.copy(h.eyeL);
  ctx.head.frame.eyeR.copy(h.eyeR);
  let lipsKnown: (s: number) => void = () => {};
  const report: FaceReport = {
    fit, coverage: 0, grain: 0, ms: performance.now() - t0, baked: false,
    mouthOpen: bake?.photo.mouthOpen, lipScale: bake?.photo.lipScale ?? 1, lips: new Promise((res) => (lipsKnown = res)),
  };
  if (bake) lipsKnown(report.lipScale);
  REPORTS.set(ctx, report);

  const uniforms = {
    facePhotoMap: { value: EMPTY as THREE.Texture },
    facePhotoBox: { value: new THREE.Vector4(0, 0, 1, 1) },
    facePhotoOn: { value: 0 },
  };
  let tex: THREE.Texture | null = null;
  let disposed = false;
  let hidden = 0;
  const ready = (async () => {
    // The view adds the eyes, brows, and lashes after the parts are built; refit them right after.
    await Promise.resolve();
    if (fit) refitHeadProxies(ctx);
    if (!fit || typeof document === 'undefined') return;
    const show = (t: THREE.Texture, box: [number, number, number, number]) => {
      tex = t;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      t.needsUpdate = true;
      const [u0, v0, u1, v1] = box;
      uniforms.facePhotoMap.value = t;
      uniforms.facePhotoBox.value.set(u0, v0, u1 - u0, v1 - v0);
      uniforms.facePhotoOn.value = 1;
    };
    if (bake) {
      try {
        const bmp = await bakedPhoto(face, bake);
        if (disposed) return;
        const t = new THREE.Texture(bmp);
        t.flipY = false;
        show(t, bake.photo.box);
        report.coverage = bake.photo.coverage;
        report.grain = bake.photo.grain;
        report.baked = true;
        return;
      } catch (err) {
        console.warn(err);
      }
    }
    try {
      const img = await loadImage(face.url);
      if (disposed) return;
      const aspect = img.naturalWidth / img.naturalHeight;
      if (Math.abs(aspect - 1) > 0.01) console.warn(`face photo for ${ctx.def.id} is not square; its fit assumed it was`);
      const app = ctx.app;
      const t1 = performance.now();
      const uvp = cachedUvPhoto(ctx.def, () => photoToUv(ctx, headShape(ctx), img, face, fit!.pose, 1, {
        skin: app.skinTone,
        glasses: app.eyewear.style === 'glasses',
      }));
      report.coverage = uvp.coverage;
      report.grain = uvp.grain;
      report.mouthOpen = uvp.mouthOpen;
      report.lipScale = uvp.lipScale ?? 1;
      lipsKnown(report.lipScale);
      report.canvas = uvp.canvas;
      report.uv = uvp;
      report.ms += performance.now() - t1;
      show(uvTexture(uvp), uvp.box);
      // The brow cards stay: sharper than any photo, and 3D at every angle. The photo leaves the
      // brow band to them (face-photo.ts), so there is one pair of brows, not two.
      if (HIDE_BROWS) hidden = setBrowCards(ctx, false);
    } catch (err) {
      // A missing photo leaves the skin's own face: still the golfer's shape, colors, and features.
      console.warn(err);
    }
  })();
  const layer: SkinLayer = { stage: 'face', name: 'facePhoto', pars: PARS, main: MAIN, uniforms };
  return {
    layers: [layer],
    ready,
    dispose() {
      disposed = true;
      tex?.dispose();
      if (hidden) setBrowCards(ctx, true);
    },
  };
}
