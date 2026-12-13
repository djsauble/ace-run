/**
 * Synthesized sound (DESIGN §16). Every sound is built from Web Audio nodes and code-rendered
 * partials; there are no samples.
 */
import type { AudioEngine } from '../core/types';
import { createAudioEngine } from './engine';

export function createAudio(): AudioEngine {
  return createAudioEngine();
}

export { createAudioEngine, MAX_VOICES, type AudioEngineDebug, type AudioEngineOptions, type AudioStats } from './engine';
export { analyzeSound, spectrogram, type SoundMetrics } from './analysis';
