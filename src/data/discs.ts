import type { DiscClass, DiscDef } from '../core/types';

/** Physical shape by class (DESIGN §18). Height is not in the design; these are typical for each class. */
const CLASS_SHAPE: Record<DiscClass, { massKg: number; diameterM: number; heightM: number }> = {
  putter: { massKg: 0.174, diameterM: 0.212, heightM: 0.021 },
  midrange: { massKg: 0.175, diameterM: 0.217, heightM: 0.019 },
  fairway: { massKg: 0.175, diameterM: 0.211, heightM: 0.016 },
  distance: { massKg: 0.175, diameterM: 0.211, heightM: 0.015 },
};

/** Rim width grows with speed: 10 mm at speed 2, 23 mm at speed 13. */
function rimWidth(speed: number): number {
  const t = Math.min(1, Math.max(0, (speed - 2) / 11));
  return Math.round((0.01 + 0.013 * t) * 10000) / 10000;
}

type Row = Pick<DiscDef, 'id' | 'name' | 'maker' | 'class' | 'speed' | 'glide' | 'turn' | 'fade' | 'color' | 'rimColor' | 'stampColor' | 'plastic' | 'blurb'>;

const ROWS: Row[] = [
  {
    id: 'anchor', name: 'Anchor', maker: 'Tidewater', class: 'putter', speed: 2, glide: 3, turn: 0, fade: 1,
    color: '#F2F0E8', rimColor: '#D9D5C7', stampColor: '#2B3A55', plastic: 'baseline',
    blurb: 'Straight, true, and dull in the best way. Throw it at the chains and it goes.',
  },
  {
    id: 'wisp', name: 'Wisp', maker: 'Tidewater', class: 'putter', speed: 2, glide: 4, turn: -1, fade: 0,
    color: '#F4C542', rimColor: '#D9A92A', stampColor: '#5A3E0A', plastic: 'baseline',
    blurb: 'Floats like a rumor. Good for long putts and soft hyzer flips.',
  },
  {
    id: 'bulwark', name: 'Bulwark', maker: 'Ironwood', class: 'putter', speed: 3, glide: 2, turn: 0, fade: 3,
    color: '#3B5BA5', rimColor: '#2A4380', stampColor: '#E8E4D8', plastic: 'premium',
    blurb: 'Stubborn in a headwind. It hooks left at the end and does not apologize.',
  },
  {
    id: 'compass', name: 'Compass', maker: 'Ironwood', class: 'midrange', speed: 5, glide: 5, turn: -1, fade: 1,
    color: '#E4572E', rimColor: '#B8401C', stampColor: '#FFF4E0', plastic: 'premium',
    blurb: 'Points where you aim. A touch of drift, then home again.',
  },
  {
    id: 'keystone', name: 'Keystone', maker: 'Ironwood', class: 'midrange', speed: 5, glide: 4, turn: 0, fade: 3,
    color: '#6C4AB6', rimColor: '#523690', stampColor: '#E9E0FF', plastic: 'premium',
    blurb: 'A reliable left turn. Holds its line, then fades with conviction.',
  },
  {
    id: 'drifter', name: 'Drifter', maker: 'Tidewater', class: 'midrange', speed: 4, glide: 5, turn: -2, fade: 0,
    color: '#7BC8F6', rimColor: '#4FA3D6', stampColor: '#12324A', plastic: 'baseline',
    blurb: 'Glides right and stays there. Easy distance for an easy arm.',
  },
  {
    id: 'ridgeline', name: 'Ridgeline', maker: 'Northfork', class: 'fairway', speed: 7, glide: 5, turn: -1, fade: 2,
    color: '#2E9E5B', rimColor: '#1F7543', stampColor: '#F0F7E8', plastic: 'premium',
    blurb: 'The fairway workhorse. Straight out, gentle fade, no surprises.',
  },
  {
    id: 'switchback', name: 'Switchback', maker: 'Northfork', class: 'fairway', speed: 7, glide: 6, turn: -3, fade: 1,
    color: '#FF8FB1', rimColor: '#E0668E', stampColor: '#4A1028', plastic: 'baseline',
    blurb: 'Turns right on purpose. Rollers, turnovers, and tunnel shots.',
  },
  {
    id: 'talon', name: 'Talon', maker: 'Ironwood', class: 'fairway', speed: 9, glide: 3, turn: 0, fade: 4,
    color: '#B3202A', rimColor: '#86131B', stampColor: '#F5D9A8', plastic: 'premium',
    blurb: 'Grabs the air and hooks hard. Wind does not argue with it.',
  },
  {
    id: 'kestrel', name: 'Kestrel', maker: 'Northfork', class: 'fairway', speed: 9, glide: 5, turn: -2, fade: 2,
    color: '#F28C28', rimColor: '#C96A12', stampColor: '#2A1A08', plastic: 'premium',
    blurb: 'Hovers, drifts, and settles. Driver distance without the driver.',
  },
  {
    id: 'feather', name: 'Feather', maker: 'Tidewater', class: 'fairway', speed: 6, glide: 5, turn: -4, fade: 0,
    color: '#C9F0C1', rimColor: '#9CD38F', stampColor: '#24502A', plastic: 'baseline',
    blurb: 'Flips up flat with no effort at all. A gift to slower arms.',
  },
  {
    id: 'javelin', name: 'Javelin', maker: 'Ironwood', class: 'distance', speed: 10, glide: 4, turn: 0, fade: 3,
    color: '#1F6F78', rimColor: '#144E55', stampColor: '#D8F2F0', plastic: 'premium',
    blurb: 'Point it and throw it. Long, firm, and honest at the end.',
  },
  {
    id: 'halcyon', name: 'Halcyon', maker: 'Tidewater', class: 'distance', speed: 10, glide: 6, turn: -2, fade: 1,
    color: '#9AD1D4', rimColor: '#6FB3B7', stampColor: '#173A3C', plastic: 'baseline',
    blurb: 'Calm air, long glide, soft landing. Distance for the rest of us.',
  },
  {
    id: 'mirage', name: 'Mirage', maker: 'Northfork', class: 'distance', speed: 11, glide: 5, turn: -3, fade: 1,
    color: '#D96BFF', rimColor: '#B144DB', stampColor: '#2E0A3D', plastic: 'premium',
    blurb: 'Turns right and stays out there. Built for the long anhyzer.',
  },
  {
    id: 'tempest', name: 'Tempest', maker: 'Northfork', class: 'distance', speed: 12, glide: 5, turn: -1, fade: 3,
    color: '#2D7DD2', rimColor: '#1D5BA0', stampColor: '#F2F6FF', plastic: 'premium',
    blurb: 'Big speed and a firm fade. A touch of turn, then it comes home.',
  },
  {
    id: 'monolith', name: 'Monolith', maker: 'Ironwood', class: 'distance', speed: 12, glide: 3, turn: 0, fade: 4,
    color: '#4A4A4A', rimColor: '#2E2E2E', stampColor: '#C9A86A', plastic: 'premium',
    blurb: 'A slab of stubbornness. For hard hyzers, big winds, and big arms.',
  },
  {
    id: 'zephyr', name: 'Zephyr', maker: 'Tidewater', class: 'distance', speed: 13, glide: 6, turn: -2, fade: 2,
    color: '#FFD23F', rimColor: '#E0AE12', stampColor: '#3A2C00', plastic: 'premium',
    blurb: 'The longest disc in the bag. It wants speed, and it pays you back.',
  },
  {
    id: 'gale', name: 'Gale', maker: 'Northfork', class: 'distance', speed: 13, glide: 4, turn: -1, fade: 3,
    color: '#00A6A6', rimColor: '#007A7A', stampColor: '#E0FFFB', plastic: 'premium',
    blurb: 'Fast, flat, and unbothered by wind. A headwind cannon.',
  },
];

export const DISCS: DiscDef[] = ROWS.map((r) => ({
  ...r,
  ...CLASS_SHAPE[r.class],
  rimWidthM: rimWidth(r.speed),
}));

const BY_ID = new Map(DISCS.map((d) => [d.id, d]));

export function discById(id: string): DiscDef {
  const d = BY_ID.get(id);
  if (!d) throw new Error(`unknown disc: ${id}`);
  return d;
}
