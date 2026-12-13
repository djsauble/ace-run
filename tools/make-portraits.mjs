#!/usr/bin/env node
/**
 * Render the roster golfers' menu portraits once, so menus never build a 3D golfer.
 *
 *   npm run portraits
 *   npm run portraits -- --ids bo,kofi --size 320 --renderer stub --base http://localhost:5199
 *
 * Drives headless Chrome through tools/shot.mjs's --script hook against /?scene=shell-portraits,
 * then writes public/golfers/<id>/portrait.png for each golfer, plus shots/shell-portraits.png.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`Missing value for ${a}`);
    flags[a.slice(2)] = v;
    i++;
  }
  const known = ['ids', 'size', 'renderer', 'base'];
  for (const k of Object.keys(flags)) if (!known.includes(k)) throw new Error(`Unknown flag --${k}`);
  return flags;
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  const q = new URLSearchParams({ scene: 'shell-portraits' });
  if (flags.ids) q.set('ids', flags.ids);
  if (flags.size) q.set('size', flags.size);
  if (flags.renderer) q.set('renderer', flags.renderer);

  // shot.mjs owns server discovery and load retries; a tiny --script hands the images back through a file.
  const work = join(tmpdir(), `ace-run-portraits-${process.pid}`);
  mkdirSync(work, { recursive: true });
  const dump = join(work, 'portraits.json');
  const script = join(work, 'grab.mjs');
  writeFileSync(
    script,
    `import { writeFileSync } from 'node:fs';
export default async (page) => {
  const data = await page.evaluate(() => window.__PORTRAITS__ ?? null);
  if (!data) throw new Error('the scene set no window.__PORTRAITS__');
  writeFileSync(${JSON.stringify(dump)}, JSON.stringify(data));
};
`,
  );
  const args = ['tools/shot.mjs', '--url', `/?${q}`, '--out', 'shots/shell-portraits.png', '--size', '1100x640', '--script', script, '--timeout', '180000'];
  if (flags.base) args.push('--base', flags.base);
  const run = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  if (run.status !== 0) throw new Error('rendering failed; see the output above');

  const data = JSON.parse(readFileSync(dump, 'utf8'));
  const ids = Object.keys(data);
  for (const id of ids) {
    if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`odd golfer id ${id}`);
    const m = /^data:image\/png;base64,(.+)$/.exec(data[id]);
    if (!m) throw new Error(`${id}: not a PNG data URL`);
    const out = join(ROOT, 'public', 'golfers', id, 'portrait.png');
    mkdirSync(dirname(out), { recursive: true });
    const bytes = Buffer.from(m[1], 'base64');
    writeFileSync(out, bytes);
    console.log(`portraits: wrote ${out} (${Math.round(bytes.length / 1024)} KB)`);
  }
  console.log(`portraits: ${ids.length} done. Contact sheet: shots/shell-portraits.png`);
}

try {
  main();
} catch (err) {
  console.error(`portraits: FAILED. ${err.message}`);
  process.exit(1);
}
