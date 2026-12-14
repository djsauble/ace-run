/**
 * The MakeHuman golfers inside the game. createCharacter is synchronous and the human asset loads
 * asynchronously, so the asset is loaded ahead of any golfer: createGameRenderer waits for it
 * (render/index.ts), and debug scenes or tools call preloadHumans(). Until it has loaded, if it
 * fails, or with `?bodies=first` in the URL, golfers come from the first renderer instead.
 *
 * Each golfer's shaders are compiled for the game's own lights, fog, and shadow pass while the
 * loading screen is still up (folded into `ready`), because the round shows one golfer at a time
 * and a program compiled on a golfer's first turn would stall that frame.
 *
 * Hair cards draw their soft edges with alpha to coverage, which needs a multisampled target: the
 * game's scene target has one on High and Ultra. On Low and Medium applyCoverage switches them to
 * the hashed-alpha path, which the hair material reads as a plain cutout at a fixed threshold, with
 * cards seen edge-on drawn in the hair's plain lit tone so the cut does not dot the silhouette, and
 * switches back whenever the tier changes. Beards are blended shells on every tier and need neither.
 */
import * as THREE from 'three';
import type { GameRenderer, GolferDef } from '../../core/types';
import { GOLFERS } from '../../data/golfers';
import { isAceRenderer } from '../renderer';
import { loadFittedTexture, loadHumanAsset, type HumanAsset } from './asset';
import { preloadFaceBakes, setFaceBakes } from './face-bake';
import { createHumanView, type HumanView } from './view';

let asset: HumanAsset | null = null;
let loading: Promise<void> | null = null;
let renderer: GameRenderer | null = null;

/** `?bodies=first` keeps the first renderer's golfers, to compare the two in the running game. */
export function firstBodiesForced(): boolean {
  if (typeof location === 'undefined') return false;
  return new URLSearchParams(location.search).get('bodies') === 'first';
}

/** True once createCharacter builds MakeHuman golfers. */
export function humansLoaded(): boolean {
  return asset !== null && !firstBodiesForced();
}

/**
 * Load the human asset and every fitted texture its parts sample (hair strands, shoe detail), so no
 * golfer is built before them or pops in later. Never rejects: on failure golfers stay first-kind.
 */
export function preloadHumans(): Promise<void> {
  if (firstBodiesForced()) return Promise.resolve();
  // `?facebake=0` computes photo faces as if no bake existed, to compare the two.
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('facebake') === '0') setFaceBakes(false);
  loading ??= (async () => {
    // Baked photo faces (face-bake.ts) are read while a golfer builds, so they arrive with the asset.
    const [a] = await Promise.all([loadHumanAsset(), preloadFaceBakes(GOLFERS)]);
    const files = new Set<string>();
    for (const p of a.fitted.values()) for (const f of Object.values(p.textures)) files.add(f);
    // The parts load these as data (no sRGB decode); the same flag hits the same cache entry.
    await Promise.all([...files].map((f) => loadFittedTexture(f, false)));
    asset = a;
  })().catch((err: unknown) => {
    console.warn('MakeHuman golfers unavailable; using the first renderer.', err);
    loading = null;
  });
  return loading;
}

let unsubscribe: (() => void) | null = null;
/** Roots of the live game golfers, for a change of quality tier. */
const live = new Set<THREE.Object3D>();

/** The game renderer golfers are warmed and drawn for. Set by createGameRenderer. */
export function setGameHumanRenderer(gr: GameRenderer | null): void {
  unsubscribe?.();
  unsubscribe = null;
  renderer = gr;
  if (gr && isAceRenderer(gr)) {
    unsubscribe = gr.onQualityChange(() => {
      for (const root of live) applyCoverage(root);
    });
  }
}

/** True when the game draws its scene multisampled (alpha to coverage works). */
function multisampled(): boolean {
  return !!renderer && isAceRenderer(renderer) && renderer.quality().msaa > 0;
}

/** Alpha to coverage where the scene target is multisampled, hashed alpha where it is not. */
export function applyCoverage(root: THREE.Object3D, msaa = multisampled()): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      if (mat.userData.gameCoverage === undefined) {
        if (!mat.alphaToCoverage) continue;
        mat.userData.gameCoverage = true;
      }
      if (mat.alphaToCoverage === msaa) continue;
      mat.alphaToCoverage = msaa;
      mat.alphaHash = !msaa;
      mat.needsUpdate = true;
    }
  });
}

export interface GameHumanStat {
  id: string;
  /** createHumanView, synchronous (ms). */
  buildMs: number;
  /** From the build to the parts' ready (photo, textures), ms. */
  partsMs: number;
  /** Shader warm-up (ms), 0 when not warmed. */
  warmMs: number;
  triangles: number;
  /** Meshes drawn in the main pass, and those that also draw into each shadow cascade. */
  meshes: number;
  shadowMeshes: number;
  /** buildMs split by the body and each part. */
  partMs: Readonly<Record<string, number>>;
}

const stats: GameHumanStat[] = [];

