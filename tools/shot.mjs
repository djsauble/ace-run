#!/usr/bin/env node
/**
 * Screenshot a page in headless Chrome.
 *
 *   npm run shot -- --url "/?scene=hello" --out shots/hello.png
 *
 * Flags: --url (required), --out (required), --size WxH (1280x720), --wait ms (after ready),
 * --eval js, --script file.mjs, --base url, --timeout ms (60000).
 *
 * Order: load, wait for window.__READY__, run --eval, run --script, wait --wait ms, screenshot.
 * A --script module default-exports `async (page, helpers) => {}`.
 *
 * Uses --base if given, else the shared dev server on :5199 if it serves this checkout, else its
 * own Vite server on a free port with a private cache dir, so many copies can run at once.
 *
 * Retries the load (goto plus the __READY__ wait) up to 3 times when Vite reloads the page mid-load.
 *
 * Fails (exit 1) on a page exception, window.__ERROR__, a non-OK page response, or a timeout.
 * Console errors and server 5xx responses are printed, and added to the failure message.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = 'http://localhost:5199';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const eq = a.indexOf('=');
    if (eq > 0) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`Missing value for ${a}`);
      flags[a.slice(2)] = v;
      i++;
    }
  }
  const known = ['url', 'out', 'size', 'wait', 'eval', 'script', 'base', 'timeout'];
  for (const k of Object.keys(flags)) if (!known.includes(k)) throw new Error(`Unknown flag --${k}`);
  if (!flags.url) throw new Error('--url is required, e.g. --url "/?scene=hello"');
  if (!flags.out) throw new Error('--out is required, e.g. --out shots/hello.png');
  const m = /^(\d+)x(\d+)$/.exec(flags.size ?? '1280x720');
  if (!m) throw new Error(`--size must look like 1280x720, got ${flags.size}`);
  const num = (k, d) => {
    if (flags[k] === undefined) return d;
    const n = Number(flags[k]);
    if (!Number.isFinite(n) || n < 0) throw new Error(`--${k} must be a number of ms`);
    return n;
  };
  return {
    url: flags.url,
    out: resolve(process.cwd(), flags.out),
    width: Number(m[1]),
    height: Number(m[2]),
    wait: num('wait', 0),
    timeout: num('timeout', 60000),
    evalJs: flags.eval,
    script: flags.script ? resolve(process.cwd(), flags.script) : undefined,
    base: flags.base,
  };
}

/**
 * 'ours' when the shared server serves this checkout, 'other' when something else holds the port,
 * 'down' when nothing answers. Another checkout's server would screenshot the wrong code.
 */
async function sharedServer() {
  let res;
  try {
    res = await fetch(`${SHARED}/__ace-run-root`, { signal: AbortSignal.timeout(800) });
  } catch {
    return 'down';
  }
  try {
    const root = (await res.text()).trim();
    return res.ok && realpathSync(root) === realpathSync(ROOT) ? 'ours' : 'other';
  } catch {
    return 'other';
  }
}

/** Vite answers a module it cannot transform with a 500 page holding the real reason. */
function viteErrorMessage(body) {
  const m = /"message":("(?:[^"\\]|\\.)*")/.exec(body);
  if (!m) return '';
  try {
    return JSON.parse(m[1]).trim();
  } catch {
    return '';
  }
}

