/**
 * The reaction library's catalog, and choosing a reaction. Plain data and pure functions, so the
 * director and the data tests can use them without loading three.js; the motions themselves are in
 * reactions-clips.ts.
 *
 * A clip id is a library name, optionally followed by modifiers that keep a shared clip personal:
 * `:slow` and `:quick` change its tempo, `:small` and `:big` how far the hips, spine, and head go
 * (the arms keep their reach, so a smaller clip never pulls a hand into the body). For example
 * 'nodClap:slow:small'.
 */
import type { Callout, GolferDef, ReactionMood, ThrowOutcome } from '../../core/types';

export const MOODS: readonly ReactionMood[] = ['ace', 'great', 'good', 'ok', 'bad', 'awful'];

export type ReactionSize = 'big' | 'medium' | 'small';

export interface ReactionInfo {
  /** Moods this clip suits. */
  moods: readonly ReactionMood[];
  size: ReactionSize;
  /** The one golfer whose signature this is; only they use it, and only for an ace or a great moment. */
  signature?: string;
  /** Reaches for a hat brim; golfers without a brimmed hat get a touch to the brow instead. */
  brim?: boolean;
  /** One of the six clips every golfer has; these take no modifiers. */
  builtIn?: boolean;
  /** What it looks like, for sheets and editors. */
  label: string;
}

/** Every reaction clip besides idle. The six built-in clips are listed too, so moods can fall back on them. */
export const REACTIONS: Record<string, ReactionInfo> = {
  // Built in.
  celebrate: { moods: ['ace', 'great'], size: 'big', builtIn: true, label: 'Arms up, twice' },
  fistPump: { moods: ['great', 'good'], size: 'medium', builtIn: true, label: 'Fist pump' },
  wave: { moods: ['ok'], size: 'small', builtIn: true, label: 'Wave' },
  dejected: { moods: ['bad', 'awful'], size: 'medium', builtIn: true, label: 'Hands on hips' },
  shrug: { moods: ['bad', 'ok'], size: 'small', builtIn: true, label: 'Shrug' },

  // Signatures, one per golfer.
  sightLine: { moods: ['ace', 'great'], size: 'big', signature: 'mara', label: 'Lays a flat hand along the line, sights it, and locks a fist' },
  cannonRoar: { moods: ['ace', 'great'], size: 'big', signature: 'dane', label: 'Double flex and a roar' },
  deadbolt: { moods: ['ace', 'great'], size: 'big', signature: 'priya', label: 'Turns the key, walks it off' },
  fingerGuns: { moods: ['ace', 'great'], size: 'big', signature: 'tomas', label: 'Finger guns, blows off the smoke' },
  vanish: { moods: ['ace', 'great'], size: 'big', signature: 'june', label: 'A magician’s reveal and a bow' },
  easyNow: { moods: ['ace', 'great'], size: 'big', signature: 'bo', label: 'Tips the cap to the gallery, then pats the air: easy, easy' },
  sculpt: { moods: ['ace', 'great'], size: 'big', signature: 'ingrid', label: 'Traces the flight on her toes' },
  shadowBox: { moods: ['ace', 'great'], size: 'big', signature: 'kofi', label: 'Shadow-boxing combination' },
  kneePump: { moods: ['ace', 'great'], size: 'big', signature: 'marcus', label: 'Double fist pump from the knees, then the cap' },
  spinTip: { moods: ['ace', 'great'], size: 'big', signature: 'nathan', label: 'A smooth spin into a hat tip' },
  shimmy: { moods: ['ace', 'great'], size: 'big', signature: 'caleb', label: 'Shoulder shimmy' },
  finishLine: { moods: ['ace', 'great'], size: 'big', signature: 'daniel', label: 'Runs it in and breaks the tape' },

  // Shared celebrations.
  armsUpHop: { moods: ['ace', 'great'], size: 'big', label: 'Both arms up with a hop' },
  doublePump: { moods: ['great', 'good'], size: 'big', label: 'Double fist pump' },
  pointSky: { moods: ['great', 'good'], size: 'medium', label: 'Points to the sky' },
  taDa: { moods: ['great', 'good'], size: 'medium', label: 'Ta-da' },
  bow: { moods: ['great', 'good'], size: 'medium', label: 'A deep bow' },
  spinPoint: { moods: ['great', 'good'], size: 'big', label: 'Spins into a point' },
  flex: { moods: ['great', 'good'], size: 'medium', label: 'A flex' },
  jogSpot: { moods: ['great', 'good'], size: 'medium', label: 'Jogs on the spot, arms up' },
  pointChains: { moods: ['good', 'great'], size: 'medium', label: 'Points at the chains' },
  fistClench: { moods: ['good', 'ok', 'great'], size: 'small', label: 'A low fist clench' },
  chefKiss: { moods: ['good'], size: 'small', label: 'Chef’s kiss' },
  nodClap: { moods: ['ok', 'good'], size: 'small', label: 'A slow nod and a small clap' },
  hatTip: { moods: ['ok', 'good'], size: 'small', brim: true, label: 'Takes the brim and tips it with a nod' },
  capAdjust: { moods: ['ok', 'good'], size: 'small', brim: true, label: 'Pinches the brim and settles the cap' },
  browWipe: { moods: ['ok'], size: 'small', label: 'Wipes the brow, relieved' },

  // Frustration.
  headShake: { moods: ['bad', 'awful', 'ok'], size: 'small', label: 'A slow head shake' },
  lookSky: { moods: ['bad', 'awful'], size: 'medium', label: 'Looks to the sky' },
  throwHand: { moods: ['bad'], size: 'medium', label: 'A hand thrown out at the basket, then slapped on the thigh' },
  kickGrass: { moods: ['bad', 'awful'], size: 'medium', label: 'Kicks at the grass' },
  handsOnHead: { moods: ['awful', 'bad'], size: 'medium', label: 'Hands on the head' },
  slumpKnees: { moods: ['awful'], size: 'big', label: 'Slumps, hands on knees' },
  hangHead: { moods: ['awful', 'bad'], size: 'medium', label: 'Hands on hips, head hanging' },
};

