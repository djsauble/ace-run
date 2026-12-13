/**
 * Body plans for every animal, in meters, built in code by rig.ts. Model space: the body's center
 * at the origin, +Z forward, +Y up, +X the animal's left. Colors are sRGB hex. Sizes follow field
 * guides so an animal sits right against a 1.8 m golfer and the trees.
 */

export type V3 = readonly [number, number, number];

/** Which surface a painted vertex is on, for the paint functions. */
export type Part = 'body' | 'neck' | 'head' | 'bill' | 'pouch' | 'wingTop' | 'wingBottom' | 'tail' | 'leg' | 'eye' | 'ear' | 'crest' | 'snout';

/**
 * Paints a vertex. `u` runs along the part (body: rear 0 to front 1; wing: shoulder 0 to tip 1;
 * tail: base 0 to tip 1; neck: base 0 to top 1), `v` across it (wing: leading edge 0 to trailing
 * edge 1; around a loft: 0 at the top, 0.5 at the bottom). `p` is the model-space position.
 */
export type Paint = (part: Part, u: number, v: number, p: V3) => string;

export interface BirdSpec {
  rig: 'bird';
  /** Body loft from the rear of the body (z0) to the breast (z1); full width and height. */
  body: { z0: number; z1: number; w: number; h: number; keel?: number };
  neck: { base: V3; top: V3; r0: number; r1: number };
  /** Head center relative to the neck top, and half sizes. */
  head: { c: V3; r: V3 };
  bill: { len: number; w: number; h: number; droop: number; kind: 'cone' | 'flat' | 'hook' | 'pouch' };
  wing: { shoulder: V3; half: number; root: number; tip: number; wrist: number; sweep: number; tipShape: 'pointed' | 'round' | 'finger'; thick: number };
  tail: { base: V3; len: number; w0: number; w1: number; shape: 'square' | 'wedge' | 'round' | 'point' | 'notch' };
  legs: { hip: V3; len: number; r: number; foot: number; webbed: boolean };
  eye: { r: number; color: string };
  crest?: 'topknot' | 'drakeCurl';
  paint: Paint;
}

export interface MammalSpec {
  rig: 'mammal' | 'lizard';
  /** Body loft from rump (z0) to chest (z1). `hump` lifts the back's middle. */
  body: { z0: number; z1: number; w: number; h: number; hump: number; rumpLift: number };
  /** Spine pivot the front body bends about. */
  spine: V3;
  /** Neck base the head turns about, head center and half sizes, and the snout. */
  head: { neck: V3; c: V3; r: V3; snout: number; snoutR: number };
  ears: { base: V3; len: number; w: number } | null;
  tail: { base: V3; len: number; r0: number; r1: number; r2: number; lift: number };
  /** Leg pivots (left side), lengths, radius, and foot length. */
  legs: { front: V3; frontLen: number; hind: V3; hindLen: number; r: number; foot: number; hindFoot: number; sprawl: number };
  eye: { r: number; color: string };
  paint: Paint;
}

export type Spec = BirdSpec | MammalSpec;

const has = (p: V3, minY: number) => p[1] > minY;

/* ─────────────────────────────── Birds ─────────────────────────────── */

