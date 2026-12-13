/**
 * The soundtrack, written by tools/fetch-music.mjs from assets/manifests/music.json. Do not edit by
 * hand: change the manifest and run `npm run music`. Every track is CC0; see
 * public/assets/credits/music.md. `gain` brings each track to -20 LUFS; `outS` is where
 * the crossfade to the next track begins.
 */
import type { MusicScene } from '../core/types';

export interface MusicTrack {
  id: string;
  scene: MusicScene;
  /** Path inside public/. */
  file: string;
  title: string;
  artist: string;
  /** Linear gain to the common loudness. */
  gain: number;
  durationS: number;
  outS: number;
}

export const MUSIC_TRACKS: readonly MusicTrack[] = [
  { id: 'ville-aux-ponts', scene: 'menu', file: 'assets/music/ville-aux-ponts.m4a', title: 'La ville aux ponts suspendus', artist: 'Komiku', gain: 0.8834, durationS: 246.49, outS: 242.49 },
  { id: 'chill-out-theme', scene: 'round', file: 'assets/music/chill-out-theme.m4a', title: 'Chill Out Theme', artist: 'Komiku', gain: 0.9983, durationS: 185.22, outS: 178 },
  { id: 'down-the-river', scene: 'round', file: 'assets/music/down-the-river.m4a', title: 'Down the river', artist: 'Komiku', gain: 0.7861, durationS: 110.72, outS: 103 },
  { id: 'vintage-hawaii', scene: 'round', file: 'assets/music/vintage-hawaii.m4a', title: 'vintage hawaii', artist: 'Tarush Singhal', gain: 0.665, durationS: 113.38, outS: 109.38 },
  { id: 'happy-lofi-day', scene: 'round', file: 'assets/music/happy-lofi-day.m4a', title: 'happy lofi day', artist: 'Tarush Singhal', gain: 0.6489, durationS: 116.4, outS: 112.4 },
  { id: 'joy-ride', scene: 'round', file: 'assets/music/joy-ride.m4a', title: 'Joy Ride', artist: 'Pro Sensory (Alex McCulloch)', gain: 0.6435, durationS: 90.67, outS: 86.67 },
];
