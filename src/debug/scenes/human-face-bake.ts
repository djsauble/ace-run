/**
 * Computes every photo face from scratch (bakes off) and hands the results to tools/bake-faces.mjs
 * through window.__FACE_BAKES__: per golfer the bake key, the solved fit, and the warped photo's
 * unpremultiplied pixels (base64). The page shows each warped photo on gray, to look at.
 *
 *   /?scene=human-face-bake            every golfer with appearance.face
 *   /?scene=human-face-bake&ids=marcus
 */
import type { DebugScene, GolferDef } from '../../core/types';
import { GOLFERS } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { FACE_BAKE_FORMAT, FACE_BAKE_JSON, FACE_BAKE_PNG, FACE_BAKE_SOURCES, faceBakeKey, setFaceBakes } from '../../render/human/face-bake';
import { faceReport } from '../../render/human/parts/face';
import type { PartBuilder, PartContext } from '../../render/human/parts/types';
import { createHumanView } from '../../render/human/view';

declare global {
  interface Window {
    __FACE_BAKES__?: unknown;
  }
}

function base64(bytes: Uint8ClampedArray): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}

const scene: DebugScene = async ({ root, params, ready }) => {
  setFaceBakes(false);
  const asset = await loadHumanAsset();
  const want = params.get('ids')?.split(',').filter(Boolean);
  const defs: GolferDef[] = GOLFERS.filter((g) => g.appearance.face && (!want || want.includes(g.id)));
  const golfers: Record<string, unknown> = {};
  Object.assign(root.style, { background: '#808080', display: 'flex', flexWrap: 'wrap', gap: '8px', alignContent: 'flex-start' });
  for (const def of defs) {
    let ctx: PartContext | null = null;
    const grab: PartBuilder = (c) => {
      ctx = c;
      return { dispose() {} };
    };
    const view = createHumanView(asset, def, { debugParts: [grab] });
    await view.ready;
    const rep = ctx ? faceReport(ctx) : undefined;
    if (!rep?.fit || !rep.uv) throw new Error(`no photo face computed for ${def.id}`);
    const { uv } = rep;
    golfers[def.id] = {
      photoUrl: def.appearance.face!.url,
      buildMs: view.buildMs,
      faceMs: rep.ms,
      bake: {
        format: FACE_BAKE_FORMAT,
        key: faceBakeKey(def, asset),
        fit: rep.fit,
        photo: { file: FACE_BAKE_PNG, width: uv.width, height: uv.height, box: uv.box, coverage: rep.coverage, grain: rep.grain, mouthOpen: uv.mouthOpen ?? 0, lipScale: uv.lipScale ?? 1 },
      },
      rgba: base64(uv.rgba),
    };
    const fig = document.createElement('figure');
    Object.assign(fig.style, { margin: '0', font: '13px Georgia, serif', color: '#FAF9F6' });
    Object.assign(uv.canvas.style, { height: '300px', display: 'block' });
    fig.append(uv.canvas, Object.assign(document.createElement('figcaption'), { textContent: `${def.id} ${uv.width}x${uv.height}` }));
    root.appendChild(fig);
    view.dispose();
  }
  window.__FACE_BAKES__ = { files: [FACE_BAKE_JSON, FACE_BAKE_PNG], sources: FACE_BAKE_SOURCES, golfers };
  ready();
};

export default scene;
