/**
 * The golfer picker with friends in the list. Walks every golfer by keyboard, then by a fake
 * gamepad, and checks: friends come first and carry a "Friend" tag, the line under the row says
 * "N of M" and names the golfer the next press reaches, a blank nickname or hometown leaves no
 * stray quotes or dots, friend photos show, and name suggestions are never blank.
 *
 *   npm run shot -- --url "/?scene=ui-screen&screen=setup&fresh=1&setupPlayers=1" \
 *     --script src/ui/flows/golfer-flow.mjs --out shots/fix-ui-golfer-flow.png
 */
import { dirname, join } from 'node:path';

const FRAME = 60;

function check(cond, msg) {
  if (!cond) throw new Error(`golfer-flow: ${msg}`);
}

async function read(page) {
  return page.evaluate(() => {
    const scr = document.querySelector('.screen--setup');
    const row = scr.querySelector('.row--golfer');
    const vis = (el) => !!el && !el.hidden && !el.closest('[hidden]') && getComputedStyle(el).display !== 'none';
    const img = scr.querySelector('.golfer__img');
    const frame = scr.querySelector('.golfer__portrait').getBoundingClientRect();
    const focus = scr.querySelector('.is-focus');
    const label = focus?.querySelector('.row__label');
    return {
      focus: focus ? (label ? label.textContent : focus.textContent).trim() : '',
      golferId: window.__ui.setupState().players[0].golferId,
      name: row.querySelector('.pick__name').textContent,
      tag: vis(row.querySelector('.row__value .tag')),
      pos: row.querySelector('.pick__pos').textContent,
      prev: row.querySelector('.pick__prev .pick__side-name').textContent,
      prevTag: vis(row.querySelector('.pick__prev .tag')),
      next: row.querySelector('.pick__next .pick__side-name').textContent,
      nextTag: vis(row.querySelector('.pick__next .tag')),
      colName: scr.querySelector('.golfer__name-text').textContent,
      colTag: vis(scr.querySelector('.golfer__name .tag')),
      nick: vis(scr.querySelector('.golfer__nick')) ? scr.querySelector('.golfer__nick').textContent : null,
      meta: scr.querySelector('.golfer__meta').textContent,
      imgSrc: img.getAttribute('src') ?? '',
      imgShown: vis(img) && img.complete && img.naturalWidth > 0,
      imgAspect: img.naturalWidth ? img.naturalWidth / img.naturalHeight : 0,
      imgFit: getComputedStyle(img).objectFit,
      imgBox: (() => {
        const r = img.getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      })(),
      frameBox: [Math.round(frame.width), Math.round(frame.height)],
      nameValue: scr.querySelector('.row--name .row__value').textContent,
    };
  });
}

async function focusRow(page, step, label, max = 30) {
  for (let i = 0; i < max; i++) {
    if ((await read(page)).focus === label) return;
    await step();
  }
  throw new Error(`golfer-flow: could not reach "${label}"`);
}

/** Waits for the portrait of the shown golfer, since photos and renders load after the step. */
async function settled(page) {
  for (let i = 0; i < 40; i++) {
    const s = await read(page);
    if (s.imgShown) return s;
    await new Promise((r) => setTimeout(r, 50));
  }
  return read(page);
}

