/**
 * Bots (DESIGN §18 "Bot personas", §19): a model of a person at the controls. A bot asks the
 * caddie, sometimes slips the aim, then drives the real swing controller with human-sized
 * Gaussian misses, so playtests measure the same state machines a person plays.
 */
import { clamp, degToRad } from '../core/math';
import { createRng, type Rng } from '../core/rng';
import type {
  Bot, BotDecision, BotPersona, CaddieContext, DifficultyDef, LieInfo, ShotType, SwingContext, SwingMechanic,
} from '../core/types';
import { analogPlanFor, runAnalog, runThreeClick } from '../input/swingSim';
import { TUNING } from '../tuning';
import { type CaddiePlan, planShot } from './caddie';

/** A persona with no error at all: the caddie's own shot, thrown perfectly. For debug views and tests. */
export const PERFECT_PERSONA: BotPersona = {
  id: 'expert', label: 'Perfect', timingSdMs: 0, powerSd: 0, pathSd: 0, tempoSd: 0, aimSlipChance: 0, aimSlipDeg: 0,
};

/**
 * The swing context for a lie. Sweet spots shrink on bad lies: forgiveness is 1 on a clean lie
 * and 1 / errorFactor (to a tunable power) on a bad one. The director should build it the same way.
 */
export function swingContextFor(lie: LieInfo, difficulty: DifficultyDef, shot: ShotType, powerTarget: number): SwingContext {
  const f = Math.pow(1 / Math.max(1, lie.errorFactor), TUNING.caddie.bot.forgivenessPower);
  return { difficulty, shot, powerTarget, forgiveness: f };
}

/** What a bot did, with the caddie's plan behind it. */
export interface BotPlay extends BotDecision {
  plan: CaddiePlan;
  /** Aim slip applied (deg, right positive). */
  slipDeg: number;
}

export interface DetailedBot extends Bot {
  /** Like play, plus the caddie's plan and the slip. */
  playDetailed(ctx: CaddieContext, mechanic: SwingMechanic): BotPlay;
}

/**
 * Throw a caddie plan the way a persona would: maybe slip the aim, then run the real swing
 * controller with Gaussian misses. Draws a fixed count of numbers from `rng` every time.
 */
export function executePlan(persona: BotPersona, rng: Rng, ctx: CaddieContext, plan: CaddiePlan, mechanic: SwingMechanic): BotPlay {
  const setup = { ...plan.setup };
  const isPutt = setup.shot === 'putt';
  const bt = TUNING.caddie.bot;
  // Draw every number in a fixed order so one change never reshuffles the rest.
  const uSlip = rng.next();
  const uSide = rng.next();
  const uTail = rng.next();
  const gPower = rng.gauss();
  const gTiming = rng.gauss();
  const gPath = rng.gauss();
  const gTempo = rng.gauss();

  let slipDeg = 0;
  if (uSlip < persona.aimSlipChance) {
    // With the putt aimed by the game, a putt cannot slip.
    const scale = isPutt ? (ctx.difficulty.puttAssist === 'aimAndLine' ? 0 : bt.puttSlipScale) : 1;
    slipDeg = (uSide < 0.5 ? -1 : 1) * persona.aimSlipDeg * scale;
    setup.heading += degToRad(slipDeg);
  }
  // DESIGN §18: a badly held press is the power press ("holds the power press late or early more
  // often"). The release press, path, and tempo keep the persona's own spread.
  const tail = uTail < (bt.tailChance[persona.id] ?? 0) ? bt.tailScale : 1;
  // The persona's power spread is a press-timing miss on the reference meter (a drive at meter speed 1).
  // The same human miss is less power on a slower meter (Rookie, putts) and more on a faster one.
  const sw = TUNING.swing;
  const climb = (setup.shot === 'putt' ? sw.climbPuttS : sw.climbS) / Math.max(0.05, ctx.difficulty.meterSpeed);
  const powerSd = persona.powerSd * (sw.climbS / climb);
  const power = clamp(plan.power + gPower * powerSd * tail, 0.02, TUNING.swing.maxPower);
  const sctx = swingContextFor(ctx.lie, ctx.difficulty, setup.shot, plan.power);
  const swing = mechanic === 'threeClick'
    ? runThreeClick(sctx, { power, timingMs: gTiming * persona.timingSdMs })
    : runAnalog(sctx, analogPlanFor(sctx, {
      power,
      path: clamp(gPath * persona.pathSd, -1, 1),
      tempo: clamp(gTempo * persona.tempoSd, -1, 1),
    }));
  return { setup, swing, plan, slipDeg };
}

/** createBot, with playDetailed for tools that want the caddie's plan too. */
export function createDetailedBot(persona: BotPersona, seed: number): DetailedBot {
  const rng = createRng(seed);
  const playDetailed = (ctx: CaddieContext, mechanic: SwingMechanic): BotPlay => executePlan(persona, rng, ctx, planShot(ctx), mechanic);
  return {
    persona,
    play: (ctx, mechanic) => {
      const p = playDetailed(ctx, mechanic);
      return { setup: p.setup, swing: p.swing };
    },
    playDetailed,
  };
}

export function createBot(persona: BotPersona, seed: number): Bot {
  const b = createDetailedBot(persona, seed);
  return { persona: b.persona, play: b.play };
}
