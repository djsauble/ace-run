/**
 * Setup: course, holes, mode, wind, time, gimme, and one to four players. Focus starts on
 * Start, so Main then Setup is two presses to a round with the remembered (or default) picks.
 */
import { DIFFICULTIES } from '../data/difficulty';
import { PLAYER_COLORS } from '../core/constants';
import { loadJSON, saveJSON } from '../core/storage';
import type { CourseDef, DeviceId, GameMode, GolferDef } from '../core/types';
import type { HintSpec, Screen, UiCtx } from './ctx';
import { fitCanvas, h, setStyle, setText } from './dom';
import { MODE_BLURB, MODE_LABEL, SWING_LABEL, TEE_LABEL, TIME_LABEL, WIND_LABEL, dist, flightNumber, joinNames } from './format';
import { activeKind } from './glyphs';
import { screenShell } from './menus';
import { drawCourseCardMap } from './minimap';
import { Nav } from './nav';
import {
  assignDevices, DEVICES, DIFFS, GIMMES, MODES, STORAGE_KEY, SWINGS, TEES, TIMES, WINDS, coursePar, courseLengthM, cycle, defaultPlayerName,
  golferMeta, golferNickname, golferOrder, golferPosition, holesLabel, holesOptions, nameSuggestions, normalize, playerName, sanitizeSetup,
  toRoundConfig, validateRoundConfig, type SetupState,
} from './setupModel';
import { button, choice, type Row } from './widgets';

export interface SetupScreen extends Screen {
  /** Main's Play and Practice. */
  openFor(kind: 'play' | 'practice'): void;
  state(): SetupState;
}

const THEME_LABEL: Record<CourseDef['theme'], string> = { forest: 'Forest', links: 'Links', desert: 'Desert' };
const ATTRS: { key: keyof GolferDef['attributes']; label: string }[] = [
  { key: 'power', label: 'Power' },
  { key: 'accuracy', label: 'Accuracy' },
  { key: 'control', label: 'Control' },
  { key: 'putting', label: 'Putting' },
  { key: 'forehand', label: 'Forehand' },
  { key: 'scramble', label: 'Scramble' },
];

