import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GolferDef } from '../../core/types';

/** Load the data modules fresh, so FRIEND_PHOTOS reads the env as it stands now. */
async function load(flag: string | undefined) {
  vi.resetModules();
  if (flag !== undefined) vi.stubEnv('VITE_FRIEND_PHOTOS', flag);
  const friends = await import('../friends');
  const golfers = await import('../golfers');
  return { ...friends, GOLFERS: golfers.GOLFERS };
}

const photoUrls = (gs: GolferDef[]) =>
  gs.flatMap((g) => [g.portrait, g.appearance.face?.url]).filter((u): u is string => !!u);

describe('friend photos switch', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('keeps every face crop and portrait when VITE_FRIEND_PHOTOS is unset', async () => {
    const { FRIEND_PHOTOS, FRIENDS } = await load(undefined);
    expect(FRIEND_PHOTOS).toBe(true);
    for (const g of FRIENDS) {
      expect(g.appearance.face?.url, g.id).toBe(`/golfers/${g.id}/face.jpg`);
      expect(g.portrait, g.id).toBe(`/golfers/${g.id}/portrait.jpg`);
    }
  });

  it('keeps them for any value other than "0"', async () => {
    const { FRIEND_PHOTOS, FRIENDS } = await load('1');
    expect(FRIEND_PHOTOS).toBe(true);
    expect(FRIENDS.every((g) => g.appearance.face && g.portrait)).toBe(true);
  });

  it('drops face and portrait for "0", keeping the four friends and everything else they wear', async () => {
    const on = (await load(undefined)).FRIENDS;
    const { FRIEND_PHOTOS, FRIENDS, GOLFERS } = await load('0');
    expect(FRIEND_PHOTOS).toBe(false);
    expect(FRIENDS.map((g) => g.id)).toEqual(['marcus', 'nathan', 'caleb', 'daniel']);
    FRIENDS.forEach((g, i) => {
      expect('face' in g.appearance, g.id).toBe(false);
      expect('portrait' in g, g.id).toBe(false);
      const { face: _f, ...rest } = on[i].appearance;
      expect(g.appearance, g.id).toEqual(rest);
      expect(g.attributes, g.id).toEqual(on[i].attributes);
    });
    // No friend photo is named anywhere a page could request it.
    expect(photoUrls(FRIENDS)).toEqual([]);
    expect(photoUrls(GOLFERS).filter((u) => u.endsWith('.jpg'))).toEqual([]);
    // The designed roster keeps its rendered portraits.
    expect(GOLFERS.filter((g) => !g.custom).every((g) => g.portrait?.endsWith('.png'))).toBe(true);
  });
});
