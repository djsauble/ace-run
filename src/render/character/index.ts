import type { CharacterView, GameRenderer, GolferDef } from '../../core/types';
import { createGameHuman } from '../human/game';
import { createCharacterView, type CharacterHandle } from './character';
import { renderPortrait as portrait } from './portrait';

/**
 * A golfer for the game. MakeHuman bodies (src/render/human) once their asset has loaded, which
 * createGameRenderer and preloadHumans() see to; the first renderer's otherwise, or with
 * `?bodies=first` in the URL.
 */
export function createCharacter(def: GolferDef): CharacterView {
  return createGameHuman(def) ?? createCharacterView(def);
}

export async function renderPortrait(gr: GameRenderer, def: GolferDef, size: number): Promise<string> {
  return portrait(gr, def, size);
}

/** Resolves when the character's face texture (photo or painted) is ready. Safe on any CharacterView. */
export function whenCharacterReady(view: CharacterView): Promise<void> {
  return (view as Partial<CharacterHandle>).ready ?? Promise.resolve();
}

export { createCharacterView, modelReleasePoint, type CharacterHandle } from './character';
export { syntheticPhoto } from './face';
export { firstBodiesForced, humansLoaded, preloadHumans } from '../human/game';
