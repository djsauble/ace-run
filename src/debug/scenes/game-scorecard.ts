/**
 * The round engine end to end on test worlds: four players, 18 holes, scripted throws with some
 * OB. Prints the scorecard, standings, stats, and every callout as plain tables. `?mode=match|skins`.
 */
import { createRng } from '../../core/rng';
import type { DebugScene, GameMode } from '../../core/types';
import { formatToPar } from '../../core/units';
import { createRoundWith } from '../../game';
import { holeIt, player, roundConfig, short, testCourse, testDeps, throwTo } from '../../game/__tests__/helpers';

const PARS = [3, 4, 3, 5, 3, 4, 3, 3, 4, 3, 5, 4, 3, 3, 4, 3, 4, 3];

const scene: DebugScene = ({ root, params, ready }) => {
  const mode = (params.get('mode') ?? 'stroke') as GameMode;
  const course = testCourse(PARS);
  const deps = testDeps(course, { world: () => ({ ob: [{ minX: 30, maxX: 400, minZ: -400, maxZ: 400 }] }) });
  const players = [0, 1, 2, 3].map((i) => player(i, { color: ['#32CD32', '#F2A541', '#5AB1F2', '#E86A92'][i] }));
  const engine = createRoundWith(roundConfig(course, { mode, players }), deps);
  const rng = createRng(11);
  const log: string[] = [];
  const plan = PARS.map((par) => players.map(() => ({ target: par - 1 + rng.int(4), ob: rng.next() < 0.1 })));

  while (engine.state.phase !== 'roundDone') {
    const t = engine.turn();
    if (!t) {
      engine.advance();
      continue;
    }
    const h = engine.state.holeIndex;
    const step = plan[h][t.playerIndex];
    const o = t.throwNumber === 1 && step.ob
      ? throwTo(engine, { x: 45, z: -60 })
      : step.target - t.throwNumber <= 0 ? holeIt(engine) : throwTo(engine, short(engine, 5 + 10 * (step.target - t.throwNumber)));
    log.push(`H${h + 1} P${t.playerIndex + 1} throw ${t.throwNumber} ${t.forScore}: ${o.callouts.join(', ') || '-'}`);
    engine.advance();
  }

  const card = engine.scorecard();
  const css = 'font: 15px/1.4 "Iowan Old Style", Palatino, Georgia, serif; font-variant-numeric: tabular-nums lining-nums;';
  const cell = 'padding: 2px 6px; border-bottom: 1px solid #343231; text-align: right;';
  const head = ['', ...card.holeNumbers.map(String), 'Tot', 'Par'];
  const rows = [
    ['Par', ...card.pars.map(String), String(card.pars.reduce((a, b) => a + b, 0)), ''],
    ...card.rows.map((r) => [r.name, ...r.scores.map(String), String(r.total), formatToPar(r.toPar)]),
  ];
  const table = (hdr: string[], body: string[][]) =>
    `<table style="border-collapse: collapse; margin-bottom: 16px;"><tr>${hdr.map((x) => `<th style="${cell}">${x}</th>`).join('')}</tr>`
    + body.map((r) => `<tr>${r.map((x) => `<td style="${cell}">${x}</td>`).join('')}</tr>`).join('') + '</table>';
  const standings = engine.standings().map((s) => [String(s.rank), s.name, String(s.total), formatToPar(s.toPar), String(s.thru), s.detail]);
  const stats = engine.state.players.map((p, i) => [
    players[i].name, String(p.stats.throws), `${p.stats.fairwayHits}/${p.stats.fairwayTries}`, String(p.stats.c1InReg),
    `${p.stats.c1xMakes}/${p.stats.c1xTries}`, `${p.stats.c2Makes}/${p.stats.c2Tries}`, String(p.stats.obCount),
    String(p.stats.birdiesOrBetter), `${p.stats.scrambles}/${p.stats.scrambleTries}`,
  ]);

  const panel = document.createElement('div');
  panel.setAttribute('style', `${css} position: fixed; inset: 0; overflow: auto; padding: 20px; background: #FAF9F6; color: #343231;`);
  panel.innerHTML = `<h2 style="margin: 0 0 8px;">${card.courseName}, ${mode}. Phase: ${engine.state.phase}.</h2>`
    + table(head, rows)
    + table(['Rank', 'Name', 'Total', 'To par', 'Thru', 'Detail'], standings)
    + table(['Name', 'Throws', 'Fairway', 'C1 reg', 'C1X', 'C2', 'OB', 'Birdies', 'Scrambles'], stats)
    + `<pre style="font-size: 12px; columns: 3;">${log.join('\n')}</pre>`;
  root.appendChild(panel);
  ready();
};

export default scene;
