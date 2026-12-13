/**
 * Settings: the Music volume slider sits right after the other volumes, starts at the default, moves
 * in steps of ten, and every change is emitted and saved with the rest of the settings.
 *   npm run shot -- --url "/?scene=ui-screen&screen=settings" --script src/ui/flows/settings-flow.mjs --out shots/ui-settings-flow.png
 */
const FRAME = 60;

function check(cond, msg) {
  if (!cond) throw new Error(`settings-flow: ${msg}`);
}

async function ui(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('.screen--settings .row')].map((r) => ({
      label: (r.querySelector('.row__label')?.textContent ?? '').trim(),
      value: r.getAttribute('aria-valuetext'),
    }));
    const f = document.querySelector('.screen:not([hidden]) .is-focus');
    const changes = window.__ui.events.filter((e) => e.name === 'settingsChanged').map((e) => e.payload);
    return {
      current: window.__ui.current(),
      rows,
      focus: f ? (f.querySelector('.row__label')?.textContent ?? f.textContent).trim() : '',
      changes: JSON.parse(JSON.stringify(changes)),
      saved: JSON.parse(localStorage.getItem('ace-run:settings') ?? 'null'),
    };
  });
}

export default async function settingsFlow(page, { sleep }) {
  const key = async (k) => {
    await page.keyboard.press(k, { delay: 30 });
    await sleep(FRAME);
  };
  let s = await ui(page);
  check(s.current === 'settings', `starts on settings, got ${s.current}`);
  const labels = s.rows.map((r) => r.label);
  const at = labels.indexOf('Music volume');
  check(at > 0, `a Music volume row, rows are ${labels.join(', ')}`);
  check(labels[at - 1] === 'Ambience volume', `Music volume follows Ambience volume, got ${labels[at - 1]}`);
  check(s.rows[at].value === '50%', `Music volume starts at 50%, got ${s.rows[at].value}`);

  for (let i = 0; i < 20 && s.focus !== 'Music volume'; i++) {
    await key('ArrowDown');
    s = await ui(page);
  }
  check(s.focus === 'Music volume', `can focus Music volume, focus is ${s.focus}`);

  await key('ArrowRight');
  s = await ui(page);
  check(s.rows[at].value === '60%', `right raises it to 60%, got ${s.rows[at].value}`);
  check(s.changes.at(-1)?.musicVolume === 0.6, `settingsChanged carries musicVolume 0.6, got ${s.changes.at(-1)?.musicVolume}`);
  check(s.saved?.musicVolume === 0.6, `saved musicVolume 0.6, got ${s.saved?.musicVolume}`);

  for (let i = 0; i < 8; i++) await key('ArrowLeft');
  s = await ui(page);
  check(s.rows[at].value === '0%', `left takes it to 0%, got ${s.rows[at].value}`);
  check(s.changes.at(-1)?.musicVolume === 0, `the last change is musicVolume 0, got ${s.changes.at(-1)?.musicVolume}`);
  check(s.saved?.musicVolume === 0 && s.saved?.sfxVolume === 0.8, 'saved with the other settings');
  await key('ArrowLeft');
  s = await ui(page);
  check(s.rows[at].value === '0%', 'stops at 0%');

  await key('ArrowRight');
  await key('ArrowRight');
  await key('ArrowRight');
  await key('ArrowRight');
  await key('ArrowRight');
  s = await ui(page);
  check(s.rows[at].value === '50%', `back to 50%, got ${s.rows[at].value}`);
  console.log(`settings-flow: ok (${labels.join(', ')})`);
}
