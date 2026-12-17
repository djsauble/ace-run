#!/usr/bin/env node
/**
 * An online round in headless Chrome: a host and a guest in one room, each on its own page.
 *
 *   npm run e2e:online
 *   npm run e2e:online -- --base http://localhost:5199
 *   npm run e2e:online -- --network     the real transport: two browser profiles over WebRTC (needs the internet)
 *
 * The pages meet through the same-browser transport (`?net=local`, a BroadcastChannel), so the run
 * needs no network; everything above the transport is the real thing: the host sets up a round and
 * gets a link, the guest opens the link and readies, the host starts, and both play one hole, each
 * throwing on its own page and watching the other's throws arrive. It then checks that both pages
 * hold the same scorecard, and that the room survives the round for a second one.
 *
 * Shots land in shots/online-*.png. Prints a JSON summary; exits 1 on failure.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = join(ROOT, 'shots');
const VIEWPORT = { width: 1280, height: 720 };
/** Two holes, so there is a hole summary between them, and the round still ends in a couple of minutes. */
const SETUP = { courseId: 'cedar-hollow', holes: 'custom', from: 1, to: 2, mode: 'stroke', wind: 'calm', time: 'midday', gimmeM: 5 };

async function startServer() {
  const { createServer } = await import('vite');
  const cacheDir = mkdtempSync(join(tmpdir(), 'ace-run-online-'));
  const server = await createServer({
    root: ROOT,
    configFile: join(ROOT, 'vite.config.ts'),
    cacheDir,
    logLevel: 'error',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null, forwardConsole: false },
  });
  await server.listen();
  const addr = server.httpServer?.address();
  if (!addr || typeof addr === 'string') throw new Error('Vite did not report a port');
  return {
    base: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await server.close();
      if (cacheDir.startsWith(tmpdir() + sep) && cacheDir.includes('ace-run-online-')) rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, fn, timeoutMs = 120_000, everyMs = 100) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

const snap = (page) => page.evaluate(() => window.__game?.snapshot?.() ?? null);
const screen = (page) => page.evaluate(() => window.__game?.ui.current() ?? '');
const card = (page) =>
  page.evaluate(() => {
    const e = window.__game?.director?.debug?.engine?.();
    return e ? e.scorecard().rows.map((r) => ({ name: r.name, scores: r.scores, total: r.total })) : null;
  });
const lies = (page) =>
  page.evaluate(() => {
    const e = window.__game?.director?.debug?.engine?.();
    return e ? e.state.players.map((p) => (p.lie ? [p.lie.position.x, p.lie.position.y, p.lie.position.z] : null)) : null;
  });

async function tap(page, code) {
  await page.keyboard.down(code);
  await sleep(60);
  await page.keyboard.up(code);
}

/**
 * Play the round: whoever is up throws a three-click swing on their own page. Only the first page
 * ever presses Next (after an outcome, over a flyover, on the hole summary); the other must follow
 * it every time, whoever threw, or the round stops moving and this fails.
 */