export const PELICAN: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.36, z1: 0.32, w: 0.3, h: 0.28, keel: 0.02 },
  neck: { base: [0, 0.08, 0.26], top: [0, 0.37, 0.31], r0: 0.07, r1: 0.048 },
  head: { c: [0, 0.025, 0.025], r: [0.046, 0.052, 0.078] },
  bill: { len: 0.34, w: 0.062, h: 0.034, droop: 0.012, kind: 'pouch' },
  wing: { shoulder: [0.11, 0.08, 0.12], half: 0.92, root: 0.37, tip: 0.2, wrist: 0.42, sweep: 0.1, tipShape: 'finger', thick: 0.035 },
  tail: { base: [0, 0.035, -0.33], len: 0.15, w0: 0.14, w1: 0.18, shape: 'round' },
  legs: { hip: [0.07, -0.075, -0.02], len: 0.17, r: 0.019, foot: 0.11, webbed: true },
  eye: { r: 0.009, color: '#d8d2c0' },
  paint(part, u, v, p) {
    // Brown pelicans are streaked: a stable hash of position breaks the coverts into feathers.
    const m = Math.sin(p[0] * 173.1 + p[1] * 91.7 + p[2] * 337.3) * 43758.5453;
    const k = m - Math.floor(m);
    switch (part) {
      case 'body':
        // A blackish-brown belly, so the bird reads dark against the sea and sand, not white.
        if (v > 0.3 && v < 0.7) return u > 0.82 ? '#3b322b' : '#2c2723';
        // Flanks and back are body plumage: the folded wing is its own mesh, and a flank painted as a
        // wing still shows when the wings are spread in flight.
        return u < 0.25 ? '#4c453e' : k > 0.5 ? '#72685c' : '#62594e';
      case 'neck':
        // White foreneck; the dark chestnut hindneck of a breeding bird down its back.
        return v > 0.3 && v < 0.7 ? '#f1ece2' : v < 0.17 || v > 0.83 ? '#57361f' : '#e9e2d3';
      case 'head':
        return p[1] > 0.41 ? '#e2cd8a' : '#efe9da';
      case 'bill':
        return u > 0.9 ? '#c96f45' : v > 0.3 && v < 0.7 ? '#7c6f60' : '#9a8b76';
      case 'pouch':
        return '#3d3934';
      case 'wingTop':
        if (u > 0.47) return v < 0.22 ? '#4a433c' : '#211d1a';
        return v < 0.6 ? (k > 0.4 ? '#8f887d' : '#776f64') : '#2c2723';
      case 'wingBottom':
        return v < 0.25 && u < 0.5 ? '#7a7268' : '#2f2a26';
      case 'tail':
        return '#433d37';
      case 'leg':
        return '#2f2e2c';
      default:
        return '#1a1a1a';
    }
  },
};

export const GULL: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.17, z1: 0.13, w: 0.13, h: 0.12 },
  neck: { base: [0, 0.03, 0.105], top: [0, 0.085, 0.15], r0: 0.04, r1: 0.031 },
  head: { c: [0, 0.012, 0.016], r: [0.031, 0.034, 0.044] },
  bill: { len: 0.055, w: 0.013, h: 0.017, droop: 0.006, kind: 'hook' },
  wing: { shoulder: [0.045, 0.035, 0.06], half: 0.63, root: 0.19, tip: 0.04, wrist: 0.42, sweep: 0.15, tipShape: 'pointed', thick: 0.018 },
  tail: { base: [0, 0.018, -0.16], len: 0.12, w0: 0.07, w1: 0.11, shape: 'square' },
  legs: { hip: [0.03, -0.03, -0.01], len: 0.11, r: 0.007, foot: 0.05, webbed: true },
  eye: { r: 0.005, color: '#1a1a1a' },
  paint(part, u, v, p) {
    switch (part) {
      case 'body':
        return v < 0.2 || v > 0.8 ? (u > 0.25 && u < 0.85 && has(p, 0.035) ? '#8b94a0' : '#f2f2f0') : '#f4f4f2';
      case 'neck':
      case 'head':
      case 'tail':
        return '#f4f4f2';
      case 'bill':
        return u > 0.72 && p[1] < 0.115 ? '#d2382a' : '#f0c42f';
      case 'wingTop':
        if (u > 0.8) return u > 0.97 && v > 0.4 ? '#f0f0f0' : '#141414';
        return v > 0.86 ? '#e9e9e9' : '#8b94a0';
      case 'wingBottom':
        return u > 0.84 ? '#3b3b3b' : '#e8e9ea';
      case 'leg':
        return '#e0b3a2';
      default:
        return '#1a1a1a';
    }
  },
};

const CROW_BLACK = '#16171b';

export const CROW: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.12, z1: 0.1, w: 0.095, h: 0.095 },
  neck: { base: [0, 0.025, 0.08], top: [0, 0.06, 0.115], r0: 0.033, r1: 0.028 },
  head: { c: [0, 0.008, 0.012], r: [0.026, 0.028, 0.036] },
  bill: { len: 0.05, w: 0.014, h: 0.019, droop: 0.006, kind: 'cone' },
  wing: { shoulder: [0.035, 0.03, 0.05], half: 0.41, root: 0.16, tip: 0.09, wrist: 0.45, sweep: 0.06, tipShape: 'finger', thick: 0.014 },
  tail: { base: [0, 0.012, -0.11], len: 0.17, w0: 0.045, w1: 0.085, shape: 'round' },
  legs: { hip: [0.022, -0.025, 0], len: 0.085, r: 0.006, foot: 0.04, webbed: false },
  eye: { r: 0.0045, color: '#050505' },
  paint(part) {
    return part === 'bill' || part === 'leg' ? '#0c0c0e' : CROW_BLACK;
  },
};

