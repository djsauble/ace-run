/**
 * The Players lobby with real input and fake pads. Checks: four pads join in a scrambled order and
 * each buzzes once; each pad moves only its own slot; a held stick lights only its slot; the press
 * that readies the last player does not start; the next one does, with every golfer bound to the
 * pad that picked it. Then a shared keyboard, a full match, a dropped pad and its reclaim, a name
 * typed on the keyboard, Back from a device with no slot (a warning first while others are in),
 * and the mouse acting as the keyboard.
 *
 *   npm run shot -- --url "/?scene=ui-screen&screen=setup&fresh=1&pads=4" \
 *     --script src/ui/flows/lobby-flow.mjs --out shots/lobby-flow.png
 */
import { dirname, join } from 'node:path';

const FRAME = 60;
const BTN = { A: 0, B: 1, X: 2, up: 12, down: 13, left: 14, right: 15 };

function check(cond, msg) {
  if (!cond) throw new Error(`lobby-flow: ${msg}`);
}

const read = (page) =>
  page.evaluate(() => ({
    current: window.__ui.current(),
    lobby: JSON.parse(JSON.stringify(window.__ui.lobby() ?? null)),
    events: JSON.parse(JSON.stringify(window.__ui.events)),
    rumbles: window.__pads ? window.__pads.rumbles.map((r) => r.pad) : [],
    lit: [...document.querySelectorAll('.screen--players .slot')].map((el) => el.classList.contains('is-lit')),
    status: document.querySelector('.screen--players .lobby__status')?.textContent ?? '',
    statusReady: !!document.querySelector('.screen--players .lobby__status.is-ready'),
    devices: [...document.querySelectorAll('.screen--players .slot')].map((el) => (el.hidden ? null : el.querySelector('.slot__devtext')?.textContent ?? '')),
    titles: [...document.querySelectorAll('.screen--players .slot__title')].map((el) => el.textContent),
  }));

