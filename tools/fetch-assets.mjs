#!/usr/bin/env node
/**
 * Download CC0 assets from Poly Haven into public/assets/.
 *
 *   npm run assets                      every manifest in assets/manifests/
 *   npm run assets -- --only terrain    just assets/manifests/terrain.json
 *   npm run assets -- --force           re-download files that already exist
 *   npm run assets -- --dry-run         print what would happen
 *
 * Safe to run twice at once: each output is written to a temp file beside it, then renamed into
 * place, so a reader never sees half a file and two writers just race to identical results.
 * Files that already exist are skipped. Credits go to public/assets/credits/<owner>.md.
 *
 * Other tools keep manifests in the same folder (music.json is the soundtrack's, for
 * tools/fetch-music.mjs). Only manifests that list Poly Haven assets are this tool's: one with a
 * "tracks" list, or with no assets, is skipped, and its credits are never touched. A credits file
 * this tool did not write is never overwritten either.
 *
 * ── Manifest format ── assets/manifests/<owner>.json
 *
 * {
 *   "owner": "terrain",                    // optional; must match the file name when present
 *   "assets": [
 *     {
 *       "id": "forest_leaves_02",          // Poly Haven asset id (https://polyhaven.com/a/<id>)
 *       "set": "ground/forest_floor",      // shorthand for a texture set: writes
 *       "maps": ["albedo", "normal", "rough"],  //   ground/forest_floor_albedo.jpg, _normal.jpg, _rough.jpg
 *       "res": "1k",                       // optional, default "1k"
 *       "maxSize": 1024,                   // optional, longest side in px (sips -Z)
 *       "quality": 75                      // optional JPEG quality, default 75
 *     },
 *     {
 *       "id": "qwantani_noon_puresky",
 *       "files": [                         // or list files one by one
 *         { "map": "hdri", "res": "1k", "format": "hdr", "out": "sky/clear_1k.hdr" },
 *         { "map": "tonemapped", "out": "sky/clear_4k.jpg", "size": "4096x2048", "quality": 75 }
 *       ]
 *     }
 *   ]
 * }
 *
 * Set maps and their Poly Haven keys: albedo = Diffuse, normal = nor_gl (OpenGL convention, what
 * three.js wants), rough = Rough, ao = AO, arm = arm (AO, roughness, metalness packed in R, G, B),
 * disp = Displacement. The render-core asset loader reads sets by these names:
 * `gr.assets.textureSet('ground/forest_floor')`.
 *
 * File fields:
 *   map      Key in https://api.polyhaven.com/files/<id>: "hdri", "tonemapped" (a JPEG of an HDRI),
 *            "Diffuse", "nor_gl", "Rough", "AO", "arm", "Displacement", ...
 *   res      "1k" | "2k" | "4k" | ... (ignored for "tonemapped")
 *   format   Source format to download: "jpg" | "png" | "hdr" | "exr". Default "hdr" for hdri, else "jpg".
 *   out      Path under public/assets/. A .jpg output is re-encoded with sips at `quality`.
 *   size     "WxH": resample to exactly this size.
 *   maxSize  Longest side in px.
 *   quality  JPEG quality 1..100, default 75.
 *
 * Only CC0 assets. Poly Haven publishes everything as CC0. Requests carry a generic User-Agent and
 * no personal details. Needs macOS (sips) for resizing and JPEG encoding.
 */
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFESTS = join(ROOT, 'assets', 'manifests');
const OUT_ROOT = join(ROOT, 'public', 'assets');
const API = 'https://api.polyhaven.com';
const HEADERS = { 'User-Agent': 'AceRun-asset-fetch/1.0', Accept: '*/*' };
const SET_MAPS = { albedo: 'Diffuse', normal: 'nor_gl', rough: 'Rough', ao: 'AO', arm: 'arm', disp: 'Displacement' };
const CONCURRENCY = 4;

