/**
 * The caddie as the director sees it: the real suggestShot when it works, a plain fallback when it
 * throws, and solvePutt for every putt (the solver carries the make chance and the meter tick).
 */
import { dist2D } from '../../core/math';
import type {
  Bot, BotPersona, CaddieContext, CaddieSuggestion, DifficultyDef, DiscDef, GolferDef, HoleWorld, LieInfo, PuttSolution, ShotSetup,
  ShotType, SwingContext, Vec3, WindField,
} from '../../core/types';
import { discById } from '../../data';
import { defaultSetup, predictFlight, solvePutt } from '../../physics';
import { releasePoint } from '../../physics/throwModel';
import { headingTo, pathPointAhead } from './geometry';

export interface Advice {
  setup: ShotSetup;
  /** Swing power for the meter tick, 0..1. */
  power: number;
  note: string;
  /** Where the caddie means the disc to rest. The tick for any other setup is solved to its range. Null: unknown. */
  target: Vec3 | null;
  /** Set for putts. */
  putt: PuttSolution | null;
  /** False when the fallback stood in for the real caddie. */
  fromCaddie: boolean;
}

/** The golfer's bag, slowest disc first, for disc next and previous. */
export function sortedBag(golfer: GolferDef): DiscDef[] {
  const out: DiscDef[] = [];
  for (const id of golfer.bag) {
    try {
      out.push(discById(id));
    } catch {
      // A bad id in a custom golfer's bag should not cost the round.
    }
  }
  if (out.length === 0) out.push(discById(golfer.putterId));
  return out.sort((a, b) => a.speed - b.speed || a.name.localeCompare(b.name));
}

export function putterFor(golfer: GolferDef, bag: DiscDef[]): DiscDef {
  return bag.find((d) => d.id === golfer.putterId) ?? bag.find((d) => d.class === 'putter') ?? bag[0];
}

/** The pinned AI exports, typed here so this file does not follow that module's edits. */
export interface AiModule {
  suggestShot?: (ctx: CaddieContext) => CaddieSuggestion;
  createBot?: (persona: BotPersona, seed: number) => Bot;
  /** Fills the caddie's reach table for a bag, so the first lie is as quick as the rest. */
  warmCaddie?: (golfer: GolferDef, bag: DiscDef[]) => void;
  /** The bots' swing context; humans get the same one so the two stay comparable. */
  swingContextFor?: (lie: LieInfo, difficulty: DifficultyDef, shot: ShotType, powerTarget: number) => SwingContext;
}

/** Warm the caddie for a golfer while the course loads. Quiet when the caddie cannot. */
export function warmCaddieFor(golfer: GolferDef, bag: DiscDef[]): void {
  try {
    ai?.warmCaddie?.(golfer, bag);
  } catch (err) {
    console.warn('Caddie warm-up failed.', err);
  }
}

/** The swing context for a lie: the caddie module's when it has one, else 1 / errorFactor. */
export function swingContextFor(lie: LieInfo | null, difficulty: DifficultyDef, shot: ShotType, powerTarget: number): SwingContext {
  const power = Math.max(0, Math.min(1, powerTarget));
  if (lie && ai?.swingContextFor) {
    try {
      const c = ai.swingContextFor(lie, difficulty, shot, power);
      if (c && Number.isFinite(c.forgiveness) && c.forgiveness > 0) return c;
    } catch {
      // Fall through to the plain rule.
    }
  }
  const forgiveness = lie ? Math.max(0.4, Math.min(1, 1 / Math.max(1, lie.errorFactor))) : 1;
  return { difficulty, shot, powerTarget: power, forgiveness };
}

/** Loaded lazily, so a caddie module mid-edit or broken cannot take the round down with it. */
let ai: AiModule | null = null;

export async function loadAi(): Promise<AiModule | null> {
  try {
    ai = (await import('../../ai')) as unknown as AiModule;
  } catch (err) {
    console.warn('Caddie and bot module failed to load; using stand-ins.', err);
    ai = null;
  }
  return ai;
}

export function aiModule(): AiModule | null {
  return ai;
}

let caddieWarned = false;