export const RAVEN: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.16, z1: 0.13, w: 0.125, h: 0.125 },
  neck: { base: [0, 0.032, 0.105], top: [0, 0.08, 0.15], r0: 0.045, r1: 0.038 },
  head: { c: [0, 0.01, 0.016], r: [0.033, 0.036, 0.048] },
  bill: { len: 0.072, w: 0.019, h: 0.028, droop: 0.012, kind: 'cone' },
  wing: { shoulder: [0.045, 0.04, 0.065], half: 0.56, root: 0.22, tip: 0.12, wrist: 0.44, sweep: 0.07, tipShape: 'finger', thick: 0.018 },
  tail: { base: [0, 0.016, -0.15], len: 0.24, w0: 0.06, w1: 0.1, shape: 'wedge' },
  legs: { hip: [0.03, -0.033, 0], len: 0.11, r: 0.008, foot: 0.055, webbed: false },
  eye: { r: 0.0055, color: '#050505' },
  paint(part) {
    return part === 'bill' || part === 'leg' ? '#0c0c0e' : '#141519';
  },
};

export const HAWK: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.14, z1: 0.12, w: 0.12, h: 0.11 },
  neck: { base: [0, 0.03, 0.09], top: [0, 0.06, 0.12], r0: 0.046, r1: 0.039 },
  head: { c: [0, 0.006, 0.016], r: [0.034, 0.034, 0.042] },
  bill: { len: 0.03, w: 0.013, h: 0.019, droop: 0.014, kind: 'hook' },
  wing: { shoulder: [0.05, 0.035, 0.06], half: 0.56, root: 0.3, tip: 0.17, wrist: 0.45, sweep: 0.04, tipShape: 'finger', thick: 0.02 },
  tail: { base: [0, 0.012, -0.13], len: 0.2, w0: 0.07, w1: 0.15, shape: 'round' },
  legs: { hip: [0.03, -0.03, 0.01], len: 0.1, r: 0.009, foot: 0.05, webbed: false },
  eye: { r: 0.006, color: '#2a1a0a' },
  paint(part, u, v, p) {
    switch (part) {
      case 'body':
        if (v > 0.3 && v < 0.7) return u > 0.45 && u < 0.7 ? '#7b5a3c' : '#efe5d2';
        return '#5c4030';
      case 'neck':
        return v > 0.35 && v < 0.65 ? '#ece0c8' : '#6a4c34';
      case 'head':
        return p[1] < 0.06 && p[2] > 0.14 ? '#ece0c8' : '#6a4c34';
      case 'bill':
        return u < 0.25 ? '#d8bf3a' : '#2c2c2c';
      case 'wingTop':
        return v < 0.35 && u < 0.5 ? '#7a5a40' : '#56402f';
      case 'wingBottom':
        if (u > 0.9) return '#2b2420';
        if (u < 0.45 && v < 0.2) return '#3b2b20';
        return v > 0.85 ? '#7d6e60' : '#ebe1cf';
      case 'tail':
        return '#b04c2b';
      case 'leg':
        return '#d9bd3c';
      default:
        return '#1a1a1a';
    }
  },
};

