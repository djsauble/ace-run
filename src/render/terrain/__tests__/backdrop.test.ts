import { Color, Vector3, type Mesh, type ShaderMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import type { ThemeId, TimeOfDayId } from '../../../core/types';
import { buildHoleWorld, stressCourse } from '../../../course';
import type { AceRenderer } from '../../renderer';
import { createBackdrop, farLandmarks } from '../backdrop';
import { seaOutline } from '../water';

/** Just what the backdrop reads from the renderer. */
function fakeAce(time: TimeOfDayId): AceRenderer {
  return {
    fogColor: (c = new Color()) => c.setRGB(0.4, 0.45, 0.5),
    fogColorToward: (_d: unknown, c = new Color()) => c.setRGB(0.55, 0.5, 0.45),
    sunColor: (c = new Color()) => c.setRGB(1, 0.9, 0.75),
    sunIntensity: () => 5,
    sunDirection: (v = new Vector3()) => v.set(0.4, 0.4, -0.6).normalize(),
    environmentInfo: () => ({ theme: 'urban', time, sky: 'golden', source: 'hdri', exposure: 0.6, sunElevationDeg: 10, sunHeadingDeg: 90, sharpSun: true }),
    exposure: () => 0.6,
    scene: { fog: { density: 0.0008 } },
  } as unknown as AceRenderer;
}

const world = (theme: ThemeId) => buildHoleWorld(stressCourse(theme), 1);

describe('backdrop for the town and the moor', () => {
  for (const theme of ['urban', 'highlands'] as const) {
    it(`draws the ${theme} far world as one mesh at infinity, with no stray values`, () => {
      const w = world(theme);
      const bd = createBackdrop(fakeAce('golden'), w, seaOutline(w));
      expect(bd.object).toHaveLength(1);
      const mesh = bd.object[0] as Mesh;
      expect(mesh.name).toBe('ace-backdrop-far');
      expect(mesh.frustumCulled).toBe(false);
      const mat = mesh.material as ShaderMaterial;
      expect(mat.depthWrite).toBe(false);
      expect(Object.keys(mat.defines)).toEqual([theme === 'urban' ? 'TOWN' : 'MOOR']);
      const g = mesh.geometry;
      for (const name of ['aDir', 'aUV', 'aFace', 'aAlb', 'aWin', 'aRows']) {
        const a = g.getAttribute(name);
        expect(a.count).toBe(g.getAttribute('position').count);
        for (const v of a.array as Float32Array) expect(Number.isFinite(v)).toBe(true);
      }
      const idx = g.index!.array;
      for (let i = 0; i < idx.length; i++) expect(idx[i]).toBeLessThan(g.getAttribute('position').count);
      bd.update();
      bd.dispose();
    });
  }

  it('lights a share of the town’s windows at golden hour and under cloud, none at midday', () => {
    const w = world('urban');
    const share = (time: TimeOfDayId) => {
      const bd = createBackdrop(fakeAce(time), w, null);
      bd.update();
      const v = ((bd.object[0] as Mesh).material as ShaderMaterial).uniforms.uLitShare.value as number;
      bd.dispose();
      return v;
    };
    expect(share('golden')).toBeGreaterThan(0);
    expect(share('overcast')).toBeGreaterThan(0);
    expect(share('midday')).toBe(0);
  });

  it('reads azimuth in its shader only through noise that closes on itself at north', () => {
    for (const theme of ['urban', 'highlands'] as const) {
      const bd = createBackdrop(fakeAce('midday'), world(theme), null);
      const src = ((bd.object[0] as Mesh).material as ShaderMaterial).fragmentShader;
      // vUV.x is degrees round the horizon: 360 and 0 are the same place, so it may only feed
      // aceWN, which takes it as a share of a whole number of cells.
      expect(src.match(/vUV\.x/g)).toHaveLength(1);
      expect(src).toMatch(/vUV\.x \/ 360\.0 \* n/);
      bd.dispose();
    }
  });

  it('stands the far world past the hole’s edge, in the ground’s own haze', () => {
    for (const theme of ['urban', 'highlands'] as const) {
      const w = world(theme);
      const bd = createBackdrop(fakeAce('midday'), w, null);
      bd.update();
      const u = ((bd.object[0] as Mesh).material as ShaderMaterial).uniforms;
      // Nothing far stands inside the hole's bounds, so it never hides the hole's own ground.
      const c = u.uCover.value as { x: number; y: number; z: number; w: number };
      expect(c.x).toBeLessThan(w.bounds.minX);
      expect(c.y).toBeLessThan(w.bounds.minZ);
      expect(c.z).toBeGreaterThan(w.bounds.maxX);
      expect(c.w).toBeGreaterThan(w.bounds.maxZ);
      // A foot takes the ground's haze in full; its eye height is a standing one.
      expect((u.uHazeK.value as { y: number }).y).toBe(1);
      expect((u.uSkirt.value as { y: number }).y).toBeGreaterThan(1);
      expect((u.uFogK.value as { x: number }).x).toBeGreaterThan(0);
      bd.dispose();
    }
  });

  it('stands only the desert’s layers on the ground, the rest at infinity', () => {
    for (const theme of ['forest', 'desert'] as const) {
      const w = world(theme);
      const bd = createBackdrop(fakeAce('midday'), w, null);
      for (const m of bd.object) {
        const mat = (m as Mesh).material as ShaderMaterial;
        expect('STAND' in mat.defines).toBe(theme === 'desert');
      }
      bd.dispose();
    }
  });

  it('names the landmarks only for the themes that have them', () => {
    expect(farLandmarks(world('urban'))?.chimney?.top).toBeGreaterThan(5);
    expect(farLandmarks(world('highlands'))?.lochs).toBeDefined();
    expect(farLandmarks(world('forest'))).toBeNull();
  });
});
