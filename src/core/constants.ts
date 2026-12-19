import type { ShotType, SurfaceProps, SurfaceType, ThemeId, ThrowStyle } from './types';

export const TITLE = 'Ace Run';

export const GRAVITY = 9.81;
/** kg/m³ at sea level. */
export const AIR_DENSITY = 1.2;

export const CIRCLE1_M = 10;
export const CIRCLE2_M = 20;

/** Raster codes: the index of each surface is its value in HoleGrid.surface. Order matches the SurfaceType union. */
export const SURFACE_TYPES = [
  'tee', 'fairway', 'green', 'rough', 'deepRough', 'forestFloor',
  'dirt', 'sand', 'rock', 'path', 'water',
] as const satisfies readonly SurfaceType[];

export function surfaceCode(s: SurfaceType): number {
  return SURFACE_TYPES.indexOf(s);
}

/** Basket geometry in meters, measured from the ground at the pole. */
export const BASKET = {
  poleRadius: 0.022,
  trayRimHeight: 0.82,
  trayRadius: 0.33,
  trayDepth: 0.19,
  chainTopHeight: 1.33,
  chainTopRadius: 0.27,
  chainBottomHeight: 0.70,
  chainBottomRadius: 0.06,
  innerChainTopRadius: 0.17,
  bandBottom: 1.33,
  bandTop: 1.44,
  bandRadius: 0.28,
} as const;

/** Release height (m) for a 1.8 m golfer. Scale by golfer height. */
export const RELEASE_HEIGHT: Record<ThrowStyle | 'putt', number> = {
  backhand: 1.0,
  forehand: 0.95,
  tomahawk: 2.0,
  thumber: 2.0,
  putt: 1.05,
};

/** Reference golfer height for RELEASE_HEIGHT. */
export const RELEASE_HEIGHT_REF_M = 1.8;

export interface ThrowTiming {
  /** Duration of the forward motion (s). */
  forwardS: number;
  /** Fraction of the forward motion at which the disc leaves the hand. */
  releaseT: number;
}

/** Keyed by shot type, plus 'overhand' for tomahawk and thumber throws. */
export const THROW_TIMING: Record<ShotType | 'overhand', ThrowTiming> = {
  drive: { forwardS: 0.42, releaseT: 0.62 },
  roller: { forwardS: 0.42, releaseT: 0.62 },
  approach: { forwardS: 0.36, releaseT: 0.60 },
  putt: { forwardS: 0.30, releaseT: 0.55 },
  overhand: { forwardS: 0.40, releaseT: 0.60 },
};

export function throwTiming(style: ThrowStyle, shot: ShotType): ThrowTiming {
  if ((style === 'tomahawk' || style === 'thumber') && shot !== 'putt') return THROW_TIMING.overhand;
  return THROW_TIMING[shot];
}

export const PLAYER_COLORS = ['#32CD32', '#F2A541', '#5AB1F2', '#E86A92'] as const;

export const SURFACE_PROPS: Record<SurfaceType, SurfaceProps> = {
  tee: { label: 'Tee', friction: 0.55, restitution: 0.35, drag: 0.25, liePower: 1.0, lieError: 1.0 },
  fairway: { label: 'Fairway', friction: 0.45, restitution: 0.25, drag: 0.15, liePower: 1.0, lieError: 1.0 },
  green: { label: 'Green', friction: 0.42, restitution: 0.22, drag: 0.15, liePower: 1.0, lieError: 1.0 },
  rough: { label: 'Rough', friction: 0.55, restitution: 0.15, drag: 1.2, liePower: 0.93, lieError: 1.18 },
  deepRough: { label: 'Deep rough', friction: 0.6, restitution: 0.1, drag: 2.0, liePower: 0.86, lieError: 1.35 },
  forestFloor: { label: 'Forest floor', friction: 0.5, restitution: 0.18, drag: 0.9, liePower: 0.92, lieError: 1.2 },
  dirt: { label: 'Dirt', friction: 0.6, restitution: 0.38, drag: 0.2, liePower: 0.97, lieError: 1.08 },
  sand: { label: 'Sand', friction: 0.7, restitution: 0.05, drag: 3.0, liePower: 0.88, lieError: 1.25 },
  rock: { label: 'Rock', friction: 0.45, restitution: 0.5, drag: 0.15, liePower: 0.95, lieError: 1.15 },
  path: { label: 'Path', friction: 0.55, restitution: 0.42, drag: 0.2, liePower: 1.0, lieError: 1.0 },
  water: { label: 'Water', friction: 0.9, restitution: 0.0, drag: 8.0, liePower: 1.0, lieError: 1.0 },
};

/**
 * Where a theme's ground plays differently from the table. The oak grove's lanes and the ground
 * round its baskets are field grass cut rough, not a lawn: a disc bites and stops where a lawn
 * would let it skip and slide, though the lie is as clean. Its rough is the same grass a little
 * longer, an easier lie than a links or forest rough.
 */
export const THEME_SURFACE_PROPS: Partial<Record<ThemeId, Partial<Record<SurfaceType, SurfaceProps>>>> = {
  savanna: {
    fairway: { ...SURFACE_PROPS.fairway, friction: 0.52, restitution: 0.17, drag: 0.55 },
    green: { ...SURFACE_PROPS.green, friction: 0.52, restitution: 0.17, drag: 0.55 },
    rough: { ...SURFACE_PROPS.rough, drag: 1.0, liePower: 0.96, lieError: 1.1 },
  },
};

/** A surface's properties on a theme's ground. */
export function surfaceProps(theme: ThemeId, surface: SurfaceType): SurfaceProps {
  return THEME_SURFACE_PROPS[theme]?.[surface] ?? SURFACE_PROPS[surface];
}

/** Gimme distance and pickup limit defaults (section 18). */
export const DEFAULT_GIMME_M = 3;
export const DEFAULT_MAX_OVER_PAR = 4;
