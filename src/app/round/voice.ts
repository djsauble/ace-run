/** What the round says and plays: outcome lines, reactions, announcements, and control hints. */
import { formatDistance } from '../../core/units';
import type { Callout, CharacterClip, InputAction, SfxId, SwingMechanic, ThrowOutcome } from '../../core/types';
import { CALLOUT_TEXT } from '../../ui';

export type Tone = 'good' | 'bad' | 'neutral' | 'epic';

export interface OutcomeBeat {
  lines: { text: string; tone: Tone }[];
  sfx: { id: SfxId; intensity: number } | null;
  reaction: CharacterClip | null;
}

const MAX_HOLED_LINES = 2;
const EPIC: ReadonlySet<Callout> = new Set(['ace', 'albatross', 'eagle', 'throwIn']);
const GOOD: ReadonlySet<Callout> = new Set(['birdie', 'parked', 'longPutt', 'bigDrive']);
const BAD: ReadonlySet<Callout> = new Set(['ob', 'water', 'mando', 'spitOut', 'doubleBogey', 'worse']);

export function outcomeBeat(o: ThrowOutcome, units: 'ft' | 'm'): OutcomeBeat {
  // Callouts outlive the beat and stack over the next turn, so say little: the headline, then
  // the distances while the hole goes on, or a second line when it ends.
  const lines: OutcomeBeat['lines'] = [];
  const named = o.holed || o.pickedUp ? MAX_HOLED_LINES : 1;
  for (const c of o.callouts) {
    if (lines.length >= named) break;
    const t = CALLOUT_TEXT[c];
    if (t) lines.push({ text: t.text, tone: t.tone });
  }
  if (!o.holed && !o.pickedUp) {
    const line = `${formatDistance(o.distanceThrownM, units)}. ${formatDistance(o.distanceLeftM, units)} left.`;
    lines.push({ text: line, tone: 'neutral' });
  }

  const has = (set: ReadonlySet<Callout>) => o.callouts.some((c) => set.has(c));
  let sfx: OutcomeBeat['sfx'] = null;
  let reaction: CharacterClip | null = null;
  if (o.callouts.includes('ace')) {
    sfx = { id: 'cheer', intensity: 1 };
    reaction = 'celebrate';
  } else if (has(EPIC)) {
    sfx = { id: 'clap', intensity: 0.9 };
    reaction = 'celebrate';
  } else if (o.callouts.includes('spitOut')) {
    sfx = { id: 'groan', intensity: 0.6 };
    reaction = 'dejected';
  } else if (has(BAD)) {
    reaction = 'dejected';
  } else if (has(GOOD)) {
    sfx = { id: 'clap', intensity: 0.6 };
    reaction = 'fistPump';
  } else if (o.holed) {
    sfx = { id: 'clap', intensity: 0.3 };
    reaction = 'wave';
  } else if (o.callouts.includes('treeHit') || o.callouts.includes('hazard')) {
    reaction = 'shrug';
  }
  return { lines, sfx, reaction };
}

/** "Dane is up. For birdie." */
export function announceLine(name: string, forScore: string): string {
  const f = forScore ? forScore.charAt(0).toUpperCase() + forScore.slice(1) : '';
  return f ? `${name} is up. ${f}.` : `${name} is up.`;
}

type Hints = { action: InputAction; label: string }[];

/* Constant lists, so the HUD's diff sees the same array and touches no DOM. */
const AIM: Hints = [
  { action: 'swing', label: 'Swing' },
  { action: 'discNext', label: 'Disc' },
  { action: 'styleCycle', label: 'Style' },
  { action: 'shotCycle', label: 'Shot' },
  { action: 'hyzerMore', label: 'Hyzer' },
  { action: 'launchUp', label: 'Launch' },
  { action: 'targetView', label: 'Target' },
  { action: 'mapView', label: 'Map' },
  { action: 'resetAim', label: 'Caddie' },
  { action: 'scorecard', label: 'Card' },
];
const AIM_ANALOG: Hints = [{ action: 'swing', label: 'Pull back, flick' }, ...AIM.slice(1)];
const SWING_READY: Hints = [{ action: 'swing', label: 'Start' }, { action: 'back', label: 'Cancel' }];
const SWING_BACK: Hints = [{ action: 'swing', label: 'Lock power' }, { action: 'back', label: 'Cancel' }];
const SWING_FWD: Hints = [{ action: 'swing', label: 'Release on the line' }];
const SWING_ANALOG: Hints = [{ action: 'swing', label: 'Flick through' }, { action: 'back', label: 'Cancel' }];
const FLIGHT: Hints = [{ action: 'skip', label: 'Hold to hurry' }];
const RESULT: Hints = [{ action: 'skip', label: 'Next' }];
const RESULT_PRACTICE: Hints = [{ action: 'skip', label: 'Next' }, { action: 'retry', label: 'Retry' }];
const WATCH: Hints = [{ action: 'skip', label: 'Hurry' }];
const NONE: Hints = [];

export const HINTS = {
  aim: (m: SwingMechanic): Hints => (m === 'analog' ? AIM_ANALOG : AIM),
  swing: (m: SwingMechanic, phase: string): Hints => {
    if (m === 'analog') return SWING_ANALOG;
    if (phase === 'backswing') return SWING_BACK;
    if (phase === 'forward' || phase === 'done') return SWING_FWD;
    return SWING_READY;
  },
  flight: FLIGHT,
  result: (practice: boolean): Hints => (practice ? RESULT_PRACTICE : RESULT),
  watch: WATCH,
  none: NONE,
};
