/**
 * Shared setup for the render-props debug scenes: a renderer under a real sky, a plain ground,
 * a frame loop with hooks, and a small HUD. Debug only; the game never imports this.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  CircleGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  Timer,
  Vector2,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import { SURFACE_TYPES } from '../../core/constants';
import { surfaceColor } from '../../course/holemap';
import type { HoleWorld } from '../../core/types';
import { defaultSettings } from '../../core/storage';
import type { DebugContext, GraphicsQuality, ThemeId, TimeOfDayId, WindState } from '../../core/types';
import { QUALITY_ORDER } from '../quality';
import { createAceRenderer, type AceRenderer } from '../renderer';

export interface PropsScene {
  ace: AceRenderer;
  camera: PerspectiveCamera;
  wind: WindState;
  /** Called every frame before rendering. */
  onFrame(cb: (dt: number, elapsed: number) => void): void;
  frames(n: number): Promise<void>;
  sleep(ms: number): Promise<void>;
  hud(text: string): void;
  label(text: string, x: number, y: number, z: number): void;
  out: Record<string, unknown>;
}

declare global {
  interface Window {
    __PROPS__?: Record<string, unknown>;
  }
}

function pick<T extends string>(v: string | null, options: readonly T[], fallback: T): T {
  return v && (options as readonly string[]).includes(v) ? (v as T) : fallback;
}

