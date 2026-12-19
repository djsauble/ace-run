#!/usr/bin/env node
/**
 * Build src/courses/champoeg-survey.ts: the ground, the trees, and the roads of Champoeg's Oak
 * Grove day-use area, from public survey data.
 *
 *   npm run survey                     download what is missing, then write the survey file
 *   npm run survey -- --check          build it and compare with the file in the repo; writes nothing
 *   npm run survey -- --map <png>      also draw a check map: ground, canopy, crowns, lines, holes
 *   npm run survey -- --out <file>     write somewhere else
 *   npm run survey -- --force          download everything again first
 *
 * Sources, kept in .cache/survey/champoeg/ (git-ignored):
 *   - Oregon Lidar Consortium canopy-height and bare-earth models, from DOGAMI's image services.
 *     Float TIFFs in feet, one cell about half a meter.
 *   - OpenStreetMap, the map API's XML for the park: roads, the bike path, trails, parking, the
 *     picnic shelter, and both creeks. © OpenStreetMap contributors, ODbL.
 *
 * The lidar is a fixed survey, so it gives the same file every time. OpenStreetMap is edited: a
 * fresh download can move a line, and a way listed in WAYS can be split or renumbered, which stops
 * the build with the way's id. Check the map before committing a survey built from new downloads.
 *
 * What it does:
 *   1. Trees. Smooths the canopy model, takes each local high point as a tree top (the taller the
 *      tree, the wider the window it must top), and gives every canopy cell to the nearest top that
 *      could own it. A crown's area gives its radius. How sharply the canopy falls away from the top
 *      separates firs from broadleaves, and the creek bottoms get maple, alder, and cottonwood where
 *      the terrace gets oak. Only trees within REACH of a hole's line are kept.
 *   2. Brush. Canopy between 1.1 and 4.5 m that is not the skirt of a tall crown, sampled on a
 *      jittered lattice; the tallest of it is thicket. Where brush runs on under the crowns, out
 *      of the lidar's sight, a thinner understory is grown in on the same lattice, and one tree in
 *      five gets a clump at its foot.
 *   2b. Mowing. A 2 m grid of where the grass is short and where it is long or under brush, for
 *      the mown lanes through the meadows. Under a crown a node copies the nearest open ground.
 *   3. Ground. The bare-earth model on a 4 m grid, one byte a node.
 *   4. Lines. The mapped ways in park meters, simplified. Mapped creeks sit several meters off the
 *      real channel, so each is moved onto the lowest ground the lidar shows nearby.
 *
 * Park meters: x east and z south of LAT0, LON0. The download's bounding box is chosen so a pixel
 * spans the same number of degrees both ways; an ArcGIS export otherwise grows the box to fit the
 * image's shape without saying so, and everything lands tens of meters off.
 */
import fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { circle, dot, label, line, makeImage, readTiffF32, resample, sampler, writePng } from './survey-raster.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache', 'survey', 'champoeg');
const DEFAULT_OUT = join(ROOT, 'src', 'courses', 'champoeg-survey.ts');
const HEADERS = { 'User-Agent': 'course-survey/1.0', Accept: '*/*' };

/* ── Frame ── */

const LAT0 = 45.2504;
const LON0 = -122.886;
/** Meters per degree of longitude and of latitude at the origin (WGS84). */
const KX = 78503.6;
const KZ = 111136.7;
/** The downloaded window in park meters, and the same window as west, south, east, north. */
const FRAME = { xmin: -320, xmax: 440, zmin: -520, zmax: 260.04475845693696 };
const BBOX = '-122.89007625,45.24806014,-122.88039516,45.25507892';
const LIDAR_SIZE = '1520,1102';
const FT = 0.3048;
/** Lidar is resampled to square cells of this size (m); the download's cells are slightly taller. */
const CELL = 0.5;

/* ── Sources ── */

const lidarUrl = (service) =>
  `https://gis.dogami.oregon.gov/arcgis/rest/services/lidar/${service}/ImageServer/exportImage` +
  `?bbox=${BBOX}&bboxSR=4326&imageSR=4326&size=${LIDAR_SIZE}&format=tiff&pixelType=F32&noData=-9999` +
  '&compression=None&interpolation=RSP_BilinearInterpolation&adjustAspectRatio=false&f=image';

const SOURCES = [
  { file: 'canopy.tif', url: lidarUrl('CANOPY_HEIGHT_MODEL_MOSAIC') },
  { file: 'ground.tif', url: lidarUrl('DIGITAL_TERRAIN_MODEL_MOSAIC') },
  { file: 'map.osm', url: 'https://api.openstreetmap.org/api/0.6/map?bbox=-122.8901,45.2480,-122.8804,45.2551' },
];

