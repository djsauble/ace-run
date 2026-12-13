import type { Settings } from './types';

const PREFIX = 'ace-run:';

/**
 * Null in Node, in private modes that throw on access, or anywhere storage is missing.
 * Checks `window` first because recent Node ships a half-working localStorage global that warns when touched.
 */
function store(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadJSON<T>(key: string, fallback: T): T {
  const s = store();
  if (!s) return fallback;
  try {
    const raw = s.getItem(PREFIX + key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function saveJSON(key: string, value: unknown): void {
  const s = store();
  if (!s) return;
  try {
    s.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Quota or privacy mode. Settings are a convenience, not a contract.
  }
}

export function defaultSettings(): Settings {
  return {
    units: 'ft',
    graphics: 'high',
    resolutionScale: 1,
    adaptiveResolution: true,
    masterVolume: 0.8,
    sfxVolume: 0.8,
    ambienceVolume: 0.6,
    musicVolume: 0.5,
    rumble: true,
    cameraShake: true,
    showTrail: true,
    fastPlay: false,
  };
}
