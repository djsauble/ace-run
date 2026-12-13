import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import type { GameMode, RoundEngine } from '../../core/types';
import { createRoundWith } from '../round';
import { holeIt, player, roundConfig, short, testCourse, testDeps, throwTo } from './helpers';

const PARS = [3, 4, 3, 5, 3, 4, 3, 3, 4, 3, 5, 4, 3, 3, 4, 3, 4, 3];

interface Plan {
  /** Strokes each player means to take, per hole. */
  targets: number[][];
  /** Tee shot goes OB. */
  ob: boolean[][];
}

function makePlan(players: number, seed: number): Plan {
  const rng = createRng(seed);
  const targets = PARS.map((par) => Array.from({ length: players }, () => par - 1 + rng.int(4)));
  const ob = PARS.map(() => Array.from({ length: players }, () => rng.next() < 0.12));
  return { targets, ob };
}

/** What each hole should score: an OB tee shot costs a stroke, so nothing under 3 is possible. */
function expected(plan: Plan): number[][] {
  return plan.targets.map((row, h) => row.map((t, p) => (plan.ob[h][p] ? Math.max(3, t) : t)));
}

function playRound(mode: GameMode, plan: Plan) {
  const course = testCourse(PARS);
  const players = plan.targets[0].map((_, i) => player(i, { tee: i % 2 === 0 ? 'pro' : 'am' }));
  const deps = testDeps(course, {
    world: () => ({ ob: [{ minX: 30, maxX: 400, minZ: -400, maxZ: 400 }] }),
    patch: (w) => ({ ...w, tees: { pro: w.tees.pro, am: { ...w.tees.pro, z: -12 } } }),
  });
  const engine = createRoundWith(roundConfig(course, { mode, players, gimmeM: 3, maxOverPar: 4 }), deps);
  const teeOrders: number[][] = [];
  const scored: (number | null)[][] = PARS.map(() => players.map(() => null));
  const throws = players.map(() => 0);
  let guard = 0;
  while (engine.state.phase !== 'roundDone') {
    if (guard++ > 5000) throw new Error('round did not finish');
    const st = engine.state;
    if (st.phase === 'intro') {
      teeOrders.push(st.teeOrder.slice());
      engine.advance();
      continue;
    }
    if (st.phase === 'holeDone') {
      engine.advance();
      continue;
    }
    const t = engine.turn();
    if (!t) {
      engine.advance();
      continue;
    }
    const h = st.holeIndex;
    const p = t.playerIndex;
    throws[p] += 1;
    let out;
    if (t.throwNumber === 1 && plan.ob[h][p]) {
      out = throwTo(engine, { x: 45, z: -60 });
      expect(out.reason).toBe('ob');
    } else {
      const left = plan.targets[h][p] - t.throwNumber;
      out = left <= 0 ? holeIt(engine) : throwTo(engine, short(engine, 5 + 10 * left));
    }
    if (out.holeScore !== null) scored[h][p] = out.holeScore;
    engine.advance();
  }
  return { engine, teeOrders, scored, throws };
}

function checkTeeOrders(teeOrders: number[][], scores: number[][]): void {
  expect(teeOrders[0]).toEqual(scores[0].map((_, i) => i));
  for (let h = 1; h < teeOrders.length; h++) {
    const prev = teeOrders[h - 1];
    const want = prev.slice().sort((a, b) => scores[h - 1][a] - scores[h - 1][b] || prev.indexOf(a) - prev.indexOf(b));
    expect(teeOrders[h]).toEqual(want);
  }
}

function checkCard(engine: RoundEngine, want: number[][]): void {
  const card = engine.scorecard();
  expect(card.holeNumbers).toEqual(PARS.map((_, i) => i + 1));
  expect(card.pars).toEqual(PARS);
  expect(card.lengths).toEqual(PARS.map((p) => (p === 3 ? 100 : p === 4 ? 200 : 300)));
  const parTotal = PARS.reduce((a, b) => a + b, 0);
  card.rows.forEach((row, p) => {
    const mine = want.map((r) => r[p]);
    expect(row.scores).toEqual(mine);
    const total = mine.reduce((a, b) => a + b, 0);
    expect(row.total).toBe(total);
    expect(row.toPar).toBe(total - parTotal);
    expect(row.thru).toBe(18);
    expect(row.name).toBe(`P${p + 1}`);
  });
}

describe('a full 18-hole round', () => {
  it('reaches roundDone with a correct scorecard, tee order, and standings in stroke play', () => {
    const plan = makePlan(4, 2024);
    const want = expected(plan);
    // The plan must exercise penalties and tied holes, or the checks below prove little.
    expect(plan.ob.flat().filter(Boolean).length).toBeGreaterThan(2);
    expect(want.some((r) => new Set(r).size < r.length)).toBe(true);
    const { engine, teeOrders, scored, throws } = playRound('stroke', plan);
    expect(engine.state.phase).toBe('roundDone');
    expect(engine.turn()).toBeNull();
    expect(scored).toEqual(want);
    checkCard(engine, want);
    checkTeeOrders(teeOrders, want);
    expect(teeOrders).toHaveLength(18);

    const totals = want[0].map((_, p) => want.reduce((a, r) => a + r[p], 0));
    const s = engine.standings();
    for (const row of s) {
      expect(row.total).toBe(totals[row.playerIndex]);
      expect(row.rank).toBe(1 + totals.filter((t) => t < totals[row.playerIndex]).length);
    }
    expect(s.map((r) => r.rank)).toEqual(s.map((r) => r.rank).slice().sort((a, b) => a - b));

    engine.state.players.forEach((p, i) => {
      expect(p.stats.throws).toBe(throws[i]);
      expect(p.stats.obCount).toBe(plan.ob.filter((r) => r[i]).length);
      expect(p.penalties.reduce((a, b) => a + b, 0)).toBe(p.stats.obCount);
      expect(p.stats.fairwayTries).toBe(PARS.filter((x) => x >= 4).length);
    });
  });

  it('awards match play holes and skins from the same scores', () => {
    const plan = makePlan(2, 99);
    const want = expected(plan);
    const match = playRound('match', plan).engine;
    const won = [0, 0];
    for (const [a, b] of want) if (a !== b) won[a < b ? 0 : 1] += 1;
    expect(match.state.holesWon).toEqual(won);
    const diff = won[0] - won[1];
    const lead = diff === 0 ? 'AS' : `${Math.abs(diff)} UP`;
    expect(match.standings()[0].detail).toBe(lead);

    const skins = playRound('skins', plan).engine;
    const sw = [0, 0];
    let pot = 1;
    for (const [a, b] of want) {
      if (a === b) pot += 1;
      else {
        sw[a < b ? 0 : 1] += pot;
        pot = 1;
      }
    }
    expect(skins.state.skinsWon).toEqual(sw);
    expect(skins.state.skinsPot).toBe(pot);
    checkCard(skins, want);
  });

  it('is deterministic for the same seed', () => {
    const plan = makePlan(3, 5);
    const a = playRound('stroke', plan).engine;
    const b = playRound('stroke', plan).engine;
    expect(a.scorecard()).toEqual(b.scorecard());
    expect(a.windState()).toEqual(b.windState());
  });
});
