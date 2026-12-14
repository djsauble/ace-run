/**
 * Walks Title, Main, Setup, and Players. On Setup the focus in the course list only looks: the card
 * previews the course in focus, and confirm or a click picks it. The walk checks that, that coming
 * into the list lands on the picked course, that left and right there change nothing, and the trap
 * the list once had: from "Next: players", Down all the way round to Holes must keep the picked
 * course and the holes. Then it joins in the lobby, changes the golfer, readies, starts, and checks
 * the RoundConfig, which a preview must not touch. The keyboard and a fake standard gamepad (the
 * scene's &pads=1) each start a round on both new courses; then the mouse alone. Then the press
 * count from Main, which starts on the first course. Run it at 1280x720, 1280x600, 1920x1080, and
 * 2560x1440 with --size.
 *
 *   npm run shot -- --url "/?scene=ui-screen&screen=title&fresh=1&pads=1" \
 *     --script src/ui/flows/setup-flow.mjs --out shots/ui-flow.png
 */
import { dirname, join } from 'node:path';

const FRAME = 60;
/** Menu order, easiest first. The first is the default. */
const COURSE_IDS = ['foundry-park', 'saltgrass-links', 'cedar-hollow', 'copper-mesa', 'stag-moor'];
/** The two courses that came with walls; each pass starts a round on these. */
const NEW_COURSES = ['stag-moor', 'foundry-park'];
const NEXT = 'Next: players';

function check(cond, msg) {
  if (!cond) throw new Error(`setup-flow: ${msg}`);
}

