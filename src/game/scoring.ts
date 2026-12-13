import type { Callout } from '../core/types';

/** "Ace", "Birdie", "Double bogey", "+5". Strokes of 0 or less have no name. */
export function scoreName(strokes: number, par: number): string {
  if (strokes <= 0) return '';
  if (strokes === 1) return 'Ace';
  const diff = strokes - par;
  if (diff <= -3) return 'Albatross';
  switch (diff) {
    case -2: return 'Eagle';
    case -1: return 'Birdie';
    case 0: return 'Par';
    case 1: return 'Bogey';
    case 2: return 'Double bogey';
    case 3: return 'Triple bogey';
    default: return `+${diff}`;
  }
}

/** The score-name callout for a finished hole. An ace on a par 3 is also an eagle. */
export function scoreCallout(strokes: number, par: number): Callout {
  const diff = strokes - par;
  if (diff <= -3) return 'albatross';
  if (diff === -2) return 'eagle';
  if (diff === -1) return 'birdie';
  if (diff === 0) return 'par';
  if (diff === 1) return 'bogey';
  if (diff === 2) return 'doubleBogey';
  return 'worse';
}

/** What the next throw is for, if it goes in: "for birdie", "for par", "to save bogey". */
export function forScore(throwNumber: number, par: number): string {
  if (throwNumber <= 1) return 'for an ace';
  const diff = throwNumber - par;
  if (diff <= -3) return 'for albatross';
  switch (diff) {
    case -2: return 'for eagle';
    case -1: return 'for birdie';
    case 0: return 'for par';
    case 1: return 'to save bogey';
    case 2: return 'to save double bogey';
    case 3: return 'for triple bogey';
    default: return `for ${article(throwNumber)} ${throwNumber}`;
  }
}

function article(n: number): string {
  // "an 8", "an 11", "an 18"; "a 7".
  const s = String(n);
  return s.startsWith('8') || n === 11 || n === 18 ? 'an' : 'a';
}