/** What a golfer without their own list, or without a mood in it, falls back on. Most typical first. */
export const DEFAULT_REACTIONS: Record<ReactionMood, readonly string[]> = {
  ace: ['armsUpHop', 'celebrate'],
  great: ['armsUpHop', 'doublePump', 'pointSky', 'celebrate'],
  good: ['fistPump', 'pointChains', 'fistClench'],
  ok: ['nodClap', 'fistClench'],
  bad: ['headShake', 'throwHand', 'lookSky'],
  awful: ['hangHead', 'handsOnHead', 'slumpKnees'],
};

export const MODIFIERS = ['slow', 'quick', 'small', 'big'] as const;
export type Modifier = (typeof MODIFIERS)[number];

/** Split 'nodClap:slow:small' into its library name and modifiers; null when it is not a library clip. */
export function parseReactionId(id: string): { base: string; mods: Modifier[] } | null {
  const [base, ...rest] = id.split(':');
  if (!REACTIONS[base] || (REACTIONS[base].builtIn && rest.length > 0)) return null;
  for (const m of rest) if (!(MODIFIERS as readonly string[]).includes(m)) return null;
  return { base, mods: rest as Modifier[] };
}

export function isReactionId(id: string): boolean {
  return parseReactionId(id) !== null;
}

export function reactionInfo(id: string): ReactionInfo | null {
  const p = parseReactionId(id);
  return p ? REACTIONS[p.base] : null;
}

/** The golfer whose signature this clip is, if any. */
export function signatureOf(id: string): string | undefined {
  return reactionInfo(id)?.signature;
}

/** Moods the signature is kept for. */
export const SIGNATURE_MOODS: ReadonlySet<ReactionMood> = new Set(['ace', 'great']);

/**
 * The clips a golfer may use for a mood, most characteristic first: their own list with unknown ids
 * and other golfers' signatures dropped (and their own signature only in the top moods), else the
 * library's defaults.
 */
export function reactionChoices(golfer: GolferDef, mood: ReactionMood): string[] {
  const own = (golfer.reactions?.[mood] ?? []).filter((id) => {
    const info = reactionInfo(id);
    if (!info) return false;
    if (info.signature) return info.signature === golfer.id && SIGNATURE_MOODS.has(mood);
    return true;
  });
  return own.length > 0 ? own : [...DEFAULT_REACTIONS[mood]];
}

