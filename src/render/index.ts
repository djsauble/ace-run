/** Public render API. Each export lives in its owner's file, except createGameRenderer below. */
import type { GameRenderer, Settings } from '../core/types';
import { gameHumanStats, preloadHumans, setGameHumanRenderer } from './human/game';
import { createGameRenderer as createAceGameRenderer } from './renderer';

/**
 * The game renderer, ready for golfers. The game always creates the renderer before any golfer and
 * createCharacter is synchronous, so the MakeHuman asset and its fitted meshes load here, beside the
 * renderer: every golfer built afterwards is a MakeHuman one (unless `?bodies=first`).
 */
export async function createGameRenderer(canvas: HTMLCanvasElement, settings: Settings): Promise<GameRenderer> {
  const [gr] = await Promise.all([createAceGameRenderer(canvas, settings), preloadHumans()]);
  setGameHumanRenderer(gr);
  if (import.meta.env.DEV && typeof window !== 'undefined') {
    // Dev only: lets tools read renderer.info and golfer build figures from a running round.
    (window as unknown as { __aceRender?: unknown }).__aceRender = { renderer: gr, humans: gameHumanStats };
  }
  return gr;
}

export { buildHoleView } from './holeView';
export { createDiscView } from './props';
export { createCharacter, renderPortrait } from './character';
export { createCameraDirector } from './camera';
export { createFlightFx } from './fx';