export const ROBIN: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.065, z1: 0.05, w: 0.055, h: 0.06 },
  neck: { base: [0, 0.015, 0.038], top: [0, 0.03, 0.05], r0: 0.021, r1: 0.018 },
  head: { c: [0, 0.004, 0.005], r: [0.017, 0.018, 0.021] },
  bill: { len: 0.02, w: 0.005, h: 0.006, droop: 0.001, kind: 'cone' },
  wing: { shoulder: [0.02, 0.018, 0.025], half: 0.16, root: 0.07, tip: 0.035, wrist: 0.4, sweep: 0.03, tipShape: 'round', thick: 0.007 },
  tail: { base: [0, 0.008, -0.06], len: 0.085, w0: 0.025, w1: 0.045, shape: 'square' },
  legs: { hip: [0.012, -0.02, 0.002], len: 0.042, r: 0.0025, foot: 0.02, webbed: false },
  eye: { r: 0.0035, color: '#0a0a0a' },
  paint(part, u, v, p) {
    switch (part) {
      case 'body':
        if (v > 0.25 && v < 0.75) return u < 0.25 ? '#ece8df' : '#c35f28';
        return '#5b564f';
      case 'neck':
        return v > 0.3 && v < 0.7 ? '#c35f28' : '#3a3734';
      case 'head':
        return '#2c2a28';
      case 'bill':
        return '#e0b02a';
      case 'wingTop':
      case 'wingBottom':
        return part === 'wingBottom' && u < 0.4 ? '#9a6a4a' : '#4b4641';
      case 'tail':
        return '#2f2d2b';
      case 'leg':
        return '#6b5642';
      default:
        return p[0] > 1 ? '#fff' : '#0a0a0a';
    }
  },
};

export const JUNCO: BirdSpec = {
  ...ROBIN,
  body: { z0: -0.052, z1: 0.04, w: 0.046, h: 0.05 },
  neck: { base: [0, 0.012, 0.031], top: [0, 0.024, 0.041], r0: 0.018, r1: 0.016 },
  head: { c: [0, 0.004, 0.005], r: [0.015, 0.016, 0.018] },
  bill: { len: 0.012, w: 0.005, h: 0.006, droop: 0.001, kind: 'cone' },
  wing: { shoulder: [0.017, 0.015, 0.02], half: 0.11, root: 0.055, tip: 0.03, wrist: 0.4, sweep: 0.02, tipShape: 'round', thick: 0.006 },
  tail: { base: [0, 0.006, -0.048], len: 0.07, w0: 0.02, w1: 0.036, shape: 'notch' },
  legs: { hip: [0.01, -0.017, 0.002], len: 0.034, r: 0.0022, foot: 0.016, webbed: false },
  eye: { r: 0.003, color: '#0a0a0a' },
  paint(part, u, v) {
    switch (part) {
      case 'body':
        if (v > 0.3 && v < 0.7) return u > 0.7 ? '#3e4148' : '#f1efea';
        return u > 0.75 ? '#3e4148' : '#6f5e4c';
      case 'neck':
      case 'head':
        return '#3e4148';
      case 'bill':
        return '#e8c3b4';
      case 'wingTop':
      case 'wingBottom':
        return '#4d4a48';
      case 'tail':
        return v < 0.15 || v > 0.85 ? '#f2f2f2' : '#34353a';
      case 'leg':
        return '#b89a88';
      default:
        return '#0a0a0a';
    }
  },
};

export const MALLARD_DRAKE: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.21, z1: 0.15, w: 0.17, h: 0.135, keel: -0.015 },
  neck: { base: [0, 0.035, 0.125], top: [0, 0.115, 0.165], r0: 0.048, r1: 0.035 },
  head: { c: [0, 0.012, 0.012], r: [0.029, 0.034, 0.043] },
  bill: { len: 0.056, w: 0.03, h: 0.014, droop: 0.003, kind: 'flat' },
  wing: { shoulder: [0.05, 0.04, 0.06], half: 0.38, root: 0.15, tip: 0.05, wrist: 0.42, sweep: 0.08, tipShape: 'pointed', thick: 0.014 },
  tail: { base: [0, 0.03, -0.2], len: 0.075, w0: 0.06, w1: 0.06, shape: 'point' },
  legs: { hip: [0.04, -0.04, -0.05], len: 0.075, r: 0.007, foot: 0.05, webbed: true },
  eye: { r: 0.0045, color: '#0a0a0a' },
  crest: 'drakeCurl',
  paint(part, u, v) {
    switch (part) {
      case 'body':
        if (u > 0.82) return v > 0.25 && v < 0.75 ? '#5d3022' : '#7e776d';
        if (u < 0.17) return '#161616';
        return v < 0.2 || v > 0.8 ? '#857e72' : '#bcbab3';
      case 'neck':
        if (u > 0.2 && u < 0.32) return '#f2f2f2';
        return u < 0.2 ? '#5d3022' : '#1d5b33';
      case 'head':
        return '#1d5b33';
      case 'bill':
        return '#d8c43c';
      case 'wingTop':
        if (u > 0.12 && u < 0.42 && v > 0.55) return v > 0.93 ? '#f0f0f0' : '#2c3fa0';
        return '#7a7268';
      case 'wingBottom':
        return '#d8d6d0';
      case 'tail':
        return '#e6e3dc';
      case 'crest':
        return '#161616';
      case 'leg':
        return '#ee8a30';
      default:
        return '#0a0a0a';
    }
  },
};

