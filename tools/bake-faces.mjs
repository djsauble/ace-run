#!/usr/bin/env node
/**
 * Bake the friends' photo faces, so the game never fits or warps one while it loads.
 *
 *   npm run faces
 *   npm run faces -- --ids marcus,nathan --check --base http://localhost:5199
 *
 * Drives headless Chrome on this machine through tools/shot.mjs's --script hook against
 * /?scene=human-face-bake, which runs the game's own face fit and photo warp with bakes off. For each
 * golfer with a photo face it writes, beside the photo and nowhere else:
 *
 *   public/golfers/<id>/face-bake.json  the solved fit, the UV box, the key, the sources' hash
 *   public/golfers/<id>/face-bake.png   the warped photo in the head's UV space (RGBA, unpremultiplied)
 *
 * --check compares instead of writing, and fails if any file would change. Run it again whenever a
 * friend's face data, skin tone, body, or facial hair changes, or the fit and warp code does
 * (FACE_BAKE_SOURCES in src/render/human/face-bake.ts; src/render/human/__tests__/face-bake.test.ts
 * fails until then).
 *
 * The photos are of private people: nothing leaves this machine, and the page's data passes through
 * one temp file that is removed when the tool ends.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GOLFERS_DIR = join(ROOT, 'public', 'golfers');

function parseArgs(argv) {
  const flags = { check: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') { flags.check = true; continue; }
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`Missing value for ${a}`);
    flags[a.slice(2)] = v;
    i++;
  }
  for (const k of Object.keys(flags)) if (!['check', 'ids', 'base'].includes(k)) throw new Error(`Unknown flag --${k}`);
  return flags;
}

/** RGBA PNG, Paeth on every row, fixed zlib settings: the same pixels give the same bytes. */
function encodePng(w, h, data) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 4;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? data[y * stride + x - 4] : 0;
      const b = y > 0 ? data[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? data[(y - 1) * stride + x - 4] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      raw[y * (stride + 1) + 1 + x] = (data[y * stride + x] - pred) & 255;
    }
  }
  const chunk = (tag, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(tag, 'ascii'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(tb));
    return Buffer.concat([len, tb, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9, memLevel: 9, strategy: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Same as the unit test's: line endings do not count, so a Windows checkout agrees. */
function sourcesHash(files) {
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'));
  return h.digest('hex');
}

/** public/golfers/<id>/, and only when the photo itself lives there. */
function outDir(id, photoUrl) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`odd golfer id ${id}`);
  const path = photoUrl.split(/[?#]/)[0];
  if (!new RegExp(`(^|/)golfers/${id}/[^/]+$`).test(path)) throw new Error(`${id}: photo ${path} is not under golfers/${id}/`);
  const dir = join(GOLFERS_DIR, id);
  if (!dir.startsWith(GOLFERS_DIR + sep) || !existsSync(dir)) throw new Error(`${id}: no folder ${dir}`);
  return dir;
}

function atomicWrite(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  const q = new URLSearchParams({ scene: 'human-face-bake' });
  if (flags.ids) q.set('ids', flags.ids);
  const work = mkdtempSync(join(tmpdir(), 'ace-run-faces-'));
  try {
    const dump = join(work, 'faces.json');
    const script = join(work, 'grab.mjs');
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs';
export default async (page) => {
  const data = await page.evaluate(() => window.__FACE_BAKES__ ?? null);
  if (!data) throw new Error('the scene set no window.__FACE_BAKES__');
  writeFileSync(${JSON.stringify(dump)}, JSON.stringify(data));
};
`,
    );
    const args = ['tools/shot.mjs', '--url', `/?${q}`, '--out', 'shots/face-bake.png', '--size', '1400x760', '--script', script, '--timeout', '240000'];
    if (flags.base) args.push('--base', flags.base);
    const run = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
    if (run.status !== 0) throw new Error('the bake page failed; see the output above');

    const data = JSON.parse(readFileSync(dump, 'utf8'));
    const [jsonName, pngName] = data.files;
    if (jsonName !== 'face-bake.json' || pngName !== 'face-bake.png') throw new Error(`unexpected bake file names ${data.files}`);
    const sources = sourcesHash(data.sources);
    const ids = Object.keys(data.golfers);
    if (!ids.length) throw new Error('no golfer has a photo face');
    let changed = 0;
    for (const id of ids) {
      const g = data.golfers[id];
      const dir = outDir(id, g.photoUrl);
      const { width: w, height: h } = g.bake.photo;
      const rgba = Buffer.from(g.rgba, 'base64');
      if (rgba.length !== w * h * 4) throw new Error(`${id}: ${rgba.length} bytes for ${w}x${h}`);
      const png = encodePng(w, h, rgba);
      const json = `${JSON.stringify({ ...g.bake, sources }, null, 1)}\n`;
      const files = [[join(dir, jsonName), Buffer.from(json)], [join(dir, pngName), png]];
      for (const [path, bytes] of files) {
        const same = existsSync(path) && readFileSync(path).equals(bytes);
        if (!same) changed++;
        if (flags.check) console.log(`faces: ${same ? 'same' : 'DIFFERS'} ${path}`);
        else if (!same) atomicWrite(path, bytes);
      }
      const ms = Math.round(g.faceMs);
      console.log(`faces: ${id} ${w}x${h}, png ${Math.round(png.length / 1024)} KB, fit+warp ${ms} ms in the page, key ${g.bake.key}`);
    }
    if (flags.check && changed) throw new Error(`${changed} file(s) differ; run npm run faces`);
    console.log(`faces: ${ids.length} baked${flags.check ? ' (checked, nothing written)' : `, ${changed} file(s) written`}. Contact sheet: shots/face-bake.png`);
  } finally {
    // Only ever remove the folder mkdtemp made for us.
    if (work.startsWith(tmpdir() + sep) && work.includes('ace-run-faces-')) rmSync(work, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(`faces: FAILED. ${err.message}`);
  process.exit(1);
}