/** OpenStreetMap way ids, by what they are here. */
const WAYS = {
  road: [37751381, 757982800],
  loop: [5494800],
  spur: [5500545],
  north: [37751382],
  bike: [32579571, 1415838467, 1415838466],
  trail: [654622389, 823531792, 42120921],
  parking: [567196047, 567196048, 567196049],
  shelter: [42120916],
  missionCreek: [484233656, 1415838469, 1415838468],
  champoegCreek: [484233653],
};

/**
 * Each hole's line as mapped, tee to basket through its doglegs. Only used to decide how much of
 * the park to keep, and drawn on the check map. The course itself is laid out in champoeg.ts, which
 * has since moved a few of these points.
 */
// prettier-ignore
const HOLES = [
  { n: 1, pts: [[64, -2.4], [93.4, 102.5]] },
  { n: 2, pts: [[-6.8, 99.4], [47.5, 21]] },
  { n: 3, pts: [[10, -27.9], [-16.4, 74.3]] },
  { n: 4, pts: [[-37.2, 87.2], [-51.8, 28.2], [-130.3, -47.1]] },
  { n: 5, pts: [[-24.6, 0.6], [-79.1, -57.4]] },
  { n: 6, pts: [[-73.5, -90.5], [-179, -41.8]] },
  { n: 7, pts: [[-155.5, -23.5], [-81.6, 31], [-56.7, 85]] },
  { n: 8, pts: [[-49.4, 104.2], [114, 127.9]] },
  { n: 9, pts: [[123.7, 108.1], [144.5, 15]] },
  { n: 10, pts: [[171.1, 46.2], [194.6, -51.5], [163.8, -116.2]] },
  { n: 11, pts: [[187.2, -123.9], [275.4, -60.6]] },
  { n: 12, pts: [[307, -67], [196.5, -140.3]] },
  { n: 13, pts: [[187.9, -167.4], [112.4, -224.3]] },
  { n: 14, pts: [[86.6, -217.8], [9, -249.7]] },
  { n: 15, pts: [[19.5, -207.5], [101.4, -159]] },
  { n: 16, pts: [[91.8, -207.8], [173.8, -150.5]] },
  { n: 17, pts: [[139.5, -125.6], [166, -21]] },
  { n: 18, pts: [[125.4, -42.5], [102.1, 19], [101.3, 61]] },
];

/** Trees are kept within this distance of a hole's line (m); brush within 10 m less. */
const REACH = 78;
const SPECIES = ['garry', 'fir', 'maple', 'alder', 'cottonwood', 'bramble', 'thicket'];
/** Brush at least this tall (m) is a thicket: hazel and ninebark over a person's head. */
const THICKET_M = 2.4;
/** Ground below this height (m above sea level) is a ravine or a creek bottom. */
const BOTTOM_M = 25.6;
/** The ground grid written to the survey file, and the height of byte value 0 (m above sea level). */
const GRID = { x0: -324, z0: -364, cell: 4, cols: 188, rows: 152 };
const GRID_BASE = 14;
/** The mowing grid, over the same ground at half the spacing. */
const MOWN = { x0: GRID.x0, z0: GRID.z0, cell: 2, cols: GRID.cols * 2, rows: GRID.rows * 2 };
/** Canopy this high (m) is long grass, brush, or a tree's crown. */
const LONG_GRASS_M = 0.3;
const BRUSH_M = 1.2;
const CROWN_M = 5;
/** Ground steeper than this, as rise over run, is a bank no mower goes on. */
const BANK_GRADE = 0.17;

/* ── CLI ── */

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

