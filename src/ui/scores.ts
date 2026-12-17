/** Scorecard, hole summary, and results. All read the card and standings the director sets. */
import type { GameMode, PlayerStats, Scorecard, Standing } from '../core/types';
import type { Screen, UiCtx } from './ctx';
import { h, setText } from './dom';
import { MODE_LABEL, dist, holeOfText, holeScoreName, percent, toPar, winnerLine } from './format';
import { screenShell } from './menus';
import { Nav } from './nav';
import { button } from './widgets';

/** Shape for a score, so it never rests on color: circles under par, squares over. */
function scoreShape(strokes: number, par: number): string {
  if (strokes <= 0) return '';
  const d = strokes - par;
  if (strokes === 1 || d <= -2) return 'sc--eagle';
  if (d === -1) return 'sc--birdie';
  if (d === 1) return 'sc--bogey';
  if (d >= 2) return 'sc--double';
  return '';
}

/** Ranges of columns to subtotal: Out and In on a full eighteen, else none. */
function splits(card: Scorecard): { at: number; label: string; from: number; to: number }[] {
  if (card.holeNumbers.length !== 18) return [];
  return [
    { at: 8, label: 'Out', from: 0, to: 9 },
    { at: 17, label: 'In', from: 9, to: 18 },
  ];
}

function sum(a: number[], from: number, to: number): number {
  let t = 0;
  for (let i = from; i < to; i++) t += a[i] ?? 0;
  return t;
}

export function scorecardTable(card: Scorecard, units: 'ft' | 'm', opts: { highlight: boolean; lengths: boolean }): HTMLElement {
  const sp = splits(card);
  const t = h('table', 'card');
  const cols = h('colgroup', null, h('col', 'card__col-name'));
  const holeRow = h('tr', 'card__holes', h('th', 'card__name', 'Hole'));
  const parRow = h('tr', 'card__par', h('th', 'card__name', 'Par'));
  const lenRow = h('tr', 'card__len', h('th', 'card__name', units === 'ft' ? 'Feet' : 'Meters'));
  const lenNum = (m: number) => dist(m, units).replace(/ (ft|m)$/, '');
  const current = opts.highlight ? card.currentHole : -1;
  card.holeNumbers.forEach((n, i) => {
    cols.append(h('col', 'card__col-hole'));
    const cur = i === current;
    const hc = h('th', cur ? 'is-current' : null, String(n));
    if (cur) hc.setAttribute('aria-current', 'true');
    holeRow.append(hc);
    parRow.append(h('td', cur ? 'is-current' : null, String(card.pars[i])));
    lenRow.append(h('td', cur ? 'is-current' : null, lenNum(card.lengths[i] ?? 0)));
    const split = sp.find((x) => x.at === i);
    if (split) {
      cols.append(h('col', 'card__col-sum'));
      holeRow.append(h('th', 'card__sum', split.label));
      parRow.append(h('td', 'card__sum', String(sum(card.pars, split.from, split.to))));
      lenRow.append(h('td', 'card__sum', lenNum(sum(card.lengths, split.from, split.to))));
    }
  });
  cols.append(h('col', 'card__col-sum'), h('col', 'card__col-sum'));
  holeRow.append(h('th', 'card__sum', 'Total'), h('th', 'card__sum', 'To par'));
  parRow.append(h('td', 'card__sum', String(sum(card.pars, 0, card.pars.length))), h('td', 'card__sum', ''));
  lenRow.append(h('td', 'card__sum', lenNum(sum(card.lengths, 0, card.lengths.length))), h('td', 'card__sum', ''));
  t.append(cols, h('thead', null, holeRow, parRow, opts.lengths ? lenRow : null));

  const tb = h('tbody');
  for (const r of card.rows) {
    const name = h('th', 'card__name card__player', h('span', 'card__swatch'), h('span', 'card__pname', r.name));
    name.style.setProperty('--pc', r.color);
    const tr = h('tr', 'card__row', name);
    r.scores.forEach((sc, i) => {
      const cell = h('td', i === current ? 'is-current' : null);
      if (sc > 0) {
        const mark = h('span', `sc ${scoreShape(sc, card.pars[i])}`.trim(), String(sc));
        mark.setAttribute('aria-label', `${sc}, ${holeScoreName(sc, card.pars[i]).toLowerCase()}`);
        cell.append(mark);
      }
      tr.append(cell);
      const split = sp.find((x) => x.at === i);
      if (split) {
        const part = r.scores.slice(split.from, split.to);
        tr.append(h('td', 'card__sum', part.some((x) => x > 0) ? String(sum(part, 0, part.length)) : ''));
      }
    });
    tr.append(h('td', 'card__sum', r.thru > 0 ? String(r.total) : ''), h('td', 'card__sum card__topar', r.thru > 0 ? toPar(r.toPar) : ''));
    tb.append(tr);
  }
  t.append(tb);
  return t;
}

