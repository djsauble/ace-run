/**
 * Renders roster portraits for tools/make-portraits.mjs, which reads window.__PORTRAITS__ and saves them.
 * `&ids=bo,kofi` picks golfers (default: the eight roster golfers). `&size=` sets the size (default 320).
 * `&renderer=stub` uses the character studio's bare renderer instead of the game's.
 */
import type { DebugScene, GameRenderer, GolferDef } from '../../core/types';
import { defaultSettings } from '../../core/storage';
import { ROSTER } from '../../data/golfers';
import { createGameRenderer } from '../../render';
import { renderPortrait } from '../../render/character';
import { createStudio, stubGameRenderer } from '../../render/character/studio';
import { PORTRAIT_SIZE, portraitRenderer } from '../../app/portraits';

declare global {
  interface Window {
    __PORTRAITS__?: Record<string, string>;
  }
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const size = Number(params.get('size') ?? PORTRAIT_SIZE);
  const ids = (params.get('ids') ?? '').split(',').filter(Boolean);
  const defs: GolferDef[] = ids.length ? ids.map((id) => {
    const g = ROSTER.find((r) => r.id === id);
    if (!g) throw new Error(`no roster golfer ${id}`);
    return g;
  }) : ROSTER;

  let gr: GameRenderer;
  if (params.get('renderer') === 'stub') {
    gr = stubGameRenderer(createStudio(canvas));
  } else {
    gr = portraitRenderer(await createGameRenderer(canvas, defaultSettings()));
  }
  canvas.style.display = 'none';

  const grid = document.createElement('div');
  Object.assign(grid.style, {
    position: 'absolute', inset: '0', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px',
    padding: '16px', background: '#FAF9F6', alignContent: 'start', overflow: 'hidden', pointerEvents: 'auto',
  });
  root.appendChild(grid);

  const out: Record<string, string> = {};
  for (const def of defs) {
    // Portraits come from a renderer without a portrait flag, so drop any stored image first.
    const url = await renderPortrait(gr, { ...def, portrait: undefined }, size);
    out[def.id] = url;
    const fig = document.createElement('figure');
    Object.assign(fig.style, { margin: '0', display: 'flex', flexDirection: 'column', alignItems: 'center' });
    const img = document.createElement('img');
    img.src = url;
    Object.assign(img.style, { width: '240px', height: '240px', border: '2px solid #343231' });
    const cap = document.createElement('figcaption');
    cap.textContent = def.name;
    Object.assign(cap.style, { font: '15px "Iowan Old Style", Palatino, Georgia, serif', color: '#343231', marginTop: '4px' });
    fig.append(img, cap);
    grid.appendChild(fig);
  }
  const imgs = [...grid.querySelectorAll('img')];
  await Promise.all(imgs.map((i) => i.decode()));
  // A shader that failed to compile mid-edit gives a flat image, not an exception.
  imgs.forEach((img, i) => {
    if (isFlat(img)) throw new Error(`portrait of ${defs[i].id} came out flat; was a shader broken mid-edit?`);
  });
  window.__PORTRAITS__ = out;
  ready();
};

function isFlat(img: HTMLImageElement): boolean {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  if (!g) return false;
  g.drawImage(img, 0, 0, 32, 32);
  const px = g.getImageData(0, 0, 32, 32).data;
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < px.length; i += 4) {
    const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    sum += l;
    sq += l * l;
  }
  const n = px.length / 4;
  const sd = Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
  return sd < 6;
}

export default scene;
