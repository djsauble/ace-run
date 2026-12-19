/**
 * The caddie's one-liner, in the house voice: short phrases, plain words, no exclamation marks.
 * "Tempest, flat, right side. It fades home."
 */
import type { DiscDef, ShotSetup, WallKind } from '../core/types';

export type TargetKind = 'basket' | 'layup' | 'punch';
/**
 * Why the throw goes where it goes. The wall plays name what the flight does about a wall: over
 * it, through a gate or a window, round its end, or short of one left for the next throw.
 */
export type LayupReason =
  | 'reach' | 'water' | 'ob' | 'corner' | 'trees' | 'gap' | 'over' | 'mando'
  | 'overWall' | 'gate' | 'window' | 'wallEnd' | 'wall' | null;

export interface ShotNoteInput {
  disc: DiscDef;
  setup: ShotSetup;
  power: number;
  kind: TargetKind;
  reason: LayupReason;
  /** Aim offset from the target at the target's distance, right positive (m). */
  aimRight: number;
  /** Where the rest ends up against the aim line, right positive (m). */
  restRight: number;
  /** The throw's fade side: −1 left, 1 right. */
  fadeSide: -1 | 1;
  /** Planned rest from the basket (m). */
  restLeft: number;
  /** A side with trouble worth naming: −1 left, 1 right, 0 none. */
  danger: -1 | 0 | 1;
  /** Trouble short (−1) or long (1), when it is not to one side. */
  dangerLong: -1 | 0 | 1;
  dangerWater: boolean;
  /** The kind of wall a wall play is about, for the word: a railing is not a wall. */
  wallKind?: WallKind;
}

/** The line for a wall play, or null. */
function wallLine(reason: LayupReason, kind: WallKind | undefined): string | null {
  const thing = kind === 'railing' ? 'railing' : kind === 'log' ? 'log' : 'wall';
  switch (reason) {
    case 'overWall': return `Over the ${thing}.`;
    case 'gate': return 'Through the gate.';
    case 'window': return 'Through the window.';
    case 'wallEnd': return `Round the end of the ${thing}.`;
    case 'wall': return `Lay up short of the ${thing}.`;
    default: return null;
  }
}

function angleWord(hyzerDeg: number): string {
  if (hyzerDeg >= 25) return 'big hyzer';
  if (hyzerDeg >= 4) return 'hyzer';
  if (hyzerDeg <= -25) return 'big anhyzer';
  if (hyzerDeg <= -4) return 'anhyzer';
  return 'flat';
}

function aimWord(right: number, kind: TargetKind): string {
  const a = Math.abs(right);
  const side = right > 0 ? 'right' : 'left';
  if (a < 2.5) return kind === 'basket' ? 'at the pin' : 'down the middle';
  if (a < 7) return `a touch ${side}`;
  if (a < 15) return `${side} side`;
  return `well ${side}`;
}

function shotWord(setup: ShotSetup): string {
  const style = setup.style === 'backhand' ? '' : ` ${setup.style}`;
  return setup.shot === 'approach' ? `${style} approach` : style;
}

export function shotNote(n: ShotNoteInput): string {
  const overhand = n.setup.style === 'tomahawk' || n.setup.style === 'thumber';
  const angle = overhand ? '' : ` ${angleWord(n.setup.hyzerDeg)},`;
  const first = `${n.disc.name}${shotWord(n.setup)},${angle} ${aimWord(n.aimRight, n.kind)}.`;
  const parts = [first];
  const pct = Math.round(n.power * 20) * 5;
  const wall = wallLine(n.reason, n.wallKind);
  if (wall) parts.push(wall);
  else if (n.kind === 'basket') {
    const fadeAmount = n.restRight * n.fadeSide;
    if (n.restLeft > 12) parts.push('Get it near the circle.');
    else if (fadeAmount > 3) parts.push('It fades home.');
    else if (fadeAmount < -3) parts.push('It turns over and rides home.');
    else parts.push(pct < 85 ? `Smooth, ${pct} percent.` : 'Straight at it.');
  } else {
    switch (n.reason) {
      case 'water': parts.push('Lay up short of the water.'); break;
      case 'ob': parts.push('Lay up. Out of bounds is in range.'); break;
      case 'corner': parts.push('Lay up to the corner.'); break;
      case 'trees': parts.push(n.kind === 'punch' ? 'Punch out to the fairway.' : 'Leave a clear look.'); break;
      case 'gap': parts.push(n.kind === 'punch' ? 'Keep it low. Get out of trouble.' : 'Keep it low through the gap.'); break;
      case 'over': parts.push(n.kind === 'punch' ? 'Get it up and out of trouble.' : 'Up and over the trouble.'); break;
      case 'mando': parts.push('Respect the mando.'); break;
      default: parts.push(pct >= 95 ? 'Full power. Find the fairway.' : `${pct} percent. Find the fairway.`);
    }
  }
  if (n.reason !== 'water' && n.reason !== 'ob') {
    if (n.danger !== 0) {
      const side = n.danger > 0 ? 'right' : 'left';
      parts.push(n.dangerWater ? `Water ${side}.` : `Stay away from the ${side}.`);
    } else if (n.dangerLong !== 0) {
      const where = n.dangerLong > 0 ? 'Long' : 'Short';
      parts.push(n.dangerWater ? `${where} is wet.` : `${where} is out.`);
    }
  }
  return parts.join(' ');
}

export function puttNote(disc: DiscDef, crossRight: number, headwind: number, makeChance: number): string {
  const parts = [`${disc.name}. Center chains.`];
  if (Math.abs(crossRight) >= 1.5) parts.push(`Start it ${crossRight > 0 ? 'left' : 'right'} of the pole. The wind brings it back.`);
  else if (headwind >= 2) parts.push('Firm into the wind.');
  else if (headwind <= -2) parts.push('Soft. The wind carries it.');
  else if (makeChance >= 0.9) parts.push('Knock it in.');
  else if (makeChance < 0.3) parts.push('Give it a chance.');
  else parts.push('Smooth and level.');
  return parts.join(' ');
}
