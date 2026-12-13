/**
 * One real throw from plain inputs: computeRelease, the throw's own wind field, and simulateThrow.
 * The preview worker runs it at the release press; the director runs the same function itself when
 * the worker's answer is late. Same code and same inputs give the same flight on either thread.
 */
import type { HoleWorld, ThrowResult } from '../../core/types';
import { discById, golferById } from '../../data';
import { computeRelease, createWindField, simulateThrow } from '../../physics';
import type { ThrowJob } from './previewProtocol';

export function simulateThrowJob(world: HoleWorld, job: Omit<ThrowJob, 'kind' | 'id'>): ThrowResult {
  const disc = discById(job.discId);
  const release = computeRelease({
    golfer: golferById(job.golferId), disc, setup: job.setup, swing: job.swing, lie: job.lie, difficulty: job.difficulty, seed: job.seed,
  });
  const wind = createWindField(job.wind.state, world, job.wind.seed, job.wind.scale);
  return simulateThrow(world, wind, disc, release, { seed: job.seed });
}