export default async function lobbyFlow(page, { sleep, url, out, waitForReady }) {
  const shotDir = dirname(out);
  const log = (m) => console.log(`lobby-flow ${m}`);
  const set = (i, b, down) => page.evaluate(([i, b, down]) => window.__pads.button(i, b, down), [i, b, down]);
  const pad = async (i, name) => {
    await set(i, BTN[name], true);
    await sleep(FRAME * 1.5);
    await set(i, BTN[name], false);
    await sleep(FRAME * 1.5);
  };
  const key = async (k) => {
    await page.keyboard.press(k, { delay: 30 });
    await sleep(FRAME);
  };
  const golfers = async () => (await read(page)).lobby.slots.map((x) => x.golferId);

  /* ── Four pads, scrambled ── */
  let s = await read(page);
  check(s.current === 'setup', `starts on Setup, got ${s.current}`);
  await key('Enter');
  s = await read(page);
  check(s.current === 'players', `Next goes to Players, got ${s.current}`);
  check(s.lobby.slots.every((x) => x.device === null), 'nobody is joined on arrival');

  const order = [2, 0, 3, 1];
  for (const [n, p] of order.entries()) {
    await pad(p, 'A');
    s = await read(page);
    check(s.lobby.slots[n].device === `pad${p}`, `pad${p} took slot ${n + 1}, got ${s.lobby.slots[n].device}`);
    check(s.rumbles.filter((r) => r === p).length === 1, `pad${p} buzzed once on joining (${s.rumbles})`);
  }
  check(s.rumbles.length === 4, `four buzzes in all, got ${s.rumbles.length}`);
  check(s.devices.join('|') === 'Controller 3|Controller 1|Controller 4|Controller 2', `slots name their devices: ${s.devices.join(', ')}`);
  log(`joined in order pad2, pad0, pad3, pad1: ${s.devices.join(', ')}`);

  // Each pad steps its own golfer a different number of times; no other slot may move.
  for (const [n, p] of order.entries()) {
    for (let k = 0; k <= n; k++) {
      const before = await golfers();
      await pad(p, 'right');
      const after = await golfers();
      after.forEach((g, j) => check(j === n ? g !== before[j] : g === before[j], `pad${p} moved only slot ${n + 1} (slot ${j + 1}: ${before[j]} -> ${g})`));
    }
  }
  const picks = await golfers();
  check(new Set(picks).size === 4, `four different golfers: ${picks.join(', ')}`);
  log(`picked ${picks.join(', ')}`);

  // A light hold lights only that pad's slot, and moves nothing.
  await page.evaluate(() => window.__pads.axes(3, [0.4, 0, 0, 0]));
  await sleep(FRAME * 2);
  s = await read(page);
  check(s.lit.join() === 'false,false,true,false', `a held stick on pad3 lights slot 3 alone (${s.lit})`);
  check((await golfers()).join() === picks.join(), 'a light hold moves nothing');
  await page.screenshot({ path: join(shotDir, 'lobby-flow-lit.png') });
  await page.evaluate(() => window.__pads.axes(3, [0, 0, 0, 0]));
  await sleep(FRAME * 2);
  check((await read(page)).lit.every((x) => !x), 'the light goes out on release');

  // The keyboard has no slot and the lobby is full.
  await key('Enter');
  s = await read(page);
  check(s.lobby.slots.every((x) => x.device !== 'kbm') && /at most/.test(s.status), `a fifth join is refused in words: "${s.status}"`);

  // Ready everyone. The last ready must not start; the next confirm does.
  for (const p of order) await pad(p, 'A');
  s = await read(page);
  check(s.lobby.slots.every((x) => x.ready), 'everyone is ready');
  check(s.current === 'players' && !s.events.some((e) => e.name === 'startRound'), 'the press that readied the last player did not start');
  await sleep(3200);
  s = await read(page);
  check(s.statusReady && /Everyone is ready/.test(s.status), `the screen says everyone is ready: "${s.status}"`);
  await page.screenshot({ path: join(shotDir, 'lobby-flow-ready.png') });
  await pad(3, 'A');
  s = await read(page);
  const starts = s.events.filter((e) => e.name === 'startRound');
  check(starts.length === 1 && starts[0].errors.length === 0, `one valid startRound (${starts.length}, ${starts[0]?.errors})`);
  const cfg = starts[0].payload;
  check(cfg.players.map((p) => p.device).join() === 'pad2,pad0,pad3,pad1', `devices in slot order: ${cfg.players.map((p) => p.device)}`);
  check(cfg.players.map((p) => p.golferId).join() === picks.join(), `each golfer is bound to the pad that picked it: ${cfg.players.map((p) => p.golferId)}`);
  check(s.current === 'loading', `loading after start, got ${s.current}`);
  log(`started: ${cfg.players.map((p) => `${p.name}/${p.golferId}/${p.device}`).join(', ')}`);

  /* ── Match play, a shared keyboard, a dropped pad ── */
  await page.goto(url.replace('screen=setup', 'screen=players').replace('pads=4', 'pads=2') + '&mode=match', { waitUntil: 'load' });
  await waitForReady();
  await key('Enter');
  await key('Tab');
  s = await read(page);
  check(s.lobby.slots[0].device === 'kbm' && s.lobby.slots[1].device === 'kbm', 'Tab adds a second keyboard player');
  check(s.devices[0] === 'Keyboard, shared' && s.devices[1] === 'Keyboard, shared', `shared slots say so: ${s.devices}`);
  await pad(0, 'A');
  s = await read(page);
  check(!s.lobby.slots.some((x) => x.device === 'pad0') && /two players/.test(s.status), `match play refuses a third: "${s.status}"`);
  const g0 = s.lobby.slots[0].golferId;
  const g1 = s.lobby.slots[1].golferId;
  await key('ArrowRight');
  s = await read(page);
  check(s.lobby.slots[0].golferId === g0 && s.lobby.slots[1].golferId !== g1, 'the keyboard drives its newest player');
  await key('Enter');
  await key('ArrowRight');
  s = await read(page);
  check(s.lobby.slots[1].ready && s.lobby.slots[0].golferId !== g0, 'once the newest is ready, the keyboard drives the first');
  await page.screenshot({ path: join(shotDir, 'lobby-flow-shared.png') });
  // Esc leaves the first keyboard player; the pad takes the free slot.
  await key('Escape');
  await pad(0, 'A');
  s = await read(page);
  check(s.lobby.slots[0].device === 'pad0' && s.lobby.slots[1].device === 'kbm', `pad0 joins the freed slot: ${s.lobby.slots.map((x) => x.device)}`);
  await page.evaluate(() => window.__pads.connect(0, false));
  await sleep(FRAME * 3);
  s = await read(page);
  check(s.lobby.slots[0].droppedFrom === 'pad0' && /Controller 1 dropped/.test(s.status), `a pulled pad is shown dropped: "${s.status}"`);
  await page.screenshot({ path: join(shotDir, 'lobby-flow-dropped.png') });
  await page.evaluate(() => window.__pads.connect(0, true));
  await sleep(FRAME * 3);
  s = await read(page);
  check(s.lobby.slots[0].droppedFrom === 'pad0', 'reconnecting alone does not rejoin');
  await pad(0, 'A');
  s = await read(page);
  check(s.lobby.slots[0].device === 'pad0' && !s.lobby.slots[0].droppedFrom, 'the next press reclaims the spot');
  log('shared keyboard, match limit, drop, and reclaim ok');

  // Back from a device with no slot returns to Setup. With players in, the first B only warns, so a
  // spare controller cannot send everyone back to join again by accident.
  await pad(1, 'B');
  s = await read(page);
  check(s.current === 'players' && /B again to go back to Setup/.test(s.status), `the first B on a pad with no slot warns: "${s.status}"`);
  await pad(1, 'B');
  check((await read(page)).current === 'setup', 'B again on a pad with no slot goes back to Setup');

  /* ── A typed name, and the mouse as the keyboard ── */
  await page.goto(url.replace('screen=setup', 'screen=players').replace('pads=4', 'pads=1') + '&mode=practice', { waitUntil: 'load' });
  await waitForReady();
  await page.click('.screen--players .slot[data-slot="0"] .slot__join');
  await sleep(FRAME * 2);
  s = await read(page);
  check(s.lobby.slots[0].device === 'kbm', 'a click on Join joins the keyboard');
  const gm = s.lobby.slots[0].golferId;
  await page.click('.screen--players .slot[data-slot="0"] .slot__card [data-dir="1"]');
  await sleep(FRAME * 2);
  check((await read(page)).lobby.slots[0].golferId !== gm, 'a click on the arrow steps the golfer once');
  for (let i = 0; i < 4; i++) await key('ArrowDown');
  await key('Enter');
  check(await page.evaluate(() => !document.querySelector('.screen--players .slot__input').hidden), 'Enter on the name row opens the field');
  await page.keyboard.type('Hyzer Wasd', { delay: 20 });
  await key('Enter');
  s = await read(page);
  check(s.lobby.slots[0].name === 'Hyzer Wasd' && !s.lobby.slots[0].ready, `the typed name sticks and Enter did not also ready (${s.lobby.slots[0].name})`);
  check(s.titles[0] === 'Hyzer Wasd', `the slot shows the name: ${s.titles[0]}`);
  await pad(0, 'A');
  s = await read(page);
  check(/Practice is for one player/.test(s.status), `practice refuses a second player: "${s.status}"`);
  await page.click('.screen--players .slot[data-slot="0"] .slot__ready');
  await sleep(FRAME * 2);
  check((await read(page)).lobby.slots[0].ready, 'a click on Ready readies');
  await page.click('.screen--players .lobby__btn.btn--start');
  await sleep(FRAME * 2);
  s = await read(page);
  const ms = s.events.filter((e) => e.name === 'startRound');
  check(ms.length === 1 && ms[0].errors.length === 0 && ms[0].payload.players[0].name === 'Hyzer Wasd', 'a click on Start round starts it');
  check(ms[0].payload.mode === 'practice' && ms[0].payload.players.length === 1, 'practice is one player');
  log('mouse, name, and practice ok');
  console.log('lobby-flow: ok');
}