/** Integer hash, so a counter or a seed spreads evenly over the choices. */
function mix(n: number): number {
  let h = (n | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Choose a reaction for a golfer and a mood. `seed` is any integer (a throw counter will do); the
 * same seed gives the same clip. Never returns `previous` when there is any other choice, reaching
 * into the neighbouring mood if a list has only one clip. An ace always takes the first ace clip,
 * the signature; a great moment takes the first great clip about half the time.
 */
export function pickReaction(golfer: GolferDef, mood: ReactionMood, seed: number, previous?: string | null): string {
  let list = reactionChoices(golfer, mood);
  if (previous && list.length === 1 && list[0] === previous) {
    const near: ReactionMood = mood === 'ace' ? 'great' : mood === 'awful' ? 'bad' : mood === 'bad' ? 'awful' : mood === 'ok' ? 'good' : mood === 'good' ? 'ok' : 'good';
    list = [...list, ...reactionChoices(golfer, near).filter((id) => id !== previous)];
  }
  let i: number;
  if (mood === 'ace') {
    i = 0;
  } else if (mood === 'great' && list.length > 1) {
    // Twice the weight on the most characteristic.
    const r = mix(seed) % (list.length + 1);
    i = r <= 1 ? 0 : r - 1;
  } else {
    i = mix(seed) % list.length;
  }
  if (previous && list[i] === previous && list.length > 1) i = (i + 1) % list.length;
  return list[i];
}

/** Remembers each golfer's last reaction so a run of throws never repeats one back to back. */
export class ReactionChooser {
  private readonly last = new Map<string, string>();
  private count = 0;
  constructor(private seed = 0) {}
  /** Start a new round's run: its own seed, so each round's sequence differs, and nothing remembered. */
  reseed(seed: number): void {
    this.seed = seed | 0;
    this.count = 0;
    this.last.clear();
  }
  next(golfer: GolferDef, mood: ReactionMood): string {
    const id = pickReaction(golfer, mood, this.seed * 7919 + this.count++, this.last.get(golfer.id));
    this.last.set(golfer.id, id);
    return id;
  }
}

/* ───────────────────────────── Moods ───────────────────────────── */

const GREAT: ReadonlySet<Callout> = new Set(['albatross', 'eagle', 'throwIn', 'longPutt']);
const GOOD: ReadonlySet<Callout> = new Set(['birdie', 'parked', 'bigDrive']);
const AWFUL: ReadonlySet<Callout> = new Set(['ob', 'water', 'doubleBogey', 'worse']);

/** A missed putt from this close stings (circle 1). */
const MAKEABLE_M = 10;

/**
 * How a golfer feels about a throw, or null for an everyday throw that needs no reaction.
 * `startLeftM` is the distance to the pin before the throw; with it a tree hit that kept the disc
 * from getting even halfway there counts as costly, and with `putt` a miss from inside the circle
 * is a bad moment.
 */
export function reactionMood(o: ThrowOutcome, ctx: { startLeftM?: number; putt?: boolean } = {}): ReactionMood | null {
  const has = (c: Callout) => o.callouts.includes(c);
  const any = (set: ReadonlySet<Callout>) => o.callouts.some((c) => set.has(c));
  if (has('ace')) return 'ace';
  if (o.reason === 'ob' || o.reason === 'water' || has('ob') || has('water')) return 'awful';
  if (any(GREAT)) return 'great';
  if (has('doubleBogey') || has('worse')) return 'awful';
  if (any(AWFUL)) return 'awful';
  if (has('spitOut') || has('bogey') || has('mando') || o.reason === 'mando' || has('hazard') || o.penalty > 0) return 'bad';
  if (any(GOOD)) return 'good';
  if (has('par')) return 'ok';
  if (o.holed) return 'ok';
  if (ctx.putt && ctx.startLeftM !== undefined && ctx.startLeftM <= MAKEABLE_M) return 'bad';
  if (has('treeHit') && ctx.startLeftM !== undefined && ctx.startLeftM > 0) {
    const gained = ctx.startLeftM - o.distanceLeftM;
    if (gained < ctx.startLeftM * 0.5) return 'bad';
  }
  return null;
}
