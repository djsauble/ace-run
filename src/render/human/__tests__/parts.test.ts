import { describe, expect, it } from 'vitest';
import { bi } from '../../character/rig';
import { applyHide } from '../parts/hide';
import { CLOTHING_PARTS, PARTS } from '../parts/index';
import { composeLayers, LAYER_STAGES, type SkinLayer } from '../parts/layers';
import { lbsShare } from '../parts/skinned';

const layer = (name: string, stage: SkinLayer['stage']): SkinLayer => ({ name, stage, main: '' });

describe('skin layers', () => {
  it('composite in the fixed stage order, stable within a stage', () => {
    const c = composeLayers([layer('shoesA', 'shoes'), layer('clothesA', 'clothes'), layer('faceA', 'face'), layer('sockA', 'socks'), layer('hairA', 'hair'), layer('hairB', 'hair'), layer('stubA', 'stubble')]);
    expect(c.key).toBe('faceA,hairA,hairB,stubA,sockA,clothesA,shoesA');
    expect(c.calls.indexOf('faceA(')).toBeLessThan(c.calls.indexOf('hairA('));
    expect(LAYER_STAGES).toEqual(['face', 'hair', 'stubble', 'socks', 'clothes', 'shoes']);
  });

  it('reject clashing names and uniforms', () => {
    expect(() => composeLayers([layer('a', 'hair'), layer('a', 'face')])).toThrow();
    expect(() => composeLayers([layer('not-glsl', 'hair')])).toThrow();
    expect(() => composeLayers([layer('huShared', 'hair')])).toThrow();
    const u = { value: 1 };
    expect(() => composeLayers([{ ...layer('a', 'hair'), uniforms: { x: u } }, { ...layer('b', 'face'), uniforms: { x: u } }])).toThrow();
  });
});

describe('hiding', () => {
  it('drops masked triangles from every part, keeps the rest in order', () => {
    const index = Uint16Array.from([0, 1, 2, 1, 2, 3, 2, 3, 4]);
    expect(applyHide(index, [undefined])).toBe(index);
    const out = applyHide(index, [Uint8Array.from([0, 1, 0]), Uint8Array.from([0, 0, 0])]);
    expect([...out]).toEqual([0, 1, 2, 2, 3, 4]);
  });
});

describe('parts', () => {
  it('has one builder per part, and bare skips only clothing', () => {
    expect(PARTS.map((p) => p.name)).toEqual(['face', 'hair', 'facialHair', 'clothes', 'shoes', 'headwear', 'eyewear']);
    expect([...CLOTHING_PARTS].sort()).toEqual(['clothes', 'shoes']);
  });

  it('mixes linear blending in at the shoulder girdle only, as the body does', () => {
    expect(lbsShare([bi('clavicle_R'), bi('spine3'), 0, 0], [0.3, 0.7, 0, 0], 0)).toBeCloseTo(0.6);
    expect(lbsShare([bi('upperarm_L'), 0, 0, 0], [1, 0, 0, 0], 0)).toBe(1);
    expect(lbsShare([bi('spine3'), bi('neck'), 0, 0], [0.5, 0.5, 0, 0], 0)).toBe(0);
  });
});
