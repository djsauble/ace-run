import type { DebugContext, DebugScene } from '../core/types';

// Lazy, one chunk per scene, so a broken scene or module cannot break another.
const SCENES = import.meta.glob<{ default: DebugScene }>('./scenes/*.ts');

export function debugSceneNames(): string[] {
  return Object.keys(SCENES).map((k) => k.slice('./scenes/'.length, -'.ts'.length)).sort();
}

export async function runDebugScene(name: string): Promise<void> {
  window.__READY__ = false;
  window.addEventListener('error', (e) => fail(e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => fail(e.reason));

  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const root = document.getElementById('ui') as HTMLElement;
  const ctx: DebugContext = {
    canvas,
    root,
    params: new URLSearchParams(location.search),
    ready: () => {
      window.__READY__ = true;
    },
  };

  try {
    const load = SCENES[`./scenes/${name}.ts`];
    if (!load) throw new Error(`No debug scene named "${name}". Known: ${debugSceneNames().join(', ')}.`);
    const mod = await load();
    if (typeof mod.default !== 'function') throw new Error(`Debug scene "${name}" has no default export.`);
    await mod.default(ctx);
  } catch (err) {
    fail(err);
  }
}

export function fail(err: unknown): void {
  const message = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
  // Keep the first error; later ones are usually fallout.
  if (window.__ERROR__ === undefined) window.__ERROR__ = message.split('\n')[0];
  console.error(err);
  showError(message);
}

function showError(message: string): void {
  const el = document.createElement('pre');
  el.setAttribute('role', 'alert');
  el.textContent = message;
  Object.assign(el.style, {
    position: 'fixed',
    left: '16px',
    right: '16px',
    top: '16px',
    margin: '0',
    padding: '16px',
    background: '#343231',
    color: '#FAF9F6',
    borderLeft: '6px solid #32CD32',
    font: '14px/1.4 ui-monospace, Menlo, monospace',
    whiteSpace: 'pre-wrap',
    zIndex: '1000',
  });
  (document.getElementById('ui') ?? document.body).appendChild(el);
}
