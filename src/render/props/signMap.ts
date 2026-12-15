/**
 * The tee sign's face and the hole map on it (tee.ts), as numbers only, so the preview worker can
 * paint the map's ground for the same framing (holeMapGround) while the main thread builds the rest.
 */
import type { HoleMapOptions } from '../../course/holemap';

export const SIGN_W = 900;
export const SIGN_H = 600;

/** The map's panel on the face: left, top, width, height (px). */
export const SIGN_PANEL = { x: 420, y: 40, w: SIGN_W - 420 - 40, h: SIGN_H - 80 } as const;

/** drawHoleMap's options for the pro tee's sign. */
export const SIGN_MAP: HoleMapOptions = {
  x: SIGN_PANEL.x + 6,
  y: SIGN_PANEL.y + 6,
  width: SIGN_PANEL.w - 12,
  height: SIGN_PANEL.h - 12,
  tee: 'pro',
  showScale: false,
  padding: 10,
};
