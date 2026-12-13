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

export const windTuning: WindTuning = {
  gustSpeedSd: 0,
  gustHeadingSdDeg: 0,
  throwGustScale: 1,
};