async function ui(page) {
  return page.evaluate(() => ({
    current: window.__ui.current(),
    state: JSON.parse(JSON.stringify(window.__ui.setupState())),
    lobby: JSON.parse(JSON.stringify(window.__ui.lobby() ?? null)),
    events: JSON.parse(JSON.stringify(window.__ui.events)),
    focus: (() => {
      const f = document.querySelector('.screen:not([hidden]) .is-focus');
      if (!f) return '';
      const label = f.querySelector('.row__label');
      return (label ? label.textContent : f.textContent).trim();
    })(),
    hints: document.querySelector('.screen:not([hidden]) .hints-slot')?.textContent ?? '',
    padGlyphs: document.querySelectorAll('.screen:not([hidden]) .hints-slot .glyph--face, .screen:not([hidden]) .hints-slot .glyph--pad').length,
    keyGlyphs: document.querySelectorAll('.screen:not([hidden]) .hints-slot .glyph--key').length,
    slotPadGlyphs: document.querySelectorAll('.screen--players .slot[data-slot="0"] .slot__hints .glyph--face, .screen--players .slot[data-slot="0"] .slot__hints .glyph--pad').length,
    slotKeyGlyphs: document.querySelectorAll('.screen--players .slot[data-slot="0"] .slot__hints .glyph--key').length,
    courses: [...document.querySelectorAll('.screen--setup .courses__item')].map((e) => ({
      id: e.dataset.course,
      name: e.textContent.trim(),
      pips: e.querySelectorAll('.pip.is-on').length,
      selected: e.classList.contains('is-selected'),
      // The picked mark is a shape, not only a fill: it must be drawn.
      mark: (() => {
        const m = e.querySelector('.pick-mark');
        return !!m && m.getBoundingClientRect().width > 0;
      })(),
    })),
    card: document.querySelector('.screen--setup .course__caption')?.textContent ?? '',
    summary: document.querySelector('.screen--setup .setup__summary')?.textContent ?? '',
    // The focused element lies wholly inside the viewport and inside the scrolling body.
    focusInView: (() => {
      const f = document.querySelector('.screen:not([hidden]) .is-focus');
      if (!f) return false;
      const r = f.getBoundingClientRect();
      const body = f.closest('.screen__body');
      const b = body ? body.getBoundingClientRect() : { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
      const inside = (box) => r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1;
      return inside(b) && inside({ top: 0, bottom: innerHeight, left: 0, right: innerWidth });
    })(),
  }));
}

const nameOf = (s, id) => s.courses.find((c) => c.id === id)?.name ?? id;
const holesOf = (st) => `${st.holes} ${st.from}-${st.to}`;

/** The picked course is `id`, by state, by its mark in the list (and nowhere else), and by the footer. */
function checkPicked(s, id, where) {
  check(s.state.courseId === id, `${where}: the picked course is ${id}, state has ${s.state.courseId}`);
  const marked = s.courses.filter((c) => c.selected && c.mark).map((c) => c.id).join();
  check(marked === id, `${where}: only ${id} carries the picked mark, got "${marked}"`);
  check(s.summary.startsWith(`Picked: ${nameOf(s, id)},`), `${where}: the footer names ${id}: "${s.summary}"`);
}

/**
 * The list from Next and back: every course previewed on the card and none picked, in and out at the
 * picked course, and left and right inert. Returns each course's card caption, by id.
 */
async function walkCourses(page, press, log) {
  let s = await ui(page);
  const ids = s.courses.map((c) => c.id);
  check(JSON.stringify(ids) === JSON.stringify(COURSE_IDS), `five courses, easiest first: ${ids.join(', ')}`);
  check(s.courses.every((c, i) => c.pips === i + 1), `difficulty pips 1 to 5: ${s.courses.map((c) => c.pips).join(',')}`);
  check(s.focus === NEXT, `the walk starts from Next, got "${s.focus}"`);
  check(!s.hints.includes('Pick'), `no Pick hint outside the list: "${s.hints}"`);
  const start = s.state.courseId;
  const holes = holesOf(s.state);
  const pickedCard = s.card;
  const at = COURSE_IDS.indexOf(start);
  checkPicked(s, start, 'at Next');

  await press('down');
  s = await ui(page);
  check(s.focus === s.courses[at].name, `down from Next lands on the picked course ${start}, not the first; focus "${s.focus}"`);
  check(s.hints.includes('Move') && s.hints.includes('Pick'), `the list's hints say Move and Pick: "${s.hints}"`);
  // Left and right do nothing in the list.
  for (const side of ['right', 'left', 'left']) {
    await press(side);
    s = await ui(page);
    check(s.focus === s.courses[at].name && s.state.courseId === start, `${side} in the list changes nothing; focus "${s.focus}", ${s.state.courseId}`);
  }
  for (let i = at - 1; i >= 0; i--) await press('up');
  const cards = {};
  const seen = [];
  for (let i = 0; i < COURSE_IDS.length; i++) {
    if (i > 0) await press('down');
    s = await ui(page);
    const want = s.courses[i];
    check(s.focus === want.name, `down reaches ${want.name}, focus "${s.focus}"`);
    checkPicked(s, start, `focus on ${want.id}`);
    check(holesOf(s.state) === holes, `focus on ${want.id} keeps the holes ${holes}, got ${holesOf(s.state)}`);
    check(s.focusInView, `${want.name} is in view`);
    cards[want.id] = s.card;
    seen.push(want.id);
  }
  check(new Set(Object.values(cards)).size === COURSE_IDS.length, `the card previews each course in focus (${new Set(Object.values(cards)).size} captions)`);
  check(cards[start] === pickedCard, `the picked course's preview is the card as it was: "${cards[start]}" vs "${pickedCard}"`);
  await press('down');
  s = await ui(page);
  check(s.focus === 'Holes', `down past the last course goes on to Holes; focus "${s.focus}"`);
  checkPicked(s, start, 'at Holes');
  check(s.card === pickedCard, `leaving the list puts the picked course back on the card: "${s.card}"`);
  check(!s.hints.includes('Pick'), `no Pick hint at Holes: "${s.hints}"`);
  await press('up');
  s = await ui(page);
  check(s.focus === s.courses[at].name, `up from Holes comes back to the picked course, not the last; focus "${s.focus}"`);
  for (let i = at - 1; i >= 0; i--) await press('up');
  await press('up');
  s = await ui(page);
  check(s.focus === NEXT, `up from the first course wraps to Next; focus "${s.focus}"`);
  checkPicked(s, start, 'back at Next');
  check(s.card === pickedCard && holesOf(s.state) === holes, `back at Next the card and the holes are as they were`);
  log(`previewed ${seen.join(' > ')}, ${start} still picked`);
  return cards;
}

/** From Next: into the list, to `id`, which previews and picks nothing, then confirm, which picks it and returns to Next. */
async function pickCourse(page, press, id, cards) {
  let s = await ui(page);
  const was = s.state.courseId;
  await press('down');
  const name = nameOf(s, id);
  const step = COURSE_IDS.indexOf(id) < COURSE_IDS.indexOf(was) ? 'up' : 'down';
  for (let i = 0; i < COURSE_IDS.length && (await ui(page)).focus !== name; i++) await press(step);
  s = await ui(page);
  check(s.focus === name, `reached ${id}, focus "${s.focus}"`);
  checkPicked(s, was, `${id} in focus, before confirm`);
  check(s.card === cards[id], `the card previews ${id}: "${s.card}"`);
  await press('confirm');
  s = await ui(page);
  check(s.focus === NEXT, `confirm on ${id} goes to Next; focus "${s.focus}"`);
  checkPicked(s, id, `confirm on ${id}`);
  check(s.card === cards[id], `the card shows the picked ${id}`);
}

/**
 * The trap: Setup opens on Next, and Down is the way to Holes, Wind, and Gimme. Walking past the
 * list must not pick the course the focus crosses (the last, the hardest) nor reset the holes.
 */
async function trap(page, press, log) {
  let s = await ui(page);
  check(s.focus === NEXT, `the trap starts at Next, focus "${s.focus}"`);
  const course = s.state.courseId;
  // A custom range from hole 3, so a reset would show.
  const n = COURSE_IDS.length - COURSE_IDS.indexOf(course) + 1;
  for (let i = 0; i < n; i++) await press('down');
  check((await ui(page)).focus === 'Holes', 'down to Holes');
  await press('left');
  await press('down');
  check((await ui(page)).focus === 'From hole', 'custom shows From hole');
  await press('right');
  await press('right');
  for (let i = 0; i < 12 && (await ui(page)).focus !== NEXT; i++) await press('down');
  s = await ui(page);
  check(s.focus === NEXT && s.state.holes === 'custom' && s.state.from === 3, `back at Next with holes custom from 3: ${holesOf(s.state)}, focus "${s.focus}"`);
  const holes = holesOf(s.state);
  const presses = [];
  for (let i = 0; i < COURSE_IDS.length + 2 && (await ui(page)).focus !== 'Holes'; i++) {
    await press('down');
    s = await ui(page);
    presses.push(s.focus);
  }
  s = await ui(page);
  check(s.focus === 'Holes', `the trap: Down from Next reaches Holes, through ${presses.join(' > ')}`);
  checkPicked(s, course, 'the trap: Down from Next to Holes');
  check(holesOf(s.state) === holes, `the trap: the holes stay ${holes}, got ${holesOf(s.state)}`);
  log(`trap ok: Next > ${presses.join(' > ')} kept ${course}, ${holes}`);
  return holes;
}

/** Into the list at the picked course, focus another one, and leave without confirm. Nothing changes. */
async function previewAndLeave(page, press, cards) {
  let s = await ui(page);
  const course = s.state.courseId;
  const holes = holesOf(s.state);
  const at = COURSE_IDS.indexOf(course);
  // Up from Holes comes into the list at the picked course; one more step previews a neighbour.
  check(s.focus === 'Holes', `the preview starts at Holes, focus "${s.focus}"`);
  await press('up');
  const dir = at > 0 ? 'up' : 'down';
  const other = COURSE_IDS[at > 0 ? at - 1 : at + 1];
  await press(dir);
  s = await ui(page);
  check(s.focus === nameOf(s, other) && s.card === cards[other], `focus on ${other} previews it; focus "${s.focus}", card "${s.card}"`);
  checkPicked(s, course, `preview of ${other}`);
  // Leave by the side away from the list's end: Holes below, or Next above.
  if (dir === 'up') for (let i = 0; i < COURSE_IDS.length && (await ui(page)).focus !== 'Holes'; i++) await press('down');
  else for (let i = 0; i < COURSE_IDS.length && (await ui(page)).focus !== NEXT; i++) await press('up');
  s = await ui(page);
  check(s.card === cards[course], `leaving the list after a preview puts ${course} back on the card: "${s.card}"`);
  checkPicked(s, course, `after the preview of ${other}`);
  check(holesOf(s.state) === holes, `a preview keeps the holes ${holes}`);
  for (let i = 0; i < 12 && (await ui(page)).focus !== NEXT; i++) await press('down');
  check((await ui(page)).focus === NEXT, 'back to Next after the preview');
}

async function runPass(page, sleep, press, name, shotDir, target) {
  const log = (m) => console.log(`setup-flow [${name}] ${m}`);
  let s = await ui(page);
  check(s.current === 'title', `starts at title, got ${s.current}`);

  await press('confirm');
  s = await ui(page);
  check(s.current === 'main', `title to main, got ${s.current}`);
  check(s.focus === 'Play', `main focuses Play, got "${s.focus}"`);
  await press('down');
  check((await ui(page)).focus === 'Practice', 'down moves to Practice');
  await press('up');
  check((await ui(page)).focus === 'Play', 'up returns to Play');

  await press('confirm');
  s = await ui(page);
  check(s.current === 'setup', `Play opens setup, got ${s.current}`);
  check(s.focus === 'Next: players', `setup focuses Next, got "${s.focus}"`);
  check(s.state.courseId === COURSE_IDS[0], `the first course is the default, got ${s.state.courseId}`);
  if (name.startsWith('gamepad')) check(s.padGlyphs > 0 && s.keyGlyphs === 0, `gamepad glyphs in hints (pad ${s.padGlyphs}, key ${s.keyGlyphs})`);
  else check(s.keyGlyphs > 0 && s.padGlyphs === 0, `keyboard glyphs in hints (pad ${s.padGlyphs}, key ${s.keyGlyphs})`);
  check(!(await page.evaluate(() => !!document.querySelector('.screen--setup .row--golfer, .screen--setup .ptabs'))), 'Setup has no player panel');
  await page.screenshot({ path: join(shotDir, `ui-flow-${name}-1-setup.png`) });

  const cards = await walkCourses(page, press, log);
  await pickCourse(page, press, target, cards);
  const holes = await trap(page, press, log);
  await previewAndLeave(page, press, cards);
  // A shot with one course picked and another in focus.
  await press('down');
  await press(target === COURSE_IDS[0] ? 'down' : 'up');
  await page.screenshot({ path: join(shotDir, `ui-flow-${name}-1b-preview.png`) });
  for (let i = 0; i < COURSE_IDS.length + 1 && (await ui(page)).focus !== NEXT; i++) await press('up');
  s = await ui(page);
  check(s.focus === NEXT, `up to Next after the shot, focus "${s.focus}"`);
  checkPicked(s, target, 'after the preview shot');

  // Back out and in again: Setup keeps its picks and focus returns to Next.
  await press('back');
  check((await ui(page)).current === 'main', 'back from setup returns to main');
  await press('confirm');
  s = await ui(page);
  check(s.current === 'setup' && s.state.courseId === target, 'setup keeps its picks');
  check(s.focus === 'Next: players', 'focus is on Next again');

  await press('confirm');
  s = await ui(page);
  check(s.current === 'players', `Next opens Players, got ${s.current}`);
  check(s.lobby.slots.every((x) => x.device === null), 'nobody joins without a press');
  await press('confirm');
  s = await ui(page);
  const want = name.startsWith('gamepad') ? 'pad0' : 'kbm';
  check(s.lobby.slots[0].device === want, `the device that pressed joins slot 1 (${s.lobby.slots[0].device})`);
  if (name.startsWith('gamepad')) check(s.slotPadGlyphs > 0 && s.slotKeyGlyphs === 0, 'the slot shows its pad glyphs');
  else check(s.slotKeyGlyphs > 0 && s.slotPadGlyphs === 0, 'the slot shows its key glyphs');
  const g0 = s.lobby.slots[0].golferId;
  await press('right');
  s = await ui(page);
  check(s.lobby.slots[0].golferId !== g0, 'right changes the golfer');
  await page.screenshot({ path: join(shotDir, `ui-flow-${name}-2-lobby.png`) });
  await press('confirm');
  s = await ui(page);
  check(s.lobby.slots[0].ready && s.current === 'players', 'confirm readies and does not start');
  await press('confirm');
  s = await ui(page);
  const starts = s.events.filter((e) => e.name === 'startRound');
  check(starts.length === 1, `startRound fired once, got ${starts.length}`);
  const cfg = starts[0].payload;
  check(starts[0].errors.length === 0, `RoundConfig valid: ${starts[0].errors.join('; ')}`);
  check(cfg.courseId === s.state.courseId && cfg.courseId === target, `config course is ${target}, got ${cfg.courseId}`);
  const want3 = Array.from({ length: cfg.holes.length }, (_, i) => i + 3);
  check(holes.startsWith('custom 3-') && JSON.stringify(cfg.holes) === JSON.stringify(want3), `previews and the trap left the holes alone: config ${cfg.holes.join(',')}, Setup had ${holes}`);
  check(cfg.players.length === 1 && cfg.players[0].device === want, `one player on ${want}`);
  check(cfg.players[0].golferId === s.lobby.slots[0].golferId, 'config golfer matches');
  check(s.current === 'loading', `shows loading after start, got ${s.current}`);
  log(`startRound ok: ${cfg.courseId}, holes ${cfg.holes.join(',')}, ${cfg.mode}, ${cfg.players.map((p) => `${p.name}/${p.golferId}/${p.device}`).join(' + ')}, wind ${cfg.wind}, ${cfg.timeOfDay}`);
  await sleep(FRAME);
}

export default async function flow(page, helpers) {
  const { sleep, waitForReady, url, out } = helpers;
  const shotDir = dirname(out);
  const real = await page.evaluate(() => window.__ui.realInput);
  console.log(`setup-flow: input module is ${real ? 'the real createInput' : 'the debug shim'}`);

  // Keyboard, then the scene's fake standard pad (buttons: 0 A, 1 B, 12-15 D-pad), each on both new courses.
  const keys = { confirm: 'Enter', back: 'Escape', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  const pressKey = async (what) => {
    await page.keyboard.press(keys[what], { delay: 30 });
    await sleep(FRAME);
  };
  const BTN = { confirm: 0, back: 1, up: 12, down: 13, left: 14, right: 15 };
  const pressPad = async (what) => {
    await page.evaluate((i) => window.__pads.button(0, i, true), BTN[what]);
    await sleep(FRAME * 1.5);
    await page.evaluate((i) => window.__pads.button(0, i, false), BTN[what]);
    await sleep(FRAME * 1.5);
  };
  let first = true;
  for (const [name, press] of [['keyboard', pressKey], ['gamepad', pressPad]]) {
    for (const target of NEW_COURSES) {
      if (!first) {
        await page.goto(url, { waitUntil: 'load' });
        await waitForReady();
      }
      first = false;
      await runPass(page, sleep, press, `${name}-${target}`, shotDir, target);
    }
  }

  // Pass three: the mouse alone. Every click must act exactly once, and hovering picks nothing.
  await page.goto(url, { waitUntil: 'load' });
  await waitForReady();
  const click = async (sel) => {
    await page.click(sel);
    await sleep(FRAME * 2);
  };
  await click('.screen--title .screen__body');
  check((await ui(page)).current === 'main', 'a click leaves the title');
  await click('.screen--main .btn >> text=Play');
  let m = await ui(page);
  check(m.current === 'setup', `clicking Play opens setup, got ${m.current}`);
  const c0 = m.state.courseId;
  const card0 = m.card;
  await page.hover('.screen--setup .courses__item[data-course="copper-mesa"]');
  await page.mouse.move(10, 10, { steps: 4 });
  await page.hover('.screen--setup .courses__item[data-course="cedar-hollow"]', { position: { x: 30, y: 10 } });
  await sleep(FRAME * 2);
  m = await ui(page);
  check(m.focus === 'Cedar Hollow' && m.card !== card0, `hover moves the focus and previews the course (focus "${m.focus}", card "${m.card}")`);
  checkPicked(m, c0, 'hover');
  await page.hover('.screen--setup .row', { position: { x: 30, y: 10 } });
  await sleep(FRAME * 2);
  m = await ui(page);
  check(m.focus === 'Holes' && m.card === card0, `hover off the list puts the picked course back on the card (focus "${m.focus}", card "${m.card}")`);
  await click('.screen--setup .courses__item[data-course="stag-moor"]');
  m = await ui(page);
  check(m.focus === NEXT, `a click on a course goes to Next ("${m.focus}")`);
  checkPicked(m, 'stag-moor', 'a click on Stag Moor');
  await click('.screen--setup .btn--start');
  check((await ui(page)).current === 'players', 'clicking Next opens Players');
  await click('.screen--players .slot[data-slot="0"] .slot__join');
  await click('.screen--players .slot[data-slot="0"] .slot__ready');
  await click('.screen--players .lobby__btn.btn--start');
  m = await ui(page);
  const starts = m.events.filter((e) => e.name === 'startRound');
  check(starts.length === 1 && starts[0].errors.length === 0, `one valid startRound from clicks, got ${starts.length}`);
  check(starts[0].payload.players[0].device === 'kbm', 'the mouse plays as the keyboard');
  check(starts[0].payload.courseId === 'stag-moor', `the clicked course starts, got ${starts[0].payload.courseId}`);
  console.log(`setup-flow [mouse] startRound ok: ${starts[0].payload.courseId}`);

  // Defaults: from Main, Play, Next, join, ready, and start are five presses, on the first course.
  await page.goto(url, { waitUntil: 'load' });
  await waitForReady();
  await pressKey('confirm');
  check((await ui(page)).current === 'main', 'title to main');
  for (let i = 0; i < 5; i++) await pressKey('confirm');
  const d = await ui(page);
  const ds = d.events.filter((e) => e.name === 'startRound');
  check(ds.length === 1 && ds[0].errors.length === 0, 'five presses from Main start a valid round');
  check(ds[0].payload.courseId === COURSE_IDS[0], `five presses start on the first course, got ${ds[0].payload.courseId}`);
  console.log(`setup-flow [five presses] startRound ok: ${ds[0].payload.courseId}, ${ds[0].payload.players.length} player, ${ds[0].payload.players[0].name}, ${ds[0].payload.players[0].difficulty}`);
  await page.screenshot({ path: join(shotDir, 'ui-flow-loading.png') });
  console.log('setup-flow: all passes ok');
}
