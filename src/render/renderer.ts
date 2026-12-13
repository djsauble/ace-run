/**
 * The game renderer (DESIGN §11). createGameRenderer returns the GameRenderer contract; the
 * concrete object is an AceRenderer with more for the render owners who build on it. Get it with
 * `asAceRenderer(gr)`.
 *
 * Rules for everyone who adds things to `gr.scene`:
 * - Shadows: set `castShadow` and `receiveShadow` on your meshes. That is all. The renderer owns
 *   the one shadow-casting light (a SunLight with 1..4 cascades). Do not add shadow-casting lights,
 *   SunLights, or DirectionalLights with shadows. Alpha-tested leaves cast cut-out shadows when
 *   the material has `alphaTest` set. Geometry that moves in the vertex shader (wind sway) needs
 *   a `customDepthMaterial` with the same motion. Shadows end `quality().shadows.distance` from
 *   the camera.
 * - Fog, sky, and image light: the renderer owns `scene.fog`, `scene.environment`, and the sky
 *   dome. Leave `material.fog` on (the default) and you get height fog that fades into the sky's
 *   horizon. A ShaderMaterial gets it too with `fog: true`, `UniformsLib.fog` in its uniforms, and
 *   three's fog chunks. Do not set `scene.background`.
 * - If you render `gr.scene` yourself (planar reflections), shadow maps do not re-render for your
 *   pass: the renderer refreshes them once per frame.
 * - Units: lights and the sky are in the HDRI's own radiometric units. Emissive materials should be
 *   scaled by `exposure()` from a display value: emissive = displayValue / exposure().
 */
import {
  ACESFilmicToneMapping,
  Color,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SRGBColorSpace,
  type Texture,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
} from 'three';
import type { SunLight } from 'three/addons/lights/SunLight.js';
import type { GameRenderer, GraphicsQuality, Settings, ThemeId, TimeOfDayId, Vec3 } from '../core/types';
import { ResolutionGovernor } from './adaptive';
import { AssetLoader } from './assets';
import { EnvironmentController, installShaderPatches, MAX_CASCADES, type EnvironmentInfo } from './environment';
import { PostChain, TONE_MAPPINGS, type ToneMapId } from './post';
import { adaptiveFloorRatio, adaptivePixelRatio, effectivePixelRatio, qualitySettings, type QualitySettings } from './quality';

export interface FrameStats {
  fps: number;
  /** CPU time spent in the last render() call (ms). */
  cpuMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  programs: number;
  /** Drawing-buffer size in device pixels. */
  width: number;
  height: number;
  /** The size the scene renders at before the upscale; below width and height while adaptive resolution saves time. */
  renderWidth: number;
  renderHeight: number;
  pixelRatio: number;
  quality: GraphicsQuality;
  /** View-depth bounds of the shadow cascades in use (m). */
  shadowSplits: number[];
  /** Shadow cascades drawn in the last frame, one bit each. Far ones take turns while the camera holds still. */
  shadowMask: number;
  /** Adaptive resolution: on or off, the scale in use (1 is the tier's full ratio), and changes so far. */
  adaptive: { on: boolean; scale: number; floor: number; held: boolean; changes: number };
}

export interface SnapshotOptions {
  /** Exposure for the shot. Default: the current environment's. */
  exposure?: number;
  /** Keep alpha where nothing was drawn. Default false. */
  transparent?: boolean;
}