function parseArgs(argv) {
  const o = { only: null, force: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--only') o.only = argv[++i];
    else if (a.startsWith('--only=')) o.only = a.slice(7);
    else if (a === '--force') o.force = true;
    else if (a === '--dry-run') o.dryRun = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (o.only === undefined) throw new Error('--only needs an owner name');
  return o;
}

/** Why a manifest is not this tool's to fetch and credit, or null when it is. */
function foreignReason(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return 'it is not an object';
  if ('tracks' in json) return 'it lists "tracks" (the soundtrack: npm run music)';
  if (!('assets' in json)) return 'it has no "assets"';
  if (Array.isArray(json.assets) && json.assets.length === 0) return 'its "assets" list is empty';
  return null;
}

function loadManifests(only) {
  if (!existsSync(MANIFESTS)) return [];
  const files = readdirSync(MANIFESTS).filter((f) => f.endsWith('.json')).sort();
  const picked = only ? files.filter((f) => f === `${only}.json`) : files;
  if (only && picked.length === 0) throw new Error(`No manifest assets/manifests/${only}.json`);
  const out = [];
  for (const f of picked) {
    const owner = basename(f, '.json');
    const json = JSON.parse(readFileSync(join(MANIFESTS, f), 'utf8'));
    const foreign = foreignReason(json);
    if (foreign) {
      if (only) throw new Error(`assets/manifests/${f} is not a Poly Haven asset manifest: ${foreign}.`);
      console.log(`fetch-assets: skipping assets/manifests/${f}: ${foreign}.`);
      continue;
    }
    if (json.owner && json.owner !== owner) throw new Error(`${f}: "owner" is ${json.owner}, expected ${owner}`);
    if (!Array.isArray(json.assets)) throw new Error(`${f}: "assets" must be an array`);
    out.push({ owner, assets: json.assets.map((a, i) => normalizeAsset(a, `${f} assets[${i}]`)) });
  }
  return out;
}

function normalizeAsset(a, where) {
  if (!a || typeof a.id !== 'string') throw new Error(`${where}: needs an "id"`);
  const files = [];
  if (a.set) {
    const maps = a.maps ?? ['albedo', 'normal', 'rough'];
    for (const m of maps) {
      if (!SET_MAPS[m]) throw new Error(`${where}: unknown set map "${m}" (use ${Object.keys(SET_MAPS).join(', ')})`);
      files.push({ map: SET_MAPS[m], res: a.res ?? '1k', format: 'jpg', out: `${a.set}_${m}.jpg`, maxSize: a.maxSize, quality: a.quality });
    }
  }
  for (const f of a.files ?? []) {
    if (!f.map || !f.out) throw new Error(`${where}: each file needs "map" and "out"`);
    files.push({ ...f });
  }
  if (files.length === 0) throw new Error(`${where}: give "set" or "files"`);
  for (const f of files) {
    if (f.out.includes('..') || f.out.startsWith('/')) throw new Error(`${where}: "out" must stay inside public/assets`);
  }
  return { id: a.id, files };
}

async function getJSON(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}

const filesCache = new Map();
const infoCache = new Map();
function filesFor(id) {
  if (!filesCache.has(id)) filesCache.set(id, getJSON(`${API}/files/${encodeURIComponent(id)}`));
  return filesCache.get(id);
}
function infoFor(id) {
  if (!infoCache.has(id)) infoCache.set(id, getJSON(`${API}/info/${encodeURIComponent(id)}`));
  return infoCache.get(id);
}

function pickSource(files, f, id) {
  if (f.map === 'tonemapped') {
    if (!files.tonemapped?.url) throw new Error(`${id}: no tonemapped JPEG`);
    return files.tonemapped;
  }
  const format = f.format ?? (f.map === 'hdri' ? 'hdr' : 'jpg');
  const res = f.res ?? '1k';
  const entry = files[f.map]?.[res]?.[format];
  if (!entry?.url) {
    const have = files[f.map] ? Object.keys(files[f.map]).join(', ') : 'none';
    throw new Error(`${id}: no ${f.map} ${res} ${format} (resolutions: ${have})`);
  }
  return entry;
}

async function download(url, dest, md5) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(300000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (md5 && createHash('md5').update(buf).digest('hex') !== md5) throw new Error(`checksum mismatch for ${url}`);
      writeFileSync(dest, buf);
      return buf.length;
    } catch (err) {
      if (attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}

/** Temp name beside the target, so the final rename never crosses a volume. */
function tempBeside(target) {
  const ext = target.slice(target.lastIndexOf('.'));
  return `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}${ext}`;
}

async function processFile(raw, target, f) {
  const tmp = tempBeside(target);
  try {
    const toJpeg = target.endsWith('.jpg') || target.endsWith('.jpeg');
    const resize = f.size || f.maxSize;
    if (!toJpeg && !resize) {
      writeFileSync(tmp, readFileSync(raw));
    } else {
      const args = [];
      if (f.size) {
        const m = /^(\d+)x(\d+)$/.exec(f.size);
        if (!m) throw new Error(`size must look like 4096x2048, got ${f.size}`);
        args.push('-z', m[2], m[1]);
      } else if (f.maxSize) {
        args.push('-Z', String(f.maxSize));
      }
      if (toJpeg) args.push('-s', 'format', 'jpeg', '-s', 'formatOptions', String(f.quality ?? 75));
      await run('sips', [...args, raw, '--out', tmp]);
    }
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
}

async function pool(items, n, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = tempBeside(path);
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

const CREDITS_STAMP = 'Written by tools/fetch-assets.mjs';

async function writeCredits(owner, assets) {
  const path = join(OUT_ROOT, 'credits', `${owner}.md`);
  if (existsSync(path) && !readFileSync(path, 'utf8').includes(CREDITS_STAMP)) {
    console.log(`fetch-assets: left public/assets/credits/${owner}.md alone: another tool wrote it.`);
    return;
  }
  const lines = [
    `# Asset credits: ${owner}`,
    '',
    'Every asset below is CC0 (public domain) from Poly Haven. No attribution is required; we credit the source anyway.',
    `${CREDITS_STAMP} from assets/manifests/${owner}.json.`,
    '',
    '| Asset | Source | License | Files |',
    '| --- | --- | --- | --- |',
  ];
  for (const a of assets) {
    let name = a.id;
    try {
      name = (await infoFor(a.id)).name ?? a.id;
    } catch {
      // The name is a nicety; the id and link are enough.
    }
    const files = a.files.map((f) => `\`${f.out}\``).join(', ');
    lines.push(`| ${name} | https://polyhaven.com/a/${a.id} | CC0 1.0 | ${files} |`);
  }
  writeAtomic(path, lines.join('\n') + '\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifests = loadManifests(opts.only);
  if (manifests.length === 0) {
    console.log('fetch-assets: no manifests in assets/manifests/.');
    return;
  }
  const work = mkdtempSync(join(tmpdir(), 'ace-run-assets-'));
  let fetched = 0;
  let skipped = 0;
  let bytes = 0;
  const failures = [];
  try {
    for (const m of manifests) {
      const jobs = m.assets.flatMap((a) => a.files.map((f) => ({ asset: a, file: f })));
      await pool(jobs, CONCURRENCY, async ({ asset, file }) => {
        const target = join(OUT_ROOT, file.out);
        if (!opts.force && existsSync(target) && statSync(target).size > 0) {
          skipped++;
          return;
        }
        if (opts.dryRun) {
          console.log(`would fetch ${asset.id} ${file.map} -> public/assets/${file.out}`);
          return;
        }
        try {
          const src = pickSource(await filesFor(asset.id), file, asset.id);
          const raw = join(work, `${randomBytes(6).toString('hex')}-${basename(new URL(src.url).pathname)}`);
          bytes += await download(src.url, raw, src.md5);
          mkdirSync(dirname(target), { recursive: true });
          await processFile(raw, target, file);
          rmSync(raw, { force: true });
          fetched++;
          console.log(`fetched ${m.owner}: public/assets/${file.out} (${Math.round(statSync(target).size / 1024)} KB)`);
        } catch (err) {
          failures.push(`${m.owner}: ${asset.id} -> ${file.out}: ${err.message}`);
        }
      });
      if (!opts.dryRun) await writeCredits(m.owner, m.assets);
    }
  } finally {
    // Only ever remove the folder mkdtemp made for this run.
    if (work.startsWith(tmpdir() + sep) && basename(work).startsWith('ace-run-assets-')) rmSync(work, { recursive: true, force: true });
  }
  console.log(`fetch-assets: ${fetched} fetched (${(bytes / 1048576).toFixed(1)} MB downloaded), ${skipped} already present.`);
  if (failures.length) {
    for (const f of failures) console.error(`  failed: ${f}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`fetch-assets: ${err.message}`);
  process.exit(1);
});
