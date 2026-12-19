/** Labels and lines in the house voice. Pure, so tests run in Node. */
import { M_TO_FT, formatDistance, formatSpeed, formatToPar } from '../core/units';
import type {
  Callout, DiscClass, GameMode, Scorecard, ShotType, Standing, SwingMechanic, SwingQuality, TeeId, ThrowStyle, TimeOfDayId,
  WindPresetId,
} from '../core/types';

export type Units = 'ft' | 'm';

export const MODE_LABEL: Record<GameMode, string> = {
  stroke: 'Stroke play',
  match: 'Match play',
  skins: 'Skins',
  practice: 'Practice',
};

export const MODE_BLURB: Record<GameMode, string> = {
  stroke: 'Every throw counts. Low total wins.',
  match: 'Win holes, not strokes. Two players.',
  skins: 'One skin a hole. Ties carry over.',
  practice: 'One player. Retry any throw.',
};

export const TIME_LABEL: Record<TimeOfDayId, string> = {
  morning: 'Morning',
  midday: 'Midday',
  golden: 'Golden hour',
  overcast: 'Overcast',
};

export const WIND_LABEL: Record<WindPresetId, string> = {
  calm: 'Calm',
  breezy: 'Breezy',
  windy: 'Windy',
  gusty: 'Gusty',
};

export const STYLE_LABEL: Record<ThrowStyle, string> = {
  backhand: 'Backhand',
  forehand: 'Forehand',
  tomahawk: 'Tomahawk',
  thumber: 'Thumber',
};

export const SHOT_LABEL: Record<ShotType, string> = {
  drive: 'Drive',
  approach: 'Approach',
  roller: 'Roller',
  putt: 'Putt',
};

export const CLASS_LABEL: Record<DiscClass, string> = {
  putter: 'Putter',
  midrange: 'Midrange',
  fairway: 'Fairway driver',
  distance: 'Distance driver',
};

export const SWING_LABEL: Record<SwingMechanic, string> = {
  threeClick: '3-click',
  analog: 'Analog',
};

export const TEE_LABEL: Record<TeeId, string> = {
  pro: 'Pro tee',
  am: 'Am tee',
};

export const QUALITY_LABEL: Record<SwingQuality, string> = {
  perfect: 'Perfect.',
  good: 'Good.',
  ok: 'Fair.',
  poor: 'Poor.',
  shank: 'Shanked.',
};

export const CALLOUT_TEXT: Record<Callout, { text: string; tone: 'good' | 'bad' | 'neutral' | 'epic' }> = {
  ace: { text: 'Ace.', tone: 'epic' },
  albatross: { text: 'Albatross.', tone: 'epic' },
  eagle: { text: 'Eagle.', tone: 'epic' },
  birdie: { text: 'Birdie.', tone: 'good' },
  par: { text: 'Par.', tone: 'neutral' },
  bogey: { text: 'Bogey.', tone: 'neutral' },
  doubleBogey: { text: 'Double bogey.', tone: 'bad' },
  worse: { text: 'A long hole.', tone: 'bad' },
  parked: { text: 'Parked.', tone: 'good' },
  chains: { text: 'Chains.', tone: 'good' },
  longPutt: { text: 'Long putt. Drained.', tone: 'good' },
  throwIn: { text: 'Throw-in.', tone: 'epic' },
  spitOut: { text: 'Spit out.', tone: 'bad' },
  ob: { text: 'Out of bounds. One stroke.', tone: 'bad' },
  water: { text: 'In the water. One stroke.', tone: 'bad' },
  hazard: { text: 'Hazard. One stroke.', tone: 'bad' },
  mando: { text: 'Missed the mando. One stroke.', tone: 'bad' },
  treeHit: { text: 'Wood.', tone: 'neutral' },
  brickHit: { text: 'Brick.', tone: 'neutral' },
  stoneHit: { text: 'Stone.', tone: 'neutral' },
  ironHit: { text: 'Iron.', tone: 'neutral' },
  logHit: { text: 'Deadfall.', tone: 'neutral' },
  skip: { text: 'Skip.', tone: 'neutral' },
  roller: { text: 'Roller.', tone: 'neutral' },
  bigDrive: { text: 'Big drive.', tone: 'good' },
  fairway: { text: 'Fairway.', tone: 'good' },
  gimme: { text: 'Gimme.', tone: 'neutral' },
  tapIn: { text: 'Tap-in.', tone: 'neutral' },
  pickup: { text: 'Picked up.', tone: 'neutral' },
};

export function dist(m: number, units: Units): string {
  return formatDistance(m, units);
}

export function speed(ms: number, units: Units): string {
  return formatSpeed(ms, units);
}

/** "E", "+2", and a true minus sign for under par. */
export function toPar(n: number): string {
  return formatToPar(n).replace('-', '\u2212');
}

/** Proper minus sign for signed numbers. */
export function signed(n: number, digits = 0): string {
  const r = Number(n.toFixed(digits));
  if (r === 0) return (0).toFixed(digits);
  return r > 0 ? `+${r.toFixed(digits)}` : `−${Math.abs(r).toFixed(digits)}`;
}

export function flightNumber(n: number): string {
  return n < 0 ? `−${Math.abs(n)}` : String(n);
}

export function hyzerText(deg: number): string {
  const r = Math.round(deg);
  if (r === 0) return 'Flat';
  return r > 0 ? `${r}° hyzer` : `${-r}° anhyzer`;
}

export function degText(deg: number, digits = 0): string {
  return `${signedPlain(deg, digits)}°`;
}

function signedPlain(n: number, digits: number): string {
  const r = Number(n.toFixed(digits));
  if (r === 0) return (0).toFixed(digits);
  return r < 0 ? `−${Math.abs(r).toFixed(digits)}` : r.toFixed(digits);
}

