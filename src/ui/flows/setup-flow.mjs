/**
 * Walks Title, Main, Setup, and Players: changes the course on Setup, joins in the lobby, changes the
 * golfer, readies, starts, and checks the RoundConfig. Pass one uses the keyboard; pass two a fake
 * standard gamepad (the scene's &pads=1); pass three the mouse alone. Then the press count from Main.
 *
 *   npm run shot -- --url "/?scene=ui-screen&screen=title&fresh=1&pads=1" \
 *     --script src/ui/flows/setup-flow.mjs --out shots/ui-flow.png
 */
import { dirname, join } from 'node:path';

const FRAME = 60;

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
    padGlyphs: document.querySelectorAll('.screen:not([hidden]) .hints-slot .glyph--face, .screen:not([hidden]) .hints-slot .glyph--pad').length,
    keyGlyphs: document.querySelectorAll('.screen:not([hidden]) .hints-slot .glyph--key').length,
    slotPadGlyphs: document.querySelectorAll('.screen--players .slot[data-slot="0"] .slot__hints .glyph--face, .screen--players .slot[data-slot="0"] .slot__hints .glyph--pad').length,
    slotKeyGlyphs: document.querySelectorAll('.screen--players .slot[data-slot="0"] .slot__hints .glyph--key').length,
  }));
}

/** Press `step` until the focused row's label is `label`. */
async function focusRow(page, step, label, max = 30) {
  for (let i = 0; i < max; i++) {
    if ((await ui(page)).focus === label) return;
    await step();
  }
  throw new Error(`setup-flow: could not reach "${label}", focus is "${(await ui(page)).focus}"`);
}

async function runPass(page, sleep, press, name, shotDir) {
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
  if (name === 'gamepad') check(s.padGlyphs > 0 && s.keyGlyphs === 0, `gamepad glyphs in hints (pad ${s.padGlyphs}, key ${s.keyGlyphs})`);
  else check(s.keyGlyphs > 0 && s.padGlyphs === 0, `keyboard glyphs in hints (pad ${s.padGlyphs}, key ${s.keyGlyphs})`);
  check(!(await page.evaluate(() => !!document.querySelector('.screen--setup .row--golfer, .screen--setup .ptabs'))), 'Setup has no player panel');
  const before = s.state;
  await page.screenshot({ path: join(shotDir, `ui-flow-${name}-1-setup.png`) });

  await focusRow(page, () => press('down'), 'Course');
  await press('right');
  s = await ui(page);
  check(s.state.courseId !== before.courseId, 'course changed');
  log(`course ${before.courseId} -> ${s.state.courseId}`);

  // Back out and in again: Setup keeps its picks and focus returns to Next.
  await press('back');
  check((await ui(page)).current === 'main', 'back from setup returns to main');
  await press('confirm');
  s = await ui(page);
  check(s.current === 'setup' && s.state.courseId !== before.courseId, 'setup keeps its picks');
  check(s.focus === 'Next: players', 'focus is on Next again');

  await press('confirm');
  s = await ui(page);
  check(s.current === 'players', `Next opens Players, got ${s.current}`);
  check(s.lobby.slots.every((x) => x.device === null), 'nobody joins without a press');
  await press('confirm');
  s = await ui(page);
  const want = name === 'gamepad' ? 'pad0' : 'kbm';
  check(s.lobby.slots[0].device === want, `the device that pressed joins slot 1 (${s.lobby.slots[0].device})`);
  if (name === 'gamepad') check(s.slotPadGlyphs > 0 && s.slotKeyGlyphs === 0, 'the slot shows its pad glyphs');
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
  check(cfg.courseId === s.state.courseId, 'config course matches');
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

  // Pass one: keyboard.
  const keys = { confirm: 'Enter', back: 'Escape', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  const pressKey = async (what) => {
    await page.keyboard.press(keys[what], { delay: 30 });
    await sleep(FRAME);
  };
  await runPass(page, sleep, pressKey, 'keyboard', shotDir);

  // Pass two: the scene's fake standard pad. Buttons: 0 A, 1 B, 12-15 D-pad.
  await page.goto(url, { waitUntil: 'load' });
  await waitForReady();
  const BTN = { confirm: 0, back: 1, up: 12, down: 13, left: 14, right: 15 };
  const pressPad = async (what) => {
    await page.evaluate((i) => window.__pads.button(0, i, true), BTN[what]);
    await sleep(FRAME * 1.5);
    await page.evaluate((i) => window.__pads.button(0, i, false), BTN[what]);
    await sleep(FRAME * 1.5);
  };
  await runPass(page, sleep, pressPad, 'gamepad', shotDir);

  // Pass three: the mouse alone. Every click must act exactly once.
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
  await click('.screen--setup .row--course [data-step="1"]');
  m = await ui(page);
  check(m.state.courseId !== c0, 'clicking the course arrow changes the course once');
  await click('.screen--setup .btn--start');
  check((await ui(page)).current === 'players', 'clicking Next opens Players');
  await click('.screen--players .slot[data-slot="0"] .slot__join');
  await click('.screen--players .slot[data-slot="0"] .slot__ready');
  await click('.screen--players .lobby__btn.btn--start');
  m = await ui(page);
  const starts = m.events.filter((e) => e.name === 'startRound');
  check(starts.length === 1 && starts[0].errors.length === 0, `one valid startRound from clicks, got ${starts.length}`);
  check(starts[0].payload.players[0].device === 'kbm', 'the mouse plays as the keyboard');
  console.log(`setup-flow [mouse] startRound ok: ${starts[0].payload.courseId}`);

  // Defaults: from Main, Play, Next, join, ready, and start are five presses.
  await page.goto(url, { waitUntil: 'load' });
  await waitForReady();
  await pressKey('confirm');
  check((await ui(page)).current === 'main', 'title to main');
  for (let i = 0; i < 5; i++) await pressKey('confirm');
  const d = await ui(page);
  const ds = d.events.filter((e) => e.name === 'startRound');
  check(ds.length === 1 && ds[0].errors.length === 0, 'five presses from Main start a valid round');
  console.log(`setup-flow [five presses] startRound ok: ${ds[0].payload.courseId}, ${ds[0].payload.players.length} player, ${ds[0].payload.players[0].name}, ${ds[0].payload.players[0].difficulty}`);
  await page.screenshot({ path: join(shotDir, 'ui-flow-loading.png') });
  console.log('setup-flow: all passes ok');
}
