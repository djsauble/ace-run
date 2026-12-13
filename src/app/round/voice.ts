/** What the round says and plays: outcome lines, reactions, announcements, and control hints. */
import { formatDistance } from '../../core/units';
import type { Callout, CharacterClip, InputAction, SfxId, SwingMechanic, ThrowOutcome } from '../../core/types';
import { reliefOf, type ReliefObstacle } from '../../game';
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
  const relief = reliefOf(o);
  if (relief) lines.push({ text: RELIEF_TEXT[relief.obstacle], tone: 'neutral' });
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
  } else if (o.callouts.includes('treeHit') || o.callouts.includes('hazard') || relief) {
    reaction = 'shrug';
  }
  return { lines, sfx, reaction };
}

/** Free relief from an obstacle, said once: where it lay, and that the drop costs nothing. */
export const RELIEF_TEXT: Record<ReliefObstacle, string> = {
  shrub: 'In the brush. Free relief.',
  sage: 'In the sage. Free relief.',
  trunk: 'Against the trunk. Free relief.',
  rock: 'In the rocks. Free relief.',
};

/** "Dane is up. For birdie." */
export function announceLine(name: string, forScore: string): string {
  const f = forScore ? forScore.charAt(0).toUpperCase() + forScore.slice(1) : '';
  return f ? `${name} is up. ${f}.` : `${name} is up.`;
}

type Hints = { action: InputAction; label: string; glyph?: string }[];

/*
 * Constant lists, so the HUD's diff sees the same array and touches no DOM. A `glyph` names the
 * control where the action's own button would mislead: the analog swing is the right stick or a
 * mouse drag, and on a keyboard Esc pauses, so Backspace is what cancels a swing.
 */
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
const STICK = 'RS';
const DRAG = 'Drag';
const KEY_CANCEL = 'Bksp';
const AIM_ANALOG_PAD: Hints = [{ action: 'swing', label: 'Pull back, flick', glyph: STICK }, ...AIM.slice(1)];
const AIM_ANALOG_MOUSE: Hints = [{ action: 'swing', label: 'Pull back, flick', glyph: DRAG }, ...AIM.slice(1)];
const SWING_READY_PAD: Hints = [{ action: 'swing', label: 'Start' }, { action: 'back', label: 'Cancel' }];
const SWING_READY_KEYS: Hints = [{ action: 'swing', label: 'Start' }, { action: 'back', label: 'Cancel', glyph: KEY_CANCEL }];
const SWING_BACK_PAD: Hints = [{ action: 'swing', label: 'Lock power' }, { action: 'back', label: 'Cancel' }];
const SWING_BACK_KEYS: Hints = [{ action: 'swing', label: 'Lock power' }, { action: 'back', label: 'Cancel', glyph: KEY_CANCEL }];
const SWING_FWD: Hints = [{ action: 'swing', label: 'Release on the line' }];
const SWING_ANALOG_PAD: Hints = [{ action: 'swing', label: 'Flick through', glyph: STICK }, { action: 'back', label: 'Cancel' }];
const SWING_ANALOG_MOUSE: Hints = [
  { action: 'swing', label: 'Flick through', glyph: DRAG },
  { action: 'back', label: 'Cancel', glyph: KEY_CANCEL },
];
const FLIGHT: Hints = [{ action: 'skip', label: 'Hold to hurry' }];
const RESULT: Hints = [{ action: 'skip', label: 'Next' }];
const RESULT_PRACTICE: Hints = [{ action: 'skip', label: 'Next' }, { action: 'retry', label: 'Retry' }];
const WATCH: Hints = [{ action: 'skip', label: 'Hurry' }];
const NONE: Hints = [];

/** `pad` is true when the seat plays on a gamepad, false for keyboard and mouse. */
export const HINTS = {
  aim: (m: SwingMechanic, pad: boolean): Hints => (m !== 'analog' ? AIM : pad ? AIM_ANALOG_PAD : AIM_ANALOG_MOUSE),
  swing: (m: SwingMechanic, phase: string, pad: boolean): Hints => {
    if (m === 'analog') return pad ? SWING_ANALOG_PAD : SWING_ANALOG_MOUSE;
    if (phase === 'backswing') return pad ? SWING_BACK_PAD : SWING_BACK_KEYS;
    if (phase === 'forward' || phase === 'done') return SWING_FWD;
    return pad ? SWING_READY_PAD : SWING_READY_KEYS;
  },
  flight: FLIGHT,
  result: (practice: boolean): Hints => (practice ? RESULT_PRACTICE : RESULT),
  watch: WATCH,
  none: NONE,
};
