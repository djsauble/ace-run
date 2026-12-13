/**
 * Typing a player name: Enter opens the field, letters type (WASD must not move the menu), Enter
 * commits, and the same Enter does not reopen the field. Escape cancels.
 *   npm run shot -- --url "/?scene=ui-screen&screen=setup&fresh=1" --script src/ui/flows/name-flow.mjs --out shots/ui-name-flow.png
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
  const st = () =>
    page.evaluate(() => ({
      focus: document.querySelector('.screen--setup .is-focus .row__label')?.textContent ?? '',
      editing: !document.querySelector('.screen--setup .row__input').hidden,
      name: window.__ui.setupState().players[0].name,
    }));
  for (let i = 0; i < 20 && (await st()).focus !== 'Name'; i++) await key('ArrowUp');
  check((await st()).focus === 'Name', 'reached the Name row');
  await key('Enter');
  check((await st()).editing, 'Enter opens the name field');
  await page.keyboard.type('Hyzer', { delay: 30 });
  await sleep(FRAME);
  let s = await st();
  check(s.editing && s.focus === 'Name', 'typing W, a, d stays in the field');
  await key('Enter');
  s = await st();
  check(!s.editing && s.name === 'Hyzer', `Enter commits (${s.name})`);
  await sleep(FRAME * 3);
  check(!(await st()).editing, 'the committing Enter does not reopen the field');
  await key('Enter');
  await page.keyboard.type('Nope', { delay: 30 });
  await key('Escape');
  s = await st();
  check(!s.editing && s.name === 'Hyzer', 'Escape cancels the edit');
  await sleep(FRAME * 2);
  const cur = await page.evaluate(() => window.__ui.current());
  check(cur === 'setup', `Escape in the field does not leave Setup (${cur})`);
  await page.screenshot({ path: 'shots/ui-name-flow-done.png' });
  console.log('name-flow: ok');
}
