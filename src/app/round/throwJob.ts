/**
 * Simulations from plain inputs, shared by the preview worker and the director. One real throw:
 * computeRelease, the throw's own wind field, and simulateThrow; the preview worker runs it at the
 * release press, and the director runs the same function itself when the worker's answer is late.
 * And the power tick's search, which the worker runs whole and the director, without a worker, one
 * simulation a frame. Same code and same inputs give the same answer on either thread.
 */
import type { DiscDef, GolferDef, HoleWorld, LieInfo, ShotSetup, ThrowResult, WindField } from '../../core/types';
import { discById, golferById } from '../../data';
import { computeRelease, createWindField, simulateThrow } from '../../physics';
import { PuttPowerSearch } from '../../physics/putt';
import { RangeSearch, type PowerSearch } from '../../physics/solvePower';
import type { SolveSpec, ThrowJob } from './previewProtocol';

export function simulateThrowJob(world: HoleWorld, job: Omit<ThrowJob, 'kind' | 'id'>): ThrowResult {
  const disc = discById(job.discId);
  const release = computeRelease({
    golfer: golferById(job.golferId), disc, setup: job.setup, swing: job.swing, lie: job.lie, difficulty: job.difficulty, seed: job.seed,
  });
  const wind = createWindField(job.wind.state, world, job.wind.seed, job.wind.scale);
  return simulateThrow(world, wind, disc, release, { seed: job.seed });
}

/** The tick's search for a setup, in the caddie's wind. */
export function tickSearch(
  world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, setup: ShotSetup, lie: LieInfo, spec: Pick<SolveSpec, 'mode' | 'range' | 'hint'>,
): PowerSearch {
  return spec.mode === 'putt'
    ? new PuttPowerSearch(world, wind, golfer, disc, lie, setup, spec.hint)
    : new RangeSearch(world, wind, golfer, disc, setup, lie, spec.range, spec.hint);
}
