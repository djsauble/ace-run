/**
 * The performance overlay: a small readout for machines nobody here can measure. F3, `?perf=1`, or
 * the Settings row turns it on; its Copy button puts the same numbers on the clipboard as a few
 * lines of text to paste into a message.
 *
 * Off, it costs one boolean test a frame and builds no DOM. On, it keeps a ring of frame
 * intervals and rewrites a few text nodes four times a second. It never reads layout: the window
 * size comes from resize events.
 */
import { loadJSON, saveJSON } from '../core/storage';
import type { DeviceId, GameRenderer, InputManager } from '../core/types';
import { padInfo, type PadDating } from '../input';
import { h, setShown, setText } from './dom';

export const PERF_KEY = 'perf';
/** How often the text changes (ms). Often enough to watch, rare enough to cost nothing. */
const REFRESH_MS = 250;
/** The window the frame figures cover (ms). */
const WINDOW_MS = 1000;
/** Intervals kept: a second at 240 Hz. */
const RING = 240;
/** An interval longer than this is a hidden tab or a breakpoint, not a frame. */
const OUTLIER_MS = 1000;

export interface FrameSummary {
  fps: number;
  p50: number;
  p95: number;
  /** Intervals counted. */
  n: number;
}

/**
 * Frames per second and interval percentiles over the newest `windowMs` of a ring of intervals.
 * `next` is where the next interval will go; `count` how many are valid. `scratch` holds the sort.
 */
export function summarizeFrames(ring: Float64Array, count: number, next: number, windowMs: number, scratch: Float64Array): FrameSummary {
  let n = 0;
  let sum = 0;
  for (let k = 1; k <= count; k++) {
    const v = ring[(next - k + ring.length) % ring.length];
    if (n > 0 && sum + v > windowMs) break;
    scratch[n++] = v;
    sum += v;
  }
  if (n === 0 || sum <= 0) return { fps: 0, p50: 0, p95: 0, n: 0 };
  const a = scratch.subarray(0, n).sort();
  const at = (q: number) => a[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
  return { fps: (n * 1000) / sum, p50: at(0.5), p95: at(0.95), n };
}

/** Everything the overlay shows, gathered once per refresh. Missing parts are null. */
export interface PerfSample {
  frames: FrameSummary;
  render: { w: number; h: number; maxW: number; maxH: number; scale: number | null; adaptive: boolean | null } | null;
  quality: string | null;
  halfRate: boolean | null;
  /** The GPU's own time for the frames' work, where the browser has a timer. */
  gpuMs: { p50: number; p95: number } | null;
  drawCalls: number | null;
  triangles: number | null;
  gpu: string | null;
  window: { w: number; h: number; dpr: number; screenW: number; screenH: number };
  input: { name: string; label: string; dating: string | null };
  /**
   * A pad's timing; null for the keyboard and mouse. `stampMovesAlone`: its stamp has moved with
   * nothing new, so its presses are dated between reads. `last`: what its last press was dated by,
   * null before one. `intervalMs`: its polling interval (NaN until known).
   */
  pad: { stampMovesAlone: boolean; last: PadDating | null; intervalMs: number } | null;
}

const QUALITY: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };

function ms(v: number): string {
  return `${v.toFixed(1)} ms`;
}

function count(v: number): string {
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return `${Math.round(v / 1e3)}k`;
  return String(v);
}

function onOff(v: boolean | null): string {
  return v === null ? 'unknown' : v ? 'on' : 'off';
}

/**
 * The GPU's model, for one line on screen: ANGLE's "(vendor, model, backend)" wrapper, device ids,
 * and shader models cut. The copy keeps the whole string.
 */
export function shortGpu(name: string): string {
  const inner = /^ANGLE \((.*)\)$/.exec(name)?.[1];
  if (!inner) return name;
  const parts = inner.split(', ');
  const model = parts.length >= 2 ? parts[1] : inner;
  return model
    .replace(/^ANGLE \w+ Renderer: /, '')
    .replace(/\s*\(0x[0-9a-f]+\)/gi, '')
    .replace(/\s+vs_\d+_\d+\s+ps_\d+_\d+/g, '')
    .trim();
}

/** How many lines the overlay has. Each keeps its place; an empty one is hidden. */
export const PERF_LINES = 9;