/** The concrete renderer. Everything here is stable API for the render owners. */
export interface AceRenderer extends GameRenderer {
  readonly isAceRenderer: true;
  /** Cached texture, texture-set, and HDRI loading, with progress. */
  readonly assets: AssetLoader;
  /** The sun. Read its color and intensity; do not move it or add shadows of your own. */
  readonly sun: SunLight;
  /** The active tier: grass counts, tree detail range, water reflection, anisotropy. */
  quality(): Readonly<QualitySettings>;
  /** Called after every setQuality(). Returns an unsubscribe function. */
  onQualityChange(cb: (q: Readonly<QualitySettings>) => void): () => void;
  /** Sun color, linear, max channel 1. */
  sunColor(out?: Color): Color;
  /** Sun irradiance; color × intensity is the light's linear RGB. */
  sunIntensity(): number;
  /** Fog color looking away from the sun (linear). */
  fogColor(out?: Color): Color;
  /** Fog color a ray in this direction fades to (linear). Use it for backdrops drawn with `fog: false`. */
  fogColorToward(dir: Vec3, out?: Color): Color;
  /** The distance curtain that hides the world's edge: starts at `start`, opaque at `end` (m, horizontal). */
  setFogEdge(start: number, end: number): void;
  /** World height where haze is densest. Set it near the hole's ground level. */
  setFogBaseHeight(y: number): void;
  /** Scene-linear to display multiplier in use. */
  exposure(): number;
  /** PMREM environment map (also `scene.environment`). */
  envMap(): Texture | null;
  /** Equirect linear HDR of the sky (sun removed, ground filled). For water and custom reflections. */
  skyMap(): Texture | null;
  environmentInfo(): EnvironmentInfo | null;
  /** Called after every environment change. Returns an unsubscribe function. */
  onEnvironmentChange(cb: (info: EnvironmentInfo) => void): () => void;
  /** setEnvironment with options. `forceFallback` uses the Sky shader even when the HDRI exists. */
  setEnvironmentWith(theme: ThemeId, time: TimeOfDayId, opts: { forceFallback?: boolean }): Promise<void>;
  /** snapshot() with options. */
  snapshotWith(scene: Scene, camera: PerspectiveCamera, width: number, height: number, opts?: SnapshotOptions): string;
  setToneMapping(tone: ToneMapId): void;
  /** Debug view: draw the ambient occlusion as applied (after its distance fade) instead of the image. */
  setDebugAO(on: boolean): void;
  /** Debug: turn post passes off whatever the tier says. */
  setPostDisabled(passes: ('ao' | 'bloom')[]): void;
  /** info() plus detail. */
  stats(): FrameStats;
  /** True while the WebGL context is lost. render() does nothing then. */
  contextLost(): boolean;
  /** Settings.adaptiveResolution: lower the render resolution when frames run long, raise it when there is room. */
  setAdaptiveResolution(on: boolean): void;
  /**
   * Hold the render resolution where it is while timing matters (the swing, the release). A change
   * decided meanwhile waits for the hold to end. Cheap: call it every frame.
   */
  holdResolution(on: boolean): void;
  /**
   * True while the resolution is held: from the swing's first press to just after the release.
   * Work that can run at a lower rate for a second or two (a water mirror, grass sway) should then,
   * so the frames the player times the release on stay the cheapest.
   */
  timingCritical(): boolean;
  /** The size the scene renders at, in device pixels (see FrameStats.renderWidth). */
  renderSize(out: Vector2): Vector2;
  /** Debug: render at this fraction (0.25..1) of the canvas whatever adaptive resolution says, or null to let it choose. */
  pinRenderScale(scale: number | null): void;
}

const GPU_FLAGS = ['isTexture', 'isMaterial', 'isBufferGeometry', 'isRenderTarget', 'isInstancedMesh'] as const;

/**
 * After a lost context returns, every texture, geometry, material, render target, and instanced
 * mesh still carries a 'dispose' listener from three's previous GL managers. Disposing one later
 * would make WebGL warn about deleting an object from the dead context. three adds fresh listeners
 * on next use, so the old ones can simply go. Walks the given roots and everything they reach.
 */
function forgetLostContext(roots: unknown[], skip: Set<unknown>): void {
  const seen = new Set<object>();
  const stack: unknown[] = [...roots];
  while (stack.length > 0) {
    const v = stack.pop();
    if (v === null || typeof v !== 'object' || seen.has(v) || skip.has(v)) continue;
    seen.add(v);
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer || v instanceof Promise) continue;
    if (typeof Node !== 'undefined' && v instanceof Node) continue;
    if (typeof ImageBitmap !== 'undefined' && v instanceof ImageBitmap) continue;
    const o = v as Record<string, unknown> & { _listeners?: Record<string, unknown[]> };
    if (o._listeners?.dispose && GPU_FLAGS.some((f) => o[f] === true)) o._listeners.dispose = [];
    if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (v instanceof Map || v instanceof Set) for (const x of v.values()) stack.push(x);
    else for (const k of Object.keys(o)) stack.push(o[k]);
  }
}

export function isAceRenderer(gr: GameRenderer): gr is AceRenderer {
  return (gr as Partial<AceRenderer>).isAceRenderer === true;
}

