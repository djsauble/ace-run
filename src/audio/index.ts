/**
 * Sound (DESIGN §16). Every effect and the ambience are built from Web Audio nodes and code-rendered
 * partials; there are no samples. The soundtrack is the one exception: recorded CC0 tracks, streamed.
 */
import type { AudioEngine, Settings } from '../core/types';
import { createAudioEngine, DEFAULT_MUSIC_VOLUME, type AudioEngineDebug } from './engine';
import { registerWallSounds } from './walls';

declare global {
  interface Window {
    /** Debug handle: the game's audio engine, for tools/audio-capture.mjs. */
    __aceAudio?: AudioEngineDebug;
  }
}

/** While paused the music setting is scaled by this, about 9 dB down: the pause softens it, never cuts it. */
export const PAUSED_MUSIC = 0.6;

export function createAudio(): AudioEngine {
  registerWallSounds();
  // A seed per visit, so each session's first round opens on a different track. Only the shuffle reads it.
  const engine = createAudioEngine({ musicSeed: Date.now() % 0x7fffffff });
  // Opening the AudioContext blocks the page for 100 to 200 ms the first time. Done in idle time
  // after boot, that lands behind the title or the loading bar, not on the first press, which on a
  // quick-start round is a swing. The context opens suspended; the first press resumes it.
  if (typeof window !== 'undefined') {
    window.__aceAudio = engine;
    const prepare = () => engine.prepare();
    if (typeof requestIdleCallback === 'function') requestIdleCallback(prepare, { timeout: 1500 });
    else setTimeout(prepare, 500);
  }
  return engine;
}

/** The music level to pass to setVolumes. */
export function musicLevel(settings: Settings, paused = false): number {
  const v = settings.musicVolume ?? DEFAULT_MUSIC_VOLUME;
  return paused ? v * PAUSED_MUSIC : v;
}

export { createAudioEngine, DEFAULT_MUSIC_VOLUME, MAX_VOICES, MUSIC_LEVEL, registeredSounds, registerSound, type AudioBus, type AudioDebugHooks, type AudioEngineDebug, type AudioEngineOptions, type AudioStats } from './engine';
export { MUSIC_TRACKS, type MusicTrack } from './playlist';
export { registerWallSounds } from './walls';
export type { MusicStats } from './music';
export { analyzeSound, spectrogram, type SoundMetrics } from './analysis';
