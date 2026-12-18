/**
 * Setup: the course and the rules (course, holes, mode, wind, time of day, gimme). Who plays is
 * the next screen's job: each device joins there and picks its own golfer. Focus starts on
 * "Next: players", so one press moves on with the remembered (or default) course.
 *
 * The courses are a list, easiest first. The focus only looks: the card previews the course in
 * focus, and confirm or a click picks it. Walking past the list on the way to Holes must never
 * change the course. Coming into the list from outside lands on the picked course.
 */
import { saveJSON, loadJSON } from '../core/storage';
import type { CourseDef, GameMode } from '../core/types';
import type { HintSpec, Screen, UiCtx } from './ctx';
import { fitCanvas, h, setClass, setText } from './dom';
import { MODE_LABEL, TIME_LABEL, WIND_LABEL, dist, gimmeLabel } from './format';
import { playersText } from './lobbyModel';
import { screenShell } from './menus';
import { drawCourseCardMap } from './minimap';
import { Nav, type NavItem } from './nav';
import {
  GIMMES, MODES, STORAGE_KEY, TIMES, WINDS, coursePar, courseLengthM, cycle, holesLabel, holesOptions, normalize, sanitizeSetup,
  type SetupState,
} from './setupModel';
import { button, choice, type Row } from './widgets';

export interface SetupScreen extends Screen {
  /** Main's Play and Practice. */
  openFor(kind: 'play' | 'practice' | 'online'): void;
  state(): SetupState;
}

const THEME_LABEL: Record<CourseDef['theme'], string> = { forest: 'Forest', links: 'Links', desert: 'Desert', urban: 'City park', highlands: 'Highlands', savanna: 'Oak savanna' };

/** What each mode is, then how many it takes, since the lobby holds people to it. */
const MODE_NOTE: Record<GameMode, string> = {
  stroke: 'Every throw counts. Low total wins.',
  match: 'Win holes, not strokes.',
  skins: 'One skin a hole. Ties carry over.',
  practice: 'Retry any throw.',
};

/** A Nav whose course list is entered at the picked course. */
class SetupNav extends Nav {
  list: NavItem[] = [];
  /** The item of the picked course. */
  picked: () => NavItem | null = () => null;

  override move(dir: -1 | 1): void {
    const from = this.current();
    const n = this.items.length, at = from ? this.items.indexOf(from) : -1;
    // From outside the list, look where the step lands first: entering the list focuses (and renders)
    // the picked course once, not the end item and then the picked one.
    for (let k = 1; !(from && this.list.includes(from)) && k <= n; k++) {
      const it = this.items[(((at + dir * k) % n) + n) % n];
      if (!this.usable(it)) continue;
      if (this.list.includes(it)) return this.focus(this.picked() ?? it);
      break;
    }
    super.move(dir);
  }
}