async function playHole(pages, log) {
  let throws = 0;
  let lastKey = '';
  let stuckAt = Date.now();
  for (;;) {
    const snaps = await Promise.all(pages.map(snap));
    if (snaps.some((s) => s?.error)) throw new Error(`director error: ${snaps.map((s) => s?.error).join(' | ')}`);
    if (snaps.every((s) => s && s.stage === 'results')) return throws;
    const key = snaps.map((s) => `${s?.stage}/${s?.playerIndex}/${s?.throwNumber}`).join(' ');
    if (key !== lastKey) {
      lastKey = key;
      stuckAt = Date.now();
    } else if (Date.now() - stuckAt > 90_000) {
      throw new Error(`the round stopped moving at ${key}`);
    }
    for (let i = 0; i < pages.length; i++) {
      const s = snaps[i];
      const page = pages[i];
      if (!s) continue;
      if (s.stage === 'aim' && s.playerIndex === i) {
        // This page's own turn: start, lock the power, release. The swing guard needs the key up first.
        await sleep(500);
        await tap(page, 'Space');
        await sleep(650);
        await tap(page, 'Space');
        await until(`page ${i} to leave the swing`, async () => {
          const now = await snap(page);
          if (now.stage !== 'swing') return true;
          await tap(page, 'Space');
          return false;
        }, 20_000, 120);
        throws++;
        log(`seat ${i} threw (throw ${s.throwNumber})`);
      } else if (i === 0 && s.stage === 'holeSummary') {
        if ((await screen(page)) === 'holeSummary') {
          await sleep(2500);
          await page.getByRole('button', { name: 'Continue' }).click();
          log('page 0 pressed Continue on the hole summary');
        }
      } else if (i === 0 && (s.stage === 'intro' || s.stage === 'outcome')) {
        await tap(page, 'Enter');
      }
    }
    await sleep(120);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const network = argv.includes('--network');
  const baseFlag = argv.indexOf('--base');
  let server = null;
  let base = baseFlag >= 0 ? argv[baseFlag + 1] : '';
  if (!base) {
    server = await startServer();
    base = server.base;
  }
  base = base.replace(/\/$/, '');
  mkdirSync(SHOTS, { recursive: true });
  const t0 = Date.now();
  const steps = [];
  const log = (text) => {
    steps.push(text);
    console.error(`online: ${text}`);
  };

  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      // Two pages render at once; neither may be throttled as a background tab.
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    ],
  });
  let ok = false;
  let error = '';
  const out = {};
  try {
    // One context: the pages share an origin's BroadcastChannel, as two tabs do. Over the network
    // the guest gets a profile of their own, as a friend's browser would be.
    const newContext = async () => {
      const c = await browser.newContext({ viewport: VIEWPORT });
      await c.addInitScript((setup) => {
        localStorage.setItem('ace-run:setup', JSON.stringify(setup));
        const s = JSON.parse(localStorage.getItem('ace-run:settings') || '{}');
        localStorage.setItem('ace-run:settings', JSON.stringify({ ...s, graphics: 'low', resolutionScale: 0.5, fastPlay: false, masterVolume: 0 }));
      }, SETUP);
      return c;
    };
    const context = await newContext();
    const errors = [];
    const watch = (page, who) => {
      page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        // Over the network a few of the public relays are down on any given day; the browser logs
        // each, and the room opens on the rest.
        if (network && /WebSocket connection to 'wss:/.test(m.text())) return;
        errors.push(`${who} console: ${m.text()}`);
      });
    };

    const host = await context.newPage();
    watch(host, 'host');
    await host.goto(network ? `${base}/` : `${base}/?net=local`);
    await until('the host title', () => host.evaluate(() => window.__READY__ === true));
    // The press can land before the title's first frame reads input; press until it takes.
    await until('the main menu', async () => {
      if ((await screen(host)) === 'main') return true;
      await tap(host, 'Enter');
      return false;
    }, 30_000, 300);
    await host.getByRole('button', { name: 'Play online' }).click();
    await until('setup', async () => (await screen(host)) === 'setup');
    await host.getByRole('button', { name: 'Next: invite players' }).click();
    await until('the host room', async () => (await screen(host)) === 'online');
    const link = await until('the invite link', () => host.evaluate(() => document.querySelector('.online__link')?.value || ''));
    if (!/[?&]room=[A-Z2-9]{6}/.test(link)) throw new Error(`not an invite link: ${link}`);
    out.link = link.replace(base, '');
    log(`host opened a room: ${out.link}`);
    await host.screenshot({ path: join(SHOTS, 'online-1-host-room.png') });

    const guest = await (network ? await newContext() : context).newPage();
    watch(guest, 'guest');
    await guest.goto(link);
    await until('the guest room', async () => (await screen(guest)) === 'online');
    await until('the guest to be seated', () => guest.evaluate(() => document.querySelectorAll('.online__player:not(.is-open)').length === 2));
    await until('the host to see the guest', () => host.evaluate(() => document.querySelectorAll('.online__player:not(.is-open)').length === 2));
    log('guest joined from the link');

    // Not ready yet: the host cannot start.
    const blocked = await host.evaluate(() => document.querySelector('.screen--online .btn--start')?.classList.contains('is-off'));
    if (!blocked) throw new Error('the host could start before the guest was ready');
    await guest.getByRole('button', { name: 'Ready', exact: true }).click();
    await until('the host to see ready', () => host.evaluate(() => !document.querySelector('.screen--online .btn--start')?.classList.contains('is-off')));
    await guest.screenshot({ path: join(SHOTS, 'online-2-guest-ready.png') });
    await host.screenshot({ path: join(SHOTS, 'online-3-host-ready.png') });
    await host.getByRole('button', { name: 'Start round' }).click();
    log('host started the round');

    const pages = [host, guest];
    await until('both rounds to load', async () => (await Promise.all(pages.map(snap))).every((s) => s && ['intro', 'aim'].includes(s.stage)), 240_000, 250);
    log('both pages are on the first tee');
    out.throws = await playHole(pages, log);
    await host.screenshot({ path: join(SHOTS, 'online-4-host-results.png') });
    await guest.screenshot({ path: join(SHOTS, 'online-5-guest-results.png') });

    const cards = await Promise.all(pages.map(card));
    out.cards = cards;
    if (!cards[0] || JSON.stringify(cards[0]) !== JSON.stringify(cards[1])) throw new Error(`the scorecards differ: ${JSON.stringify(cards)}`);
    if (cards[0].length !== 2 || cards[0].some((r) => r.scores.length !== 2 || r.scores.some((x) => x <= 0))) throw new Error(`the hole was not played out: ${JSON.stringify(cards[0])}`);
    const where = await Promise.all(pages.map(lies));
    if (JSON.stringify(where[0]) !== JSON.stringify(where[1])) throw new Error(`the lies differ: ${JSON.stringify(where)}`);
    log(`both pages agree: ${cards[0].map((r) => `${r.name} ${r.scores.join('+')}`).join(', ')}`);

    // The room outlives the round: both go back, the guest readies, the host can start again.
    await host.getByRole('button', { name: 'Back to the room' }).click();
    await guest.getByRole('button', { name: 'Back to the room' }).click();
    await until('both back in the room', async () => (await Promise.all(pages.map(screen))).every((s) => s === 'online'));
    await guest.getByRole('button', { name: 'Ready', exact: true }).click();
    await until('the host to be able to start again', () => host.evaluate(() => !document.querySelector('.screen--online .btn--start')?.classList.contains('is-off')));
    log('back in the room, ready for another round');

    // The guest leaves; the host's list shows it.
    await guest.getByRole('button', { name: 'Leave' }).click();
    await until('the guest at the main menu', async () => (await screen(guest)) === 'main');
    await until('the host to see the guest gone', () => host.evaluate(() => document.querySelectorAll('.online__player:not(.is-open)').length === 1));
    if (/room=/.test(guest.url())) throw new Error('the room code stayed in the guest address bar');
    log('guest left; the host sees an open seat');

    // A player who drops mid-round is not waited for: the guest comes back in, the round starts, the
    // host's tab closes, and the guest's own keyboard plays the host's tee shot.
    await guest.goto(link);
    await until('the guest back in the room', () => guest.evaluate(() => document.querySelectorAll('.online__player:not(.is-open)').length === 2));
    await guest.getByRole('button', { name: 'Ready', exact: true }).click();
    await until('the host to be able to start', () => host.evaluate(() => !document.querySelector('.screen--online .btn--start')?.classList.contains('is-off')));
    await host.getByRole('button', { name: 'Start round' }).click();
    await until('the second round to load', async () => (await Promise.all(pages.map(snap))).every((x) => x && ['intro', 'aim'].includes(x.stage)), 240_000, 250);
    await host.close();
    await until('the guest to reach the host\'s turn', async () => {
      const x = await snap(guest);
      if (x.stage === 'intro') await tap(guest, 'Enter');
      return x.stage === 'aim' && x.playerIndex === 0;
    });
    // Longer than the takeover wait, and than the swing guard after it.
    await sleep(3200);
    await tap(guest, 'Space');
    await until('the guest to swing for the host', async () => (await snap(guest)).stage === 'swing', 10_000);
    await sleep(650);
    await tap(guest, 'Space');
    await until('the inherited throw to fly', async () => {
      const x = await snap(guest);
      if (x.stage === 'swing') await tap(guest, 'Space');
      return x.stage === 'flight' || x.stage === 'outcome' || x.playerIndex !== 0 || x.throwNumber > 1;
    }, 20_000, 120);
    log('host dropped mid-round; the guest threw for them');
    await guest.screenshot({ path: join(SHOTS, 'online-6-guest-inherits.png') });

    if (errors.length) throw new Error(`page errors: ${errors.slice(0, 5).join(' | ')}`);
    ok = true;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  } finally {
    await browser.close().catch(() => {});
    await server?.close().catch(() => {});
  }
  console.log(JSON.stringify({ ok, error, seconds: Math.round((Date.now() - t0) / 1000), steps, ...out }, null, 2));
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`online: FAILED. ${err.message}`);
    process.exit(1);
  },
);
