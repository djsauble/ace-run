/**
 * Which wind a lie reads and which wind a throw flies (DESIGN §8, §9, §19). Pure, so the bot
 * harness (src/ai/harness.ts) plays the same winds as the director.
 *
 * Players can read the steady wind, so the caddie, previews, and the HUD see it with gusts off.
 * Nobody can read the next gust, so each real throw flies its own: the wind shifts and swells a
 * little as the disc leaves the hand, and the field's own gusts ride on top. Gust strength, the
 * preset's gust times the numbers in TUNING.wind, is what wind costs a player who reads it well.
 */
import { degToRad } from '../../core/math';
import { createRng, hashSeed } from '../../core/rng';
import type { WindState } from '../../core/types';
import { TUNING } from '../../tuning';

/** The wind a player can read: the hole's wind with gusts off. */
export function steadyWind(state: WindState): WindState {
  return { heading: state.heading, speed: state.speed, gust: 0 };
}

/** The wind one real throw flies. Deterministic for a seed. */
export function throwWind(state: WindState, seed: number): WindState {
  const t = TUNING.wind;
  const g = Math.max(0, state.gust);
  const rng = createRng(hashSeed(seed, 'throwGust'));
  const gSpeed = rng.gauss();
  const gHeading = rng.gauss();
  return {
    heading: state.heading + degToRad(t.gustHeadingSdDeg) * g * gHeading,
    speed: state.speed * Math.max(0, 1 + t.gustSpeedSd * g * gSpeed),
    gust: Math.min(1, g * t.throwGustScale),
  };
}
