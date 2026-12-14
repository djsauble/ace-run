/**
 * A turn's plan: the caddie's advice for a person, or a bot's whole turn. Pure, from plain inputs,
 * so the preview worker can run it at the start of a turn while the frame goes on, and the director
 * can run the same function when there is no worker. Same code, same inputs, same plan.
 */
import type { BotPersona, CaddieContext, DifficultyDef, DiscDef, GolferDef, HoleWorld, LieInfo, SwingMechanic, WindField } from '../../core/types';
import { playBot, type BotTurn } from './bots';
import { adviseShot, puttAdvice, putterFor, swingContextFor, type Advice } from './caddie';

export interface BotSpec {
  persona: BotPersona;
  seed: number;
  mechanic: SwingMechanic;
}

export interface TurnPlan {
  /** The caddie's advice for a person's turn, or for a new putter. */
  advice: Advice | null;
  /** A bot's turn. */
  bot: BotTurn | null;
}

/** The caddie for a lie: solvePutt inside circle 2 (with `putter`, or the golfer's own), else the full caddie. */
export function adviceFor(ctx: CaddieContext, putter?: DiscDef): Advice {
  const lie = ctx.lie;
  if (putter || (lie.inCircle2 && !lie.onTee)) {
    return puttAdvice(ctx.world, ctx.wind, ctx.golfer, putter ?? putterFor(ctx.golfer, ctx.bag), lie, ctx.difficulty);
  }
  return adviseShot(ctx);
}

export function planTurn(
  world: HoleWorld, wind: WindField, golfer: GolferDef, bag: DiscDef[], lie: LieInfo, difficulty: DifficultyDef,
  bot: BotSpec | null, putter?: DiscDef,
): TurnPlan {
  const ctx: CaddieContext = { world, wind, golfer, bag, lie, difficulty };
  if (bot) {
    const turn = playBot(bot.persona, bot.seed, ctx, bot.mechanic, () => adviceFor(ctx), (s, p) => swingContextFor(lie, difficulty, s.shot, p));
    return { advice: null, bot: turn };
  }
  return { advice: adviceFor(ctx, putter), bot: null };
}