/** Ask the real caddie; fall back quietly when it is missing or returns nonsense. */
export function adviseShot(ctx: CaddieContext): Advice {
  try {
    if (!ai?.suggestShot) throw new Error('caddie module not loaded');
    const s = ai.suggestShot(ctx);
    if (validSetup(s.setup, ctx.bag) && Number.isFinite(s.power)) {
      const target = s.target && [s.target.x, s.target.y, s.target.z].every(Number.isFinite) ? { ...s.target } : null;
      return { setup: { ...s.setup }, power: clampPower(s.power), note: s.note ?? '', target, putt: null, fromCaddie: true };
    }
    throw new Error('caddie returned an unusable setup');
  } catch (err) {
    if (!caddieWarned) {
      caddieWarned = true;
      console.warn('Caddie unavailable; the director is using its own fallback.', err);
    }
    return fallbackAdvice(ctx);
  }
}

function validSetup(s: ShotSetup | undefined, bag: DiscDef[]): boolean {
  if (!s || !bag.some((d) => d.id === s.discId)) return false;
  return [s.heading, s.hyzerDeg, s.launchDeg, s.noseDeg].every(Number.isFinite);
}

function clampPower(p: number): number {
  return Math.max(0.05, Math.min(1, p));
}

/**
 * Aim at the basket when it is in range, else at the fairway about a drive ahead. Pick the bag
 * disc whose perfect full-power throw rests nearest that spot, then back the power off if it runs
 * long. Only used until the real caddie works.
 */
export function fallbackAdvice(ctx: CaddieContext): Advice {
  const { world, golfer, lie, wind } = ctx;
  const bag = ctx.bag.length ? ctx.bag : sortedBag(golfer);
  const pos = lie.position;
  const reach = 115;
  const target = lie.distanceToBasket <= reach + 10 ? world.basket : pathPointAhead(world, pos, reach);
  const heading = headingTo(pos, target);
  const want = dist2D(pos.x, pos.z, target.x, target.z);
  const style = golfer.preferredStyle;
  const shot = want < 45 ? 'approach' : 'drive';

  let best: { disc: DiscDef; setup: ShotSetup; score: number; total: number } | null = null;
  for (const disc of bag) {
    if (shot === 'drive' && disc.class === 'putter' && bag.length > 2) continue;
    const setup = defaultSetup(golfer, disc, style, shot, heading);
    const p = predictFlight(world, wind, golfer, disc, setup, 1, lie);
    const score = dist2D(p.rest.x, p.rest.z, target.x, target.z) + (p.restOb ? 80 : 0) + (p.blocked ? 25 : 0);
    if (!best || score < best.score) best = { disc, setup, score, total: p.total };
  }
  if (!best) {
    const disc = bag[0];
    return { setup: defaultSetup(golfer, disc, style, shot, heading), power: 1, note: '', target: { ...target }, putt: null, fromCaddie: false };
  }
  let power = 1;
  if (best.total > want * 1.1) {
    let lo = 0.2;
    let hi = 1;
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) / 2;
      const p = predictFlight(world, wind, golfer, best.disc, best.setup, mid, lie);
      if (p.total > want) hi = mid;
      else lo = mid;
    }
    power = (lo + hi) / 2;
  }
  const note = target === world.basket ? `${best.disc.name} at the pin.` : `${best.disc.name} down the fairway.`;
  return { setup: best.setup, power: clampPower(power), note, target: { ...target }, putt: null, fromCaddie: false };
}

/** Heading from the putt's release point straight at the pole, for 'line' and 'none' assists. */
export function headingAtPole(world: HoleWorld, golfer: GolferDef, lie: LieInfo): number {
  let h = headingTo(lie.position, world.basket);
  const rp = { x: 0, y: 0, z: 0 };
  // The release point sits to the throwing side and depends on the heading; two passes settle it.
  for (let i = 0; i < 2; i++) {
    releasePoint(golfer, 'backhand', 'putt', lie.position, h, rp);
    h = headingTo(rp, world.basket);
  }
  return h;
}

/** A putt: solvePutt, then aim it the way the difficulty's putt assist says. */
export function puttAdvice(
  world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, difficulty: DifficultyDef,
): Advice {
  const sol = solvePutt(world, wind, golfer, disc, lie, difficulty);
  const setup = { ...sol.setup, discId: disc.id };
  if (difficulty.puttAssist !== 'aimAndLine') setup.heading = headingAtPole(world, golfer, lie);
  const note = difficulty.puttAssist === 'aimAndLine' ? `${disc.name}. Firm, into the heart of the chains.` : `${disc.name}. Aimed at the pole. Read the wind.`;
  return { setup, power: clampPower(sol.power), note, target: { ...world.basket }, putt: sol, fromCaddie: true };
}
