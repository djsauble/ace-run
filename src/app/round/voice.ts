/** What the round says and plays: outcome lines, reactions, announcements, and control hints. */
import { formatDistance } from '../../core/units';
import type { Callout, CharacterClip, InputAction, SfxId, SwingMechanic, SwingResult, ThrowOutcome } from '../../core/types';
import { reliefOf, type ReliefObstacle } from '../../game';
import { CALLOUT_TEXT } from '../../ui';

export type Tone = 'good' | 'bad' | 'neutral' | 'epic';

export interface OutcomeBeat {
  lines: { text: string; tone: Tone }[];
  sfx: { id: SfxId; intensity: number } | null;
  reaction: CharacterClip | null;
}

const EPIC: ReadonlySet<Callout> = new Set(['ace', 'albatross', 'eagle', 'throwIn']);
const GOOD: ReadonlySet<Callout> = new Set(['birdie', 'parked', 'longPutt', 'bigDrive']);
const BAD: ReadonlySet<Callout> = new Set(['ob', 'water', 'mando', 'spitOut', 'doubleBogey', 'worse']);
/** The hole's result. The engine puts a gimme's or a tap-in's after the throw's own callouts, so it is looked up, not taken first. */
const SCORE: ReadonlySet<Callout> = new Set(['ace', 'albatross', 'eagle', 'birdie', 'par', 'bogey', 'doubleBogey', 'worse']);
/** How a hole ended without a make; said in its own place, never as the extra line. */
const GIVEN: ReadonlySet<Callout> = new Set(['gimme', 'tapIn', 'pickup']);
/** Struck something solid on the way: a tree, or one of the walls. The golfer shrugs it off. */
const KNOCK: ReadonlySet<Callout> = new Set(['treeHit', 'brickHit', 'stoneHit', 'ironHit', 'logHit']);

/**
 * `swing` is the swing that threw it, when known: a poor or shanked one that did not end the hole
 * leads with what went wrong, since the meter's grade is gone a moment after the release.
 */
export function outcomeBeat(o: ThrowOutcome, units: 'ft' | 'm', swing?: SwingResult | null): OutcomeBeat {
  // Callouts outlive the beat and stack over the next turn, so say little: the headline, then
  // the distances while the hole goes on; or the result, how it was given, and one more line when it ends.
  const lines: OutcomeBeat['lines'] = [];
  const say = (c: Callout | undefined): void => {
    const t = c ? CALLOUT_TEXT[c] : undefined;
    if (t) lines.push({ text: t.text, tone: t.tone });
  };
  if (o.holed || o.pickedUp) {
    const result = o.callouts.includes('ace') ? 'ace' : o.callouts.find((c) => SCORE.has(c)) ?? (o.pickedUp ? 'pickup' : undefined);
    say(result);
    if (o.gimme) say(o.callouts.includes('tapIn') ? 'tapIn' : 'gimme');
    else if (o.pickedUp && result !== 'pickup') say('pickup');
    say(o.callouts.find((c) => !SCORE.has(c) && !GIVEN.has(c)));
  } else {
    const miss = swing ? missLine(swing) : null;
    if (miss) lines.push({ text: miss, tone: 'bad' });
    const head = o.callouts.find((c) => CALLOUT_TEXT[c]);
    // A bad swing that still found the fairway is no good news; the miss says what happened.
    if (head && !(miss && CALLOUT_TEXT[head].tone === 'good')) say(head);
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
  } else if (has(KNOCK) || o.callouts.includes('hazard') || relief) {
    reaction = 'shrug';
  }
  return { lines, sfx, reaction };
}

/**
 * What went wrong with a poor or shanked swing, or null for a fair one. The 3-click release was
 * early or late (positive timing is late); the analog flick was rushed, lazy, or pushed off its line,
 * whichever missed by more.
 */
export function missLine(s: SwingResult): string | null {
  if (s.quality !== 'poor' && s.quality !== 'shank') return null;
  let why: string;
  if (s.mechanic === 'analog') {
    if (Math.abs(s.path) > Math.abs(s.tempo)) why = 'Off line.';
    else why = s.tempo > 0 ? 'Rushed.' : 'Lazy.';
  } else {
    why = s.timing > 0 ? 'Late.' : 'Early.';
  }
  return s.quality === 'shank' ? `${why} Shanked.` : why;
}

/** Free relief from an obstacle, said once: where it lay, and that the drop costs nothing. */
export const RELIEF_TEXT: Record<ReliefObstacle, string> = {
  shrub: 'In the brush. Free relief.',
  sage: 'In the sage. Free relief.',
  trunk: 'Against the trunk. Free relief.',
  rock: 'In the rocks. Free relief.',
  wall: 'Against the wall. Free relief.',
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
