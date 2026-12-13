/**
 * Sound (DESIGN §16). Every effect and the ambience are built from Web Audio nodes and code-rendered
 * partials; there are no samples. The soundtrack is the one exception: recorded CC0 tracks, streamed.
 */
import type { AudioEngine, Settings } from '../core/types';
import { createAudioEngine, DEFAULT_MUSIC_VOLUME } from './engine';

/** While paused the music setting is scaled by this, about 9 dB down: the pause softens it, never cuts it. */
export const PAUSED_MUSIC = 0.6;

export function createAudio(): AudioEngine {
  // A seed per visit, so each session's first round opens on a different track. Only the shuffle reads it.
  return createAudioEngine({ musicSeed: Date.now() % 0x7fffffff });
}

/** The music level to pass to setVolumes. */
export function musicLevel(settings: Settings, paused = false): number {
  const v = settings.musicVolume ?? DEFAULT_MUSIC_VOLUME;
  return paused ? v * PAUSED_MUSIC : v;
}

export { createAudioEngine, DEFAULT_MUSIC_VOLUME, MAX_VOICES, MUSIC_LEVEL, type AudioEngineDebug, type AudioEngineOptions, type AudioStats } from './engine';
export { MUSIC_TRACKS, type MusicTrack } from './playlist';
export type { MusicStats } from './music';
export { analyzeSound, spectrogram, type SoundMetrics } from './analysis';