function legend(): HTMLElement {
  return h(
    'div',
    'legend',
    h('span', 'legend__item', h('span', 'sc sc--eagle', '2'), 'Eagle or better'),
    h('span', 'legend__item', h('span', 'sc sc--birdie', '3'), 'Birdie'),
    h('span', 'legend__item', h('span', 'sc sc--bogey', '5'), 'Bogey'),
    h('span', 'legend__item', h('span', 'sc sc--double', '6'), 'Double or worse'),
  );
}

/* ─────────────── Scorecard ─────────────── */

export function scorecardScreen(ctx: UiCtx): Screen {
  const { el, body } = screenShell('scorecard', 'screen--overlay', null);
  const nav = new Nav(el);
  const title = h('h1', 'panel__title');
  const sub = h('p', 'panel__sub');
  const tableWrap = h('div', 'card-wrap');
  const close = button(nav, 'Close', () => leave());
  const panel = h('div', 'panel panel--paper panel--card', h('div', 'panel__head', title, sub), tableWrap, h('div', 'panel__foot', legend(), close.el));
  body.append(panel);

  let from: string = 'none';
  /**
   * Between holes the card closes only on its button. Back is B, the same button players mash to
   * hurry the last putt along, and a stray B here would also skip the next hole's flyover.
   */
  const betweenHoles = () => ctx.returnTo() === 'holeSummary';
  const leave = () => {
    const back = ctx.returnTo();
    if (back === 'pause' || back === 'holeSummary' || back === 'results') ctx.show(back);
    else {
      ctx.show('none');
      ctx.emit('dismissed', 'scorecard');
    }
  };
  return {
    id: 'scorecard',
    el,
    nav,
    enter(prev) {
      from = prev;
      void from;
      const card = ctx.round.card;
      if (!card) {
        setText(title, 'Scorecard');
        setText(sub, 'No scores yet.');
        tableWrap.replaceChildren();
      } else {
        setText(title, card.courseName);
        setText(sub, `${MODE_LABEL[card.mode]}. ${holeOfText(card)}.`);
        tableWrap.replaceChildren(scorecardTable(card, ctx.settings.units, { highlight: true, lengths: true }));
      }
      nav.focus(close.item);
    },
    back() {
      if (!betweenHoles()) leave();
    },
    hints: () => [{ action: betweenHoles() ? 'confirm' : 'back', label: 'Close' }],
  };
}

/* ─────────────── Hole summary ─────────────── */

export function holeSummaryScreen(ctx: UiCtx): Screen {
  const { el, body } = screenShell('holeSummary', 'screen--overlay', null);
  const nav = new Nav(el);
  const title = h('h1', 'panel__title');
  const sub = h('p', 'panel__sub');
  const list = h('ol', 'summary');
  const go = button(nav, 'Continue', () => {
    ctx.show('none');
    ctx.emit('dismissed', 'holeSummary');
  });
  const full = button(nav, 'Scorecard', () => ctx.show('scorecard'));
  const panel = h('div', 'panel panel--menu panel--summary', h('div', 'panel__head', title, sub), list, h('div', 'actions actions--row', full.el, go.el));
  body.append(panel);
  return {
    id: 'holeSummary',
    el,
    nav,
    enter(prev) {
      const card = ctx.round.card;
      const st = ctx.round.standings;
      if (!card) {
        setText(title, 'Hole complete');
        setText(sub, '');
        list.replaceChildren();
      } else {
        const i = Math.max(0, Math.min(card.currentHole, card.holeNumbers.length - 1));
        const par = card.pars[i];
        setText(title, `Hole ${card.holeNumbers[i]}`);
        setText(sub, `Par ${par} · ${dist(card.lengths[i] ?? 0, ctx.settings.units)}`);
        const order = st.length ? [...st].sort((a, b) => a.rank - b.rank || a.playerIndex - b.playerIndex) : card.rows.map((r, k) => ({ playerIndex: k } as Standing));
        const items: HTMLElement[] = [];
        for (const sd of order) {
          const r = card.rows[sd.playerIndex];
          if (!r) continue;
          const strokes = r.scores[i] ?? 0;
          const li = h(
            'li',
            'summary__row',
            h('span', 'summary__swatch'),
            h('span', 'summary__name', r.name),
            h('span', 'summary__strokes', strokes > 0 ? String(strokes) : '–'),
            h('span', 'summary__what', strokes > 0 ? holeScoreName(strokes, par) : ''),
            h('span', 'summary__total', sd.detail || `${toPar(r.toPar)} thru ${r.thru}`),
          );
          li.style.setProperty('--pc', r.color);
          items.push(li);
        }
        list.replaceChildren(...items);
      }
      if (prev !== 'scorecard' || !nav.current()) nav.focus(go.item);
      else nav.ensure();
    },
    back() {
      // Only confirm or a click moves on: B is what players mash to hurry the last putt, and it
      // would run on through this and the next hole's flyover.
    },
    hints: () => [
      { action: ['menuLeft', 'menuRight'], label: 'Move' },
      { action: 'confirm', label: 'Select' },
    ],
  };
}

