/**
 * Typing a player name in a keyboard slot of the lobby: Enter on the Name row opens the field,
 * letters type (WASD must not move anything), Enter commits and closes the options, the same Enter
 * neither reopens the field nor readies the slot, the next Enter readies, and Escape cancels. A pad
 * keeps picking while the keyboard types.
 *   npm run shot -- --url "/?scene=ui-screen&screen=players&fresh=1&pads=1" --script src/ui/flows/name-flow.mjs --out shots/ui-name-flow.png
 */
const FRAME = 60;

function check(cond, msg) {
  if (!cond) throw new Error(`name-flow: ${msg}`);
}

export default async function nameFlow(page, { sleep }) {
  const key = async (k) => {
    await page.keyboard.press(k, { delay: 30 });
    await sleep(FRAME);
  };
  const pad = async (b) => {
    await page.evaluate((b) => window.__pads.button(0, b, true), b);
    await sleep(FRAME * 1.5);
    await page.evaluate((b) => window.__pads.button(0, b, false), b);
    await sleep(FRAME * 1.5);
  };
  const st = () =>
    page.evaluate(() => {
      const slot = document.querySelector('.screen--players .slot[data-slot="0"]');
      const s = window.__ui.lobby().slots[0];
      return {
        cursorRow: slot.querySelector('.is-cursor .row__label')?.textContent ?? '',
        editing: !slot.querySelector('.slot__input').hidden,
        name: s.name,
        ready: s.ready,
        golfer: s.golferId,
        cursor: s.cursor,
        title: slot.querySelector('.slot__title').textContent,
        pad: window.__ui.lobby().slots[1].golferId,
        current: window.__ui.current(),
      };
    });
  await key('Enter');
  await pad(0);
  for (let i = 0; i < 4; i++) await key('ArrowDown');
  let s = await st();
  check(s.cursorRow === 'Name', `reached the Name row (${s.cursorRow})`);
  await key('Enter');
  check((await st()).editing, 'Enter opens the name field');
  const padBefore = (await st()).pad;
  await page.keyboard.type('Wads', { delay: 30 });
  await pad(15);
  s = await st();
  check(s.editing && s.cursor === 4, 'typing W, a, d, s stays in the field');
  check(s.pad !== padBefore, 'the pad keeps picking while the keyboard types');
  await key('Enter');
  s = await st();
  check(!s.editing && s.name === 'Wads' && s.title === 'Wads', `Enter commits (${s.name})`);
  await sleep(FRAME * 3);
  s = await st();
  check(!s.editing && !s.ready, 'the committing Enter neither reopens the field nor readies');
  check(s.cursor === 0, `the committing Enter closes the options (row ${s.cursor})`);
  // The next Enter readies: it must not reopen the field, which left people typing in a loop.
  await key('Enter');
  s = await st();
  check(!s.editing && s.ready && s.name === 'Wads', `the next Enter readies (editing ${s.editing}, ready ${s.ready})`);
  await key('Escape');
  for (let i = 0; i < 4; i++) await key('ArrowDown');
  await key('Enter');
  check((await st()).editing, 'Enter on the Name row opens the field again');
  await page.keyboard.type('Nope', { delay: 30 });
  await key('Escape');
  s = await st();
  check(!s.editing && s.name === 'Wads', 'Escape cancels the edit');
  await sleep(FRAME * 2);
  s = await st();
  check(s.current === 'players' && s.cursor === 4, `Escape in the field neither closes the options nor leaves (${s.current}, row ${s.cursor})`);
  await page.screenshot({ path: 'shots/ui-name-flow-done.png' });
  console.log('name-flow: ok');
}
