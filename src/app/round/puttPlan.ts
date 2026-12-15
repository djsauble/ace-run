/**
 * A putter changed during a putt turn (DESIGN §8: a new putter flies a new line; a setup the player
 * changed while the turn's plan was out stands). Pure, so the director's choices can be tested alone.
 */

/**
 * What a putter change asks for: a solve in the worker, one made here, or, while the turn's own plan
 * is out, nothing yet: the putter is solved once that plan lands.
 */
export function puttAsk(turnPlanOut: boolean, worker: boolean): 'worker' | 'here' | 'after-plan' {
  if (turnPlanOut) return 'after-plan';
  return worker ? 'worker' : 'here';
}

/**
 * The turn's plan landed: the putter to solve the putt for, or null. Only the last putter picked
 * while the plan was out, and only while the setup in hand is still a putt with it.
 */
export function puttAfterPlan(picked: string | null, setup: { discId: string; shot: string } | null, puttLie: boolean): string | null {
  if (!picked || !setup || !puttLie) return null;
  return setup.shot === 'putt' && setup.discId === picked ? picked : null;
}