export function setupScreen(ctx: UiCtx): SetupScreen {
  const { deps } = ctx;
  const courses = deps.courses;
  const golfers = deps.golfers;
  const { el, body, foot } = screenShell('setup', '', 'Setup');
  const nav = new Nav(el);
  const s: SetupState = sanitizeSetup(loadJSON<unknown>(STORAGE_KEY, null), courses, golfers);
  let sel = 0;
  let lastTeamMode: GameMode = s.mode === 'practice' ? 'stroke' : s.mode;
  let lastTeamCount = s.mode === 'practice' ? 1 : s.playerCount;
  const message = h('p', 'setup__message');
  message.setAttribute('role', 'status');

  const course = (): CourseDef => courses.find((c) => c.id === s.courseId) ?? courses[0];
  const golfer = (i: number): GolferDef => golfers.find((g) => g.id === s.players[i].golferId) ?? golfers[0];
  const rows: Row[] = [];
  const refreshAll = () => {
    normalize(s, courses);
    if (sel >= s.playerCount) sel = s.playerCount - 1;
    for (const r of rows) r.refresh();
    renderCourse();
    renderTabs();
    renderGolfer();
    renderSummary();
    setText(message, '');
    ctx.hintsChanged();
  };
  const change = (fn: () => void) => {
    fn();
    refreshAll();
  };

  /* ── Course column ── */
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
    note: () => MODE_BLURB[s.mode],
    adjust: (d) =>
      change(() => {
        const next = cycle(MODES, s.mode, d);
        if (next === 'practice') {
          lastTeamCount = s.playerCount;
          s.playerCount = 1;
        } else if (s.mode === 'practice') s.playerCount = Math.max(lastTeamCount, next === 'stroke' ? 1 : 2);
        s.mode = next;
        if (next !== 'practice') lastTeamMode = next;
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
    adjust: (d) => change(() => (s.gimmeM = GIMMES[Math.min(GIMMES.length - 1, Math.max(0, GIMMES.indexOf(s.gimmeM) + d))])),
  });
  rows.push(holesRow, fromRow, toRow, modeRow, windRow, timeRow, gimmeRow);

  const colCourse = h(
    'div',
    'setup-col setup-col--course',
    courseRow.el,
    h('div', 'course', mapWrap, h('div', 'course__text', courseLoc, courseStats, courseDiff, courseBlurb)),
    mapCaption,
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

  /* ── Players column ── */
  const countRow = choice(nav, {
    label: 'Players',
    value: () => (s.mode === 'practice' ? '1, practice' : String(s.playerCount)),
    disabled: () => false,
    adjust: (d) =>
      change(() => {
        const n = Math.min(4, Math.max(1, s.playerCount + d));
        if (n > 1 && s.mode === 'practice') s.mode = lastTeamMode;
        if (n < 2 && (s.mode === 'match' || s.mode === 'skins')) s.mode = 'stroke';
        s.playerCount = n;
        if (d > 0) sel = n - 1;
      }),
  });

  const tabs = h('div', 'ptabs');
  const tabEls: HTMLElement[] = [];
  for (let i = 0; i < 4; i++) {
    const t = h('span', 'ptab', h('span', 'ptab__swatch'), h('span', 'ptab__num', String(i + 1)), h('span', 'ptab__name'));
    t.dataset.pick = String(i);
    t.style.setProperty('--pc', PLAYER_COLORS[i]);
    tabEls.push(t);
    tabs.append(t);
  }
  const tabRow = h('div', 'row row--tabs', h('span', 'row__label', 'Editing'), tabs);
  const tabItem = nav.add({
    el: tabRow,
    adjust: (d) => {
      sel = (((sel + d) % s.playerCount) + s.playerCount) % s.playerCount;
      refreshAll();
    },
    pick: (v) => {
      const i = Number(v);
      if (i < s.playerCount) {
        sel = i;
        refreshAll();
      }
    },
  });
  void tabItem;

  function renderTabs(): void {
    tabEls.forEach((t, i) => {
      t.hidden = i >= s.playerCount;
      t.classList.toggle('is-selected', i === sel);
      setText(t.querySelector('.ptab__name') as HTMLElement, playerName(s, i));
    });
    tabRow.hidden = s.playerCount < 2;
    // Three or four tabs leave no room for names; the Name row shows the one being edited.
    tabs.classList.toggle('ptabs--compact', s.playerCount > 2);
  }

  // Name: type it on a keyboard; step through suggestions with arrows or a pad.
  const nameValue = h('span', 'row__value');
  const nameInput = h('input', 'row__input');
  nameInput.type = 'text';
  nameInput.maxLength = 16;
  nameInput.spellcheck = false;
  nameInput.autocomplete = 'off';
  nameInput.hidden = true;
  nameInput.setAttribute('aria-label', 'Player name');
  const namePrev = h('span', 'row__step', '‹');
  namePrev.dataset.step = '-1';
  const nameNext = h('span', 'row__step', '›');
  nameNext.dataset.step = '1';
  const nameNote = h('span', 'row__note');
  const nameRow = h('div', 'row row--name', h('span', 'row__label', 'Name'), h('span', 'row__control', namePrev, nameValue, nameInput, nameNext), nameNote);
  let editing = false;
  // A friend has no nickname; a blank suggestion would read as a second "Player 1".
  const suggestions = (i: number): string[] => nameSuggestions(i, golfer(i), s.players[i].name);
  const beginEdit = () => {
    editing = true;
    nameInput.value = s.players[sel].name || '';
    nameInput.placeholder = defaultPlayerName(sel);
    nameValue.hidden = true;
    nameInput.hidden = false;
    nameRow.classList.add('is-editing');
    nameInput.focus();
    nameInput.select();
  };
  const endEdit = (commit: boolean) => {
    if (!editing) return;
    editing = false;
    if (commit) s.players[sel].name = nameInput.value.trim().slice(0, 16);
    nameInput.hidden = true;
    nameValue.hidden = false;
    nameRow.classList.remove('is-editing');
    ctx.waitForRelease();
    nav.focus(nameItem);
    refreshAll();
  };
  nameInput.addEventListener('keydown', (e) => {
    // Keep typed letters away from menu navigation.
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      endEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endEdit(false);
    }
  });
  nameInput.addEventListener('blur', () => endEdit(true));
  const nameItem = nav.add({
    el: nameRow,
    adjust: (d) =>
      change(() => {
        const list = suggestions(sel);
        const cur = playerName(s, sel);
        const next = cycle(list, cur, d);
        s.players[sel].name = next === defaultPlayerName(sel) ? '' : next;
      }),
    activate: () => {
      if (activeKind(deps.input).kind === 'kbm') beginEdit();
      else nameItem.adjust?.(1);
    },
  });
  rows.push({
    el: nameRow,
    item: nameItem,
    refresh: () => {
      setText(nameValue, playerName(s, sel));
      setText(nameNote, activeKind(deps.input).kind === 'kbm' ? 'Enter to type a name.' : 'Left and right for a name.');
    },
  });

  // Golfer: friends first. The line under it says where in the list you are and who each arrow
  // leads to, so a dozen golfers stay quick to walk on a pad.
  const order = golferOrder(golfers);
  const gPickName = h('span', 'pick__name');
  const gPickTag = friendTag();
  const gValue = h('span', 'row__value', gPickName, gPickTag);
  const gStepPrev = h('span', 'row__step', '‹');
  gStepPrev.dataset.step = '-1';
  gStepPrev.setAttribute('aria-hidden', 'true');
  const gStepNext = h('span', 'row__step', '›');
  gStepNext.dataset.step = '1';
  gStepNext.setAttribute('aria-hidden', 'true');
  const gPrevName = h('span', 'pick__side-name');
  const gPrevTag = friendTag();
  const gNextName = h('span', 'pick__side-name');
  const gNextTag = friendTag();
  const gPrev = h('span', 'pick__prev', h('span', 'pick__arrow', '‹'), gPrevName, gPrevTag);
  gPrev.dataset.step = '-1';
  const gNext = h('span', 'pick__next', gNextName, gNextTag, h('span', 'pick__arrow', '›'));
  gNext.dataset.step = '1';
  const gPos = h('span', 'pick__pos');
  const gLine = h('span', 'pick', gPrev, gPos, gNext);
  gLine.setAttribute('aria-hidden', 'true');
  const golferRowEl = h('div', 'row row--golfer', h('span', 'row__label', 'Golfer'), h('span', 'row__control', gStepPrev, gValue, gStepNext), gLine);
  golferRowEl.setAttribute('role', 'group');
  const golferItem = nav.add({
    el: golferRowEl,
    adjust: (d) =>
      change(() => {
        s.players[sel].golferId = golferPosition(order, golfer(sel).id)[d < 0 ? 'prev' : 'next'].id;
      }),
  });
  const golferRow: Row = {
    el: golferRowEl,
    item: golferItem,
    refresh: () => {
      const g = golfer(sel);
      const pos = golferPosition(order, g.id);
      setText(gPickName, g.name);
      gPickTag.hidden = !g.custom;
      setText(gPos, `${pos.index + 1} of ${pos.count}`);
      setText(gPrevName, firstName(pos.prev));
      gPrevTag.hidden = !pos.prev.custom;
      setText(gNextName, firstName(pos.next));
      gNextTag.hidden = !pos.next.custom;
      golferRowEl.setAttribute(
        'aria-label',
        `Golfer: ${g.name}${g.custom ? ', friend' : ''}, ${pos.index + 1} of ${pos.count}. Next, ${pos.next.name}.`,
      );
    },
  };
  golferRow.refresh();
  const deviceRow = choice(nav, {
    label: 'Device',
    value: () => deviceLabel(s.players[sel].device),
    adjust: (d) =>
      change(() => {
        s.players[sel].device = cycle(DEVICES, s.players[sel].device, d);
        s.players[sel].deviceChosen = true;
      }),
  });
  const swingRow = choice(nav, {
    label: 'Swing',
    value: () => SWING_LABEL[s.players[sel].swing],
    note: () => (s.players[sel].swing === 'threeClick' ? 'Press for power, again to lock, again at the line.' : 'Pull back, then push straight through.'),
    adjust: (d) => change(() => (s.players[sel].swing = cycle(SWINGS, s.players[sel].swing, d))),
  });
  const diffRow = choice(nav, {
    label: 'Difficulty',
    value: () => DIFFICULTIES[s.players[sel].difficulty].label,
    note: () => DIFFICULTIES[s.players[sel].difficulty].blurb,
    adjust: (d) =>
      change(() => {
        const i = DIFFS.indexOf(s.players[sel].difficulty);
        s.players[sel].difficulty = DIFFS[Math.min(DIFFS.length - 1, Math.max(0, i + d))];
      }),
  });
  const teeRow = choice(nav, {
    label: 'Tee',
    value: () => TEE_LABEL[s.players[sel].tee],
    note: () => (s.players[sel].tee === 'pro' ? 'Full length.' : 'A fifth shorter, give or take.'),
    adjust: (d) => change(() => (s.players[sel].tee = cycle(TEES, s.players[sel].tee, d))),
  });
  rows.push(countRow, golferRow, deviceRow, swingRow, diffRow, teeRow);

  const colPlayers = h(
    'div',
    'setup-col setup-col--players',
    h('div', 'rows', countRow.el, tabRow, nameRow, golferRow.el, deviceRow.el, swingRow.el, diffRow.el, teeRow.el),
  );

  function deviceLabel(id: DeviceId): string {
    if (id === 'kbm') return 'Keyboard';
    const n = Number(id.slice(3)) + 1;
    let connected = false;
    try {
      connected = deps.input.devices().some((d) => d.id === id && d.connected);
    } catch {
      connected = false;
    }
    return connected ? `Gamepad ${n}` : `Gamepad ${n}, not found`;
  }

  function autoDevices(): void {
    let active: DeviceId = 'kbm';
    let connected: DeviceId[] = ['kbm'];
    try {
      active = deps.input.lastActive();
      connected = deps.input.devices().filter((d) => d.connected).map((d) => d.id);
    } catch {
      // Keyboard only.
    }
    assignDevices(s, active, connected);
  }

  /* ── Golfer column ── */
  const portraitImg = h('img', 'golfer__img');
  portraitImg.alt = '';
  portraitImg.decoding = 'async';
  // A missing photo leaves the monogram showing rather than a broken image.
  portraitImg.addEventListener('error', () => (portraitImg.hidden = true));
  const monogram = h('span', 'golfer__mono');
  const portrait = h('div', 'golfer__portrait', monogram, portraitImg);
  const gNameText = h('span', 'golfer__name-text');
  const gNameTag = friendTag();
  const gName = h('div', 'golfer__name', gNameText, gNameTag);
  const gNick = h('div', 'golfer__nick');
  const gMeta = h('div', 'golfer__meta');
  const gBio = h('p', 'golfer__bio');
  const bars = h('div', 'attrs');
  const barFills: HTMLElement[] = [];
  const barNums: HTMLElement[] = [];
  const barRows: HTMLElement[] = [];
  for (const a of ATTRS) {
    const fill = h('span', 'attr__fill');
    const num = h('span', 'attr__num');
    const row = h('div', 'attr', h('span', 'attr__label', a.label), h('span', 'attr__track', fill), num);
    barFills.push(fill);
    barNums.push(num);
    barRows.push(row);
    bars.append(row);
  }
  const bag = h('ul', 'bag');
  const colGolfer = h(
    'div',
    'setup-col setup-col--golfer',
    h('div', 'golfer__head', portrait, h('div', 'golfer__id', gName, gNick, gMeta)),
    gBio,
    bars,
    h('div', 'bag__head', 'Bag'),
    bag,
  );
  let shownGolfer = '';
  let shownColor = '';

  function renderGolfer(): void {
    const g = golfer(sel);
    const color = PLAYER_COLORS[sel];
    if (shownColor !== color) {
      shownColor = color;
      setStyle(colGolfer, '--pc', color);
    }
    if (shownGolfer === g.id) return;
    shownGolfer = g.id;
    setText(gNameText, g.name);
    gNameTag.hidden = !g.custom;
    const nick = golferNickname(g);
    setText(gNick, nick);
    gNick.hidden = !nick;
    setText(gMeta, golferMeta(g));
    setText(gBio, g.bio);
    setText(monogram, g.name.split(/\s+/).filter(Boolean).map((p) => p[0]).join('').slice(0, 2));
    const vals = ATTRS.map((a) => g.attributes[a.key]);
    // An all-round golfer has no standout, so no star.
    const best = Math.min(...vals) === Math.max(...vals) ? Infinity : Math.max(...vals);
    ATTRS.forEach((a, i) => {
      const v = g.attributes[a.key];
      setStyle(barFills[i], 'transform', `scaleX(${(v / 99).toFixed(3)})`);
      setText(barNums[i], String(v));
      barRows[i].classList.toggle('is-best', v === best);
    });
    const items: HTMLElement[] = [];
    for (const id of g.bag) {
      const d = deps.discs.find((x) => x.id === id);
      if (!d) continue;
      const sw = h('span', 'disc-swatch disc-swatch--sm');
      sw.style.setProperty('--disc', d.color);
      sw.style.setProperty('--rim', d.rimColor);
      items.push(
        h(
          'li',
          'bag__item',
          sw,
          h('span', 'bag__name', d.name),
          h('span', 'bag__nums', [d.speed, d.glide, d.turn, d.fade].map(flightNumber).join(' ')),
        ),
      );
    }
    bag.replaceChildren(...items);
    portraitImg.hidden = true;
    portraitImg.removeAttribute('src');
    const want = g.id;
    ctx.portrait(g.id).then(
      (url) => {
        if (shownGolfer !== want || !url) return;
        portraitImg.src = url;
        portraitImg.hidden = false;
      },
      () => {
        // The monogram stays.
      },
    );
  }

  /* ── Footer ── */
  const summary = h('p', 'setup__summary');
  const start = button(nav, 'Start round', () => startRound(), 'btn--start');
  foot.append(h('div', 'setup__go', h('div', 'setup__info', summary, message), start.el));

  function renderSummary(): void {
    const c = course();
    const names = [];
    for (let i = 0; i < s.playerCount; i++) names.push(playerName(s, i));
    setText(summary, `${c.name}, ${holesLabel(s.holes, c.holes.length).toLowerCase()}${s.holes === 'custom' ? ` ${s.from} to ${s.to}` : ''}. ${MODE_LABEL[s.mode]}. ${joinNames(names)}.`);
  }

  function startRound(): void {
    const cfg = toRoundConfig(s, courses);
    const errs = validateRoundConfig(cfg, courses, golfers);
    if (errs.length) {
      setText(message, `Cannot start: ${errs[0]}.`);
      return;
    }
    saveJSON(STORAGE_KEY, s);
    // The loading screen shows at once; the director fills in real progress.
    ctx.setLoading(0, `Walking to the first tee at ${course().name}.`);
    ctx.show('loading');
    ctx.emit('startRound', cfg);
  }

  body.append(h('div', 'setup', colCourse, colPlayers, colGolfer));

  return {
    id: 'setup',
    el,
    nav,
    enter(from) {
      refreshAll();
      if (from === 'main' || !nav.current()) nav.focus(start.item);
      else nav.ensure();
    },
    back() {
      if (editing) endEdit(false);
      ctx.show('main');
    },
    tab(dir) {
      if (s.playerCount < 2) return;
      sel = (((sel + dir) % s.playerCount) + s.playerCount) % s.playerCount;
      refreshAll();
    },
    hints(): HintSpec[] {
      const list: HintSpec[] = [
        { action: ['menuUp', 'menuDown'], label: 'Move' },
        { action: ['menuLeft', 'menuRight'], label: 'Change' },
      ];
      if (s.playerCount > 1) list.push({ action: ['tabPrev', 'tabNext'], label: 'Player' });
      list.push({ action: 'back', label: 'Back' });
      return list;
    },
    editing: () => editing,
    refresh: () => refreshAll(),
    openFor(kind) {
      autoDevices();
      if (kind === 'practice') {
        if (s.mode !== 'practice') {
          lastTeamMode = s.mode;
          lastTeamCount = s.playerCount;
        }
        s.mode = 'practice';
        s.playerCount = 1;
        sel = 0;
      } else if (s.mode === 'practice') {
        s.mode = lastTeamMode;
        s.playerCount = Math.max(lastTeamCount, lastTeamMode === 'stroke' ? 1 : 2);
      }
      normalize(s, courses);
      ctx.show('setup');
    },
    state: () => s,
  };
}

/** A text label, so a friend never rests on color alone. Hidden until a friend is shown. */
function friendTag(): HTMLElement {
  const t = h('span', 'tag tag--friend', 'Friend');
  t.hidden = true;
  return t;
}

function firstName(g: GolferDef): string {
  return g.name.split(/\s+/)[0] || g.name;
}

function gimmeText(m: number, units: 'ft' | 'm'): string {
  return units === 'ft' ? `${Math.round(m * 3.28084)} ft` : `${m} m`;
}