async function fetchSources(force) {
  fs.mkdirSync(CACHE, { recursive: true });
  for (const { file, url } of SOURCES) {
    const dest = join(CACHE, file);
    if (!force && fs.existsSync(dest)) continue;
    console.log('fetching', file);
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`${file}: HTTP ${res.status} from ${new URL(url).host}`);
    const body = Buffer.from(await res.arrayBuffer());
    // An ArcGIS service answers a bad request with 200 and a JSON or HTML error.
    const head = body.toString('latin1', 0, 5);
    const ok = file.endsWith('.tif') ? head.startsWith('II*') || head.startsWith('MM') : head.startsWith('<?xml');
    if (!ok) throw new Error(`${file}: not the expected file type: ${body.toString('utf8', 0, 200)}`);
    const tmp = `${dest}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, dest);
  }
}

/* ── Geometry ── */

const round1 = (v) => +v.toFixed(1);
const roundPt = ([x, z]) => [round1(x), round1(z)];

function distToSegment(x, z, [a, b]) {
  const ex = b[0] - a[0];
  const ez = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez)));
  return Math.hypot(x - a[0] - ex * t, z - a[1] - ez * t);
}

const HOLE_SEGMENTS = HOLES.flatMap((h) => h.pts.slice(1).map((b, i) => [h.pts[i], b]));
const distToHoles = (x, z) => Math.min(...HOLE_SEGMENTS.map((s) => distToSegment(x, z, s)));

/** Ramer-Douglas-Peucker. A closed run is split at its farthest point first, or it would collapse. */
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const a = pts[0];
  const b = pts.at(-1);
  const closed = a[0] === b[0] && a[1] === b[1];
  let far = -1;
  let dist = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = closed ? Math.hypot(pts[i][0] - a[0], pts[i][1] - a[1]) : distToSegment(pts[i][0], pts[i][1], [a, b]);
    if (d > dist) {
      dist = d;
      far = i;
    }
  }
  if (!closed && dist <= eps) return [a, b];
  return [...simplify(pts.slice(0, far + 1), eps).slice(0, -1), ...simplify(pts.slice(far), eps)];
}

/** The part of the park the lines are kept in. */
const inWindow = ([x, z]) => x > -330 && x < 425 && z > -368 && z < 245;

/** Split a line into the runs that lie in the window, each with one point of overhang. */
function clipToWindow(pts) {
  const runs = [];
  let run = [];
  pts.forEach((p, i) => {
    const keep = inWindow(p) || (i > 0 && inWindow(pts[i - 1])) || (i < pts.length - 1 && inWindow(pts[i + 1]));
    if (keep) run.push(p);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  });
  if (run.length) runs.push(run);
  return runs.filter((r) => r.length > 1);
}

const tidy = (pts, eps = 0.6) => clipToWindow(pts).map((r) => simplify(r, eps).map(roundPt));

function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1];
    const [bx, bz] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
  }
  return out;
}

/** A mapped creek moved onto the lowest ground within `reach` meters, then smoothed. */
function thalweg(pts, reach, elev) {
  const moved = densify(pts, 6)
    .filter(inWindow)
    .map(([x, z]) => {
      let best = [x, z];
      let low = Infinity;
      for (let dz = -reach; dz <= reach; dz += 1) {
        for (let dx = -reach; dx <= reach; dx += 1) {
          if (dx * dx + dz * dz > reach * reach) continue;
          // A slight pull toward the mapped line, so a flat bottom does not wander.
          const e = elev(x + dx, z + dz) + 0.02 * Math.hypot(dx, dz);
          if (e < low) {
            low = e;
            best = [x + dx, z + dz];
          }
        }
      }
      return best;
    });
  const smooth = moved.map((p, i) => {
    const a = moved[Math.max(0, i - 1)];
    const b = moved[Math.min(moved.length - 1, i + 1)];
    return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4];
  });
  return simplify(smooth, 1.2).map(roundPt);
}

/* ── OpenStreetMap ── */

/** Read the map XML into a lookup from way id to its points in park meters. */
function readWays(file) {
  const xml = fs.readFileSync(file, 'utf8');
  const nodes = new Map();
  for (const m of xml.matchAll(/<node id="(\d+)"[^>]*? lat="([-\d.]+)" lon="([-\d.]+)"/g)) {
    nodes.set(m[1], [round1((+m[3] - LON0) * KX), round1(-(+m[2] - LAT0) * KZ)]);
  }
  const ways = new Map();
  for (const m of xml.matchAll(/<way id="(\d+)"[^>]*>([\s\S]*?)<\/way>/g)) {
    ways.set(m[1], [...m[2].matchAll(/<nd ref="(\d+)"/g)].map((n) => nodes.get(n[1])).filter(Boolean));
  }
  return (id) => {
    const pts = ways.get(String(id));
    if (!pts || pts.length < 2) throw new Error(`OpenStreetMap way ${id} is not in the download; see WAYS`);
    return pts;
  };
}

/* ── Trees ── */

function gaussianBlur(src, w, h, sigma) {
  const r = Math.ceil(sigma * 3);
  const kernel = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel.push(v);
    sum += v;
  }
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) a += src[y * w + Math.min(w - 1, Math.max(0, x + i))] * kernel[i + r];
      tmp[y * w + x] = a / sum;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) a += tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x] * kernel[i + r];
      out[y * w + x] = a / sum;
    }
  }
  return out;
}

/**
 * Tree tops and crowns from the canopy raster (feet, CELL meters a cell over FRAME).
 * Returns { x, z, h, r, fall }: park position, height and crown radius (m), and how fast the
 * smoothed canopy falls 3 m out from the top, as a share of the tree's height (a fir is pointed).
 */
function detectTrees(canopy) {
  const W = canopy.w;
  const H = canopy.h;
  const height = new Float32Array(W * H);
  for (let i = 0; i < height.length; i++) height[i] = Math.max(0, canopy.data[i] * FT);
  const smooth = gaussianBlur(height, W, H, 2.4);

  // Tops: local high points of the smoothed canopy, in a window that widens with height.
  const tops = [];
  for (let y = 6; y < H - 6; y++) {
    for (let x = 6; x < W - 6; x++) {
      const v = smooth[y * W + x];
      if (v < 4) continue;
      const win = Math.round((2.2 + 0.11 * v) / CELL);
      let top = true;
      for (let dy = -win; dy <= win && top; dy++) {
        for (let dx = -win; dx <= win; dx++) {
          if (dx * dx + dy * dy > win * win) continue;
          const yy = y + dy;
          const xx = x + dx;
          if (yy < 0 || xx < 0 || yy >= H || xx >= W) continue;
          const o = smooth[yy * W + xx];
          if (o > v || (o === v && (dy < 0 || (dy === 0 && dx < 0)))) {
            top = false;
            break;
          }
        }
      }
      if (top) tops.push({ px: x, py: y, sm: v });
    }
  }

  // Crowns: each canopy cell joins the nearest top, scaled by that top's height, that could own it.
  const BUCKET = 40;
  const buckets = new Map();
  tops.forEach((t, i) => {
    const key = Math.floor(t.px / BUCKET) + ',' + Math.floor(t.py / BUCKET);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(i);
  });
  const area = new Float64Array(tops.length);
  const peak = new Float32Array(tops.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = height[y * W + x];
      if (v < 2.5) continue;
      let best = -1;
      let bestScore = Infinity;
      const gx = Math.floor(x / BUCKET);
      const gy = Math.floor(y / BUCKET);
      for (let ay = gy - 1; ay <= gy + 1; ay++) {
        for (let ax = gx - 1; ax <= gx + 1; ax++) {
          for (const i of buckets.get(ax + ',' + ay) ?? []) {
            const t = tops[i];
            const d = Math.hypot(t.px - x, t.py - y) * CELL;
            if (d > 4 + 0.38 * t.sm) continue; // no crown reaches farther than this
            if (v < 0.3 * t.sm) continue; // too low to be part of this crown
            const score = d / (3 + 0.2 * t.sm);
            if (score < bestScore) {
              bestScore = score;
              best = i;
            }
          }
        }
      }
      if (best < 0) continue;
      area[best]++;
      peak[best] = Math.max(peak[best], v);
    }
  }

  const ring = Math.round(3 / CELL);
  return tops
    .map((t, i) => {
      let fall = 0;
      let n = 0;
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        const xx = Math.round(t.px + Math.cos(a) * ring);
        const yy = Math.round(t.py + Math.sin(a) * ring);
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        fall += t.sm - smooth[yy * W + xx];
        n++;
      }
      return {
        x: round1(FRAME.xmin + (t.px + 0.5) * CELL),
        z: round1(FRAME.zmin + (t.py + 0.5) * CELL),
        h: round1(peak[i]),
        r: round1(Math.sqrt((area[i] * CELL * CELL) / Math.PI)),
        fall: +(fall / Math.max(1, n) / Math.max(1, t.sm)).toFixed(3),
      };
    })
    .filter((t) => t.r >= 1.2 && t.h >= 4);
}

/** Species index for a detected tree. */
function classify(t, low) {
  const pointed = t.fall >= 0.125;
  if (t.h >= 33 || (t.h >= 21 && pointed)) return low && !pointed ? 4 : 1; // cottonwood on the bottoms, else fir
  if (low) return t.h >= 27 ? 4 : t.r >= 5.5 ? 2 : 3; // cottonwood, maple, alder
  return 0; // oak on the terrace
}

/* ── Mowing ── */

/**
 * What grows on each node of the mowing grid: 0 short grass, 1 long grass, 2 brush. The lidar sees
 * the top of whatever stands there, so under a tree's crown it cannot say; those nodes take the
 * answer of the nearest open ground, on the reasoning that a mower's lane runs on under the trees
 * and so does a meadow or a thicket. Nobody mows a creek bottom or a bank under trees, though: there
 * it is brush whatever the neighbors say. `under` marks the nodes the lidar could not see.
 */
function mowing(canopy, elev) {
  const { x0, z0, cell, cols, rows } = MOWN;
  const UNKNOWN = 3;
  const cls = new Uint8Array(cols * rows);
  const under = new Uint8Array(cols * rows);
  const near = [];
  for (const dz of [-0.7, 0, 0.7]) for (const dx of [-0.7, 0, 0.7]) near.push([dx, dz]);
  const ring = [];
  for (let k = 0; k < 8; k++) ring.push([Math.cos((k / 8) * Math.PI * 2) * 3, Math.sin((k / 8) * Math.PI * 2) * 3]);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = x0 + c * cell;
      const z = z0 + r * cell;
      const h = near.map(([dx, dz]) => canopy(x + dx, z + dz)).sort((a, b) => a - b)[4];
      // Low growth beside a tall crown is that crown's skirt, not brush.
      const skirt = h >= LONG_GRASS_M && ring.some(([dx, dz]) => canopy(x + dx, z + dz) > 7);
      cls[r * cols + c] = h >= CROWN_M || skirt ? UNKNOWN : h >= BRUSH_M ? 2 : h >= LONG_GRASS_M ? 1 : 0;
    }
  }
  // Fill from the open ground outward, nearest first.
  let front = [];
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] === UNKNOWN) under[i] = 1;
    else front.push(i);
  }
  while (front.length) {
    const next = [];
    for (const i of front) {
      const c = i % cols;
      const r = (i - c) / cols;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const cc = c + dc;
          const rr = r + dr;
          if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
          const j = rr * cols + cc;
          if (cls[j] !== UNKNOWN) continue;
          cls[j] = cls[i];
          next.push(j);
        }
      }
    }
    front = next;
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!under[i]) continue;
      const x = x0 + c * cell;
      const z = z0 + r * cell;
      const grade = Math.hypot(elev(x + 2, z) - elev(x - 2, z), elev(x, z + 2) - elev(x, z - 2)) / 4;
      if (grade > BANK_GRADE || elev(x, z) < BOTTOM_M + 0.4) cls[i] = 2;
    }
  }
  // Two passes of a 3 by 3 vote take out single nodes and ragged teeth.
  for (let pass = 0; pass < 2; pass++) {
    const src = Uint8Array.from(cls);
    for (let r = 1; r < rows - 1; r++) {
      for (let c = 1; c < cols - 1; c++) {
        const votes = [0, 0, 0];
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) votes[src[(r + dr) * cols + c + dc]]++;
        const i = r * cols + c;
        if (votes[src[i]] < 4) cls[i] = votes.indexOf(Math.max(...votes));
      }
    }
  }
  const at = (x, z) => {
    const c = Math.min(cols - 1, Math.max(0, Math.round((x - x0) / cell)));
    const r = Math.min(rows - 1, Math.max(0, Math.round((z - z0) / cell)));
    return r * cols + c;
  };
  return { cls, classAt: (x, z) => cls[at(x, z)], underAt: (x, z) => under[at(x, z)] === 1 };
}

/** Run-length code of a 0/1 grid: each byte one run of up to 128 nodes, its top bit the value. */
function runLengths(bits) {
  const out = [];
  let i = 0;
  while (i < bits.length) {
    let n = 1;
    while (n < 128 && i + n < bits.length && bits[i + n] === bits[i]) n++;
    out.push((bits[i] << 7) | (n - 1));
    i += n;
  }
  return Buffer.from(out);
}

/* ── Build ── */

function build(mapFile) {
  const canopyRaster = resample(readTiffF32(join(CACHE, 'canopy.tif')), FRAME, CELL);
  const groundRaster = resample(readTiffF32(join(CACHE, 'ground.tif')), FRAME, CELL);
  const canopyFt = sampler(canopyRaster, FRAME);
  const groundFt = sampler(groundRaster, FRAME);
  const canopy = (x, z) => canopyFt(x, z) * FT;
  const elev = (x, z) => groundFt(x, z) * FT;
  const way = readWays(join(CACHE, 'map.osm'));
  const ways = (ids) => ids.flatMap(way);

  const shelter = way(WAYS.shelter[0]);
  const shelterAt = [0, 1].map((k) => shelter.reduce((s, p) => s + p[k], 0) / shelter.length);
  // The canopy model sees the shelter's roof as a wide, low tree.
  const onRoof = (x, z) => Math.hypot(x - shelterAt[0], z - shelterAt[1]) < 12;

  /* Trees: five numbers each. */
  const trees = [];
  for (const t of detectTrees(canopyRaster)) {
    if (distToHoles(t.x, t.z) > REACH || onRoof(t.x, t.z)) continue;
    const sp = classify(t, elev(t.x, t.z) < BOTTOM_M);
    // A crown measured from above is the widest reach of its longest limbs; the game's crown is a
    // solid, so it is drawn in a little, and a fir's much more.
    const r = sp === 1 ? Math.min(6.5, Math.max(2.5, t.r * 0.62)) : Math.min(11, Math.max(1.8, t.r * 0.92));
    trees.push([t.x, t.z, round1(t.h), round1(r), sp]);
  }
  const treeCount = trees.length;

  /* Brush, on a jittered 3.5 m lattice. */
  const hash = (x, z) => {
    const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let z = -340; z < 220; z += 3.5) {
    for (let x = -300; x < 400; x += 3.5) {
      const jx = x + (hash(x, z) - 0.5) * 2.4;
      const jz = z + (hash(z, x) - 0.5) * 2.4;
      if (distToHoles(jx, jz) > REACH - 10 || onRoof(jx, jz)) continue;
      const h = canopy(jx, jz);
      if (h < 1.1 || h > 4.5) continue;
      // Brush is low all round; this skips the skirts of tall crowns.
      const underCrown = [[2.5, 0], [-2.5, 0], [0, 2.5], [0, -2.5]].some(([dx, dz]) => canopy(jx + dx, jz + dz) > 7);
      if (underCrown || hash(jx * 1.7, jz * 0.3) < 0.25) continue;
      if (h >= THICKET_M) trees.push([round1(jx), round1(jz), round1(h), round1(Math.min(2.8, 0.9 + h * 0.4)), 6]);
      else trees.push([round1(jx), round1(jz), round1(h), round1(Math.min(2.4, 1.2 + h * 0.4)), 5]);
    }
  }
  /* Understory: where a thicket runs on under the crowns the lidar cannot see it, so it is grown
     there on the same lattice, thinner and lower in the shade. Invented, but where brush stands. */
  const cover = mowing(canopy, elev);
  const openBrush = trees.length - treeCount;
  for (let z = -340; z < 220; z += 3.5) {
    for (let x = -300; x < 400; x += 3.5) {
      const jx = x + (hash(x, z) - 0.5) * 2.4;
      const jz = z + (hash(z, x) - 0.5) * 2.4;
      if (distToHoles(jx, jz) > REACH - 10 || onRoof(jx, jz)) continue;
      if (canopy(jx, jz) <= 4.5 || cover.classAt(jx, jz) !== 2 || !cover.underAt(jx, jz)) continue;
      if (hash(jx * 1.7, jz * 0.3) < 0.4) continue;
      const h = 0.9 + 1.7 * hash(jx * 0.61, jz * 1.37);
      trees.push([round1(jx), round1(jz), round1(h), round1(Math.min(2.4, 1.2 + h * 0.4)), 5]);
    }
  }
  /* And at the foot of one tree in five, the clump of snowberry or the sapling the mower goes round. */
  const underBrush = trees.length - treeCount - openBrush;
  for (let i = 0; i < treeCount; i++) {
    const [x, z, h] = trees[i];
    if (h < 10 || hash(x * 0.37, z * 0.91) > 0.2) continue;
    const turn = hash(x * 1.9, z * 0.4) * Math.PI * 2;
    const out = 1.3 + 0.8 * hash(x * 0.7, z * 2.3);
    const bh = 0.8 + 0.9 * hash(x * 2.1, z * 1.1);
    trees.push([round1(x + Math.cos(turn) * out), round1(z + Math.sin(turn) * out), round1(bh), round1(1.2 + 0.3 * bh), 5]);
  }
  const counts = SPECIES.map((s, i) => `${s} ${trees.filter((t) => t[4] === i).length}`).join(', ');
  console.log(`trees ${treeCount}, brush ${openBrush} in the open, ${underBrush} under crowns, and ${trees.length - treeCount - openBrush - underBrush} at the foot of a tree (${counts})`);
  const unmown = cover.cls.map((v) => (v > 0 ? 1 : 0));
  const share = (v) => ((100 * cover.cls.filter((k) => k === v).length) / cover.cls.length).toFixed(0);
  console.log(`mowing grid: ${share(0)}% short, ${share(1)}% long grass, ${share(2)}% brush`);

  /* Ground: each node the mean of nine samples 1.5 m apart, in decimeters above the base. */
  const bytes = Buffer.alloc(GRID.cols * GRID.rows);
  const clampX = (x) => Math.max(FRAME.xmin + 1, Math.min(FRAME.xmax - 1, x));
  const clampZ = (z) => Math.max(FRAME.zmin + 1, Math.min(FRAME.zmax - 1, z));
  for (let r = 0; r < GRID.rows; r++) {
    for (let c = 0; c < GRID.cols; c++) {
      const x = GRID.x0 + c * GRID.cell;
      const z = GRID.z0 + r * GRID.cell;
      let sum = 0;
      for (let dz = -1.5; dz <= 1.5; dz += 1.5) for (let dx = -1.5; dx <= 1.5; dx += 1.5) sum += elev(clampX(x + dx), clampZ(z + dz));
      bytes[r * GRID.cols + c] = Math.max(0, Math.min(255, Math.round((sum / 9 - GRID_BASE) * 10)));
    }
  }

  /* Lines. */
  const lines = {
    road: tidy(ways(WAYS.road)),
    loop: tidy(ways(WAYS.loop)),
    spur: tidy(ways(WAYS.spur)),
    north: tidy(ways(WAYS.north)),
    bike: WAYS.bike.flatMap((id) => tidy(way(id))),
    trail: WAYS.trail.flatMap((id) => tidy(way(id), 1)),
    parking: WAYS.parking.map((id) => simplify(way(id), 0.6).map(roundPt)),
    shelter: [shelter.map(roundPt)],
    missionCreek: [thalweg(ways(WAYS.missionCreek), 12, elev)],
    champoegCreek: clipToWindow(ways(WAYS.champoegCreek)).map((run) => thalweg(run, 14, elev)),
  };
  for (const [name, runs] of Object.entries(lines)) console.log(`${name}: ${runs.map((r) => r.length + ' pts').join(', ')}`);

  if (mapFile) drawMap(mapFile, { canopy, elev, trees, lines, cover });
  return render(trees, bytes, lines, runLengths(unmown));
}

/** The survey file's source text. */
function render(trees, bytes, lines, unmown) {
  const treeRows = [];
  for (let i = 0; i < trees.length; i += 8) treeRows.push('  ' + trees.slice(i, i + 8).map((t) => t.join(', ')).join(', ') + ',');
  const rows64 = (buf) => {
    const b64 = buf.toString('base64');
    const rows = [];
    for (let i = 0; i < b64.length; i += 160) rows.push(`  '${b64.slice(i, i + 160)}',`);
    return rows.join('\n');
  };
  const lineRows = Object.entries(lines).map(([name, runs]) => {
    const rows = runs.map((r) => '    [' + r.map((p) => `[${p[0]}, ${p[1]}]`).join(', ') + '],');
    return `  ${name}: [\n${rows.join('\n')}\n  ],`;
  });
  const names = Object.keys(lines).map((k) => `'${k}'`).join(' | ');
  return `/*
 * Champoeg survey: the ground, the trees, and the roads of the Oak Grove day-use area, as measured.
 * Generated; edit the course in champoeg.ts, not here.
 *
 * Coordinates are park meters: x east and z south of ${LAT0} N, ${-LON0} W.
 * Ground and trees come from the Oregon Lidar Consortium's bare-earth and canopy-height models
 * (DOGAMI). Roads, paths, creeks, and the shelter come from OpenStreetMap (© OpenStreetMap
 * contributors, ODbL), with the creeks moved onto the lowest ground the lidar shows.
 */

/** Species of a surveyed tree, by the index in its record. */
export const SURVEY_SPECIES = [${SPECIES.map((s) => `'${s}'`).join(', ')}] as const;

/**
 * Trees and brush, five numbers each: x, z, height (m), crown radius (m), species index. Brush the
 * lidar could not see under the crowns is grown in where a thicket runs on beneath them.
 */
// prettier-ignore
export const SURVEY_TREES: readonly number[] = [
${treeRows.join('\n')}
];

/** Ground heights on a ${GRID.cell} m grid: node (col, row) is at (x0 + col * cell, z0 + row * cell). */
export const SURVEY_GROUND = {
  x0: ${GRID.x0}, z0: ${GRID.z0}, cell: ${GRID.cell}, cols: ${GRID.cols}, rows: ${GRID.rows},
  /** Height of byte value 0 above sea level (m), and meters per step. */
  base: ${GRID_BASE}, step: 0.1,
  /** One byte a node, row by row, base64. */
  // prettier-ignore
  data: [
${rows64(bytes)}
  ].join(''),
};

/**
 * Where the grass is left long or brush stands, on a ${MOWN.cell} m grid laid out as the ground's. Under a
 * tree's crown, where the lidar cannot see the ground, a node takes the answer of the nearest open ground.
 */
export const SURVEY_UNMOWN = {
  x0: ${MOWN.x0}, z0: ${MOWN.z0}, cell: ${MOWN.cell}, cols: ${MOWN.cols}, rows: ${MOWN.rows},
  /** Runs, row by row, base64: each byte is up to 128 nodes alike, unmown if its top bit is set, the rest the count less one. */
  // prettier-ignore
  data: [
${rows64(unmown)}
  ].join(''),
};

/** Mapped lines and outlines, each a list of runs of [x, z] points. */
// prettier-ignore
export const SURVEY_LINES: Record<${names}, [number, number][][]> = {
${lineRows.join('\n')}
};
`;
}

/* ── Check map ── */

/**
 * Two pixels a meter over the course: shaded ground (blue low, tan high), canopy in green, crowns
 * ringed by species, mapped lines, and each hole's line with its number at the tee.
 */
function drawMap(file, { canopy, elev, trees, lines, cover }) {
  const PPM = 2;
  const win = { x0: -290, z0: -350, x1: 400, z1: 220 };
  const img = makeImage(Math.round((win.x1 - win.x0) * PPM), Math.round((win.z1 - win.z0) * PPM));
  const toPx = ([x, z]) => [(x - win.x0) * PPM, (z - win.z0) * PPM];
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const lx = win.x0 + (x + 0.5) / PPM;
      const lz = win.z0 + (y + 0.5) / PPM;
      const slopeX = (elev(lx + 1, lz) - elev(lx - 1, lz)) / 2;
      const slopeZ = (elev(lx, lz + 1) - elev(lx, lz - 1)) / 2;
      const shade = Math.max(0, Math.min(1, 0.55 + 2.2 * (-slopeX * 0.7 - slopeZ * 0.7)));
      const t = Math.max(0, Math.min(1, (elev(lx, lz) - 20) / 11));
      const leaf = Math.max(0, Math.min(1, canopy(lx, lz) / 35));
      const o = (y * img.w + x) * 3;
      img.rgb[o] = Math.round(255 * shade * (0.35 + 0.5 * t) * (1 - 0.75 * leaf));
      img.rgb[o + 1] = Math.round(255 * shade * (0.5 + 0.3 * t) * (1 - 0.25 * leaf));
      img.rgb[o + 2] = Math.round(255 * shade * (0.8 - 0.5 * t) * (1 - 0.75 * leaf));
      // Unmown ground: long grass hatched pale, brush hatched red.
      const k = cover.classAt(lx, lz);
      if (k > 0 && (x + y) % 6 < 2) dot(img, x, y, k === 2 ? [255, 90, 60] : [255, 255, 200], 0.55);
    }
  }
  const stroke = (runs, color, thick = 1) => {
    for (const run of runs) {
      const p = run.map(toPx);
      for (let i = 1; i < p.length; i++) line(img, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1], color, thick, 0.9);
    }
  };
  for (const k of ['road', 'loop', 'spur', 'north']) stroke(lines[k], [255, 120, 40]);
  stroke(lines.bike, [255, 0, 255]);
  stroke(lines.trail, [200, 200, 200]);
  stroke([...lines.parking, ...lines.shelter], [255, 200, 200]);
  stroke([...lines.missionCreek, ...lines.champoegCreek], [0, 230, 255], 2);
  const SPECIES_COLOR = [[255, 220, 0], [255, 60, 60], [255, 150, 0], [190, 255, 120], [255, 255, 255]];
  for (const [x, z, , r, sp] of trees) {
    const [u, v] = toPx([x, z]);
    if (sp >= 5) circle(img, u, v, sp === 6 ? 2 : 1, [150, 255, 150], 0.9, true);
    else circle(img, u, v, r * PPM, SPECIES_COLOR[sp], 0.9);
  }
  for (const h of HOLES) {
    const p = h.pts.map(toPx);
    for (let i = 1; i < p.length; i++) line(img, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1], [255, 255, 255], 1, 0.8);
    circle(img, p[0][0], p[0][1], 3, [0, 200, 255], 1, true);
    circle(img, p.at(-1)[0], p.at(-1)[1], 3, [255, 60, 60], 1, true);
    label(img, p[0][0] + 5, p[0][1] - 5, h.n, [255, 255, 255], 2);
  }
  writePng(file, img);
  console.log('map', file);
}

/* ── Main ── */

await fetchSources(flag('--force'));
const out = resolve(option('--out') ?? DEFAULT_OUT);
const mapFile = option('--map');
const src = build(mapFile ? resolve(mapFile) : undefined);
if (flag('--check')) {
  const same = fs.existsSync(out) && fs.readFileSync(out, 'utf8') === src;
  console.log(same ? `${out} matches` : `${out} differs from what the sources give now`);
  process.exitCode = same ? 0 : 1;
} else {
  fs.writeFileSync(out, src);
  console.log(`wrote ${out} (${(src.length / 1024).toFixed(0)} kB)`);
}