async function startOwnServer() {
  const { createServer } = await import('vite');
  // A private cache dir: parallel servers sharing node_modules/.vite race in dep optimization.
  const cacheDir = mkdtempSync(join(tmpdir(), 'ace-run-shot-'));
  const server = await createServer({
    root: ROOT,
    configFile: join(ROOT, 'vite.config.ts'),
    cacheDir,
    logLevel: 'error',
    clearScreen: false,
    // The tool prints page errors itself; forwarding would print them twice.
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null, forwardConsole: false },
  });
  await server.listen();
  const addr = server.httpServer?.address();
  if (!addr || typeof addr === 'string') throw new Error('Vite did not report a port');
  return {
    base: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await server.close();
      // Only ever remove the folder mkdtemp made for us.
      if (cacheDir.startsWith(tmpdir() + sep) && cacheDir.includes('ace-run-shot-')) {
        rmSync(cacheDir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * A busy shared Vite server reloads the page while it optimizes a newly seen dependency. That
 * destroys the execution context or interrupts navigation mid-load; a fresh load then succeeds.
 */
const LOAD_RETRIES = 3;
const RELOAD_RACE = [
  /Execution context was destroyed/i,
  /Cannot find context with specified id/i,
  /navigation.*interrupted/i,
  /interrupted by another navigation/i,
  /net::ERR_ABORTED/i,
  /Frame was detached/i,
];
function isReloadRace(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return RELOAD_RACE.some((re) => re.test(msg));
}
function firstLine(err) {
  return (err instanceof Error ? err.message : String(err)).split('\n')[0];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { chromium } = await import('playwright-core');

  let server = null;
  let base = opts.base;
  if (!base) {
    const shared = await sharedServer();
    if (shared === 'ours') base = SHARED;
    else {
      if (shared === 'other') console.error(`shot: ${SHARED} does not serve ${ROOT}; starting a private server.`);
      server = await startOwnServer();
      base = server.base;
    }
  }
  base = base.replace(/\/$/, '');
  const target = /^https?:/.test(opts.url) ? opts.url : base + (opts.url.startsWith('/') ? '' : '/') + opts.url;

  const problems = [];
  const serverErrors = [];
  const pendingBodies = new Set();
  let browser = null;
  let page = null;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage({ viewport: { width: opts.width, height: opts.height } });
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error(`[console.error] ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      console.error(`[pageerror] ${err.message}`);
      problems.push(`page exception: ${err.message}`);
    });
    page.on('response', (res) => {
      if (res.status() < 500) return;
      // Chrome drops the body of a failed module script, so ask the server again from here.
      const read = fetch(res.url(), { signal: AbortSignal.timeout(5000) })
        .then((again) => again.text())
        .then(viteErrorMessage, () => '')
        .then((why) => {
          const line = `${res.status()} ${res.url()}${why ? `\n  ${why.replace(/\n/g, '\n  ')}` : ''}`;
          console.error(`[server] ${line}`);
          serverErrors.push(line);
        })
        .finally(() => pendingBodies.delete(read));
      pendingBodies.add(read);
    });

    let deadline = Date.now() + opts.timeout;
    const left = () => Math.max(1, deadline - Date.now());
    const waitForReady = async () => {
      try {
        await page.waitForFunction(() => window.__READY__ === true || typeof window.__ERROR__ === 'string', null, {
          timeout: left(),
          polling: 50,
        });
      } catch (err) {
        if (err?.name !== 'TimeoutError') throw err;
        throw new Error(`Timed out after ${opts.timeout} ms waiting for window.__READY__ at ${target}`);
      }
      const error = await page.evaluate(() => window.__ERROR__);
      if (typeof error === 'string') throw new Error(`Page reported window.__ERROR__: ${error}`);
    };
    const sleep = (ms) => page.waitForTimeout(ms);

    console.log(`shot: ${target}`);
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await page.goto(target, { waitUntil: 'load', timeout: left() });
        if (response && !response.ok()) throw new Error(`${target} answered HTTP ${response.status()}`);
        await waitForReady();
        break;
      } catch (err) {
        if (attempt >= LOAD_RETRIES || !isReloadRace(err)) throw err;
        console.error(`shot: page reloaded during load (${firstLine(err)}); retry ${attempt + 1} of ${LOAD_RETRIES}.`);
        // Errors from the abandoned load (often a 504 for an outdated optimized dep) are not this load's.
        await Promise.race([Promise.allSettled([...pendingBodies]), new Promise((r) => setTimeout(r, 2000))]);
        problems.length = 0;
        serverErrors.length = 0;
        deadline = Date.now() + opts.timeout;
      }
    }

    if (opts.evalJs) await page.evaluate(opts.evalJs);
    if (opts.script) {
      const mod = await import(pathToFileURL(opts.script).href);
      if (typeof mod.default !== 'function') throw new Error(`${opts.script} must default-export an async function`);
      await mod.default(page, { base, url: target, out: opts.out, waitForReady, sleep });
    }
    if (opts.wait > 0) await sleep(opts.wait);

    const lateError = await page.evaluate(() => window.__ERROR__);
    if (typeof lateError === 'string') throw new Error(`Page reported window.__ERROR__: ${lateError}`);
    if (problems.length) throw new Error(problems.join('\n'));

    mkdirSync(dirname(opts.out), { recursive: true });
    await page.screenshot({ path: opts.out });
    console.log(`shot: wrote ${opts.out}`);
  } catch (err) {
    // The server's reason for a failed module beats the browser's "Failed to fetch dynamically imported module".
    await Promise.race([Promise.allSettled([...pendingBodies]), new Promise((r) => setTimeout(r, 2000))]);
    if (err instanceof Error) {
      // A timeout or __ERROR__ is often the echo of an exception or a server error printed earlier.
      const unseen = problems.filter((p) => !err.message.includes(p));
      if (unseen.length) err.message += `\n${unseen.join('\n')}`;
      if (serverErrors.length) err.message += `\nServer errors:\n${serverErrors.join('\n')}`;
    }
    // A picture of the failure is often the fastest way to read it.
    if (page) {
      try {
        mkdirSync(dirname(opts.out), { recursive: true });
        await page.screenshot({ path: opts.out, timeout: 5000 });
        console.error(`shot: wrote failure screenshot ${opts.out}`);
      } catch {}
    }
    throw err;
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(`shot: FAILED. ${err.message}`);
    process.exit(1);
  },
);
