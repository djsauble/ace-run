/**
 * All eight menu portraits from renderPortrait, through a stand-in GameRenderer that only offers
 * snapshot. `&size=` sets the portrait size (default 256). `&photo=test` adds a ninth with a photo face.
 */
import type { DebugScene, GolferDef } from '../../core/types';
import { GOLFERS, golferById } from '../../data/golfers';
import { renderPortrait } from '../../render/character';
import { syntheticPhoto } from '../../render/character/face';
import { createStudio, stubGameRenderer } from '../../render/character/studio';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createStudio(canvas);
  canvas.style.display = 'none';
  const gr = stubGameRenderer(studio);
  const size = Number(params.get('size') ?? '256');
  const defs: GolferDef[] = [...GOLFERS];
  if (params.get('photo') === 'test') {
    const p = syntheticPhoto(false);
    const base = golferById('bo');
    defs.push({ ...base, id: 'photo-test', name: 'Photo Test', custom: true, appearance: { ...base.appearance, headwear: { style: 'none', color: '#000000', accent: '#000000' }, hair: { style: 'short', color: '#2B1C14' }, face: p.face } });
  }
  const grid = document.createElement('div');
  Object.assign(grid.style, {
    position: 'absolute', inset: '0', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)',
    gap: '12px', padding: '16px', background: '#FAF9F6', alignContent: 'start', overflow: 'hidden',
  });
  root.appendChild(grid);
  const t0 = performance.now();
  for (const def of defs) {
    const url = await renderPortrait(gr, def, size);
    const card = document.createElement('figure');
    Object.assign(card.style, { margin: '0', display: 'flex', flexDirection: 'column', alignItems: 'center' });
    const img = document.createElement('img');
    img.src = url;
    Object.assign(img.style, { width: '220px', height: '220px', border: '2px solid #343231' });
    const cap = document.createElement('figcaption');
    cap.textContent = `${def.name}`;
    Object.assign(cap.style, { font: '15px "Iowan Old Style", Palatino, Georgia, serif', color: '#343231', marginTop: '4px' });
    card.append(img, cap);
    grid.appendChild(card);
  }
  await Promise.all([...grid.querySelectorAll('img')].map((i) => i.decode().catch(() => undefined)));
  const note = document.createElement('div');
  note.textContent = `${defs.length} portraits in ${Math.round(performance.now() - t0)} ms`;
  Object.assign(note.style, { position: 'absolute', right: '16px', bottom: '12px', font: '14px Georgia, serif', color: '#343231' });
  root.appendChild(note);
  ready();
};

export default scene;
