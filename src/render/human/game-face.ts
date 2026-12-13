/**
 * Photo faces warped into UV space (parts/face-photo.ts), kept for the page's life per golfer look.
 * The warp costs most of a second of main-thread time per friend and depends only on the GolferDef
 * (the fitted head is built from it deterministically), so a second round, a portrait, or a debug
 * scene with the same friend reuses the canvas. Each view still makes and frees its own texture.
 */
import type { GolferDef } from '../../core/types';
import type { UvPhoto } from './parts/face-photo';

const MAX = 12;
const cache = new Map<string, UvPhoto>();

function keyOf(def: GolferDef): string {
  return `${def.id}|${JSON.stringify(def.appearance)}`;
}

/** The cached photo for this golfer's look, or `make()` once and remember it. */
export function cachedUvPhoto(def: GolferDef, make: () => UvPhoto): UvPhoto {
  const k = keyOf(def);
  let hit = cache.get(k);
  if (!hit) {
    hit = make();
    cache.set(k, hit);
    if (cache.size > MAX) cache.delete(cache.keys().next().value!);
  }
  return hit;
}