/** The concrete renderer behind a GameRenderer from createGameRenderer. */
export function asAceRenderer(gr: GameRenderer): AceRenderer {
  if (!isAceRenderer(gr)) throw new Error('Not an Ace Run renderer. Make it with createGameRenderer.');
  return gr;
}

export async function createGameRenderer(canvas: HTMLCanvasElement, settings: Settings): Promise<GameRenderer> {
  return createAceRenderer(canvas, settings, { adaptive: settings.adaptiveResolution !== false });
}

export interface AceRendererOptions {
  toneMapping?: ToneMapId;
  /** Adaptive resolution from the start. Default off: debug scenes and portraits want a fixed size. */
  adaptive?: boolean;
  /** First sky to show. Default: the Sky shader at links midday (no download), so the scene is never unlit. */
  initialEnvironment?: { theme: ThemeId; time: TimeOfDayId; forceFallback?: boolean } | null;
}

export async function createAceRenderer(canvas: HTMLCanvasElement, settings: Settings, opts: AceRendererOptions = {}): Promise<AceRenderer> {
  installShaderPatches();

  const three = new WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  three.outputColorSpace = SRGBColorSpace;
  three.toneMapping = TONE_MAPPINGS[opts.toneMapping ?? 'aces'] ?? ACESFilmicToneMapping;
  three.shadowMap.enabled = true;
  three.shadowMap.type = PCFShadowMap;
  // Refreshed once per frame by render(), never by side passes such as reflections.
  three.shadowMap.autoUpdate = false;
  // Counted across every pass of a frame, reset at the start of render().
  three.info.autoReset = false;
  three.setClearColor(0x000000, 1);

  const scene = new Scene();
  scene.name = 'ace-scene';
  const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 4000);
  camera.position.set(0, 1.7, 6);
  camera.lookAt(0, 1.2, 0);

  let quality = qualitySettings(settings.graphics);
  let resolutionScale = settings.resolutionScale;
  let adaptive = opts.adaptive ?? false;
  const governor = new ResolutionGovernor();
  /** performance.now() at the last render(), for frame intervals. */
  let lastRenderAt = -1;
  const assets = new AssetLoader(three, quality.anisotropy);
  const env = new EnvironmentController(three, scene, assets);
  const post = new PostChain(three, scene, camera, quality, opts.toneMapping ?? 'aces');
  const qualityListeners = new Set<(q: Readonly<QualitySettings>) => void>();

  let lost = false;
  let frames = 0;
  let windowStart = -1;
  let fps = 0;
  let cpuMs = 0;
  const sunDir = new Vector3();
  const bufSize = new Vector2();
  const wb = new Color();

  /*
   * Far shadow cascades take turns while the camera and the sun hold still (aim, the swing). The
   * near cascade, with the golfer and the disc in hand, is drawn every frame, plus one far cascade.
   * A cascade not drawn keeps its last depth and matrices, which stay true while the camera is
   * within STILL_M and a milliradian of where it was when they were drawn. Distant sway and wildlife
   * shadows then step at 20-30 Hz, out where nobody can tell.
   */
  const STILL_M = 0.02;
  const STILL_DOT = Math.cos(0.001);
  const ALL_CASCADES = (1 << MAX_CASCADES) - 1;
  const shadowRef = { pos: new Vector3(), quat: new Quaternion(), sun: new Vector3(), fov: 0, aspect: 0, near: 0, far: 0, map: 0, distance: 0, cascades: 0, valid: false };
  let farTurn = 0;
  const chooseShadowMask = (): number => {
    const sh = env.shadow;
    const n = sh.cascades;
    const r = shadowRef;
    const still =
      r.valid && n > 1 && sh.map !== null &&
      camera.position.distanceToSquared(r.pos) < STILL_M * STILL_M &&
      Math.abs(camera.quaternion.dot(r.quat)) > STILL_DOT &&
      camera.fov === r.fov && camera.aspect === r.aspect && camera.near === r.near && camera.far === r.far &&
      env.sun.position.equals(r.sun) && sh.mapSize.x === r.map && sh.distance === r.distance && n === r.cascades;
    if (!still) {
      r.pos.copy(camera.position);
      r.quat.copy(camera.quaternion);
      r.sun.copy(env.sun.position);
      r.fov = camera.fov;
      r.aspect = camera.aspect;
      r.near = camera.near;
      r.far = camera.far;
      r.map = sh.mapSize.x;
      r.distance = sh.distance;
      r.cascades = n;
      r.valid = true;
      return ALL_CASCADES;
    }
    farTurn = (farTurn % (n - 1)) + 1;
    return 1 | (1 << farTurn);
  };
  // three clears the whole shadow atlas before drawing it; clear only the cascades drawn this frame.
  const rawClear = three.clear.bind(three);
  const clearRect = new Vector4();
  three.clear = (color = true, depth = true, stencil = true) => {
    const sh = env.shadow;
    if (sh.updateMask === ALL_CASCADES || sh.map === null || three.getRenderTarget() !== sh.map) {
      rawClear(color, depth, stencil);
      return;
    }
    three.state.setScissorTest(true);
    for (let i = 0; i < sh.cascades; i++) {
      if (!(sh.updateMask & (1 << i))) continue;
      clearRect.set(i * sh.mapSize.x, 0, sh.mapSize.x, sh.mapSize.y);
      three.state.scissor(clearRect);
      rawClear(color, depth, stencil);
    }
    three.state.setScissorTest(false);
  };

  const applyShadowQuality = () => {
    const s = quality.shadows;
    env.shadow.configure(s.cascades, s.mapSize, s.distance);
    env.setShadowRadius(s.radius);
  };
  applyShadowQuality();

  /**
   * Adaptive resolution renders the post chain below the canvas's size and upscales; the canvas
   * keeps the tier's ratio. Resizing the canvas itself waits for every queued GPU frame.
   */
  let pinnedScale: number | null = null;
  const renderScale = () => {
    if (pinnedScale !== null) return pinnedScale;
    if (!adaptive) return 1;
    const dpr = window.devicePixelRatio;
    const top = effectivePixelRatio(dpr, quality.id, resolutionScale);
    governor.setFloor(adaptiveFloorRatio(dpr, quality.id, resolutionScale) / top);
    return adaptivePixelRatio(dpr, quality.id, resolutionScale, governor.scale) / top;
  };
  const rescale = () => post.setScale(renderScale());

  let cssW = -1;
  let cssH = -1;
  const cssSize = new Vector2();
  const renderSize = new Vector2();
  const resize = () => {
    const w = Math.max(1, canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, canvas.clientHeight || window.innerHeight);
    // A new canvas size (full screen, a resized window) is a new load: measure afresh.
    if (w !== cssW || h !== cssH) governor.restart();
    cssW = w;
    cssH = h;
    const ratio = effectivePixelRatio(window.devicePixelRatio, quality.id, resolutionScale);
    // One canvas reallocation, and none when nothing changed (setPixelRatio then setSize made two).
    three.getSize(cssSize);
    if (cssSize.x !== w || cssSize.y !== h || three.getPixelRatio() !== ratio) three.setDrawingBufferSize(w, h, ratio);
    three.getDrawingBufferSize(bufSize);
    post.setSize(bufSize.x, bufSize.y, renderScale());
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };

  const onLost = (e: Event) => {
    e.preventDefault();
    lost = true;
  };
  const onRestored = () => {
    // three's own handler ran first and rebuilt its GL state; drop listeners bound to the old one.
    forgetLostContext([scene, post, env, assets.loadedTextures(), camera], new Set<unknown>([three, canvas, three.getContext()]));
    lost = false;
    env.restoreAfterContextLoss();
    resize();
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  observer?.observe(canvas);

  const gr: AceRenderer = {
    isAceRenderer: true,
    three,
    scene,
    camera,
    assets,
    sun: env.sun,

    setQuality(q: GraphicsQuality, scale: number) {
      // Called at every round start; the learned scale survives unless the settings it was learned under changed.
      if (q !== quality.id || scale !== resolutionScale) governor.reset();
      quality = qualitySettings(q);
      resolutionScale = scale;
      applyShadowQuality();
      post.setQuality(quality);
      assets.setDefaultAnisotropy(quality.anisotropy);
      resize();
      for (const cb of qualityListeners) cb(quality);
    },

    resize,

    setEnvironment(theme: ThemeId, time: TimeOfDayId) {
      return env.set(theme, time);
    },

    setEnvironmentWith(theme, time, o) {
      return env.set(theme, time, o);
    },

    sunDirection(): Vec3 {
      env.sunDirection(sunDir);
      return { x: sunDir.x, y: sunDir.y, z: sunDir.z };
    },

    render(_dt: number) {
      if (lost || three.getContext().isContextLost()) return;
      const t0 = performance.now();
      if (adaptive && lastRenderAt >= 0 && governor.frame(t0 - lastRenderAt) !== null) rescale();
      lastRenderAt = t0;
      if (windowStart < 0) windowStart = t0;
      frames++;
      if (t0 - windowStart >= 1000) {
        fps = (frames * 1000) / (t0 - windowStart);
        frames = 0;
        windowStart = t0;
      }
      three.info.reset();
      const exposure = env.exposure();
      three.toneMappingExposure = exposure;
      three.shadowMap.needsUpdate = true;
      env.shadow.updateMask = chooseShadowMask();
      post.render(exposure, env.whiteBalance(wb));
      cpuMs = performance.now() - t0;
    },

    snapshot(s: Scene, cam: PerspectiveCamera, width: number, height: number) {
      return post.snapshot(s, cam, width, height, env.exposure(), false);
    },

    snapshotWith(s, cam, width, height, o = {}) {
      return post.snapshot(s, cam, width, height, o.exposure ?? env.exposure(), o.transparent ?? false);
    },

    info() {
      const r = three.info.render;
      return { fps: Math.round(fps * 10) / 10, drawCalls: r.calls, triangles: r.triangles };
    },

    stats(): FrameStats {
      const buf = three.getDrawingBufferSize(new Vector2());
      return {
        fps: Math.round(fps * 10) / 10,
        cpuMs: Math.round(cpuMs * 100) / 100,
        drawCalls: three.info.render.calls,
        triangles: three.info.render.triangles,
        geometries: three.info.memory.geometries,
        textures: three.info.memory.textures,
        programs: three.info.programs?.length ?? 0,
        width: buf.x,
        height: buf.y,
        renderWidth: post.renderSize(renderSize).x,
        renderHeight: renderSize.y,
        pixelRatio: three.getPixelRatio(),
        quality: quality.id,
        shadowSplits: env.shadow.splits().map((v) => Math.round(v * 10) / 10),
        shadowMask: env.shadow.updateMask,
        adaptive: { on: adaptive, scale: governor.scale, floor: governor.floor, held: governor.holding, changes: governor.changes },
      };
    },

    quality: () => quality,
    onQualityChange(cb) {
      qualityListeners.add(cb);
      return () => qualityListeners.delete(cb);
    },
    sunColor: (out) => env.sunColor(out),
    sunIntensity: () => env.sunIntensity(),
    fogColor: (out) => env.fogColor(out),
    fogColorToward: (dir, out) => env.fogColorToward(dir, out),
    setFogEdge: (start, end) => env.setFogEdge(start, end),
    setFogBaseHeight: (y) => env.setFogBaseHeight(y),
    exposure: () => env.exposure(),
    envMap: () => env.envMap(),
    skyMap: () => env.skyMap(),
    environmentInfo: () => env.info(),
    onEnvironmentChange: (cb) => env.onChange(cb),
    setToneMapping(tone) {
      three.toneMapping = TONE_MAPPINGS[tone];
      post.setToneMapping(tone);
    },
    setDebugAO: (on) => post.setDebugAO(on),
    setPostDisabled: (passes) => post.setDisabled(passes),
    contextLost: () => lost,

    setAdaptiveResolution(on: boolean) {
      if (on === adaptive) return;
      adaptive = on;
      governor.reset();
      rescale();
    },

    holdResolution(on: boolean) {
      if (governor.setHold(on) !== null && adaptive) rescale();
    },

    timingCritical: () => governor.holding,
    renderSize: (out) => post.renderSize(out),
    pinRenderScale(scale) {
      pinnedScale = scale === null ? null : Math.min(1, Math.max(0.25, scale));
      rescale();
    },

    dispose() {
      observer?.disconnect();
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      qualityListeners.clear();
      post.dispose();
      env.dispose();
      assets.dispose();
      three.dispose();
    },
  };

  resize();
  const first = opts.initialEnvironment === undefined ? { theme: 'links' as const, time: 'midday' as const, forceFallback: true } : opts.initialEnvironment;
  if (first) await env.set(first.theme, first.time, { forceFallback: first.forceFallback });
  return gr;
}