export const MALLARD_HEN: BirdSpec = {
  ...MALLARD_DRAKE,
  crest: undefined,
  paint(part, u, v, p) {
    // Mottled brown: a cheap stable hash of position breaks the tone up.
    const m = Math.sin(p[0] * 311.7 + p[1] * 183.3 + p[2] * 271.9) * 43758.5453;
    const k = m - Math.floor(m);
    switch (part) {
      case 'body':
        if (v > 0.3 && v < 0.7) return k > 0.5 ? '#a8865e' : '#987650';
        return k > 0.5 ? '#7c5c3e' : '#6b4e34';
      case 'neck':
        return '#9a7a58';
      case 'head':
        return p[1] > 0.2 ? '#5a4330' : '#9a7a58';
      case 'bill':
        return '#c07a3c';
      case 'wingTop':
        if (u > 0.12 && u < 0.42 && v > 0.55) return v > 0.93 ? '#f0f0f0' : '#2c3fa0';
        return '#73583e';
      case 'wingBottom':
        return '#d6d0c4';
      case 'tail':
        return '#8a6a4a';
      case 'leg':
        return '#e08a3a';
      default:
        return '#0a0a0a';
    }
  },
};

export const SANDERLING: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.055, z1: 0.045, w: 0.05, h: 0.05 },
  neck: { base: [0, 0.012, 0.033], top: [0, 0.026, 0.044], r0: 0.017, r1: 0.015 },
  head: { c: [0, 0.004, 0.006], r: [0.0135, 0.0145, 0.0165] },
  bill: { len: 0.025, w: 0.0038, h: 0.0042, droop: 0.001, kind: 'cone' },
  wing: { shoulder: [0.017, 0.015, 0.02], half: 0.17, root: 0.06, tip: 0.02, wrist: 0.4, sweep: 0.05, tipShape: 'pointed', thick: 0.006 },
  tail: { base: [0, 0.006, -0.05], len: 0.04, w0: 0.02, w1: 0.025, shape: 'square' },
  legs: { hip: [0.01, -0.017, 0], len: 0.047, r: 0.0022, foot: 0.018, webbed: false },
  eye: { r: 0.0028, color: '#0a0a0a' },
  paint(part, u, v) {
    switch (part) {
      case 'body':
        return v > 0.24 && v < 0.76 ? '#f7f6f3' : '#b6b4ad';
      case 'neck':
      case 'head':
        return v > 0.3 && v < 0.7 ? '#f7f6f3' : '#c4c2bc';
      case 'wingTop':
        if (v < 0.2) return '#3a3a3a';
        return v > 0.42 && v < 0.6 && u < 0.8 ? '#f2f2f2' : '#8c8a85';
      case 'wingBottom':
        return '#f2f2f0';
      case 'tail':
        return v > 0.35 && v < 0.65 ? '#5a5a58' : '#e8e8e6';
      default:
        return '#141414';
    }
  },
};

