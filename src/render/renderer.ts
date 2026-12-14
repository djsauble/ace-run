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
  type Object3D,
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
import { ADAPTIVE, ProbePacer, ResolutionGovernor, type WindowStats } from './adaptive';
import { AssetLoader } from './assets';
import { EnvironmentController, installShaderPatches, MAX_CASCADES, type EnvironmentInfo } from './environment';
import { PostChain, TONE_MAPPINGS, type ToneMapId } from './post';
import { createPreparer } from './prepare';
import { adaptiveFloorRatio, adaptivePixelRatio, effectivePixelRatio, qualitySettings, type QualitySettings } from './quality';

export interface FrameStats {
  /** Frames of the scene drawn per second, over the last whole second. */
  fps: number;
  /**
   * Time between frames of the scene (ms), over the last second, by animation-frame time: what a
   * player sees. At half rate (meterFirst) it is the time between the frames drawn.
   */
  frameMs: { p50: number; p95: number; count: number };
  /**
   * GPU time of the frames' own work (ms) over the last second, from EXT_disjoint_timer_query_webgl2.
   * Null when the browser has no timer, or its times are not believable (more than the frames take).
   */
  gpuMs: { p50: number; p95: number; count: number } | null;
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
  /** The canvas's pixel ratio: the tier's cap times Settings.resolutionScale, at most the device's. The render scale's ceiling. */
  pixelRatio: number;
  /** The pixel ratio the scene renders at now (pixelRatio × renderScale). */
  renderPixelRatio: number;
  /** The fraction of the ceiling the scene renders at now (0.25..1): renderWidth / width. */
  renderScale: number;
  quality: GraphicsQuality;
  /** The GPU, as WEBGL_debug_renderer_info names it where the browser allows, else the RENDERER string. */
  gpu: string;
  /** View-depth bounds of the shadow cascades in use (m). */
  shadowSplits: number[];
  /** Shadow cascades drawn in the last frame, one bit each. Far ones take turns while the camera holds still. */
  shadowMask: number;
  /**
   * Adaptive resolution: on or off, the scale in use (1 is the tier's full ratio), and changes so
   * far; `window` is the last one-second window it judged, with what it measured of the frame's cost.
   */
  adaptive: { on: boolean; scale: number; floor: number; held: boolean; changes: number; window: Readonly<WindowStats> | null };
  /** The scene draws on every other frame so the swing meter can move at every refresh (see meterFirst). */
  halfRate: boolean;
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
  /** Debug: multisample the scene target with this many samples whatever the tier says, or null for the tier's. */
  setSceneSamples(samples: number | null): void;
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
  /**
   * A person's swing meter is running (on), or not. If the frames just before it ran over budget,
   * the scene then draws on every other frame until it stops, so the compositor has the GPU time to
   * move the meter's needle at every refresh. Cheap: call it every frame.
   */
  meterFirst(on: boolean): void;
  /** The size the scene renders at, in device pixels (see FrameStats.renderWidth). */
  renderSize(out: Vector2): Vector2;
  /** Debug: render at this fraction (0.25..1) of the canvas whatever adaptive resolution says, or null to let it choose. */
  pinRenderScale(scale: number | null): void;
  /**
   * Make `root` ready to draw before it shows: compile its programs for the main pass and the sun's
   * shadows in parallel, then upload its textures a few a frame. Resolves when the first frame that
   * draws it will not stall on either.
   */
  prepare(root: Object3D): Promise<void>;
  /** Keep every program compiled so far, used or not, until releasePrograms (a round's end). */
  keepPrograms(): void;
  releasePrograms(): void;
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
  /**
   * Frame times come from the animation frame (document.timeline), not from when render() happens
   * to be called: on a vsync display they fall on the refresh, so a dropped frame reads as a dropped
   * frame and the main thread's jitter does not.
   */
  const frameTime = (): number => {
    const t = typeof document !== 'undefined' ? document.timeline?.currentTime : null;
    return typeof t === 'number' ? t : performance.now();
  };
  /** Frame time at the last frame drawn at full rate, for the governor's intervals (-1 at half rate). */
  let lastRenderAt = -1;
  /** Frame time at the last frame drawn, for stats(). */
  let lastDrawnAt = -1;
  /** Intervals and GPU times of recent frames with their frame times, for stats(): the last second. */
  const RING = 256;
  const ivRing = new Float64Array(RING);
  const ivAt = new Float64Array(RING).fill(-Infinity);
  let ivNext = 0;
  const gpuRing = new Float64Array(RING);
  const gpuAt = new Float64Array(RING).fill(-Infinity);
  let gpuNext = 0;
  const scratch = new Float64Array(RING);
  const lastSecond = (vals: Float64Array, at: Float64Array, now: number): { p50: number; p95: number; count: number; mean: number } => {
    let n = 0;
    let sum = 0;
    for (let i = 0; i < RING; i++) {
      if (now - at[i] > 1000) continue;
      scratch[n++] = vals[i];
      sum += vals[i];
    }
    const a = scratch.subarray(0, n);
    a.sort();
    const r = (x: number) => Math.round(x * 100) / 100;
    return n === 0 ? { p50: 0, p95: 0, count: 0, mean: 0 } : { p50: r(a[Math.floor(0.5 * (n - 1))]), p95: r(a[Math.floor(0.95 * (n - 1))]), count: n, mean: sum / n };
  };
  /*
   * Meter first. The swing meter's needle moves on the compositor, which needs the same GPU as the
   * scene. When a frame of the scene takes longer than the budget even at the held render scale (a
   * large display on a modest GPU, at the adaptive floor or with adaptive resolution off), every
   * frame waits for the scene, and the needle shows at 40 to 50 Hz and repeats frames on a 60 Hz
   * display. Then, for the length of the swing, the scene draws on every other frame and the
   * compositor has the time to show the needle at every refresh; the golfer's backswing runs at
   * half rate, which matters far less than an even needle. Decided once, as the meter starts, from
   * the frames just before it, so it never flips in the middle of a swing.
   */
  const recentMs = new Float64Array(30);
  const recentSorted = new Float64Array(30);
  let recentCount = 0;
  let recentNext = 0;
  let meterOn = false;
  let halfRate = false;
  let skipThis = false;
  const recentQuantile = (q: number): number => {
    if (recentCount === 0) return ADAPTIVE.budgetMs;
    const a = recentSorted.subarray(0, recentCount);
    a.set(recentMs.subarray(0, recentCount));
    a.sort();
    return a[Math.floor(q * (recentCount - 1))];
  };
  const recentMedian = () => recentQuantile(0.5);
  const overBudget = (): boolean => recentCount >= 20 && recentQuantile(0.9) > ADAPTIVE.budgetMs * ADAPTIVE.overFactor;
  const assets = new AssetLoader(three, quality.anisotropy);
  const env = new EnvironmentController(three, scene, assets);
  const post = new PostChain(three, scene, camera, quality, opts.toneMapping ?? 'aces');
  const preparer = createPreparer(three, scene, camera, () => post.target);
  const qualityListeners = new Set<(q: Readonly<QualitySettings>) => void>();

