import { caddieTuning } from './caddie';
import { lieTuning } from './lie';
import { puttTuning } from './putt';
import { swingTuning } from './swing';
import { throwTuning } from './throw';
import { windTuning } from './wind';

export type { CaddieTuning } from './caddie';
export type { LieTuning, ReliefTuning } from './lie';
export type { PuttTuning } from './putt';
export type { SwingTuning } from './swing';
export type { ThrowTuning } from './throw';
export type { WindTuning } from './wind';

/** Every tunable gameplay number. The balance pass edits only the files behind this. */
export const TUNING = {
  throw: throwTuning,
  putt: puttTuning,
  swing: swingTuning,
  lie: lieTuning,
  caddie: caddieTuning,
  wind: windTuning,
};
