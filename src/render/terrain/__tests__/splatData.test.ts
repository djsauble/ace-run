import type { DataTexture } from 'three';
import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { buildSplat } from '../splat';
import { splatFromData, splatToData } from '../splatData';

/** Everything about a texture that reaches the GPU or the shader: all but its identity. */
function settings(t: DataTexture): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(t)) {
    if (k === 'uuid' || k === 'id' || k === 'source' || k === '_listeners') continue;
    out[k] = v;
  }
  const img = t.image as { data: ArrayLike<number>; width: number; height: number };
  out.image = { width: img.width, height: img.height, data: Array.from(img.data) };
  return out;
}

describe('the splat made off the main thread', () => {
  it('is the splat the terrain builds, after a trip through postMessage', () => {
    for (const [id, hole] of [['saltgrass-links', 12], ['cedar-hollow', 7], ['foundry-park', 3]] as const) {
      const world = buildHoleWorld(courseById(id), hole);
      const own = buildSplat(world) as unknown as Record<string, unknown>;
      const sent = splatToData(buildSplat(world));
      expect(sent).not.toBeNull();
      const got = splatFromData(structuredClone(sent!.data)) as unknown as Record<string, unknown>;
      expect(Object.keys(got).sort()).toEqual(Object.keys(own).sort());
      for (const k of Object.keys(own)) {
        const a = own[k];
        const b = got[k];
        if (typeof a === 'function') continue;
        if (a && typeof a === 'object') expect(settings(b as DataTexture)).toEqual(settings(a as DataTexture));
        else expect(b).toEqual(a);
      }
    }
  }, 180_000);
});