  /*
   * GPU time of each frame's own work, for adaptive resolution's raises and for stats(). A few
   * queries in flight, read when the browser has them (a frame or two later), each tagged with the
   * governor's epoch so a result from before a change is not counted. A timer whose times run longer
   * than the frames themselves (ANGLE on Metal reports queueing, 2-3x the frame) is not believed,
   * and after a few seconds of that it is no longer asked.
   */
  interface TimerExt {
    readonly TIME_ELAPSED_EXT: number;
    readonly GPU_DISJOINT_EXT: number;
  }
  const TIMER_SLOTS = 4;
  const slotQuery: (WebGLQuery | null)[] = new Array<WebGLQuery | null>(TIMER_SLOTS).fill(null);
  const slotEpoch = new Float64Array(TIMER_SLOTS);
  const slotBusy = new Uint8Array(TIMER_SLOTS);
  let activeSlot = -1;
  let timerExt: TimerExt | null = null;
  let timerDoubtS = 0;
  let timerCheckAt = 0;
  const gl2 = () => three.getContext() as WebGL2RenderingContext;
  const initTimer = () => {
    slotQuery.fill(null);
    slotBusy.fill(0);
    activeSlot = -1;
    timerDoubtS = 0;
    timerExt = (gl2().getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null) ?? null;
  };
  initTimer();
  const pollTimer = (now: number) => {
    const ext = timerExt;
    if (!ext) return;
    const gl = gl2();
    let disjoint: boolean | null = null;
    for (let i = 0; i < TIMER_SLOTS; i++) {
      const q = slotQuery[i];
      if (!slotBusy[i] || !q || !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
      // A disjoint event (a clock change, a context switch) spoils every result read with it.
      disjoint ??= !!gl.getParameter(ext.GPU_DISJOINT_EXT);
      slotBusy[i] = 0;
      if (disjoint) continue;
      const ms = (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6;
      if (adaptive) governor.frameWork(ms, slotEpoch[i]);
      gpuRing[gpuNext] = ms;
      gpuAt[gpuNext] = now;
      gpuNext = (gpuNext + 1) % RING;
    }
  };
  const beginTimer = () => {
    const ext = timerExt;
    if (!ext) return;
    const gl = gl2();
    // Someone else's query (a profiling tool) is running: WebGL allows one at a time.
    if (gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY) !== null) return;
    for (let i = 0; i < TIMER_SLOTS; i++) {
      if (slotBusy[i]) continue;
      const q = slotQuery[i] ?? (slotQuery[i] = gl.createQuery());
      if (!q) return;
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      slotEpoch[i] = governor.epoch;
      activeSlot = i;
      return;
    }
  };
  const endTimer = () => {
    if (activeSlot < 0 || !timerExt) return;
    gl2().endQuery(timerExt.TIME_ELAPSED_EXT);
    slotBusy[activeSlot] = 1;
    activeSlot = -1;
  };
  /** Once a second: a timer that keeps reporting more than the frames take is dropped. */
  const checkTimer = (now: number) => {
    if (!timerExt || now - timerCheckAt < 1000) return;
    timerCheckAt = now;
    const g = lastSecond(gpuRing, gpuAt, now);
    const f = lastSecond(ivRing, ivAt, now);
    if (g.count < 10 || f.count < 10) return;
    timerDoubtS = g.p50 > f.mean * ADAPTIVE.trustFactor ? timerDoubtS + 1 : 0;
    if (timerDoubtS >= 5) {
      const gl = gl2();
      for (const q of slotQuery) if (q) gl.deleteQuery(q);
      slotQuery.fill(null);
      slotBusy.fill(0);
      timerExt = null;
      gpuAt.fill(-Infinity);
    }
  };
  /*
   * Where there is no believable GPU timer, adaptive resolution measures the room with a timed
   * probe: while below full scale and not held, a frame reads one pixel back from the canvas, which
   * waits for that frame's work, and reports its render start to done. The frame loses its overlap
   * of CPU and GPU, and on a busy GPU the main thread waits for every frame queued ahead of it, so
   * ProbePacer (adaptive.ts) keeps probes rare and out of the flight.
   */
  const pacer = new ProbePacer();
  const probePx = new Uint8Array(4);
  const probe = (t0: number, now: number, epoch: number) => {
    const gl = gl2();
    const prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probePx);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
    const ms = performance.now() - t0;
    governor.frameProbe(ms, epoch);
    pacer.probed(now, ms, recentMedian());
  };
  let gpuName: string | null = null;
  const gpuString = (): string => {
    if (gpuName !== null) return gpuName;
    const gl = gl2();
    const plain = String(gl.getParameter(gl.RENDERER) ?? '');
    // Chrome masks RENDERER ("WebKit WebGL") and names the GPU through the extension; Firefox names it in RENDERER.
    let named = plain;
    if (!plain || /^(WebKit WebGL|Mozilla)$/i.test(plain)) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) named = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? plain);
    }
    gpuName = named || 'unknown';
    return gpuName;
  };

  let lost = false;
  let frames = 0;
  let windowStart = -1;
  let fps = 0;
  let cpuMs = 0;
  const sunDir = new Vector3();
  const bufSize = new Vector2();
  const wb = new Color();

  /*
   * Far shadow cascades take turns. The near cascade, with the golfer and the disc, is drawn every
   * frame, plus one far cascade. A cascade not drawn keeps its last depth and matrices, which stay
   * true in the world: its shadows stay put, and only distant sway and wildlife shadows step at
   * 20-30 Hz, out where nobody can tell. What a skipped cascade can lose is reach: once the camera
   * moves, the view runs past the box it was drawn for. So while the camera moves (the flight
   * camera), far cascades are drawn with a margin that covers where the view can get to before
   * their next turn. Redrawing every cascade every frame instead made early-flight frames cost about
   * twice a swing frame, while the render scale was still held from the swing. A cut, a turn or a
   * jump too big for the margin, or a change of lens or sun redraws them all at once.
   */
  const STILL_M = 0.02;
  const STILL_DOT = Math.cos(0.001);
  /** Per frame, a jump past this is a cut: the margin would not cover it. */
  const CUT_M = 2;
  /** Per frame, a zoom past this many degrees, or a near or far plane that moves by this factor, is a cut too. */
  const CUT_FOV = 1;
  const CUT_PLANE = 1.25;
  /** Far cascades drawn while moving reach this much further (fraction of their radius). */
  const MOVE_MARGIN = 0.1;
  /** The margin stays this many frames after the camera last moved, so it does not flicker on a slow pan. */
  const MOVE_HOLD_FRAMES = 30;
  const ALL_CASCADES = (1 << MAX_CASCADES) - 1;
  const shadowRef = { pos: new Vector3(), quat: new Quaternion(), sun: new Vector3(), fov: 0, aspect: 0, near: 0, far: 0, map: 0, distance: 0, cascades: 0, valid: false };
  let farTurn = 0;
  let movingFrames = 0;
  const chooseShadowMask = (): number => {
    const sh = env.shadow;
    const n = sh.cascades;
    const r = shadowRef;
    const same =
      r.valid && sh.map !== null && camera.aspect === r.aspect &&
      env.sun.position.equals(r.sun) && sh.mapSize.x === r.map && sh.distance === r.distance && n === r.cascades;
    const step2 = camera.position.distanceToSquared(r.pos);
    const turn = Math.abs(camera.quaternion.dot(r.quat));
    // A far cascade's radius is at least about distance × tan(fov/2) × the screen's diagonal, so
    // the margin covers this much turn per frame for the frames it waits for its next turn.
    const reach = Math.tan((camera.fov * Math.PI) / 360) * Math.hypot(1, camera.aspect);
    const cutTurn = (0.75 * MOVE_MARGIN * reach) / Math.max(1, n - 2);
    // The camera director eases the lens and the near plane as the camera rises: a move, not a cut.
    const lens = camera.fov !== r.fov || camera.near !== r.near || camera.far !== r.far;
    const lensCut =
      Math.abs(camera.fov - r.fov) > CUT_FOV ||
      Math.max(camera.near / r.near, r.near / camera.near) > CUT_PLANE ||
      Math.max(camera.far / r.far, r.far / camera.far) > CUT_PLANE;
    const cut = !same || lensCut || step2 > CUT_M * CUT_M || turn < Math.cos(cutTurn / 2);
    const moving = lens || step2 > STILL_M * STILL_M || turn < STILL_DOT;
    // The first frame of a move redraws everything once, so no cascade drawn without a margin is left to go stale.
    const starts = moving && movingFrames === 0;
    if (moving) movingFrames = MOVE_HOLD_FRAMES;
    else if (movingFrames > 0) movingFrames--;
    r.pos.copy(camera.position);
    r.quat.copy(camera.quaternion);
    r.fov = camera.fov;
    r.near = camera.near;
    r.far = camera.far;
    sh.margin = movingFrames > 0 ? MOVE_MARGIN : 0;
    if (cut || starts) {
      r.sun.copy(env.sun.position);
      r.aspect = camera.aspect;
      r.map = sh.mapSize.x;
      r.distance = sh.distance;
      r.cascades = n;
      r.valid = true;
      return ALL_CASCADES;
    }
    if (n <= 1) return ALL_CASCADES;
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
    if (w !== cssW || h !== cssH) {
      governor.restart();
      pacer.reset();
    }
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
    // Queries die with the context.
    timerExt = null;
    activeSlot = -1;
  };
  const onRestored = () => {
    // three's own handler ran first and rebuilt its GL state; drop listeners bound to the old one.
    forgetLostContext([scene, post, env, assets.loadedTextures(), camera], new Set<unknown>([three, canvas, three.getContext()]));
    lost = false;
    initTimer();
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
      if (q !== quality.id || scale !== resolutionScale) {
        governor.reset();
        pacer.reset();
      }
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
      if (halfRate) {
        skipThis = !skipThis;
        if (skipThis) return;
      }
      const t0 = performance.now();
      const now = frameTime();
      pollTimer(now);
      // A second render in the same animation frame (a debug pass, a bench) is not a frame interval.
      const shown = lastDrawnAt >= 0 ? now - lastDrawnAt : -1;
      if (shown > 0) {
        ivRing[ivNext] = shown;
        ivAt[ivNext] = now;
        ivNext = (ivNext + 1) % RING;
      }
      if (shown !== 0) lastDrawnAt = now;
      const iv = lastRenderAt >= 0 ? now - lastRenderAt : 0;
      if (iv > 0) {
        if (iv <= ADAPTIVE.outlierMs) {
          recentMs[recentNext] = iv;
          recentNext = (recentNext + 1) % recentMs.length;
          recentCount = Math.min(recentMs.length, recentCount + 1);
        }
        if (adaptive && governor.frame(iv) !== null) rescale();
      }
      // Intervals at half rate say nothing about what a frame of the scene costs.
      lastRenderAt = halfRate ? -1 : now;
      if (windowStart < 0) windowStart = now;
      if (shown !== 0) frames++;
      if (now - windowStart >= 1000) {
        fps = (frames * 1000) / (now - windowStart);
        frames = 0;
        windowStart = now;
      }
      checkTimer(now);
      three.info.reset();
      const exposure = env.exposure();
      three.toneMappingExposure = exposure;
      three.shadowMap.needsUpdate = true;
      env.shadow.updateMask = chooseShadowMask();
      const epoch = governor.epoch;
      beginTimer();
      post.render(exposure, env.whiteBalance(wb));
      endTimer();
      cpuMs = performance.now() - t0;
      if (adaptive && pinnedScale === null && !halfRate && (!timerExt || timerDoubtS > 0) && governor.wantsProbe && pacer.due(now)) {
        probe(t0, now, epoch);
      }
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
      const now = frameTime();
      const f = lastSecond(ivRing, ivAt, now);
      const g = timerExt ? lastSecond(gpuRing, gpuAt, now) : null;
      post.renderSize(renderSize);
      const ratio = three.getPixelRatio();
      const fraction = buf.x > 0 ? renderSize.x / buf.x : 1;
      return {
        fps: Math.round(fps * 10) / 10,
        frameMs: { p50: f.p50, p95: f.p95, count: f.count },
        gpuMs: g && g.count > 0 && (f.count === 0 || g.p50 <= f.mean * ADAPTIVE.trustFactor) ? { p50: g.p50, p95: g.p95, count: g.count } : null,
        cpuMs: Math.round(cpuMs * 100) / 100,
        drawCalls: three.info.render.calls,
        triangles: three.info.render.triangles,
        geometries: three.info.memory.geometries,
        textures: three.info.memory.textures,
        programs: three.info.programs?.length ?? 0,
        width: buf.x,
        height: buf.y,
        renderWidth: renderSize.x,
        renderHeight: renderSize.y,
        pixelRatio: ratio,
        renderPixelRatio: Math.round(ratio * fraction * 1000) / 1000,
        renderScale: Math.round(fraction * 1000) / 1000,
        quality: quality.id,
        gpu: gpuString(),
        shadowSplits: env.shadow.splits().map((v) => Math.round(v * 10) / 10),
        shadowMask: env.shadow.updateMask,
        adaptive: { on: adaptive, scale: governor.scale, floor: governor.floor, held: governor.holding, changes: governor.changes, window: governor.last },
        halfRate,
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
    setSceneSamples: (samples) => post.setSamplesOverride(samples),
    contextLost: () => lost,

    setAdaptiveResolution(on: boolean) {
      if (on === adaptive) return;
      adaptive = on;
      if (on) post.warm(env.exposure());
      governor.reset();
      pacer.reset();
      rescale();
    },

    holdResolution(on: boolean) {
      pacer.setHold(on, frameTime());
      if (governor.setHold(on) !== null && adaptive) rescale();
    },

    timingCritical: () => governor.holding,

    meterFirst(on: boolean) {
      if (on === meterOn) return;
      meterOn = on;
      halfRate = on && overBudget();
      // The first frame of a half-rate run draws.
      skipThis = true;
    },

    renderSize: (out) => post.renderSize(out),
    async prepare(root) {
      await preparer.prepare(root);
      if (root !== scene || lost) return;
      // The whole scene, as a round loads: the post chain's own passes compile too, at the scale
      // the first frames draw at (the scaled-down variant was warmed when the renderer was made),
      // so the flyover's first frame does not compile its way to the canvas.
      three.toneMappingExposure = env.exposure();
      post.render(env.exposure(), env.whiteBalance(wb));
    },
    keepPrograms: () => preparer.keepPrograms(),
    releasePrograms: () => preparer.releasePrograms(),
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
  if (adaptive) post.warm(env.exposure());
  const first = opts.initialEnvironment === undefined ? { theme: 'links' as const, time: 'midday' as const, forceFallback: true } : opts.initialEnvironment;
  if (first) await env.set(first.theme, first.time, { forceFallback: first.forceFallback });
  return gr;
}