/* ─────────────── Results ─────────────── */

type StatGet = (s: PlayerStats, units: 'ft' | 'm', wide: boolean) => string;

const STAT_ROWS: { label: string; get: StatGet }[] = [
  { label: 'Fairways hit', get: (s, _u, wide) => ratio(s.fairwayHits, s.fairwayTries, wide) },
  { label: 'C1 in regulation', get: (s) => String(s.c1InReg) },
  { label: 'C1X putts', get: (s, _u, wide) => ratio(s.c1xMakes, s.c1xTries, wide) },
  { label: 'C2 putts', get: (s, _u, wide) => ratio(s.c2Makes, s.c2Tries, wide) },
  { label: 'Scrambles', get: (s, _u, wide) => ratio(s.scrambles, s.scrambleTries, wide) },
  { label: 'Birdies or better', get: (s) => String(s.birdiesOrBetter) },
  { label: 'Longest throw', get: (s, u) => (s.longestThrowM > 0 ? dist(s.longestThrowM, u) : '–') },
  { label: 'Longest putt', get: (s, u) => (s.longestPuttM > 0 ? dist(s.longestPuttM, u) : '–') },
  { label: 'Out of bounds', get: (s) => String(s.obCount) },
  { label: 'Tree hits', get: (s) => String(s.treeHits) },
  { label: 'Aces', get: (s) => String(s.aces) },
  { label: 'Throws', get: (s) => String(s.throws) },
];

/** "7 of 12, 58%" with room for it; the percent alone for three or four players. */
function ratio(a: number, b: number, wide: boolean): string {
  if (b <= 0) return '–';
  return wide ? `${a} of ${b}, ${percent(a / b)}` : percent(a / b);
}

export function resultsScreen(ctx: UiCtx): Screen {
  const { el, body } = screenShell('results', '', null);
  const nav = new Nav(el);
  const title = h('h1', 'screen__title');
  const winner = h('p', 'results__winner');
  const cardWrap = h('div', 'card-wrap');
  const statsWrap = h('div', 'stats-wrap');
  const again = button(nav, 'Play again', () => {
    if (ctx.online.round) {
      // The room is still open: back to it, where the host starts the next round.
      ctx.emit('toLobby', undefined);
      return;
    }
    ctx.show('loading');
    ctx.emit('restartRound', undefined);
  });
  const menu = button(nav, 'Main menu', () => {
    ctx.show('main');
    ctx.emit('quitToMenu', undefined);
  });
  body.append(
    h('div', 'results', h('div', 'results__head', title, winner), h('div', 'panel panel--paper panel--card', cardWrap), statsWrap, h('div', 'actions actions--row', again.el, menu.el)),
  );

  function statsTable(mode: GameMode, card: Scorecard, stats: PlayerStats[]): HTMLElement {
    const half = Math.ceil(STAT_ROWS.length / 2);
    const mk = (rows: typeof STAT_ROWS) => {
      const t = h('table', 'stats');
      const cols = h('colgroup', null, h('col', 'stats__col-label'));
      card.rows.forEach(() => cols.append(h('col')));
      t.append(cols);
      const head = h('tr', null, h('th', null, ''));
      card.rows.forEach((r) => {
        const th = h('th', 'stats__player', h('span', 'card__swatch'), r.name);
        th.style.setProperty('--pc', r.color);
        head.append(th);
      });
      const tb = h('tbody');
      for (const row of rows) {
        const tr = h('tr', null, h('th', null, row.label));
        stats.forEach((s) => tr.append(h('td', null, row.get(s, ctx.settings.units, stats.length <= 2))));
        tb.append(tr);
      }
      t.append(h('thead', null, head), tb);
      return t;
    };
    void mode;
    return h('div', 'stats-pair', mk(STAT_ROWS.slice(0, half)), mk(STAT_ROWS.slice(half)));
  }

  return {
    id: 'results',
    el,
    nav,
    enter() {
      const card = ctx.round.card;
      const st = ctx.round.standings;
      if (!card) {
        setText(title, 'Final');
        setText(winner, 'No round to show.');
        cardWrap.replaceChildren();
        statsWrap.replaceChildren();
      } else {
        setText(title, `Final. ${card.courseName}, ${MODE_LABEL[card.mode].toLowerCase()}.`);
        setText(winner, winnerLine(card.mode, st, card.holeNumbers.length));
        cardWrap.replaceChildren(scorecardTable(card, ctx.settings.units, { highlight: false, lengths: false }));
        const stats = ctx.round.stats;
        statsWrap.replaceChildren(stats && stats.length === card.rows.length ? statsTable(card.mode, card, stats) : h('p', 'stats__none', 'No stats for this round.'));
      }
      setText(again.el, ctx.online.round ? 'Back to the room' : 'Play again');
      nav.focus(again.item);
    },
    back() {
      nav.focus(menu.item);
    },
    hints: () => [
      { action: ['menuLeft', 'menuRight'], label: 'Move' },
      { action: 'confirm', label: 'Select' },
    ],
  };
}
