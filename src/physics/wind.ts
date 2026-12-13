/**
 * Wind (DESIGN §5, §9). A day's wind is a WindState; the field spreads it over the hole. Speed
 * follows a power law with height, drops near the ground and in shelter (world.exposure), and
 * gusts vary smoothly in time and space. Gust cells ride downwind with the mean flow.
 * `sample` runs every few milliseconds of every simulated throw, so it allocates nothing.
 */
import { createNoise2D } from '../core/noise';
import { createRng, hashSeed } from '../core/rng';
import type { HoleWorld, Vec3, WindField, WindPresetId, WindState } from '../core/types';
import { WIND_PRESETS } from '../data/wind';

/** Field shape. Physics, not balance: the balance pass scales wind through the presets and difficulty. */
export const WIND_PARAMS = {
  /** WindState.speed is measured at this height over open ground (m). */
  refHeight: 10,
  /** Power-law exponent over open ground, plus this much more in full shelter. */
  alphaOpen: 0.14,
  alphaShelter: 0.16,
  /** Below this height (m) the profile stops falling. */
  minHeight: 0.4,
  /** Fraction of the open-ground speed left in full shelter (exposure 0). */
  shelterFloor: 0.2,
  /** Shelter fades out between these heights (m), above the trees. */
  shelterFadeLow: 18,
  shelterFadeHigh: 40,
  /** At gust 1: speed swings by about this fraction, and direction by about this many radians. */
  gustSpeed: 0.45,
  gustDirection: 0.3,
  /** Gust cells are about this long (m) and change over about this many seconds. */
  gustLength: 35,
  gustPeriod: 5,
};

/** A day's wind: speed within the preset range at 10 m, any direction. */
export function rollWind(preset: WindPresetId, seed: number): WindState {
  const p = WIND_PRESETS[preset];
  const rng = createRng(hashSeed('wind', preset, seed));
  const speed = rng.range(p.speed[0], p.speed[1]);
  const heading = rng.range(-Math.PI, Math.PI);
  return { heading, speed, gust: p.gust };
}

/**
 * Wind over one hole. `scale` multiplies everything (difficulty.windScale). The field's `state`
 * reports the scaled speed, so a HUD or caddie reading it sees what the disc will feel.
 */
export function createWindField(state: WindState, world: HoleWorld, seed: number, scale = 1): WindField {
  const P = WIND_PARAMS;
  const k = Math.max(0, scale);
  const scaled: WindState = { heading: state.heading, speed: state.speed * k, gust: state.gust };
  const U = state.speed * k;
  if (!(U > 0)) return still(scaled);

  const exposure = Math.min(1, Math.max(0, world.exposure));
  const alpha = P.alphaOpen + P.alphaShelter * (1 - exposure);
  const shelter = P.shelterFloor + (1 - P.shelterFloor) * exposure;
  const invRef = 1 / P.refHeight;
  const dirX = Math.sin(state.heading);
  const dirZ = -Math.cos(state.heading);
  const gust = Math.min(1, Math.max(0, state.gust));
  const gS = P.gustSpeed * gust;
  const gD = P.gustDirection * gust;
  const invLen = 1 / P.gustLength;
  const invPer = 1 / P.gustPeriod;
  // Gust cells drift downwind at the unscaled mean speed, so `scale` stays a pure multiplier.
  const driftX = dirX * state.speed;
  const driftZ = dirZ * state.speed;
  const base = hashSeed('windField', seed);
  const nSpeed = createNoise2D(hashSeed(base, 'speed'));
  const nDir = createNoise2D(hashSeed(base, 'dir'));
  const nTime = createNoise2D(hashSeed(base, 'time'));
  const fade0 = P.shelterFadeLow;
  const fadeSpan = P.shelterFadeHigh - P.shelterFadeLow;

  return {
    state: scaled,
    sample(x: number, y: number, z: number, t: number, out: Vec3): Vec3 {
      let h = y - world.heightAt(x, z);
      if (h < P.minHeight) h = P.minHeight;
      let s = Math.pow(h * invRef, alpha);
      if (shelter < 1) {
        let f = (h - fade0) / fadeSpan;
        f = f <= 0 ? 0 : f >= 1 ? 1 : f * f * (3 - 2 * f);
        s *= shelter + (1 - shelter) * f;
      }
      if (gust > 0) {
        const ax = (x - driftX * t) * invLen;
        const az = (z - driftZ * t) * invLen;
        const tt = t * invPer;
        const m = 1 + gS * (0.6 * nSpeed(ax, az) + 0.4 * nTime(tt, 0.37));
        const d = gD * (0.6 * nDir(ax + 17.1, az - 3.3) + 0.4 * nTime(tt, 9.71));
        // Small-angle turn of the mean direction keeps this free of trig per sample.
        const sp = U * s * m;
        const c = 1 - 0.5 * d * d;
        out.x = sp * (dirX * c - dirZ * d);
        out.y = 0;
        out.z = sp * (dirZ * c + dirX * d);
        return out;
      }
      out.x = U * s * dirX;
      out.y = 0;
      out.z = U * s * dirZ;
      return out;
    },
  };
}

/** Still air. Shared by previews when the wind is off. */
export const STILL_AIR: WindField = still({ heading: 0, speed: 0, gust: 0 });

function still(state: WindState): WindField {
  return {
    state,
    sample(_x: number, _y: number, _z: number, _t: number, out: Vec3): Vec3 {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      return out;
    },
  };
}
