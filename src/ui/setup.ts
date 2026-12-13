/**
 * Setup: the course and the rules (course, holes, mode, wind, time of day, gimme). Who plays is
 * the next screen's job: each device joins there and picks its own golfer. Focus starts on
 * "Next: players", so one press moves on with the remembered (or default) course.
 */
import { saveJSON, loadJSON } from '../core/storage';
import type { CourseDef, GameMode } from '../core/types';
import type { HintSpec, Screen, UiCtx } from './ctx';
import { fitCanvas, h, setText } from './dom';
import { MODE_LABEL, TIME_LABEL, WIND_LABEL, dist } from './format';
import { playersText } from './lobbyModel';
import { screenShell } from './menus';
import { drawCourseCardMap } from './minimap';
import { Nav } from './nav';
import {
  GIMMES, MODES, STORAGE_KEY, TIMES, WINDS, coursePar, courseLengthM, cycle, holesLabel, holesOptions, normalize, sanitizeSetup,
  type SetupState,
} from './setupModel';
import { button, choice, type Row } from './widgets';

export interface SetupScreen extends Screen {
  /** Main's Play and Practice. */
  openFor(kind: 'play' | 'practice'): void;
  state(): SetupState;
}

const THEME_LABEL: Record<CourseDef['theme'], string> = { forest: 'Forest', links: 'Links', desert: 'Desert' };

/** What each mode is, then how many it takes, since the lobby holds people to it. */
const MODE_NOTE: Record<GameMode, string> = {
  stroke: 'Every throw counts. Low total wins.',
  match: 'Win holes, not strokes.',
  skins: 'One skin a hole. Ties carry over.',
  practice: 'Retry any throw.',
};