function pollText(p: { intervalMs: number }): string {
  return Number.isFinite(p.intervalMs) ? ms(p.intervalMs) : 'unknown';
}

/** What a pad's presses are dated by. A pad not marked whose last press had no usable stamp says so. */
function padPress(p: NonNullable<PerfSample['pad']>): string {
  if (p.stampMovesAlone) return 'between reads (stamp moves without input)';
  return p.last === 'reads' ? 'between reads' : 'at its stamp';
}

/** The lines the overlay shows, in order. Short enough for a narrow panel. */
export function perfLines(s: PerfSample): string[] {
  const f = s.frames;
  const r = s.render;
  return [
    f.n ? `${Math.round(f.fps)} fps · ${ms(f.p50)} p50 · ${ms(f.p95)} p95` : 'Measuring frames.',
    s.gpuMs ? `GPU work ${ms(s.gpuMs.p50)} p50 · ${ms(s.gpuMs.p95)} p95` : '',
    r ? `Render ${r.w}×${r.h} of ${r.maxW}×${r.maxH}${r.scale === null ? '' : `, ${Math.round(r.scale * 100)}%`}` : 'Renderer not started.',
    `${s.quality ? QUALITY[s.quality] ?? s.quality : 'Quality ?'} · adaptive ${onOff(r ? r.adaptive : null)} · half rate ${onOff(s.halfRate)}`,
    s.drawCalls === null ? '' : `${s.drawCalls} draw calls · ${count(s.triangles ?? 0)} triangles`,
    `GPU ${s.gpu ? shortGpu(s.gpu) : 'not known yet'}`,
    `Window ${s.window.w}×${s.window.h} at ${+s.window.dpr.toFixed(2)}× pixels`,
    `${s.input.name}${padMake(s.input.label)}${s.input.dating ? ` · ${s.input.dating}` : ''}`,
    s.pad ? `Pad press ${padPress(s.pad)}, polls ${pollText(s.pad)}` : '',
  ];
}

/** "Xbox Wireless Controller" reads as ", Xbox" after "Controller 1"; the copy keeps the whole label. */
function padMake(label: string): string {
  const make = label.replace(/\s*(wireless\s+)?(controller|gamepad)$/i, '').trim();
  return make ? `, ${make}` : '';
}

/** The clipboard copy: the same numbers, unrounded where it helps, plus the browser. */
export function perfReport(s: PerfSample, userAgent: string, when: string): string {
  const f = s.frames;
  const r = s.render;
  const lines = [
    `Ace Run performance, ${when}`,
    f.n ? `Frames: ${f.fps.toFixed(1)} fps, p50 ${ms(f.p50)}, p95 ${ms(f.p95)}, over the last second (${f.n} frames)` : 'Frames: none measured yet',
    `GPU work: ${s.gpuMs ? `p50 ${ms(s.gpuMs.p50)}, p95 ${ms(s.gpuMs.p95)}` : 'no timer'}`,
    r
      ? `Render: ${r.w}x${r.h} of ${r.maxW}x${r.maxH}, scale ${r.scale === null ? 'unknown' : r.scale.toFixed(2)}, adaptive ${onOff(r.adaptive)}, half rate ${onOff(s.halfRate)}`
      : 'Render: renderer not started',
    `Quality: ${s.quality ?? 'unknown'}; ${s.drawCalls === null ? 'draw calls unknown' : `${s.drawCalls} draw calls, ${s.triangles ?? 0} triangles`}`,
    `GPU: ${s.gpu ?? 'unknown'}`,
    `Window: ${s.window.w}x${s.window.h} CSS px, device pixel ratio ${s.window.dpr}, screen ${s.window.screenW}x${s.window.screenH}`,
    `Input: ${s.input.name}${s.input.label ? ` (${s.input.label})` : ''}, presses dated by ${s.input.dating ?? 'unknown'}`,
    `Pad timing: ${s.pad ? `press dated ${padPress(s.pad)}, polling interval ${pollText(s.pad)}` : 'no pad'}`,
    `Browser: ${userAgent}`,
  ];
  return lines.join('\n');
}

/* ───────────── Reading the renderer and input, guarded ───────────── */

