/**
 * Shared prop textures from the asset loader, counted per renderer so a hole view can free them
 * on dispose without pulling them from under another view that still draws with them.
 */
import type { AceRenderer } from '../renderer';
import type { TextureSet } from '../assets';

const counts = new WeakMap<AceRenderer, Map<string, number>>();

export interface SetRef {
  value: Promise<TextureSet>;
  release(): void;
}

const SET_FILES = ['_albedo.jpg', '_normal.jpg', '_rough.jpg'];

/** Albedo, normal, and roughness for `props/<name>`. */
export function acquireSet(ace: AceRenderer, base: string): SetRef {
  let m = counts.get(ace);
  if (!m) counts.set(ace, (m = new Map()));
  m.set(base, (m.get(base) ?? 0) + 1);
  let released = false;
  return {
    value: ace.assets.textureSet(base),
    release() {
      if (released) return;
      released = true;
      const n = (m.get(base) ?? 1) - 1;
      if (n > 0) {
        m.set(base, n);
        return;
      }
      m.delete(base);
      ace.assets.releaseTexture(base + SET_FILES[0], true);
      ace.assets.releaseTexture(base + SET_FILES[1], false);
      ace.assets.releaseTexture(base + SET_FILES[2], false);
    },
  };
}

/** Load a set, or null when it is missing, so a prop can fall back to a plain color. */
export async function trySet(ref: SetRef): Promise<TextureSet | null> {
  try {
    return await ref.value;
  } catch (err) {
    console.warn('Props: texture set missing, using plain color.', err);
    return null;
  }
}
