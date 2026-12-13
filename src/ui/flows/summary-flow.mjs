/**
 * The hole summary and the scorecard it opens close only on confirm or a click, never on Back:
 * B is what players mash to hurry the last putt along. Keyboard Esc and a fake pad's B are both
 * tried. The scorecard opened from Pause still closes on Back.
 *   npm run shot -- --url "/?scene=ui-screen&screen=holeSummary&players=2&pads=1" \
 *     --script src/ui/flows/summary-flow.mjs --out shots/ui-summary-flow.png
 */
const FRAME = 60;
const B = 1;

function check(cond, msg) {
  if (!cond) throw new Error(`summary-flow: ${msg}`);
}

export default async function summaryFlow(page, { sleep }) {
  const key = async (k) => {
    await page.keyboard.press(k, { delay: 30 });
    await sleep(FRAME);
  };
  const padB = async () => {
    await page.evaluate((b) => window.__pads.button(0, b, true), B);
    await sleep(FRAME * 1.5);
    await page.evaluate((b) => window.__pads.button(0, b, false), B);
    await sleep(FRAME * 1.5);
  };
  const state = () =>
    page.evaluate(() => ({
      cur: window.__ui.current(),
      dismissed: window.__ui.events.filter((e) => e.name === 'dismissed').map((e) => e.payload),
      hints: [...document.querySelectorAll('.screen:not([hidden]) .hints-slot .hint')].map((h) => h.textContent),
    }));

  let s = await state();
  check(s.cur === 'holeSummary', `starts on the summary, got ${s.cur}`);
  for (let i = 0; i < 4; i++) await key('Escape');
  for (let i = 0; i < 4; i++) await padB();
  s = await state();
  check(s.cur === 'holeSummary' && s.dismissed.length === 0, `Esc and B leave the summary up (${s.cur}, ${s.dismissed})`);
  check(!s.hints.some((h) => /Back|Close/.test(h)), `the summary's hints offer no Back (${s.hints})`);
  console.log(`summary-flow: summary hints ${JSON.stringify(s.hints)}`);

  // Its scorecard: Back does nothing, the hint names confirm, and confirm returns to the summary.
  await key('ArrowLeft');
  await key('Enter');
  s = await state();
  check(s.cur === 'scorecard', `Scorecard from the summary, got ${s.cur}`);
  check(s.hints.length === 1 && s.hints[0].startsWith('Enter'), `its hint names Enter (${s.hints})`);
  await key('Escape');
  await padB();
  s = await state();
  check(s.cur === 'scorecard', `Esc and B leave the between-hole scorecard up, got ${s.cur}`);
  await key('Enter');
  s = await state();
  check(s.cur === 'holeSummary' && s.dismissed.length === 0, `Enter closes it back to the summary (${s.cur})`);

  // Confirm on Continue moves on, once.
  await key('ArrowRight');
  await key('Enter');
  s = await state();
  check(s.cur === 'none' && s.dismissed.join() === 'holeSummary', `Enter on Continue dismisses (${s.cur}, ${s.dismissed})`);

  // A click on the summary's button works too.
  await page.evaluate(() => window.__ui.show('holeSummary'));
  await sleep(FRAME * 2);
  await page.getByRole('button', { name: 'Continue' }).click();
  await sleep(FRAME * 2);
  s = await state();
  check(s.cur === 'none' && s.dismissed.length === 2, `a click on Continue dismisses (${s.cur}, ${s.dismissed})`);

  // From Pause, the scorecard still closes on Back, as before.
  await page.evaluate(() => window.__ui.show('pause'));
  await sleep(FRAME * 2);
  await key('ArrowDown');
  await key('Enter');
  s = await state();
  check(s.cur === 'scorecard' && s.hints[0].startsWith('Esc'), `Scorecard from pause says Esc (${s.cur}, ${s.hints})`);
  await key('Escape');
  check((await state()).cur === 'pause', 'Esc from the pause scorecard returns to pause');
  console.log('summary-flow: ok');
}
