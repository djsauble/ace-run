/**
 * Walks Title, Main, and Setup, changes the course, the player count, and a golfer, starts the round,
 * and checks the RoundConfig. Pass one uses the keyboard; pass two a fake standard gamepad.
 *
 *   npm run shot -- --url "/?scene=ui-screen&screen=title&fresh=1&players=1" \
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
    events: JSON.parse(JSON.stringify(window.__ui.events)),
    focus: (() => {
      const f = document.querySelector('.screen:not([hidden]) .is-focus');
      if (!f) return '';
      const label = f.querySelector('.row__label');
      return (label ? label.textContent : f.textContent).trim();
    })(),
    padGlyphs: document.querySelectorAll('.screen:not([hidden]) .hints-slot .glyph--face, .screen:not([hidden]) .hints-slot .glyph--pad').length,
    keyGlyphs: document.querySelectorAll('.screen:not([hidden]) .hints-slot .glyph--key').length,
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
  await press('down');
  check((await ui(page)).focus === 'Settings', 'down moves to Settings');
  await press('up');
  await press('up');
  check((await ui(page)).focus === 'Play', 'up returns to Play');
  log('walked Main');

  await press('confirm');
  s = await ui(page);
  check(s.current === 'setup', `Play opens setup, got ${s.current}`);
  check(s.focus === 'Start round', `setup focuses Start, got "${s.focus}"`);
  if (name === 'gamepad') check(s.padGlyphs > 0 && s.keyGlyphs === 0, `gamepad glyphs in hints (pad ${s.padGlyphs}, key ${s.keyGlyphs})`);
  else check(s.keyGlyphs > 0 && s.padGlyphs === 0, `keyboard glyphs in hints (pad ${s.padGlyphs}, key ${s.keyGlyphs})`);
  const before = s.state;
  await page.screenshot({ path: join(shotDir, `ui-flow-${name}-1-setup.png`) });

  // Course.
  await focusRow(page, () => press('down'), 'Course');
  await press('right');
  s = await ui(page);
  check(s.state.courseId !== before.courseId, 'course changed');
  log(`course ${before.courseId} -> ${s.state.courseId}`);

  // Player count.
  await focusRow(page, () => press('down'), 'Players');
  await press('right');
  s = await ui(page);
  check(s.state.playerCount === before.playerCount + 1, `player count ${before.playerCount} -> ${s.state.playerCount}`);
  log(`players ${before.playerCount} -> ${s.state.playerCount}`);

  // The new player is selected for editing; change their golfer.
  await focusRow(page, () => press('down'), 'Golfer');
  const g0 = s.state.players[1].golferId;
  await press('right');
  await press('right');
  s = await ui(page);
  check(s.state.players[1].golferId !== g0, 'player 2 golfer changed');
  log(`player 2 golfer ${g0} -> ${s.state.players[1].golferId}`);
  await page.screenshot({ path: join(shotDir, `ui-flow-${name}-2-edited.png`) });

  // Back out and in again: Back always works and Setup keeps its picks.
  await press('back');
  check((await ui(page)).current === 'main', 'back from setup returns to main');
  await press('confirm');
  s = await ui(page);
  check(s.current === 'setup' && s.state.playerCount === 2, 'setup keeps its picks');
  check(s.focus === 'Start round', 'focus is on Start again');

  await press('confirm');
  s = await ui(page);
  const starts = s.events.filter((e) => e.name === 'startRound');
  check(starts.length === 1, `startRound fired once, got ${starts.length}`);
  const cfg = starts[0].payload;
  check(starts[0].errors.length === 0, `RoundConfig valid: ${starts[0].errors.join('; ')}`);
  check(cfg.courseId === s.state.courseId, 'config course matches');
  check(cfg.players.length === 2, 'config has two players');
  check(cfg.players[1].golferId === s.state.players[1].golferId, 'config golfer matches');
  const wantDevice = name === 'gamepad' ? 'pad0' : 'kbm';
  check(cfg.players[0].device === wantDevice, `player 1 plays on the device in use (${cfg.players[0].device})`);
  check(cfg.players[1].device !== cfg.players[0].device, 'player 2 gets another device');
  check(s.current === 'loading', `shows loading after start, got ${s.current}`);
  log(`startRound ok: ${cfg.courseId}, holes ${cfg.holes.join(',')}, ${cfg.mode}, ${cfg.players.map((p) => `${p.name}/${p.golferId}/${p.device}`).join(' + ')}, wind ${cfg.wind}, ${cfg.timeOfDay}, seed ${cfg.seed}`);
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

  // Pass two: a fake standard-mapping gamepad. Buttons: 0 A, 1 B, 12-15 D-pad.
  await page.addInitScript(() => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
    const pad = { id: 'Fake standard pad', index: 0, connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons, vibrationActuator: null, hapticActuators: [] };
    window.__fakePad = {
      set(i, down) {
        buttons[i] = { pressed: down, touched: down, value: down ? 1 : 0 };
        pad.timestamp = performance.now();
      },
    };
    Object.defineProperty(navigator, 'getGamepads', { value: () => [pad, null, null, null], configurable: true });
    window.addEventListener('load', () => {
      const ev = new Event('gamepadconnected');
      Object.defineProperty(ev, 'gamepad', { value: pad });
      window.dispatchEvent(ev);
    });
  });
  await page.goto(url, { waitUntil: 'load' });
  await waitForReady();
  const BTN = { confirm: 0, back: 1, up: 12, down: 13, left: 14, right: 15 };
  const pressPad = async (what) => {
    await page.evaluate((i) => window.__fakePad.set(i, true), BTN[what]);
    await sleep(FRAME * 1.5);
    await page.evaluate((i) => window.__fakePad.set(i, false), BTN[what]);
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
  m = await ui(page);
  const starts = m.events.filter((e) => e.name === 'startRound');
  check(starts.length === 1 && starts[0].errors.length === 0, `one valid startRound from a click, got ${starts.length}`);
  console.log(`setup-flow [mouse] startRound ok: ${starts[0].payload.courseId}`);

  // Defaults: from Main, two presses start a round.
  await page.goto(url, { waitUntil: 'load' });
  await waitForReady();
  await pressKey('confirm');
  check((await ui(page)).current === 'main', 'title to main');
  await pressKey('confirm');
  await pressKey('confirm');
  const d = await ui(page);
  const ds = d.events.filter((e) => e.name === 'startRound');
  check(ds.length === 1 && ds[0].errors.length === 0, 'two presses from Main start a valid round');
  console.log(`setup-flow [two presses] startRound ok: ${ds[0].payload.courseId}, ${ds[0].payload.players.length} player, ${ds[0].payload.players[0].difficulty}`);
  await page.screenshot({ path: join(shotDir, 'ui-flow-loading.png') });
  console.log('setup-flow: all passes ok');
}
