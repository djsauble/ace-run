/**
 * The hole world per renderer, shared between the camera director and the flight effects.
 * The director's setHole() registers it so ground markers can hug the terrain without the app
 * having to hand the world to the effects separately.
 */
import type { GameRenderer, HoleWorld } from '../../core/types';

const worlds = new WeakMap<GameRenderer, HoleWorld | null>();
const listeners = new WeakMap<GameRenderer, Set<(w: HoleWorld | null) => void>>();

export function registerWorld(gr: GameRenderer, world: HoleWorld | null): void {
  worlds.set(gr, world);
  for (const cb of listeners.get(gr) ?? []) cb(world);
}

export function registeredWorld(gr: GameRenderer): HoleWorld | null {
  return worlds.get(gr) ?? null;
}

export function onWorldChange(gr: GameRenderer, cb: (w: HoleWorld | null) => void): () => void {
  let set = listeners.get(gr);
  if (!set) listeners.set(gr, (set = new Set()));
  set.add(cb);
  return () => set.delete(cb);
}
