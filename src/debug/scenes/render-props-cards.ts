/**
 * Leaf card textures after recoloring, edge fill, and mip building, on a gray backdrop.
 *
 *   /?scene=render-props-cards&mip=0
 *
 * Params: mip=<level> to see how a level keeps its coverage, alpha=1 to show the alpha test cut.
 */
import type { DebugScene, SpeciesId } from '../../core/types';
import { fernMips, leafMips, type MipLevel } from '../../render/props/foliage';
import { loadEzTree } from '../../render/props/trees';
import { SPECIES_LOOK } from '../../render/props/treeSpecies';

const scene: DebugScene = async ({ root, params, ready }) => {
  const ez = await loadEzTree();
  const mip = Number(params.get('mip') ?? 0);
  const cut = params.get('alpha') === '1';
  const wrap = document.createElement('div');
  Object.assign(wrap.style, { position: 'absolute', inset: '0', display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '8px', background: '#8a8a84', alignContent: 'flex-start' });
  root.replaceChildren(wrap);
  const add = (name: string, mips: MipLevel[]) => {
    const m = mips[Math.min(mip, mips.length - 1)];
    const c = document.createElement('canvas');
    c.width = m.width;
    c.height = m.height;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(m.width, m.height);
    for (let y = 0; y < m.height; y++) {
      for (let x = 0; x < m.width; x++) {
        const s = ((m.height - 1 - y) * m.width + x) * 4;
        const d = (y * m.width + x) * 4;
        img.data[d] = m.data[s];
        img.data[d + 1] = m.data[s + 1];
        img.data[d + 2] = m.data[s + 2];
        img.data[d + 3] = cut ? (m.data[s + 3] >= 128 ? 255 : 0) : m.data[s + 3];
      }
    }
    ctx.putImageData(img, 0, 0);
    Object.assign(c.style, { width: '200px', height: '200px', imageRendering: 'pixelated' });
    const box = document.createElement('figure');
    Object.assign(box.style, { margin: '0', color: '#fff', font: '12px ui-monospace, Menlo, monospace' });
    const cap = document.createElement('figcaption');
    cap.textContent = name;
    box.append(c, cap);
    wrap.appendChild(box);
  };
  for (const sp of Object.keys(SPECIES_LOOK) as SpeciesId[]) {
    const look = SPECIES_LOOK[sp].leaf;
    if (look) add(`${sp} (${look.source})`, await leafMips(ez, look));
  }
  add('fern', fernMips());
  ready();
};

export default scene;