export const QUAIL: BirdSpec = {
  rig: 'bird',
  body: { z0: -0.09, z1: 0.07, w: 0.09, h: 0.085, keel: -0.01 },
  neck: { base: [0, 0.025, 0.05], top: [0, 0.042, 0.064], r0: 0.028, r1: 0.024 },
  head: { c: [0, 0.006, 0.008], r: [0.02, 0.022, 0.025] },
  bill: { len: 0.012, w: 0.007, h: 0.008, droop: 0.002, kind: 'cone' },
  wing: { shoulder: [0.03, 0.025, 0.03], half: 0.14, root: 0.08, tip: 0.05, wrist: 0.45, sweep: 0.02, tipShape: 'round', thick: 0.009 },
  tail: { base: [0, 0.016, -0.085], len: 0.06, w0: 0.03, w1: 0.045, shape: 'round' },
  legs: { hip: [0.02, -0.032, 0], len: 0.033, r: 0.003, foot: 0.02, webbed: false },
  eye: { r: 0.0035, color: '#0a0a0a' },
  crest: 'topknot',
  paint(part, u, v, p) {
    switch (part) {
      case 'body': {
        // Colors sit on whole rings of vertices, so no stripe narrower than a ring: a thin white
        // streak on one ring smeared into a white flank and the bird read pale at any distance.
        if (u > 0.8) return v > 0.4 && v < 0.6 ? '#9a9077' : '#7c8088';
        const lower = (v > 0.24 && v < 0.4) || (v > 0.6 && v < 0.76);
        if (lower && u > 0.15) return '#7a4a31';
        if (v > 0.38 && v < 0.62) return u > 0.4 && u < 0.62 ? '#1d1b19' : '#cdbb92';
        return '#7a7d84';
      }
      case 'neck':
        return v > 0.3 && v < 0.7 ? '#141414' : '#7f838b';
      case 'head': {
        const front = p[2] > 0.072;
        if (p[1] > 0.085) return '#9b4a28';
        return front ? '#141414' : '#8a8d94';
      }
      case 'crest':
        return '#151515';
      case 'wingTop':
      case 'wingBottom':
        return '#7a7d84';
      case 'tail':
        return '#6f7279';
      case 'leg':
        return '#8a8a8a';
      default:
        return '#121212';
    }
  },
};

/* ────────────────────────────── Mammals ─────────────────────────────── */

export const SQUIRREL: MammalSpec = {
  rig: 'mammal',
  body: { z0: -0.105, z1: 0.07, w: 0.082, h: 0.085, hump: 0.012, rumpLift: 0.005 },
  spine: [0, 0.01, -0.01],
  head: { neck: [0, 0.015, 0.06], c: [0, 0.03, 0.105], r: [0.029, 0.029, 0.037], snout: 0.03, snoutR: 0.016 },
  ears: { base: [0.016, 0.052, 0.094], len: 0.024, w: 0.016 },
  tail: { base: [0, 0.02, -0.1], len: 0.26, r0: 0.024, r1: 0.05, r2: 0.03, lift: 0.25 },
  legs: { front: [0.024, -0.02, 0.045], frontLen: 0.048, hind: [0.03, -0.015, -0.062], hindLen: 0.053, r: 0.011, foot: 0.018, hindFoot: 0.05, sprawl: 0 },
  eye: { r: 0.0065, color: '#0a0a0a' },
  paint(part, u, v) {
    switch (part) {
      case 'body':
        return v > 0.34 && v < 0.66 ? '#cfc8ba' : u > 0.5 ? '#6e675d' : '#655f56';
      case 'head':
        return v > 0.4 && v < 0.6 ? '#c4bdaf' : '#6e675d';
      case 'snout':
        return '#6a6359';
      case 'ear':
        return '#7a7268';
      case 'tail':
        // Grizzled gray-brown with a frosted fringe on the outer hairs of the plume.
        return u < 0.12 ? '#625c53' : (v > 0.18 && v < 0.32) || (v > 0.68 && v < 0.82) ? '#a39d92' : '#6f695f';
      case 'leg':
        return '#5f594f';
      default:
        return '#0a0a0a';
    }
  },
};