export function elevationText(m: number, units: Units): string {
  if (Math.abs(m) < 0.75) return 'Level';
  return m > 0 ? `${dist(m, units)} up` : `${dist(-m, units)} down`;
}

/** Wind relative to the aim: 0 blows the way we throw. Positive turns clockwise, toward the right. */
export function windText(speedMs: number, rel: number): string {
  if (speedMs < 0.5) return 'Calm';
  const a = Math.atan2(Math.sin(rel), Math.cos(rel));
  const deg = (a * 180) / Math.PI;
  const abs = Math.abs(deg);
  if (abs <= 30) return 'Tailwind';
  if (abs >= 150) return 'Headwind';
  const side = deg > 0 ? 'Left to right' : 'Right to left';
  if (abs < 60) return `Helping, ${side.toLowerCase()}`;
  if (abs > 120) return `Into, ${side.toLowerCase()}`;
  return side;
}

const ORD = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

export function countWord(n: number): string {
  return n >= 0 && n < ORD.length ? ORD[n] : String(n);
}

export function percent(x: number): string {
  return `${Math.round(x * 100)}%`;
}

/**
 * The Setup gimme value. Feet round down: the rule compares meters, so 3 m shown as "10 ft"
 * (it is 9.84) promised that a putt reading "9.9 ft left" would be given, and it was not.
 */
export function gimmeLabel(m: number, units: Units): string {
  if (m <= 0) return 'Off';
  // The nudge keeps a whole number of feet from flooring one short on float error.
  return units === 'ft' ? `${Math.floor(m * M_TO_FT + 1e-9)} ft` : `${m} m`;
}

/**
 * "Hole 4 of 18": the position in the round, since the count is how many holes the round has.
 * A back nine or a custom range also names the course's own number: "Hole 10, 1 of 9".
 */
export function holeOfText(card: Pick<Scorecard, 'holeNumbers' | 'currentHole'>): string {
  const n = card.holeNumbers.length;
  if (n === 0) return '';
  const i = Math.max(0, Math.min(n - 1, card.currentHole));
  const num = card.holeNumbers[i];
  return num === i + 1 ? `Hole ${num} of ${n}` : `Hole ${num}, ${i + 1} of ${n}`;
}

/** The skins a standing holds, read from its detail ("3 skins"), which is all the UI is given. */
function skinsOf(s: Standing): number {
  const m = /^(\d+) skins?$/.exec(s.detail.trim());
  return m ? Number(m[1]) : 0;
}

function skinsLine(sorted: Standing[], leaders: Standing[], holes: number | undefined): string {
  const won = sorted.reduce((t, s) => t + skinsOf(s), 0);
  const played = holes ?? Math.max(...sorted.map((s) => s.thru));
  // Ties carry the skin on, so a pot still carried after the last hole is never awarded.
  const left = played - won;
  const unclaimed = left > 0 ? ` ${cap(countWord(left))} ${left === 1 ? 'skin' : 'skins'} went unclaimed.` : '';
  const top = skinsOf(leaders[0]);
  if (top === 0) return `No skins won.${unclaimed}`;
  if (leaders.length > 1) {
    const names = joinNames(leaders.map((s) => s.name));
    // "Split" only when nobody else holds one.
    if (top * leaders.length === won) return `${names} split the skins.${unclaimed}`;
    return `${names} tie for the most skins, with ${countWord(top)} each.${unclaimed}`;
  }
  const w = leaders[0];
  return `${w.name} takes the most skins${w.detail ? `: ${w.detail}` : ''}.${unclaimed}`;
}

function cap(t: string): string {
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * The headline under the results table. `holes` is how many holes were played (the card's count);
 * skins needs it to say how many went unclaimed, and reads it from the standings without it.
 */
export function winnerLine(mode: GameMode, standings: Standing[], holes?: number): string {
  if (standings.length === 0) return 'No scores yet.';
  if (mode === 'practice') return 'Practice round. Nothing on the line.';
  const sorted = [...standings].sort((a, b) => a.rank - b.rank);
  const leaders = sorted.filter((s) => s.rank === 1);
  if (standings.length === 1) {
    const s = sorted[0];
    return `${s.name} shoots ${s.total}, ${s.toPar === 0 ? 'even par' : `${toPar(s.toPar)} to par`}.`;
  }
  if (mode === 'skins') return skinsLine(sorted, leaders, holes);
  if (leaders.length > 1) {
    const names = joinNames(leaders.map((s) => s.name));
    if (mode === 'match') return `${names} finish all square.`;
    return `${names} tie at ${toPar(leaders[0].toPar)}.`;
  }
  const w = leaders[0];
  const next = sorted.find((s) => s.rank > 1);
  if (mode === 'match') return `${w.name} wins the match${w.detail ? `, ${w.detail}` : ''}.`;
  if (!next) return `${w.name} wins.`;
  const margin = next.total - w.total;
  if (margin <= 0) return `${w.name} wins.`;
  return `${w.name} wins by ${countWord(margin)}, at ${toPar(w.toPar)}.`;
}

/** Oxford comma. */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/** Score name for one hole, used on the summary. */
export function holeScoreName(strokes: number, par: number): string {
  if (strokes <= 0) return '';
  if (strokes === 1) return 'Ace';
  const d = strokes - par;
  if (d <= -3) return 'Albatross';
  if (d === -2) return 'Eagle';
  if (d === -1) return 'Birdie';
  if (d === 0) return 'Par';
  if (d === 1) return 'Bogey';
  if (d === 2) return 'Double bogey';
  if (d === 3) return 'Triple bogey';
  return `${toPar(d)}`;
}
