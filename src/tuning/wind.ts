/**
 * How wind plays (DESIGN §9, §19). Read by src/app/round/wind.ts, which both the director and the
 * bot harness use. Previews and the caddie fly the steady wind only, since a player can read the
 * wind but not the next gust. Each real throw flies its own gusts, so these numbers, times the
 * preset's gust, set what wind costs.
 */
export interface WindTuning {
  /** Per throw, one sigma of the wind's speed change, as a fraction of its speed, per unit of preset gust. */
  gustSpeedSd: number;
  /** Per throw, one sigma of the wind's direction change (deg) per unit of preset gust. */
  gustHeadingSdDeg: number;
  /** The field's own gusts during a throw, as a multiple of the preset's gust. The field caps gust at 1. */
  throwGustScale: number;
}

// Windy (gust 0.4) swells or drops a throw's wind by 28% and turns it 5 degrees, one sigma: on
// the links that is two to five strokes a round for a casual player, and little in a sheltered
// forest. Turning gusts push drives off the fairway more than swelling ones, so turning stays small.
export const windTuning: WindTuning = {
  gustSpeedSd: 0.7,
  gustHeadingSdDeg: 13,
  throwGustScale: 1,
};
