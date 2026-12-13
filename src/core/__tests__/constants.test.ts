import { describe, expect, it } from 'vitest';
import {
  AIR_DENSITY, BASKET, CIRCLE1_M, CIRCLE2_M, GRAVITY, PLAYER_COLORS, RELEASE_HEIGHT, SURFACE_PROPS, SURFACE_TYPES, THROW_TIMING,
  TITLE, surfaceCode, throwTiming,
} from '../constants';

// Fixed by DESIGN §5 and §18. SURFACE_PROPS numbers are tunable by their owners, so only its shape is pinned here.
describe('constants', () => {
  it('scalars', () => {
    expect(TITLE).toBe('Ace Run');
    expect(GRAVITY).toBe(9.81);
    expect(AIR_DENSITY).toBe(1.2);
    expect(CIRCLE1_M).toBe(10);
    expect(CIRCLE2_M).toBe(20);
    expect(PLAYER_COLORS).toEqual(['#32CD32', '#F2A541', '#5AB1F2', '#E86A92']);
  });
  it('SURFACE_TYPES follows the SurfaceType union order, so raster codes are stable', () => {
    expect(SURFACE_TYPES).toEqual([
      'tee', 'fairway', 'green', 'rough', 'deepRough', 'forestFloor', 'dirt', 'sand', 'rock', 'path', 'water',
    ]);
    SURFACE_TYPES.forEach((s, i) => expect(surfaceCode(s)).toBe(i));
    expect(Object.keys(SURFACE_PROPS).sort()).toEqual([...SURFACE_TYPES].sort());
  });
  it('SURFACE_PROPS keeps clean lies clean', () => {
    for (const s of ['tee', 'fairway', 'green'] as const) {
      expect(SURFACE_PROPS[s].liePower).toBe(1);
      expect(SURFACE_PROPS[s].lieError).toBe(1);
    }
  });
  it('BASKET matches section 5', () => {
    expect(BASKET).toEqual({
      poleRadius: 0.022,
      trayRimHeight: 0.82,
      trayRadius: 0.33,
      trayDepth: 0.19,
      chainTopHeight: 1.33,
      chainTopRadius: 0.27,
      chainBottomHeight: 0.7,
      chainBottomRadius: 0.06,
      innerChainTopRadius: 0.17,
      bandBottom: 1.33,
      bandTop: 1.44,
      bandRadius: 0.28,
    });
  });
  it('RELEASE_HEIGHT and THROW_TIMING match section 18', () => {
    expect(RELEASE_HEIGHT).toEqual({ backhand: 1.0, forehand: 0.95, tomahawk: 2.0, thumber: 2.0, putt: 1.05 });
    expect(THROW_TIMING).toEqual({
      drive: { forwardS: 0.42, releaseT: 0.62 },
      roller: { forwardS: 0.42, releaseT: 0.62 },
      approach: { forwardS: 0.36, releaseT: 0.6 },
      putt: { forwardS: 0.3, releaseT: 0.55 },
      overhand: { forwardS: 0.4, releaseT: 0.6 },
    });
    expect(throwTiming('tomahawk', 'drive')).toBe(THROW_TIMING.overhand);
    expect(throwTiming('thumber', 'approach')).toBe(THROW_TIMING.overhand);
    expect(throwTiming('backhand', 'approach')).toBe(THROW_TIMING.approach);
    expect(throwTiming('forehand', 'putt')).toBe(THROW_TIMING.putt);
  });
});
