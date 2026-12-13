import type { WindPresetId } from '../core/types';

export interface WindPreset {
  id: WindPresetId;
  label: string;
  /** Speed range at 10 m (m/s). */
  speed: [number, number];
  /** 0 steady .. 1 very gusty. */
  gust: number;
}

export const WIND_PRESETS: Record<WindPresetId, WindPreset> = {
  calm: { id: 'calm', label: 'Calm', speed: [0, 1.5], gust: 0.1 },
  breezy: { id: 'breezy', label: 'Breezy', speed: [2, 4.5], gust: 0.3 },
  windy: { id: 'windy', label: 'Windy', speed: [5, 8], gust: 0.4 },
  gusty: { id: 'gusty', label: 'Gusty', speed: [4, 9], gust: 0.9 },
};