export function setupScreen(ctx: UiCtx): SetupScreen {
  const { deps } = ctx;
  const courses = deps.courses;
  const { el, body, foot } = screenShell('setup', '', 'Setup');
  const nav = new Nav(el);
  const s: SetupState = sanitizeSetup(loadJSON<unknown>(STORAGE_KEY, null), courses);
  let lastTeamMode: GameMode = s.mode === 'practice' ? 'stroke' : s.mode;

  const course = (): CourseDef => courses.find((c) => c.id === s.courseId) ?? courses[0];
  const rows: Row[] = [];
  const refreshAll = () => {
    normalize(s, courses);
    for (const r of rows) r.refresh();
    renderCourse();
    renderSummary();
    ctx.hintsChanged();
  };
  const change = (fn: () => void) => {
    fn();
    refreshAll();
  };

  /* ── Course ── */
  const courseLoc = h('div', 'course__loc');
  const courseBlurb = h('p', 'course__blurb');
  const courseStats = h('div', 'course__stats');
  const pips = h('span', 'pips');
  for (let i = 0; i < 5; i++) pips.append(h('span', 'pip'));
  const courseDiff = h('div', 'course__diff', h('span', 'course__diff-label', 'Difficulty'), pips);
  const mapCanvas = h('canvas', 'course__map');
  const mapCaption = h('div', 'course__caption');
  const mapWrap = h('figure', 'course__mapwrap', mapCanvas);
  let mapCourseId = '';

  const courseRow = choice(nav, {
    label: 'Course',
    cls: 'row--course',
    value: () => course().name,
    adjust: (d) =>
      change(() => {
        const i = courses.indexOf(course());
        s.courseId = courses[(((i + d) % courses.length) + courses.length) % courses.length].id;
        s.from = 1;
        s.to = course().holes.length;
      }),
  });
  rows.push(courseRow);

  const holesRow = choice(nav, {
    label: 'Holes',
    value: () => holesLabel(s.holes, course().holes.length),
    adjust: (d) => change(() => (s.holes = cycle(holesOptions(course().holes.length), s.holes, d))),
  });
  const fromRow = choice(nav, {
    label: 'From hole',
    value: () => String(s.from),
    adjust: (d) =>
      change(() => {
        s.from = Math.min(course().holes.length, Math.max(1, s.from + d));
        if (s.to < s.from) s.to = s.from;
      }),
  });
  const toRow = choice(nav, {
    label: 'To hole',
    value: () => String(s.to),
    adjust: (d) => change(() => (s.to = Math.min(course().holes.length, Math.max(s.from, s.to + d)))),
  });
  const modeRow = choice(nav, {
    label: 'Mode',
    value: () => MODE_LABEL[s.mode],
    note: () => `${MODE_NOTE[s.mode]} ${playersText(s.mode)}`,
    adjust: (d) =>
      change(() => {
        s.mode = cycle(MODES, s.mode, d);
        if (s.mode !== 'practice') lastTeamMode = s.mode;
      }),
  });
  const windRow = choice(nav, {
    label: 'Wind',
    value: () => (s.wind === 'course' ? `${WIND_LABEL[course().defaultWind]} (course)` : WIND_LABEL[s.wind]),
    adjust: (d) => change(() => (s.wind = cycle(WINDS, s.wind, d))),
  });
  const timeRow = choice(nav, {
    label: 'Time of day',
    value: () => (s.time === 'course' ? `${TIME_LABEL[course().defaultTime]} (course)` : TIME_LABEL[s.time]),
    adjust: (d) => change(() => (s.time = cycle(TIMES, s.time, d))),
  });
  const gimmeRow = choice(nav, {
    label: 'Gimme',
    value: () => (s.gimmeM === 0 ? 'Off' : gimmeText(s.gimmeM, ctx.settings.units)),
    note: () => (s.gimmeM === 0 ? 'Every putt counts.' : 'Putts this close are given.'),
    adjust: (d) => change(() => (s.gimmeM = GIMMES[Math.min(GIMMES.length - 1, Math.max(0, GIMMES.indexOf(s.gimmeM) + d))])),
  });
  rows.push(holesRow, fromRow, toRow, modeRow, windRow, timeRow, gimmeRow);

  const colCourse = h(
    'div',
    'setup-col setup-col--course',
    courseRow.el,
    h('div', 'course', mapWrap, h('div', 'course__text', courseLoc, courseStats, courseDiff, courseBlurb)),
    mapCaption,
  );
  const colRules = h(
    'div',
    'setup-col setup-col--rules',
    h('div', 'rows', holesRow.el, fromRow.el, toRow.el, modeRow.el, windRow.el, timeRow.el, gimmeRow.el),
  );

  function renderCourse(): void {
    const c = course();
    setText(courseLoc, `${c.location} · ${THEME_LABEL[c.theme]}`);
    setText(courseBlurb, c.blurb);
    setText(courseStats, `Par ${coursePar(c)} · ${dist(courseLengthM(c), ctx.settings.units)}`);
    [...pips.children].forEach((p, i) => p.classList.toggle('is-on', i < c.difficulty));
    courseDiff.setAttribute('aria-label', `Difficulty ${c.difficulty} of 5`);
    const sig = c.holes.find((x) => x.number === c.signatureHole) ?? c.holes[0];
    setText(mapCaption, sig ? `Signature hole ${sig.number}, ${sig.name}. Par ${sig.par}.` : '');
    fromRow.el.hidden = s.holes !== 'custom';
    toRow.el.hidden = s.holes !== 'custom';
    if (mapCourseId !== c.id) {
      mapCourseId = c.id;
      drawMap();
    }
  }

  function drawMap(): void {
    const w = mapCanvas.clientWidth;
    const hh = mapCanvas.clientHeight;
    if (w < 4 || hh < 4) return;
    fitCanvas(mapCanvas, w, hh);
    const c = course();
    drawCourseCardMap(mapCanvas, c, c.signatureHole, deps.drawHoleMap);
  }
  new ResizeObserver(() => drawMap()).observe(mapCanvas);

  /* ── Footer ── */
  const summary = h('p', 'setup__summary');
  const next = button(nav, 'Next: players', () => goNext(), 'btn--start');
  foot.append(h('div', 'setup__go', h('div', 'setup__info', summary), next.el));

  function renderSummary(): void {
    const c = course();
    const holes = `${holesLabel(s.holes, c.holes.length).toLowerCase()}${s.holes === 'custom' ? ` ${s.from} to ${s.to}` : ''}`;
    setText(summary, `${c.name}, ${holes}. ${MODE_LABEL[s.mode]}, ${playersText(s.mode).toLowerCase()}`);
  }

  function goNext(): void {
    normalize(s, courses);
    saveJSON(STORAGE_KEY, s);
    ctx.show('players');
  }

  body.append(h('div', 'setup', colCourse, colRules));

  return {
    id: 'setup',
    el,
    nav,
    enter(from) {
      refreshAll();
      if (from === 'main' || !nav.current()) nav.focus(next.item);
      else nav.ensure();
    },
    back() {
      ctx.show('main');
    },
    hints(): HintSpec[] {
      return [
        { action: ['menuUp', 'menuDown'], label: 'Move' },
        { action: ['menuLeft', 'menuRight'], label: 'Change' },
        { action: 'back', label: 'Back' },
      ];
    },
    refresh: () => refreshAll(),
    openFor(kind) {
      if (kind === 'practice') {
        if (s.mode !== 'practice') lastTeamMode = s.mode;
        s.mode = 'practice';
      } else if (s.mode === 'practice') {
        s.mode = lastTeamMode;
      }
      normalize(s, courses);
      ctx.show('setup');
    },
    state: () => s,
  };
}

function gimmeText(m: number, units: 'ft' | 'm'): string {
  return units === 'ft' ? `${Math.round(m * 3.28084)} ft` : `${m} m`;
}