export async function setupPropsScene(ctx: DebugContext, defaults: { theme?: ThemeId; time?: TimeOfDayId; ground?: boolean | string } = {}): Promise<PropsScene> {
  const p = ctx.params;
  const theme = pick<ThemeId>(p.get('theme'), ['forest', 'links', 'desert', 'urban', 'highlands'], defaults.theme ?? 'forest');
  const time = pick<TimeOfDayId>(p.get('time'), ['morning', 'midday', 'golden', 'overcast'], defaults.time ?? 'midday');
  const quality = pick<GraphicsQuality>(p.get('quality'), QUALITY_ORDER, 'high');
  const ace = await createAceRenderer(ctx.canvas, { ...defaultSettings(), graphics: quality }, { initialEnvironment: null });
  await ace.setEnvironment(theme, time);
  const out: Record<string, unknown> = { theme, time, quality };
  window.__PROPS__ = out;

  if (defaults.ground !== false) {
    const color = typeof defaults.ground === 'string' ? defaults.ground : theme === 'desert' ? '#9c7a58' : theme === 'links' ? '#7d8a52' : '#4d5a32';
    const ground = new Mesh(new CircleGeometry(700, 64), new MeshStandardMaterial({ color, roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.name = 'debug-ground';
    ace.scene.add(ground);
  }

  const hudEl = document.createElement('pre');
  Object.assign(hudEl.style, {
    position: 'absolute', left: '12px', bottom: '12px', margin: '0', padding: '8px 12px',
    background: 'var(--ink, #343231)', color: 'var(--paper, #FAF9F6)', borderLeft: '4px solid var(--lime, #32CD32)',
    font: '13px/1.35 ui-monospace, Menlo, monospace', whiteSpace: 'pre',
    display: p.get('hud') === '0' ? 'none' : 'block',
  });
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  ctx.root.replaceChildren(labels, hudEl);
  const labelList: { el: HTMLElement; x: number; y: number; z: number }[] = [];

  const wind: WindState = { heading: Number(p.get('windHeading') ?? 1.2), speed: Number(p.get('wind') ?? 4), gust: 0.4 };
  const hooks: ((dt: number, t: number) => void)[] = [];
  const timer = new Timer();
  let frame = 0;
  let elapsed = 0;
  let waiters: { at: number; resolve: () => void }[] = [];
  const proj = new Vector3();
  const loop = (t: number) => {
    timer.update(t);
    const dt = Math.min(0.1, timer.getDelta());
    elapsed += dt;
    for (const h of hooks) h(dt, elapsed);
    ace.render(dt);
    if (labelList.length && p.get('labels') !== '0') {
      const w = ctx.canvas.clientWidth;
      const h = ctx.canvas.clientHeight;
      for (const l of labelList) {
        const pv = proj.set(l.x, l.y, l.z).project(ace.camera);
        l.el.style.left = `${((pv.x + 1) / 2) * w}px`;
        l.el.style.top = `${((1 - pv.y) / 2) * h}px`;
        l.el.style.display = pv.z < 1 ? 'block' : 'none';
      }
    }
    frame++;
    waiters = waiters.filter((wt) => (frame >= wt.at ? (wt.resolve(), false) : true));
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  return {
    ace,
    camera: ace.camera,
    wind,
    out,
    onFrame: (cb) => hooks.push(cb),
    frames: (n) => new Promise<void>((resolve) => waiters.push({ at: frame + n, resolve })),
    sleep: (ms) => new Promise<void>((r) => window.setTimeout(r, ms)),
    hud: (text) => {
      hudEl.textContent = text;
    },
    label(text, x, y, z) {
      const el = document.createElement('div');
      el.textContent = text;
      Object.assign(el.style, {
        position: 'absolute', transform: 'translate(-50%, 0)', padding: '2px 6px',
        background: 'rgba(52,50,49,0.85)', color: '#FAF9F6', font: '12px/1.2 ui-monospace, Menlo, monospace', whiteSpace: 'nowrap',
      });
      labels.appendChild(el);
      labelList.push({ el, x, y, z });
    },
  };
}

/** A plain 1.8 m figure for scale, feet at the origin. */
export function scaleFigure(): Group {
  const g = new Group();
  const mat = new MeshStandardMaterial({ color: '#c8c2b8', roughness: 0.8 });
  const body = new Mesh(new CapsuleGeometry(0.2, 0.95, 4, 12), mat);
  body.position.y = 0.2 + 0.475 + 0.08;
  const head = new Mesh(new SphereGeometry(0.12, 16, 12), mat);
  head.position.y = 1.8 - 0.12;
  for (const m of [body, head]) {
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  g.name = 'scale-figure';
  return g;
}

/**
 * A plain ground for a real HoleWorld: the 1 m height grid tinted by surface, a coarse skirt out to
 * 400 m from heightAt, and flat water. Not the game's terrain; just enough to stand props on.
 */
export function plainGround(world: HoleWorld): { object: Group; dispose(): void } {
  const g = world.grid;
  const root = new Group();
  root.name = 'debug-plain-ground';
  const geos: BufferGeometry[] = [];
  const mats: MeshStandardMaterial[] = [];
  const pos = new Float32Array(g.cols * g.rows * 3);
  const col = new Float32Array(g.cols * g.rows * 3);
  const c = new Color();
  for (let r = 0; r < g.rows; r++) {
    for (let k = 0; k < g.cols; k++) {
      const i = r * g.cols + k;
      pos.set([g.originX + k * g.cell, g.heights[i], g.originZ + r * g.cell], i * 3);
      const [cr, cg, cb] = surfaceColor(world.theme, SURFACE_TYPES[g.surface[i]]);
      c.setRGB(cr / 255, cg / 255, cb / 255, 'srgb');
      col.set([c.r * 0.5, c.g * 0.5, c.b * 0.5], i * 3);
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < g.rows - 1; r++) {
    for (let k = 0; k < g.cols - 1; k++) {
      const a = r * g.cols + k;
      idx.push(a, a + g.cols, a + 1, a + 1, a + g.cols, a + g.cols + 1);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('color', new BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geos.push(geo);
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  mats.push(mat);
  const mesh = new Mesh(geo, mat);
  mesh.receiveShadow = true;
  root.add(mesh);

  // Coarse skirt, dropped a little so it never pokes through the grid.
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const N = 100;
  const span = 900;
  const sp = new Float32Array((N + 1) * (N + 1) * 3);
  const sc = new Float32Array((N + 1) * (N + 1) * 3);
  const [fr, fg, fb] = surfaceColor(world.theme, world.theme === 'forest' ? 'forestFloor' : world.theme === 'links' ? 'deepRough' : 'dirt');
  c.setRGB(fr / 255, fg / 255, fb / 255, 'srgb');
  for (let r = 0; r <= N; r++) {
    for (let k = 0; k <= N; k++) {
      const x = cx - span / 2 + (k / N) * span;
      const z = cz - span / 2 + (r / N) * span;
      const inside = x > b.minX + 2 && x < b.maxX - 2 && z > b.minZ + 2 && z < b.maxZ - 2;
      sp.set([x, world.heightAt(x, z) - (inside ? 0.6 : 0.05), z], (r * (N + 1) + k) * 3);
      sc.set([c.r * 0.5, c.g * 0.5, c.b * 0.5], (r * (N + 1) + k) * 3);
    }
  }
  const sidx: number[] = [];
  for (let r = 0; r < N; r++) {
    for (let k = 0; k < N; k++) {
      const a = r * (N + 1) + k;
      sidx.push(a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2);
    }
  }
  const sgeo = new BufferGeometry();
  sgeo.setAttribute('position', new BufferAttribute(sp, 3));
  sgeo.setAttribute('color', new BufferAttribute(sc, 3));
  sgeo.setIndex(sidx);
  sgeo.computeVertexNormals();
  geos.push(sgeo);
  const skirt = new Mesh(sgeo, mat);
  skirt.receiveShadow = true;
  root.add(skirt);

  const water = new MeshStandardMaterial({ color: '#2f4a52', roughness: 0.08, metalness: 0.2 });
  mats.push(water);
  for (const wb of world.water) {
    const shape = new Shape(wb.polygon.map((p) => new Vector2(p.x, -p.z)));
    const wg = new ShapeGeometry(shape);
    wg.rotateX(-Math.PI / 2);
    wg.translate(0, wb.level, 0);
    geos.push(wg);
    const wm = new Mesh(wg, water);
    wm.receiveShadow = true;
    root.add(wm);
  }
  return {
    object: root,
    dispose() {
      root.removeFromParent();
      for (const x of geos) x.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