export function setupScreen(ctx: UiCtx): SetupScreen {
  const { deps } = ctx;
  const courses = deps.courses;
  const { el, body, foot } = screenShell('setup', '', 'Setup');
  const nav = new SetupNav(el);
  const s: SetupState = sanitizeSetup(loadJSON<unknown>(STORAGE_KEY, null), courses);
  let lastTeamMode: GameMode = s.mode === 'practice' ? 'stroke' : s.mode;
  /** Opened from Play online: the next screen is the room, and practice (one screen, one player) is not on offer. */
  let online = false;

  const course = (): CourseDef => courses.find((c) => c.id === s.courseId) ?? courses[0];
  /** The course in focus in the list, which the card shows until the focus leaves the list. */
  let preview: CourseDef | null = null;
  const shown = (): CourseDef => preview ?? course();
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

  const pickCourse = (c: CourseDef) => {
    if (c.id === s.courseId) return;
    change(() => {
      s.courseId = c.id;
      s.from = 1;
      s.to = c.holes.length;
    });
  };
  const courseList = h('div', 'courses__list');
  courseList.setAttribute('role', 'radiogroup');
  courseList.setAttribute('aria-label', 'Course');
  const courseItems = courses.map((c) => {
    const marks = h('span', 'pips courses__pips');
    for (let k = 0; k < 5; k++) marks.append(h('span', k < c.difficulty ? 'pip is-on' : 'pip'));
    marks.setAttribute('aria-hidden', 'true');
    const itemEl = h('div', 'courses__item', h('span', 'courses__name', h('span', 'pick-mark'), c.name), marks);
    itemEl.dataset.course = c.id;
    itemEl.setAttribute('role', 'radio');
    itemEl.setAttribute('aria-label', `${c.name}. Difficulty ${c.difficulty} of 5.`);
    courseList.append(itemEl);
    return nav.add({
      el: itemEl,
      // Confirm picks the course and goes on to the main button; a click does the same.
      activate: () => {
        pickCourse(c);
        nav.focus(next.item);
      },
      // Left and right do nothing here: a sideways nudge must not pick, nor leave the list.
      adjust: () => {},
    });
  });
  nav.list = courseItems;
  nav.picked = () => courseItems[courses.indexOf(course())] ?? null;
  nav.onFocus = (item) => {
    const i = courseItems.indexOf(item);
    const was = preview;
    preview = i >= 0 ? courses[i] : null;
    if (preview === was) return;
    renderCourse();
    if (!preview !== !was) ctx.hintsChanged();
  };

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
        s.mode = cycle(online ? MODES.filter((m) => m !== 'practice') : MODES, s.mode, d);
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
    value: () => gimmeLabel(s.gimmeM, ctx.settings.units),
    note: () => (s.gimmeM === 0 ? 'Every putt counts. A disc against the basket is tapped in.' : 'Putts this close are given.'),
    adjust: (d) => change(() => (s.gimmeM = GIMMES[Math.min(GIMMES.length - 1, Math.max(0, GIMMES.indexOf(s.gimmeM) + d))])),
  });
  rows.push(holesRow, fromRow, toRow, modeRow, windRow, timeRow, gimmeRow);

  const colCourse = h(
    'div',
    'setup-col setup-col--course',
    h('div', 'courses', h('span', 'courses__label', 'Course'), courseList),
    h('div', 'course', mapWrap, h('div', 'course__text', courseLoc, courseStats, courseDiff, courseBlurb, mapCaption)),
  );
  const colRules = h(
    'div',
    'setup-col setup-col--rules',
    h('div', 'rows', holesRow.el, fromRow.el, toRow.el, modeRow.el, windRow.el, timeRow.el, gimmeRow.el),
  );

  function renderCourse(): void {
    const picked = course();
    const c = shown();
    setText(courseLoc, `${c.location} · ${THEME_LABEL[c.theme]}`);
    setText(courseBlurb, c.blurb);
    setText(courseStats, `Par ${coursePar(c)} · ${dist(courseLengthM(c), ctx.settings.units)}`);
    [...pips.children].forEach((p, i) => p.classList.toggle('is-on', i < c.difficulty));
    courseItems.forEach((item, i) => {
      const on = courses[i] === picked;
      setClass(item.el, 'is-selected', on);
      item.el.setAttribute('aria-checked', String(on));
    });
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
    const c = shown();
    drawCourseCardMap(mapCanvas, c, c.signatureHole, deps.drawHoleMap);
  }
  new ResizeObserver(() => drawMap()).observe(mapCanvas);

  /* ── Footer ── */
  // The list's picked marker, named, beside the course the round will be on.
  const summaryText = h('span');
  const summary = h('p', 'setup__summary', h('span', 'setup__mark', h('span', 'pick-mark'), 'Picked:'), ' ', summaryText);
  const next = button(nav, 'Next: players', () => goNext(), 'btn--start');
  foot.append(h('div', 'setup__go', h('div', 'setup__info', summary), next.el));

  function renderSummary(): void {
    const c = course();
    const holes = `${holesLabel(s.holes, c.holes.length).toLowerCase()}${s.holes === 'custom' ? ` ${s.from} to ${s.to}` : ''}`;
    setText(summaryText, `${c.name}, ${holes}. ${MODE_LABEL[s.mode]}, ${playersText(s.mode).toLowerCase()}`);
    setText(next.el, online ? 'Next: invite players' : 'Next: players');
  }

  function goNext(): void {
    normalize(s, courses);
    saveJSON(STORAGE_KEY, s);
    ctx.show(online ? 'online' : 'players');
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
      // ensure() reapplies the ring without onFocus, so the card is matched to the focus here.
      const cur = nav.current();
      const p = cur ? (courses[courseItems.indexOf(cur)] ?? null) : null;
      if (p !== preview) {
        preview = p;
        renderCourse();
        ctx.hintsChanged();
      }
    },
    back() {
      ctx.show('main');
    },
    hints(): HintSpec[] {
      if (preview) {
        return [
          { action: ['menuUp', 'menuDown'], label: 'Move' },
          { action: 'confirm', label: 'Pick' },
          { action: 'back', label: 'Back' },
        ];
      }
      return [
        { action: ['menuUp', 'menuDown'], label: 'Move' },
        { action: ['menuLeft', 'menuRight'], label: 'Change' },
        { action: 'back', label: 'Back' },
      ];
    },
    refresh: () => refreshAll(),
    openFor(kind) {
      online = kind === 'online';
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
