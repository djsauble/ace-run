/**
 * Bot seats. The real createBot when it works; otherwise the caddie's shot thrown through the real
 * swing controller with the persona's spreads, so a bot seat still plays like a person.
 */
import { degToRad } from '../../core/math';
import { createRng } from '../../core/rng';
import type { BotPersona, CaddieContext, ShotSetup, SwingContext, SwingMechanic, SwingResult } from '../../core/types';
import { analogPlanFor, runAnalog, runThreeClick } from '../../input';
import { aiModule } from './caddie';

export interface BotTurn {
  setup: ShotSetup;
  swing: SwingResult;
  /** The power the caddie wanted, for the meter tick. */
  powerTarget: number;
  note: string;
}

let botWarned = false;

/**
 * `advise` gives the caddie's shot for this lie; `swingCtx` builds the SwingContext for a setup.
 * Both come from the director so the fallback sees exactly what a human would.
 */
export function playBot(
  persona: BotPersona,
  seed: number,
  ctx: CaddieContext,
  mechanic: SwingMechanic,
  advise: () => { setup: ShotSetup; power: number; note: string },
  swingCtx: (setup: ShotSetup, power: number) => SwingContext,
): BotTurn {
  try {
    const createBot = aiModule()?.createBot;
    if (!createBot) throw new Error('bot module not loaded');
    const d = createBot(persona, seed).play(ctx, mechanic);
    if (d && d.setup && d.swing && Number.isFinite(d.swing.power)) {
      return { setup: { ...d.setup }, swing: { ...d.swing }, powerTarget: Math.min(1, Math.max(0, d.swing.power)), note: '' };
    }
    throw new Error('bot returned no decision');
  } catch (err) {
    if (!botWarned) {
      botWarned = true;
      console.warn('Bots unavailable; the director is using its own stand-in.', err);
    }
  }
  const a = advise();
  const rng = createRng(seed).fork('stand-in');
  const setup = { ...a.setup };
  if (rng.next() < persona.aimSlipChance) setup.heading += degToRad(persona.aimSlipDeg) * (rng.next() < 0.5 ? -1 : 1);
  const sctx = swingCtx(setup, a.power);
  const power = Math.max(0.05, Math.min(1.1, a.power + rng.gauss() * persona.powerSd));
  const swing =
    mechanic === 'analog'
      ? runAnalog(sctx, analogPlanFor(sctx, { power, path: rng.gauss() * persona.pathSd, tempo: rng.gauss() * persona.tempoSd }))
      : runThreeClick(sctx, { power, timingMs: rng.gauss() * persona.timingSdMs });
  return { setup, swing, powerTarget: a.power, note: a.note };
}
