/**
 * Graphics quality tiers (DESIGN §11) as data. The renderer applies the pipeline fields itself:
 * pixel ratio, shadows, AO, bloom, SMAA, MSAA, and anisotropy. The content fields (grass,
 * tree detail, water) are for the terrain and props owners to read, through
 * `AceRenderer.quality()` and `AceRenderer.onQualityChange()`.
 */
import type { GraphicsQuality } from '../core/types';

export interface ShadowQuality {
  /** Number of sun shadow cascades, 1..4. */
  cascades: number;
  /** Texels per side of each cascade. */
  mapSize: number;
  /** Shadows end this far from the camera (m). */
  distance: number;
  /** PCF filter radius in texels. */
  radius: number;
}

export interface QualitySettings {
  id: GraphicsQuality;
  label: string;
  /** Device pixels per CSS pixel are capped here, then scaled by Settings.resolutionScale. */
  pixelRatioCap: number;
  shadows: ShadowQuality;
  /** Ambient occlusion (GTAO). 'half' runs at half the render resolution. */
  ao: 'off' | 'half' | 'full';
  bloom: boolean;
  /** Post-process anti-aliasing. */
  smaa: boolean;
  /** Hardware multisampling on the HDR scene target. 0 is off. Makes alphaToCoverage work. */
  msaa: number;
  /** Grass blade instances near the camera. Read by render-terrain. */
  grassBlades: number;
  /** Trees closer than this draw at full detail (m). Read by render-props. */
  treeFullDetailM: number;
  /** Water reflection. 'sky' samples the environment; 'planar' renders a mirror at `size` px. Read by render-terrain. */
  water: { reflection: 'sky' | 'planar'; size: number };
  /** Max anisotropic filtering for ground textures. Clamped to the GPU limit by the asset loader. */
  anisotropy: number;
}

export const QUALITY_ORDER: readonly GraphicsQuality[] = ['low', 'medium', 'high', 'ultra'];

export const QUALITY: Readonly<Record<GraphicsQuality, Readonly<QualitySettings>>> = {
  low: {
    id: 'low',
    label: 'Low',
    pixelRatioCap: 1,
    shadows: { cascades: 1, mapSize: 1024, distance: 90, radius: 1.5 },
    ao: 'off',
    bloom: false,
    smaa: true,
    msaa: 0,
    grassBlades: 0,
    treeFullDetailM: 30,
    water: { reflection: 'sky', size: 0 },
    anisotropy: 2,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    pixelRatioCap: 1.25,
    shadows: { cascades: 2, mapSize: 1536, distance: 160, radius: 1.5 },
    ao: 'off',
    bloom: true,
    smaa: true,
    msaa: 0,
    grassBlades: 20000,
    treeFullDetailM: 50,
    water: { reflection: 'sky', size: 0 },
    anisotropy: 4,
  },
  high: {
    id: 'high',
    label: 'High',
    pixelRatioCap: 1.5,
    shadows: { cascades: 3, mapSize: 2048, distance: 250, radius: 1.5 },
    ao: 'half',
    bloom: true,
    smaa: true,
    msaa: 0,
    grassBlades: 60000,
    treeFullDetailM: 80,
    water: { reflection: 'planar', size: 512 },
    anisotropy: 8,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    pixelRatioCap: 2,
    shadows: { cascades: 4, mapSize: 2048, distance: 320, radius: 1.5 },
    ao: 'full',
    bloom: true,
    smaa: true,
    msaa: 4,
    grassBlades: 120000,
    treeFullDetailM: 120,
    water: { reflection: 'planar', size: 1024 },
    anisotropy: 16,
  },
};

export function qualitySettings(q: GraphicsQuality): Readonly<QualitySettings> {
  return QUALITY[q] ?? QUALITY.high;
}

/** Pixel ratio for a tier: the device ratio capped by the tier, times the user's resolution scale (0.5..1). */
export function effectivePixelRatio(devicePixelRatio: number, q: GraphicsQuality, resolutionScale: number): number {
  const scale = Math.min(1, Math.max(0.5, Number.isFinite(resolutionScale) ? resolutionScale : 1));
  return Math.min(devicePixelRatio || 1, qualitySettings(q).pixelRatioCap) * scale;
}
