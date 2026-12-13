/**
 * Pause as the director drives it: Esc during play opens Pause between input.update and ui.update.
 * Checks the opening Esc does not also resume, then walks Scorecard, Settings, and Quit.
 *   npm run shot -- --url "/?scene=ui-screen&screen=none&players=3" --script src/ui/flows/pause-flow.mjs --out shots/ui-pause-flow.png
 */
const FRAME = 60;

function check(cond, msg) {
  if (!cond) throw new Error(`pause-flow: ${msg}`);
}

export default async function pauseFlow(page, { sleep }) {
  await page.evaluate(() => {
    window.__ui.hooks.beforeUi = (pressed) => {
      if (window.__ui.current() === 'none' && pressed('pause')) window.__ui.show('pause');
    };
  });
  const key = async (k) => {
    await page.keyboard.press(k, { delay: 30 });
    await sleep(FRAME);
  };
  const state = () => page.evaluate(() => ({ cur: window.__ui.current(), events: window.__ui.events.map((e) => e.name) }));

  await key('Escape');
  let s = await state();
  check(s.cur === 'pause', `Esc opens pause and it stays open, got ${s.cur}`);
  check(!s.events.includes('resume'), 'the opening Esc did not resume');

  await key('ArrowDown');
  await key('Enter');
  check((await state()).cur === 'scorecard', 'Scorecard from pause');
  await key('Escape');
  check((await state()).cur === 'pause', 'back from scorecard returns to pause');

  await key('ArrowDown');
  await key('Enter');
  check((await state()).cur === 'settings', 'Settings from pause');
  await key('ArrowRight');
  s = await state();
  check(s.events.includes('settingsChanged'), 'changing units emits settingsChanged');
  await key('Escape');
  check((await state()).cur === 'pause', 'back from settings returns to pause');

  // Quit asks first; Back cancels the question, not the pause.
  await key('ArrowDown');
  await key('ArrowDown');
  await key('ArrowDown');
  await key('Enter');
  await key('Escape');
  check((await state()).cur === 'pause', 'Back closes the quit question and stays paused');
  await key('ArrowUp');
  await key('Enter');
  await key('ArrowLeft');
  await key('Enter');
  s = await state();
  check(s.cur === 'main' && s.events.includes('quitToMenu'), `quit confirmed goes to main (${s.cur}, ${s.events.join(',')})`);

  // Esc on pause resumes.
  await page.evaluate(() => window.__ui.show('pause'));
  await sleep(FRAME * 2);
  await key('Escape');
  s = await state();
  check(s.cur === 'none' && s.events.filter((e) => e === 'resume').length === 1, 'Esc resumes once');
  console.log('pause-flow: ok');
}
