import { afterEach, describe, expect, it } from 'vitest';
import { SURFACE_PROPS } from '../../core/constants';
import type { GolferDef } from '../../core/types';
import { GOLFERS } from '../../data/golfers';
import { makeTestWorld } from '../../testing/worlds';
import { lieTuning, type LieTuning } from '../../tuning/lie';
import { makeLie, makeLieWith } from '../lie';

function golferWith(scramble: number): GolferDef {
  const g = GOLFERS[0];
  return { ...g, attributes: { ...g.attributes, scramble } };
}

const NO_SCRAMBLE = golferWith(40);
const MAX_SCRAMBLE = golferWith(99);
/** Grade (rise per meter) of a plane tilted this many degrees. */
const grade = (deg: number) => Math.tan((deg * Math.PI) / 180);

describe('makeLie', () => {
  afterEach(() => {
    lieTuning.surfaceOverrides = {};
  });

  it('reads position, distance, elevation, and circles', () => {
    const w = makeTestWorld({ slope: { heading: 0, grade: 0.1 } });
    const lie = makeLie(w, 0, -90, false, NO_SCRAMBLE);
    expect(lie.position.x).toBe(0);
    expect(lie.position.z).toBe(-90);
    expect(lie.position.y).toBeCloseTo(9, 6);
    expect(lie.distanceToBasket).toBeCloseTo(10, 9);
    expect(lie.elevationToBasket).toBeCloseTo(1, 6);
    expect(lie.inCircle1).toBe(true);
    expect(lie.inCircle2).toBe(true);
    expect(makeLie(w, 0, -89.99, false, NO_SCRAMBLE).inCircle1).toBe(false);
    expect(makeLie(w, 0, -80, false, NO_SCRAMBLE).inCircle2).toBe(true);
    expect(makeLie(w, 0, -79.99, false, NO_SCRAMBLE).inCircle2).toBe(false);
  });

  it('is clean on the tee, fairway, and green, even on a slope next to a trunk', () => {
    const w = makeTestWorld({
      slope: { heading: 1, grade: grade(20) },
      greenRadius: 9,
      trees: [{ x: 0.5, z: -50, trunkRadius: 0.3 }, { x: 0.5, z: -95, trunkRadius: 0.3 }, { x: 0.5, z: 0, trunkRadius: 0.3 }],
    });
    for (const [z, onTee, surface] of [[0, true, 'tee'], [-50, false, 'fairway'], [-95, false, 'green']] as const) {
      const lie = makeLie(w, 0, z, onTee, NO_SCRAMBLE);
      expect(lie.surface).toBe(surface);
      expect(lie.onTee).toBe(onTee);
      expect(lie.powerFactor).toBe(1);
      expect(lie.errorFactor).toBe(1);
      expect(lie.slopeDeg).toBeCloseTo(20, 3);
      expect(lie.obstruction).toBeGreaterThan(0.7);
    }
  });

  it('starts from SURFACE_PROPS for rough lies', () => {
    const w = makeTestWorld({ surface: 'rough' });
    const lie = makeLie(w, 5, -50, false, NO_SCRAMBLE);
    expect(lie.surface).toBe('rough');
    expect(lie.powerFactor).toBeCloseTo(SURFACE_PROPS.rough.liePower, 9);
    expect(lie.errorFactor).toBeCloseTo(SURFACE_PROPS.rough.lieError, 9);
    expect(lie.obstruction).toBe(0);
    expect(lie.slopeDeg).toBeCloseTo(0, 6);
  });

  it('adds up to 15% error from slope, capped at 20 degrees', () => {
    const at = (deg: number) => makeLie(makeTestWorld({ surface: 'sand', slope: { heading: 0, grade: grade(deg) } }), 5, -50, false, NO_SCRAMBLE);
    const e = SURFACE_PROPS.sand.lieError;
    expect(at(10).slopeDeg).toBeCloseTo(10, 3);
    expect(at(10).errorFactor).toBeCloseTo(e * 1.075, 4);
    expect(at(20).errorFactor).toBeCloseTo(e * 1.15, 4);
    expect(at(35).errorFactor).toBeCloseTo(e * 1.15, 4);
    expect(at(20).powerFactor).toBeCloseTo(SURFACE_PROPS.sand.liePower, 9);
  });

  it('costs up to 20% power for a trunk within a meter', () => {
    const p = SURFACE_PROPS.forestFloor.liePower;
    const lieNear = (gap: number) => {
      const w = makeTestWorld({ surface: 'forestFloor', trees: [{ x: 10 + 0.3 + gap, z: -50, trunkRadius: 0.3 }] });
      return makeLie(w, 10, -50, false, NO_SCRAMBLE);
    };
    expect(lieNear(0).obstruction).toBeCloseTo(1, 6);
    expect(lieNear(0).powerFactor).toBeCloseTo(p * 0.8, 6);
    expect(lieNear(0.5).obstruction).toBeCloseTo(0.5, 6);
    expect(lieNear(0.5).powerFactor).toBeCloseTo(p * 0.9, 6);
    expect(lieNear(1.2).obstruction).toBe(0);
    expect(lieNear(1.2).powerFactor).toBeCloseTo(p, 9);
    // Trunks cost power, not accuracy.
    expect(lieNear(0).errorFactor).toBeCloseTo(SURFACE_PROPS.forestFloor.lieError, 9);
  });

  it('lets scramble 99 remove 60% of the penalty, scaling from 40', () => {
    const w = makeTestWorld({ surface: 'deepRough' });
    const { liePower, lieError } = SURFACE_PROPS.deepRough;
    const hi = makeLie(w, 5, -50, false, MAX_SCRAMBLE);
    expect(hi.powerFactor).toBeCloseTo(1 - (1 - liePower) * 0.4, 9);
    expect(hi.errorFactor).toBeCloseTo(1 + (lieError - 1) * 0.4, 9);
    const mid = makeLie(w, 5, -50, false, golferWith(69.5));
    expect(mid.powerFactor).toBeCloseTo(1 - (1 - liePower) * 0.7, 9);
    const low = makeLie(w, 5, -50, false, golferWith(20));
    expect(low.powerFactor).toBeCloseTo(liePower, 9);
  });

  it('applies surfaceOverrides on top of SURFACE_PROPS', () => {
    const w = makeTestWorld({ surface: 'rough' });
    const tuning: LieTuning = { ...lieTuning, surfaceOverrides: { rough: { liePower: 0.5 } } };
    const lie = makeLieWith(w, 5, -50, false, NO_SCRAMBLE, tuning);
    expect(lie.powerFactor).toBeCloseTo(0.5, 9);
    expect(lie.errorFactor).toBeCloseTo(SURFACE_PROPS.rough.lieError, 9);

    // The live tuning object is what makeLie reads, so the balance pass can retune it in place.
    lieTuning.surfaceOverrides = { rough: { lieError: 2 } };
    expect(makeLie(w, 5, -50, false, NO_SCRAMBLE).errorFactor).toBeCloseTo(2, 9);
  });

  it('uses the tee surface whenever the lie is on the tee', () => {
    const w = makeTestWorld({ surface: 'rough' });
    const lie = makeLie(w, 0, 0, true, NO_SCRAMBLE);
    expect(lie.surface).toBe('tee');
    expect(lie.distanceToBasket).toBeCloseTo(100, 9);
  });
});
