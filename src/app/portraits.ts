/**
 * Menu portraits. Building a 3D golfer costs up to a second of main-thread time, so menus show the
 * pre-rendered image from `def.portrait` (made by `npm run portraits`, or a friend's photo crop).
 * Only a golfer without one falls back to a lazy renderPortrait, cached per golfer.
 */
import type { GameRenderer, GolferDef } from '../core/types';

/** Rendered size of a portrait (px). The setup card shows 104 css px, up to 1.4x zoom on 2x screens. */
export const PORTRAIT_SIZE = 320;

/**
 * The game renderer snapshots at the course's exposure, which is tuned for outdoor HDR light and
 * leaves the studio-lit portrait murky. Portraits want the studio's own exposure of 1.
 */
export function portraitRenderer(gr: GameRenderer): GameRenderer {
  // Duck-typed so menus do not pull the renderer module in at boot.
  const ace = gr as GameRenderer & { snapshotWith?: (...a: [...Parameters<GameRenderer['snapshot']>, { exposure?: number }]) => string };
  const snapshotWith = ace.snapshotWith;
  if (typeof snapshotWith !== 'function') return gr;
  const wrapped: GameRenderer = Object.create(gr);
  wrapped.snapshot = (scene, camera, w, h) => snapshotWith.call(gr, scene, camera, w, h, { exposure: 1 });
  return wrapped;
}

export function createPortraitSource(
  golfers: GolferDef[],
  renderer: () => Promise<GameRenderer>,
): (golferId: string) => Promise<string> {
  const rendered = new Map<string, Promise<string>>();
  return (golferId) => {
    const def = golfers.find((g) => g.id === golferId);
    if (!def) return Promise.reject(new Error(`unknown golfer: ${golferId}`));
    if (def.portrait) return Promise.resolve(def.portrait);
    let p = rendered.get(golferId);
    if (!p) {
      p = (async () => {
        const [{ renderPortrait }, gr] = await Promise.all([import('../render/character'), renderer()]);
        return renderPortrait(portraitRenderer(gr), def, PORTRAIT_SIZE);
      })();
      p.catch(() => rendered.delete(golferId));
      rendered.set(golferId, p);
    }
    return p;
  };
}