/** Build and warm-up figures of the golfers built so far (newest last, at most 64). */
export function gameHumanStats(): readonly GameHumanStat[] {
  return stats;
}

export interface GameHumanOptions {
  /** Compile shaders for the game scene before `ready` resolves. Default true when a renderer is set. */
  warm?: boolean;
}

/** A MakeHuman golfer, or null when createCharacter should use the first renderer. */
export function createGameHuman(def: GolferDef, opts: GameHumanOptions = {}): HumanView | null {
  if (!asset || firstBodiesForced()) return null;
  const t0 = performance.now();
  const view = createHumanView(asset, def);
  const t1 = performance.now();
  const gr = opts.warm === false ? null : renderer;
  if (gr) {
    applyCoverage(view.object);
    trimShadows(view.object);
    live.add(view.object);
  }
  const partMs = Object.fromEntries(Object.entries(view.buildMs).map(([k, v]) => [k, Math.round(v ?? 0)]));
  const stat: GameHumanStat = { id: def.id, buildMs: t1 - t0, partsMs: 0, warmMs: 0, triangles: view.triangles(), meshes: 0, shadowMeshes: 0, partMs };
  view.object.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.name === 'heldDisc') return;
    stat.meshes++;
    if (m.castShadow) stat.shadowMeshes++;
  });
  stats.push(stat);
  if (stats.length > 64) stats.shift();
  let disposed = false;
  const ready = view.ready.then(async () => {
    stat.partsMs = performance.now() - t1;
    if (!gr || disposed) return;
    const t2 = performance.now();
    await warmShaders(gr, view.object, () => disposed);
    stat.warmMs = performance.now() - t2;
  });
  return {
    ...view,
    ready,
    dispose() {
      disposed = true;
      live.delete(view.object);
      view.dispose();
    },
  };
}

/** Skinned part meshes too small to leave a shadow a game shadow map can hold. */
const NO_SHADOW_PARTS = new Set(['buttons', 'cords']);

/**
 * Small parts stop casting shadows. Each caster draws once per cascade (three or four times a
 * frame), and a glasses temple or a button is far below a shadow texel at game distances.
 */
function trimShadows(root: THREE.Object3D): void {
  const s = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.castShadow) return;
    if (NO_SHADOW_PARTS.has(m.name)) {
      m.castShadow = false;
      return;
    }
    // Skinned parts carry body-sized bounds; rigid ones (hats, glasses) their own.
    if (m.geometry.getAttribute('aBones')) return;
    if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
    const r = m.geometry.boundingSphere!.radius * m.getWorldScale(s).x;
    if (r < 0.08) m.castShadow = false;
  });
}

let warmTarget: THREE.WebGLRenderTarget | null = null;

const SHADOW_SIDE: Record<THREE.Side, THREE.Side> = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };

/**
 * Compile every program a golfer draws with, as the game will draw it: into a linear render target
 * (the scene pass's), with the game scene's lights, fog, and environment, and each shadow-depth
 * material on the side three's shadow pass will give it. Then upload every texture those programs
 * sample (skin, strands, the photo face), which would otherwise happen on the golfer's first turn.
 */
async function warmShaders(gr: GameRenderer, root: THREE.Object3D, gone: () => boolean): Promise<void> {
  const three = gr.three;
  if (three.getContext().isContextLost()) return;
  warmTarget ??= new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const prev = three.getRenderTarget();
  const depthBySide = new Map<THREE.Side, THREE.Mesh[]>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.castShadow || !m.customDepthMaterial) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      const side = mat.shadowSide ?? SHADOW_SIDE[mat.side];
      let list = depthBySide.get(side);
      if (!list) depthBySide.set(side, (list = []));
      list.push(new THREE.Mesh(m.geometry, m.customDepthMaterial));
    }
  });
  const pending: Promise<unknown>[] = [];
  three.setRenderTarget(warmTarget);
  try {
    pending.push(three.compileAsync(root, gr.camera, gr.scene));
    for (const [side, meshes] of depthBySide) {
      const g = new THREE.Group();
      const saved = new Map<THREE.Material, THREE.Side>();
      for (const m of meshes) {
        const d = m.material as THREE.Material;
        if (!saved.has(d)) saved.set(d, d.side);
        d.side = side;
        g.add(m);
      }
      pending.push(three.compileAsync(g, gr.camera, gr.scene));
      for (const [d, s] of saved) d.side = s;
    }
  } finally {
    three.setRenderTarget(prev);
  }
  await Promise.all(pending);
  if (gone() || three.getContext().isContextLost()) return;
  const seen = new Set<THREE.Texture>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      // The uniforms three compiled with, onBeforeCompile's own included.
      const uniforms = (three.properties.get(mat) as { uniforms?: Record<string, THREE.IUniform> }).uniforms ?? {};
      for (const u of Object.values(uniforms)) {
        const t = u?.value as THREE.Texture | undefined;
        if (t?.isTexture && !seen.has(t)) {
          seen.add(t);
          three.initTexture(t);
        }
      }
    }
  });
}