async function walk(page, press, pass, shotDir) {
  const log = (m) => console.log(`golfer-flow [${pass}] ${m}`);
  await focusRow(page, () => press('down'), 'Golfer');
  let s = await settled(page);
  const total = Number(s.pos.split(' of ')[1]);
  check(total >= 12, `the picker counts every golfer, got "${s.pos}"`);

  // Back up to the first golfer so the walk starts at "1 of N".
  for (let i = 0; i < total && !s.pos.startsWith('1 of'); i++) {
    await press('left');
    s = await read(page);
  }
  check(s.pos === `1 of ${total}`, `reached the top of the list, got "${s.pos}"`);

  const seen = [];
  for (let i = 0; i < total; i++) {
    s = await settled(page);
    check(s.pos === `${i + 1} of ${total}`, `position ${i + 1}, got "${s.pos}"`);
    check(s.name === s.colName, `row and column agree (${s.name} / ${s.colName})`);
    check(s.tag === s.colTag, `row and column tags agree for ${s.name}`);
    const friend = s.tag;
    seen.push({ id: s.golferId, name: s.name, friend, next: s.next, nextTag: s.nextTag, prev: s.prev });

    // Blank nickname and hometown: nothing at all, not quotes or a dangling dot.
    check(!/“\s*”|""/.test(s.nick ?? ''), `${s.name}: no empty quotes`);
    check(!/[·,]\s*$/.test(s.meta.trim()), `${s.name}: meta has no trailing separator ("${s.meta}")`);
    if (friend) check(s.nick === null, `${s.name}: friend nickname line is hidden`);
    else check(s.nick && s.nick.length > 2, `${s.name}: roster nickname shows`);

    // Either portrait shape fills the frame without stretching.
    check(s.imgShown, `${s.name}: portrait shows`);
    check(s.imgFit === 'cover', `${s.name}: portrait is cover-fit, got ${s.imgFit}`);
    check(s.imgBox[0] === s.frameBox[0] && s.imgBox[1] === s.frameBox[1], `${s.name}: portrait fills its frame`);
    if (friend) check(s.imgSrc.endsWith(`/golfers/${s.golferId}/portrait.jpg`), `${s.name}: uses the friend's photo, got ${s.imgSrc.slice(0, 40)}`);
    if (i === 0 || i === 4) await page.screenshot({ path: join(shotDir, `fix-ui-golfer-flow-${pass}-${i + 1}.png`) });

    await press('right');
  }
  s = await read(page);
  check(s.pos === `1 of ${total}`, `the list wraps to the top, got "${s.pos}"`);

  // Friends first, as one block, then the roster.
  const firstRoster = seen.findIndex((x) => !x.friend);
  check(firstRoster > 0, 'at least one friend leads the list');
  check(seen.slice(firstRoster).every((x) => !x.friend), 'no friend after the roster starts');
  // The "next" name is where the next press lands, and its tag matches.
  seen.forEach((x, i) => {
    const after = seen[(i + 1) % seen.length];
    check(after.name.split(' ')[0] === x.next, `next after ${x.id} reads "${x.next}", lands on ${after.name}`);
    check(x.nextTag === after.friend, `next tag after ${x.id} matches ${after.id}`);
    const before = seen[(i - 1 + seen.length) % seen.length];
    check(before.name.split(' ')[0] === x.prev, `previous before ${x.id} reads "${x.prev}", is ${before.name}`);
  });
  log(`walked ${total}: ${seen.map((x) => (x.friend ? `${x.id}*` : x.id)).join(' ')} (* = Friend tag)`);

  // Left from the top lands on the last golfer, and the line said so.
  const lastPrev = s.prev;
  await press('left');
  s = await read(page);
  check(s.pos === `${total} of ${total}` && s.name.startsWith(lastPrev), `left from the top reaches "${lastPrev}", got ${s.name} at ${s.pos}`);
  await press('right');
  return { seen };
}

async function nameSuggestions(page, press) {
  // With a friend picked, stepping the name never offers a blank (friends have no nickname).
  await focusRow(page, () => press('up'), 'Name');
  const names = new Set();
  for (let i = 0; i < 6; i++) {
    const s = await read(page);
    check(s.nameValue.trim().length > 0, 'name is never blank');
    names.add(s.nameValue);
    await press('right');
  }
  return [...names];
}

export default async function flow(page, helpers) {
  const { sleep, waitForReady, url, out } = helpers;
  const shotDir = dirname(out);

  const keys = { confirm: 'Enter', back: 'Escape', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  const pressKey = async (what) => {
    await page.keyboard.press(keys[what], { delay: 30 });
    await sleep(FRAME);
  };
  const kb = await walk(page, pressKey, 'keyboard', shotDir);
  const names = await nameSuggestions(page, pressKey);
  console.log(`golfer-flow [keyboard] name suggestions for ${kb.seen[0].id}: ${names.join(', ')}`);
  check(names.length === 2, `a friend offers two names (default and first name), got ${names.join(', ')}`);

  // Holding Right walks the list on repeat, so a dozen golfers stay quick.
  await focusRow(page, () => pressKey('down'), 'Golfer');
  const p0 = (await read(page)).pos;
  await page.keyboard.down('ArrowRight');
  await sleep(1000);
  await page.keyboard.up('ArrowRight');
  await sleep(FRAME);
  const p1 = (await read(page)).pos;
  const moved = (Number(p1.split(' of ')[0]) - Number(p0.split(' of ')[0]) + 12) % 12;
  console.log(`golfer-flow [keyboard] one second held: ${p0} -> ${p1}`);
  check(moved >= 5, `holding Right repeats (${p0} -> ${p1})`);

  // Gamepad: D-pad on a fake standard pad.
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
  const pad = await walk(page, pressPad, 'gamepad', shotDir);
  check(pad.seen.map((x) => x.id).join() === kb.seen.map((x) => x.id).join(), 'gamepad walks the same order');
  const padNames = await nameSuggestions(page, pressPad);
  check(padNames.length === 2, `pad name suggestions, got ${padNames.join(', ')}`);
  await page.screenshot({ path: out });
  console.log('golfer-flow: all passes ok');
}