type Loose = Record<string, unknown>;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
/** A field that may be a value or a getter. */
const val = (o: Loose | null | undefined, k: string): unknown => {
  const v = o?.[k];
  if (typeof v !== 'function') return v;
  try {
    return (v as () => unknown).call(o);
  } catch {
    return undefined;
  }
};

/**
 * The GPU's own name, through WEBGL_debug_renderer_info on the game canvas's existing context.
 * Called only once the renderer exists: asking an empty canvas would create a context of our own.
 */
function gpuFromCanvas(canvas: HTMLCanvasElement | null): string | null {
  if (!canvas) return null;
  try {
    const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return str(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  } catch {
    return null;
  }
}

/**
 * How a device's presses are dated: a pad's own `dating` (src/input/devices.ts), in words. The
 * keyboard and mouse have no such field; their presses carry the browser's event times.
 */
function datingOf(dev: Loose | null): string | null {
  if (!dev) return null;
  const said = str(val(dev, 'dating'));
  if (said) return said;
  return dev.kind === 'kbm' ? 'event times' : null;
}

export interface PerfOverlay {
  readonly on: boolean;
  set(on: boolean, save?: boolean): void;
  /** Called with each frame's requestAnimationFrame time. */
  frame(now: number): void;
  setRenderer(gr: GameRenderer, canvas: HTMLCanvasElement | null): void;
  /** Called after any change of on or off. */
  onChange: (() => void) | null;
  /** The text Copy puts on the clipboard. */
  report(): string;
}

export function createPerfOverlay(root: HTMLElement, input: InputManager, quality: () => string): PerfOverlay {
  let on = false;
  let el: HTMLElement | null = null;
  let lines: HTMLElement[] = [];
  let copyBtn: HTMLButtonElement | null = null;
  let copiedUntil = 0;
  let gr: GameRenderer | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let gpu: string | null = null;

  const ring = new Float64Array(RING);
  const scratch = new Float64Array(RING);
  let ringCount = 0;
  let ringNext = 0;
  let lastT = -1;
  let nextRefresh = 0;
  const win = { w: 0, h: 0, dpr: 1, screenW: 0, screenH: 0 };
  const onResize = (): void => {
    win.w = window.innerWidth;
    win.h = window.innerHeight;
    win.dpr = window.devicePixelRatio || 1;
    win.screenW = window.screen?.width ?? 0;
    win.screenH = window.screen?.height ?? 0;
  };

  function build(): HTMLElement {
    const panel = h('aside', 'perf');
    panel.setAttribute('aria-label', 'Performance');
    copyBtn = h('button', 'perf__copy', 'Copy');
    copyBtn.type = 'button';
    copyBtn.tabIndex = -1;
    // The click is the overlay's alone: on the canvas it would also be a swing.
    copyBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    copyBtn.addEventListener('click', () => {
      copyBtn?.blur();
      void copy();
    });
    const head = h('div', 'perf__head', h('span', 'perf__title', 'Performance'), copyBtn);
    lines = [];
    for (let i = 0; i < PERF_LINES; i++) lines.push(h('div', 'perf__line'));
    panel.append(head, h('div', 'perf__lines', ...lines));
    root.append(panel);
    return panel;
  }

  async function copy(): Promise<void> {
    const text = api.report();
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // Older browsers, or a page without clipboard permission: the selection route.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
    }
    if (copyBtn) setText(copyBtn, ok ? 'Copied.' : 'Copy failed.');
    copiedUntil = performance.now() + 1500;
  }

  function sample(): PerfSample {
    const frames = summarizeFrames(ring, ringCount, ringNext, WINDOW_MS, scratch);
    const g = gr as unknown as Loose | null;
    let render: PerfSample['render'] = null;
    let q: string | null = quality();
    let halfRate: boolean | null = null;
    let gpuMs: PerfSample['gpuMs'] = null;
    let drawCalls: number | null = null;
    let triangles: number | null = null;
    if (g) {
      // AceRenderer.stats() (src/render/renderer.ts), read field by field: any may be missing.
      const st = (val(g, 'stats') as Loose | undefined) ?? null;
      const info = (val(g, 'info') as Loose | undefined) ?? null;
      const ad = (st?.adaptive as Loose | undefined) ?? null;
      const w = num(st?.renderWidth) ?? num(st?.width);
      const hh = num(st?.renderHeight) ?? num(st?.height);
      if (w !== null && hh !== null) {
        render = {
          w,
          h: hh,
          maxW: num(st?.width) ?? w,
          maxH: num(st?.height) ?? hh,
          scale: num(st?.renderScale) ?? num(ad?.scale),
          adaptive: bool(ad?.on),
        };
      }
      q = str(st?.quality) ?? q;
      halfRate = bool(st?.halfRate);
      const gm = (st?.gpuMs as Loose | null | undefined) ?? null;
      const g50 = num(gm?.p50);
      const g95 = num(gm?.p95);
      gpuMs = g50 !== null && g95 !== null ? { p50: g50, p95: g95 } : null;
      drawCalls = num(st?.drawCalls) ?? num(info?.drawCalls);
      triangles = num(st?.triangles) ?? num(info?.triangles);
      gpu ??= str(st?.gpu) ?? str(val(g, 'gpu')) ?? gpuFromCanvas(canvas);
    }
    let id: DeviceId = 'kbm';
    let dev: Loose | null = null;
    try {
      id = input.lastActive();
      dev = input.device(id) as unknown as Loose;
    } catch {
      // An input stub: the keyboard, undated.
    }
    const kbm = id === 'kbm';
    const name = kbm ? 'Keyboard and mouse' : `Controller ${Number(id.slice(3)) + 1}`;
    let pad: PerfSample['pad'] = null;
    try {
      const p = kbm ? null : padInfo(input, id);
      if (p) pad = { stampMovesAlone: p.stampMovesAlone, last: p.lastPress?.by ?? null, intervalMs: p.intervalMs };
    } catch {
      // An input stub says nothing about it.
    }
    return {
      frames,
      render,
      quality: q,
      halfRate,
      gpuMs,
      drawCalls,
      triangles,
      gpu,
      window: win,
      // A pad's label names its make; the keyboard's says nothing its name does not.
      input: { name, label: kbm ? '' : str(dev?.label) ?? '', dating: datingOf(dev) },
      pad,
    };
  }

  function refresh(now: number): void {
    const text = perfLines(sample());
    for (let i = 0; i < lines.length; i++) {
      setText(lines[i], text[i] ?? '');
      setShown(lines[i], !!text[i]);
    }
    if (copyBtn && copiedUntil && now > copiedUntil) {
      copiedUntil = 0;
      setText(copyBtn, 'Copy');
    }
  }

  const api: PerfOverlay = {
    get on() {
      return on;
    },
    onChange: null,
    set(next: boolean, save = true) {
      if (save) saveJSON(PERF_KEY, { on: next });
      if (next === on) return;
      on = next;
      if (on) {
        el ??= build();
        el.hidden = false;
        window.addEventListener('resize', onResize);
        onResize();
        ringCount = ringNext = 0;
        lastT = -1;
        nextRefresh = 0;
      } else {
        if (el) el.hidden = true;
        window.removeEventListener('resize', onResize);
      }
      api.onChange?.();
    },
    frame(now: number) {
      if (!on) return;
      if (lastT >= 0) {
        const iv = now - lastT;
        if (iv > 0 && iv < OUTLIER_MS) {
          ring[ringNext] = iv;
          ringNext = (ringNext + 1) % RING;
          if (ringCount < RING) ringCount++;
        }
      }
      lastT = now;
      if (now < nextRefresh) return;
      nextRefresh = now + REFRESH_MS;
      refresh(now);
    },
    setRenderer(next, c) {
      gr = next;
      canvas = c;
    },
    report() {
      return perfReport(sample(), navigator.userAgent, new Date().toISOString());
    },
  };

  // Saved choice first; the address wins for this visit without changing what is saved.
  const saved = loadJSON<{ on?: unknown } | null>(PERF_KEY, null);
  const param = new URLSearchParams(location.search).get('perf');
  const start = param === '1' ? true : param === '0' ? false : saved?.on === true;
  if (start) api.set(true, false);

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'F3' || e.repeat) return;
    // F3 is the browser's Find next; here it is the overlay.
    e.preventDefault();
    api.set(!on);
  });
  return api;
}
