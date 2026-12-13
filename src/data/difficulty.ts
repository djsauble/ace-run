import type { DifficultyDef, DifficultyId } from '../core/types';

export const DIFFICULTIES: Record<DifficultyId, DifficultyDef> = {
  rookie: {
    id: 'rookie', label: 'Rookie',
    blurb: 'A slow meter, a wide sweet spot, and a caddie who does the thinking.',
    meterSpeed: 0.75, sweetSpot: 1.6, errorScale: 0.55, noiseScale: 0.6, windScale: 0.6,
    preview: 'full', puttAssist: 'aimAndLine', caddieAuto: true,
  },
  amateur: {
    id: 'amateur', label: 'Amateur',
    blurb: 'The way the game is meant to play. Full preview, honest wind.',
    meterSpeed: 1.0, sweetSpot: 1.0, errorScale: 1.0, noiseScale: 1.0, windScale: 1.0,
    preview: 'full', puttAssist: 'aimAndLine', caddieAuto: true,
  },
  pro: {
    id: 'pro', label: 'Pro',
    blurb: 'A quicker meter and a preview that ignores the wind. Read it yourself.',
    meterSpeed: 1.2, sweetSpot: 0.75, errorScale: 1.3, noiseScale: 1.15, windScale: 1.0,
    preview: 'noWind', puttAssist: 'line', caddieAuto: true,
  },
  tour: {
    id: 'tour', label: 'Tour',
    blurb: 'A landing ring and nothing else. Every shape is yours to choose.',
    meterSpeed: 1.4, sweetSpot: 0.55, errorScale: 1.6, noiseScale: 1.3, windScale: 1.0,
    preview: 'landing', puttAssist: 'none', caddieAuto: false,
  },
};

export const DEFAULT_DIFFICULTY: DifficultyId = 'amateur';
