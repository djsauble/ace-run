/** Caddie, bots, and the balance harness (DESIGN §8, §19). Pure logic: runs in Node. */
export { suggestShot, planShot, warmCaddie, reachOf, caddieDebug, type CaddiePlan } from './caddie';
export { createBot, createDetailedBot, executePlan, swingContextFor, PERFECT_PERSONA, type BotPlay, type DetailedBot } from './bot';
export {
  simulateRound, simulateRoundWith, THROW_CAP, type RoundReport, type PlayerReport, type ThrowRecord, type ThrowResultKind, type ThrowTrace,
} from './harness';