export const RABBIT: MammalSpec = {
  rig: 'mammal',
  body: { z0: -0.17, z1: 0.1, w: 0.13, h: 0.13, hump: 0.02, rumpLift: 0.015 },
  spine: [0, 0.02, -0.03],
  head: { neck: [0, 0.035, 0.08], c: [0, 0.052, 0.14], r: [0.043, 0.044, 0.055], snout: 0.03, snoutR: 0.027 },
  ears: { base: [0.017, 0.088, 0.12], len: 0.072, w: 0.034 },
  tail: { base: [0, 0.035, -0.17], len: 0.05, r0: 0.026, r1: 0.032, r2: 0.012, lift: 0.9 },
  legs: { front: [0.03, -0.035, 0.065], frontLen: 0.06, hind: [0.045, -0.03, -0.09], hindLen: 0.065, r: 0.012, foot: 0.022, hindFoot: 0.08, sprawl: 0 },
  eye: { r: 0.009, color: '#120c08' },
  paint(part, u, v) {
    switch (part) {
      case 'body':
        // The cottontail's rufous patch is on the nape, not the chest.
        return v > 0.34 && v < 0.66 ? '#ebe6da' : u > 0.8 && (v < 0.15 || v > 0.85) ? '#9a6c44' : '#8b7659';
      case 'head':
        return v > 0.4 && v < 0.6 ? '#d9cfbe' : '#867055';
      case 'snout':
        return '#9a8466';
      case 'ear':
        return u > 0.86 ? '#3a3028' : v > 0.3 && v < 0.7 ? '#b89478' : '#7e6a52';
      case 'tail':
        return '#f4f2ec';
      case 'leg':
        return '#9a7a56';
      default:
        return '#120c08';
    }
  },
};

export const JACKRABBIT: MammalSpec = {
  rig: 'mammal',
  body: { z0: -0.22, z1: 0.13, w: 0.15, h: 0.155, hump: 0.025, rumpLift: 0.02 },
  spine: [0, 0.025, -0.04],
  head: { neck: [0, 0.045, 0.11], c: [0, 0.068, 0.18], r: [0.046, 0.048, 0.064], snout: 0.034, snoutR: 0.029 },
  ears: { base: [0.02, 0.108, 0.16], len: 0.15, w: 0.046 },
  tail: { base: [0, 0.045, -0.22], len: 0.07, r0: 0.024, r1: 0.026, r2: 0.012, lift: 0.7 },
  legs: { front: [0.034, -0.045, 0.09], frontLen: 0.11, hind: [0.05, -0.03, -0.12], hindLen: 0.105, r: 0.014, foot: 0.03, hindFoot: 0.12, sprawl: 0 },
  eye: { r: 0.01, color: '#1a1208' },
  paint(part, u, v) {
    switch (part) {
      case 'body':
        return v > 0.34 && v < 0.66 ? '#ece6d8' : '#9d8d72';
      case 'head':
        return v > 0.4 && v < 0.6 ? '#ddd3c0' : '#958568';
      case 'snout':
        return '#a39377';
      case 'ear':
        return u > 0.82 ? '#141210' : v > 0.3 && v < 0.7 ? '#c7a88e' : '#9a8a70';
      case 'tail':
        return v > 0.6 || v < 0.4 ? '#161412' : '#ece6d8';
      case 'leg':
        return '#a6967a';
      default:
        return '#1a1208';
    }
  },
};

export const LIZARD: MammalSpec = {
  rig: 'lizard',
  body: { z0: -0.045, z1: 0.045, w: 0.038, h: 0.022, hump: 0.002, rumpLift: 0 },
  spine: [0, 0, 0],
  head: { neck: [0, 0.002, 0.045], c: [0, 0.006, 0.067], r: [0.017, 0.012, 0.022], snout: 0.012, snoutR: 0.009 },
  ears: null,
  tail: { base: [0, 0.0, -0.044], len: 0.2, r0: 0.011, r1: 0.007, r2: 0.0015, lift: 0 },
  legs: { front: [0.015, -0.004, 0.032], frontLen: 0.017, hind: [0.016, -0.004, -0.033], hindLen: 0.019, r: 0.0042, foot: 0.012, hindFoot: 0.016, sprawl: 1 },
  eye: { r: 0.003, color: '#0a0a0a' },
  paint(part, u, v, p) {
    switch (part) {
      case 'body': {
        if (u > 0.84 && u < 0.93) return v > 0.3 && v < 0.7 ? '#e9e2c4' : '#111111';
        const spot = Math.sin(p[0] * 520) * Math.sin(p[2] * 470) > 0.55;
        return v > 0.3 && v < 0.7 ? '#cfd3a0' : spot ? '#dcd45a' : '#34a594';
      }
      case 'head':
      case 'snout':
        return v > 0.4 && v < 0.6 ? '#e6dcb0' : '#d6b766';
      case 'tail':
        return Math.sin(u * 40) > 0.4 ? '#8c8058' : '#a99c70';
      case 'leg':
        return '#4ea58e';
      default:
        return '#0a0a0a';
    }
  },
};
