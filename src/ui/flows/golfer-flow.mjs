/**
 * The golfer picker in a lobby slot, with friends in the list. Joins, then walks every golfer by
 * keyboard, then by a fake gamepad, and checks: friends come first and carry a "Friend" tag, the card
 * says "N of M" and names the golfer the next press reaches, a blank nickname leaves no stray
 * quotes, friend photos show and fill their frame, and holding Right repeats.
 *
 *   npm run shot -- --url "/?scene=ui-screen&screen=players&fresh=1&pads=1" \
 *     --script src/ui/flows/golfer-flow.mjs --out shots/ui-golfer-flow.png
 */
import { dirname, join } from 'node:path';

const FRAME = 60;

function check(cond, msg) {
  if (!cond) throw new Error(`golfer-flow: ${msg}`);
}

async function read(page) {
  return page.evaluate(() => {
    const slot = document.querySelector('.screen--players .slot[data-slot="0"]');
    const vis = (el) => !!el && !el.hidden && !el.closest('[hidden]') && getComputedStyle(el).display !== 'none';
    const img = slot.querySelector('.golfer__img');
    const frame = slot.querySelector('.golfer__portrait').getBoundingClientRect();
    const r = img.getBoundingClientRect();
    return {
      golferId: window.__ui.lobby().slots[0].golferId,
      device: window.__ui.lobby().slots[0].device,
      name: slot.querySelector('.slot__gname').textContent,
      tag: vis(slot.querySelector('.slot__name .tag')),
      pos: slot.querySelector('.slot__pos').textContent,
      nick: vis(slot.querySelector('.slot__nick')) ? slot.querySelector('.slot__nick').textContent : null,
      cursor: slot.querySelector('.slot__card').classList.contains('is-cursor'),
      imgSrc: img.getAttribute('src') ?? '',
      imgShown: vis(img) && img.complete && img.naturalWidth > 0,
      imgFit: getComputedStyle(img).objectFit,
      imgBox: [Math.round(r.width), Math.round(r.height)],
      frameBox: [Math.round(frame.width), Math.round(frame.height)],
    };
  });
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

// "3 of 12 · Nathan ›", with non-breaking spaces.
const plain = (pos) => pos.replace(/ /g, ' ');
const index = (pos) => Number(plain(pos).split(' of ')[0]);
const count = (pos) => parseInt(plain(pos).split(' of ')[1], 10);
const nextName = (pos) => plain(pos).split(' · ')[1]?.replace(/\s*›$/, '') ?? '';

async function walk(page, press, pass, shotDir, device) {
  const log = (m) => console.log(`golfer-flow [${pass}] ${m}`);
  await press('confirm');
  let s = await settled(page);
  check(s.device === device, `${device} joined slot 1, got ${s.device}`);
  check(s.cursor, 'the golfer card has the cursor');
  const total = count(s.pos);
  check(total >= 12, `the picker counts every golfer, got "${s.pos}"`);

  for (let i = 0; i < total && index(s.pos) !== 1; i++) {
    await press('left');
    s = await read(page);
  }
  check(index(s.pos) === 1, `reached the top of the list, got "${s.pos}"`);

  const seen = [];
  for (let i = 0; i < total; i++) {
    s = await settled(page);
    check(index(s.pos) === i + 1, `position ${i + 1}, got "${s.pos}"`);
    seen.push({ id: s.golferId, name: s.name, friend: s.tag, next: nextName(s.pos) });
    check(!/“\s*”|""/.test(s.nick ?? ''), `${s.name}: no empty quotes`);
    if (s.tag) check(s.nick === null, `${s.name}: friend nickname line is hidden`);
    else check(s.nick && s.nick.length > 2, `${s.name}: roster nickname shows`);
    check(s.imgShown, `${s.name}: portrait shows`);
    check(s.imgFit === 'cover', `${s.name}: portrait is cover-fit, got ${s.imgFit}`);
    check(s.imgBox[0] === s.frameBox[0] && s.imgBox[1] === s.frameBox[1], `${s.name}: portrait fills its frame`);
    if (s.tag) check(s.imgSrc.endsWith(`/golfers/${s.golferId}/portrait.jpg`), `${s.name}: uses the friend's photo, got ${s.imgSrc.slice(0, 40)}`);
    if (i === 0 || i === 4) await page.screenshot({ path: join(shotDir, `ui-golfer-flow-${pass}-${i + 1}.png`) });
    await press('right');
  }
  s = await read(page);
  check(index(s.pos) === 1, `the list wraps to the top, got "${s.pos}"`);

  const firstRoster = seen.findIndex((x) => !x.friend);
  check(firstRoster > 0, 'at least one friend leads the list');
  check(seen.slice(firstRoster).every((x) => !x.friend), 'no friend after the roster starts');
  seen.forEach((x, i) => {
    const after = seen[(i + 1) % seen.length];
    check(after.name.split(' ')[0] === x.next, `next after ${x.id} reads "${x.next}", lands on ${after.name}`);
  });
  log(`walked ${total}: ${seen.map((x) => (x.friend ? `${x.id}*` : x.id)).join(' ')} (* = Friend tag)`);
  await press('left');
  s = await read(page);
  check(index(s.pos) === total, `left from the top reaches the last golfer, got ${s.pos}`);
  return { seen };
}

export default async function flow(page, helpers) {
  const { sleep, waitForReady, url, out } = helpers;
  const shotDir = dirname(out);

  const keys = { confirm: 'Enter', left: 'ArrowLeft', right: 'ArrowRight' };
  const pressKey = async (what) => {
    await page.keyboard.press(keys[what], { delay: 30 });
    await sleep(FRAME);
  };
  const kb = await walk(page, pressKey, 'keyboard', shotDir, 'kbm');

  // Holding Right walks the list on repeat, so a dozen golfers stay quick.
  const p0 = (await read(page)).pos;
  await page.keyboard.down('ArrowRight');
  await sleep(1000);
  await page.keyboard.up('ArrowRight');
  await sleep(FRAME);
  const p1 = (await read(page)).pos;
  const moved = (index(p1) - index(p0) + 12) % 12;
  console.log(`golfer-flow [keyboard] one second held: ${index(p0)} -> ${index(p1)}`);
  check(moved >= 5, `holding Right repeats (${p0} -> ${p1})`);

  await page.goto(url, { waitUntil: 'load' });
  await waitForReady();
  const BTN = { confirm: 0, left: 14, right: 15 };
  const pressPad = async (what) => {
    await page.evaluate((i) => window.__pads.button(0, i, true), BTN[what]);
    await sleep(FRAME * 1.5);
    await page.evaluate((i) => window.__pads.button(0, i, false), BTN[what]);
    await sleep(FRAME * 1.5);
  };
  const pad = await walk(page, pressPad, 'gamepad', shotDir, 'pad0');
  check(pad.seen.map((x) => x.id).join() === kb.seen.map((x) => x.id).join(), 'gamepad walks the same order');
  await page.screenshot({ path: out });
  console.log('golfer-flow: all passes ok');
}
