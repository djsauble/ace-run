/**
 * Headless bot rounds and the balance tables of DESIGN §19.
 *
 *   npx tsx tools/playtest.ts [options]
 *
 * --course <id|all>          a course, a comma list, or all five (default all)
 * --holes <spec>             1-18, 1-9, 10-18, or a list like 2,5,7-9 (default all)
 * --difficulty <id|all>      rookie, amateur, pro, tour (default amateur)
 * --persona <id|all>         novice, casual, skilled, expert (default casual)
 * --golfer <id|all>          any golfer, friends included, or all eight roster golfers (default bo)
 * --mechanic <m>             threeClick, analog, or both (default threeClick)
 * --wind <preset|default>    calm, breezy, windy, gusty, or the course's own (default)
 * --rounds N                 rounds per cell (default 20)
 * --seed N                   base seed (default 1). Round r uses the same seed in every cell.
 * --suite targets|scores|core  targets: every cell the §19 targets need (60). scores: Bo, 3-click, default wind (30).
 *                            core: scores plus the other-wind cells (33). Each prints the targets
 * --targets                  print each §19 target beside the measured value
 * --holes-table              print the per-hole table for every cell (default when one cell runs)
 * --json <file>              write cell stats and round summaries as JSON
 * --throws                   with --json, include every throw
 * --workers N                worker threads (default: cores minus one)
 * --quiet                    no progress lines
 * --tune <json|@file>        try numbers without editing files: deep-merged into TUNING in every worker.
 *                            A `difficulty` key merges into DIFFICULTIES, e.g. '{"difficulty":{"amateur":{"noiseScale":0.8}}}'
 */
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { aggregate, type CellSpec, type CellStats, cellKey, evaluateTargets, targetSuite } from '../src/ai/balance';
import { type RoundReport, simulateRound } from '../src/ai/harness';
import { PLAYER_COLORS } from '../src/core/constants';
import { hashSeed } from '../src/core/rng';
import type { BotPersona, DifficultyId, RoundConfig, SwingMechanic, WindPresetId } from '../src/core/types';
import { COURSES, courseById } from '../src/courses';
import { DIFFICULTIES } from '../src/data/difficulty';
import { GOLFERS, ROSTER } from '../src/data/golfers';
import { TUNING } from '../src/tuning';

// Above main(): main runs at module load, so a later const would still be in its dead zone.
const HELP = `usage: npx tsx tools/playtest.ts [--course id|all] [--holes 1-18] [--difficulty id|all] [--persona id|all]
  [--golfer id|all] [--mechanic threeClick|analog|both] [--wind preset|default] [--rounds N] [--seed N]
  [--suite targets|scores|core] [--targets] [--holes-table] [--json file] [--throws] [--workers N] [--quiet] [--tune json|@file]`;

/** Merge plain objects key by key; numbers, strings, and arrays replace. */
function mergeInto(dst: Record<string, unknown>, src: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(src)) {
    const d = dst[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && d && typeof d === 'object' && !Array.isArray(d)) {
      mergeInto(d as Record<string, unknown>, v as Record<string, unknown>);
    } else dst[k] = v;
  }
}

/** Apply a --tune override to this thread's TUNING and DIFFICULTIES. */
function applyTune(spec: string | null): void {
  if (!spec) return;
  const text = spec.startsWith('@') ? readFileSync(spec.slice(1), 'utf8') : spec;
  const { difficulty, ...tuning } = JSON.parse(text) as Record<string, unknown>;
  mergeInto(TUNING as unknown as Record<string, unknown>, tuning);
  if (difficulty) mergeInto(DIFFICULTIES as unknown as Record<string, unknown>, difficulty as Record<string, unknown>);
}

interface Job {
  id: number;
  cell: number;
  spec: CellSpec;
  round: number;
  seed: number;
}

interface Done {
  id: number;
  cell: number;
  report: RoundReport;
  error?: string;
}

/* ───────────────────────────── Worker ───────────────────────────── */

function configFor(spec: CellSpec, seed: number): RoundConfig {
  const course = courseById(spec.course);
  return {
    courseId: spec.course,
    holes: spec.holes,
    mode: 'stroke',
    players: [{ name: 'Bot', golferId: spec.golfer, device: 'kbm', swing: spec.mechanic, difficulty: spec.difficulty, tee: 'pro', color: PLAYER_COLORS[0] }],
    wind: spec.wind === 'default' ? course.defaultWind : spec.wind,
    timeOfDay: course.defaultTime,
    gimmeM: 3,
    maxOverPar: 4,
    seed,
  };
}

function runJob(job: Job): Done {
  const report = simulateRound(configFor(job.spec, job.seed), [job.spec.persona], job.seed);
  return { id: job.id, cell: job.cell, report };
}

if (!isMainThread) {
  applyTune((workerData as { tune?: string | null } | null)?.tune ?? null);
  parentPort!.on('message', (job: Job | null) => {
    if (job === null) {
      process.exit(0);
    }
    try {
      parentPort!.postMessage(runJob(job));
    } catch (e) {
      parentPort!.postMessage({ id: job.id, cell: job.cell, report: null, error: e instanceof Error ? `${e.message}\n${e.stack}` : String(e) });
    }
  });
} else {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

/* ───────────────────────────── Arguments ───────────────────────────── */

interface Args {
  course: string;
  holes: string;
  difficulty: string;
  persona: string;
  golfer: string;
  mechanic: string;
  wind: string;
  rounds: number;
  seed: number;
  suite: string | null;
  targets: boolean;
  holesTable: boolean;
  json: string | null;
  throws: boolean;
  workers: number;
  quiet: boolean;
  tune: string | null;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    course: 'all', holes: 'all', difficulty: 'amateur', persona: 'casual', golfer: 'bo', mechanic: 'threeClick', wind: 'default',
    rounds: 20, seed: 1, suite: null, targets: false, holesTable: false, json: null, throws: false,
    workers: Math.max(1, (os.availableParallelism?.() ?? os.cpus().length) - 1), quiet: false, tune: null,
  };
  for (let i = 0; i < argv.length; i++) {
    let k = argv[i];
    let v: string | undefined;
    const eq = k.indexOf('=');
    if (k.startsWith('--') && eq > 0) {
      v = k.slice(eq + 1);
      k = k.slice(0, eq);
    }
    const val = () => v ?? argv[++i];
    switch (k) {
      case '--course': a.course = val(); break;
      case '--holes': a.holes = val(); break;
      case '--difficulty': a.difficulty = val(); break;
      case '--persona': a.persona = val(); break;
      case '--golfer': a.golfer = val(); break;
      case '--mechanic': a.mechanic = val(); break;
      case '--wind': a.wind = val(); break;
      case '--rounds': a.rounds = Math.max(1, Math.round(Number(val()))); break;
      case '--seed': a.seed = Math.round(Number(val())); break;
      case '--suite': a.suite = val(); break;
      case '--targets': a.targets = true; break;
      case '--holes-table': a.holesTable = true; break;
      case '--json': a.json = val(); break;
      case '--throws': a.throws = true; break;
      case '--workers': a.workers = Math.max(1, Math.round(Number(val()))); break;
      case '--quiet': a.quiet = true; break;
      case '--tune': a.tune = val(); break;
      case '--help': case '-h':
        console.log(HELP);
        process.exit(0);
        break;
      default:
        console.error(`unknown argument: ${argv[i]}\n${HELP}`);
        process.exit(2);
    }
  }
  return a;
}

function parseHoles(spec: string): number[] {
  const s = spec.trim().toLowerCase();
  if (s === 'all' || s === '') return range(1, 18);
  if (s === 'front') return range(1, 9);
  if (s === 'back') return range(10, 18);
  const out: number[] = [];
  for (const part of s.split(',')) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`bad --holes: ${spec}`);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let h = a; h <= b; h++) if (h >= 1 && h <= 18 && !out.includes(h)) out.push(h);
  }
  return out;
}

function range(a: number, b: number): number[] {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

function pick<T extends string>(v: string, all: readonly T[], what: string): T[] {
  if (v === 'all') return [...all];
  const list = v.split(',') as T[];
  for (const x of list) if (!all.includes(x)) throw new Error(`unknown ${what}: ${x}. Known: ${all.join(', ')}`);
  return list;
}

function cellsFor(a: Args): CellSpec[] {
  if (a.suite) {
    // 'scores' is Bo on 3-click in each course's own wind: the score bands, the course bands, and the ladder.
    // 'core' adds the wind cells.
    if (a.suite === 'scores') return targetSuite().filter((c) => c.golfer === 'bo' && c.mechanic === 'threeClick' && c.wind === 'default');
    if (a.suite === 'core') return targetSuite().filter((c) => c.golfer === 'bo' && c.mechanic === 'threeClick');
    if (a.suite !== 'targets') throw new Error(`unknown suite: ${a.suite}`);
    return targetSuite();
  }
  const holes = parseHoles(a.holes);
  const courses = pick(a.course, COURSES.map((c) => c.id), 'course');
  const diffs = pick<DifficultyId>(a.difficulty, ['rookie', 'amateur', 'pro', 'tour'], 'difficulty');
  const personas = pick<BotPersona['id']>(a.persona, ['novice', 'casual', 'skilled', 'expert'], 'persona');
  // 'all' stays the eight the §19 golfer targets compare; friends are tuned one at a time by id.
  const golfers = a.golfer === 'all' ? ROSTER.map((g) => g.id) : pick(a.golfer, GOLFERS.map((g) => g.id), 'golfer');
  const mechs: SwingMechanic[] = a.mechanic === 'both' ? ['threeClick', 'analog'] : pick<SwingMechanic>(a.mechanic, ['threeClick', 'analog'], 'mechanic');
  const winds = pick<WindPresetId | 'default'>(a.wind, ['default', 'calm', 'breezy', 'windy', 'gusty'], 'wind');
  const out: CellSpec[] = [];
  for (const course of courses) for (const difficulty of diffs) for (const persona of personas) for (const golfer of golfers)
    for (const mechanic of mechs) for (const wind of winds) out.push({ course, holes, difficulty, persona, golfer, mechanic, wind });
  return out;
}

/* ───────────────────────────── Main ───────────────────────────── */

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  applyTune(args.tune);
  const cells = cellsFor(args);
  const jobs: Job[] = [];
  for (let r = 0; r < args.rounds; r++) {
    // Common random numbers: round r has the same wind day and bot draws in every cell.
    const seed = hashSeed(args.seed, 'round', r);
    cells.forEach((spec, cell) => jobs.push({ id: jobs.length, cell, spec, round: r, seed }));
  }
  const nWorkers = Math.min(args.workers, jobs.length);
  const log = (s: string) => { if (!args.quiet) console.log(s); };
  log(`Ace Run playtest: ${cells.length} cell${cells.length === 1 ? '' : 's'} x ${args.rounds} rounds = ${jobs.length} rounds on ${nWorkers} worker${nWorkers === 1 ? '' : 's'}, seed ${args.seed}.`);

  const t0 = performance.now();
  // Each round goes to its round's slot, not the end of a list: sums then run in seed order however
  // the workers finish, so a cell's means match to the last bit on any worker count.
  const slots: (RoundReport | undefined)[][] = cells.map(() => []);
  const errors: string[] = [];
  let next = 0;
  let done = 0;
  let lastPct = -1;
  // A round that runs long is worth knowing about: name it while it runs.
  const running = new Map<number, { job: Job; at: number; warned: boolean }>();
  const watch = setInterval(() => {
    for (const r of running.values()) {
      const s = (performance.now() - r.at) / 1000;
      if (s > 300 && !r.warned) {
        r.warned = true;
        console.error(`  slow round: ${cellKey(r.job.spec)} round ${r.job.round} seed ${r.job.seed}, ${s.toFixed(0)} s and counting`);
      }
    }
  }, 5000);
  await new Promise<void>((resolve) => {
    if (jobs.length === 0) resolve();
    let alive = nWorkers;
    for (let w = 0; w < nWorkers; w++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: { tune: args.tune } });
      const feed = () => {
        const job = next < jobs.length ? jobs[next++] : null;
        if (job) running.set(w, { job, at: performance.now(), warned: false });
        else running.delete(w);
        worker.postMessage(job);
      };
      worker.on('message', (m: Done) => {
        done++;
        if (m.error || !m.report) errors.push(m.error ?? 'no report');
        else slots[m.cell][jobs[m.id].round] = m.report;
        const p = Math.floor((10 * done) / jobs.length);
        if (p !== lastPct) {
          lastPct = p;
          const s = (performance.now() - t0) / 1000;
          log(`  ${done}/${jobs.length} rounds, ${s.toFixed(1)} s, ${(done / s).toFixed(2)} rounds/s`);
        }
        feed();
      });
      worker.on('error', (e) => errors.push(String(e)));
      worker.on('exit', () => {
        alive--;
        if (alive === 0) resolve();
      });
      feed();
    }
  });
  clearInterval(watch);
  const wall = (performance.now() - t0) / 1000;
  const reports = slots.map((s) => s.filter((r): r is RoundReport => r !== undefined));
  if (errors.length) {
    console.error(`${errors.length} round(s) failed. First:\n${errors[0]}`);
  }

  const stats = cells.map((spec, i) => aggregate(spec, reports[i]));
  console.log('');
  console.log(`Ran ${done} rounds in ${wall.toFixed(1)} s on ${nWorkers} workers: ${(done / wall).toFixed(2)} rounds per second.`);
  printSummary(stats);
  if (args.holesTable || cells.length === 1 || (!args.suite && cells.length <= 6)) for (const c of stats) printHoles(c);
  printCaddieFlags(cells, reports);
  if (args.targets || args.suite) printTargets(stats);

  if (args.json) {
    const out = {
      args,
      wallSeconds: wall,
      roundsPerSecond: done / wall,
      cells: stats,
      rounds: cells.map((spec, i) => ({
        cell: cellKey(spec),
        reports: reports[i].map((r) => ({
          seed: r.seed, elapsedMs: r.elapsedMs, pars: r.pars, holes: r.holes,
          players: r.players.map((p) => ({ ...p, throws: args.throws ? p.throws : undefined })),
        })),
      })),
    };
    writeFileSync(args.json, JSON.stringify(out, null, 1));
    console.log(`Wrote ${args.json}.`);
  }
  if (errors.length) process.exit(1);
}

/* ───────────────────────────── Tables ───────────────────────────── */

const pad = (s: string | number, n: number) => String(s).padStart(n);
const padR = (s: string | number, n: number) => String(s).padEnd(n);
const fmtPar = (v: number) => (Math.abs(v) < 0.05 ? 'E' : `${v > 0 ? '+' : '-'}${Math.abs(v).toFixed(1)}`);
const pct = (a: number, b: number) => (b > 0 ? `${((100 * a) / b).toFixed(0)}%` : '-');

function printSummary(stats: CellStats[]): void {
  console.log('');
  console.log('Summary: score to par (mean and spread), fairway hits, putting, OB, drives, and blowups (par +4 or worse).');
  console.log('Caddie and putt columns: mean and worst milliseconds per throw, swing included.');
  const head = [
    padR('course', 16), padR('diff', 8), padR('persona', 8), padR('golfer', 7), padR('mech', 10), padR('wind', 7),
    pad('n', 4), pad('toPar', 7), pad('sd', 5), pad('FW', 5), pad('C1X', 5), pad('C2', 5), pad('<3.3', 9),
    pad('OB/18', 6), pad('drive', 6), pad('tee', 5), pad('blow', 6), pad('trees', 6), pad('ms/rd', 7),
    pad('caddie', 11), pad('putt', 9),
  ].join(' ');
  console.log(head);
  console.log('-'.repeat(head.length));
  for (const c of stats) {
    console.log([
      padR(c.spec.course, 16), padR(c.spec.difficulty, 8), padR(c.spec.persona, 8), padR(c.spec.golfer, 7), padR(c.spec.mechanic, 10),
      padR(c.wind, 7), pad(c.rounds, 4), pad(fmtPar(c.toParMean), 7), pad(c.toParSd.toFixed(1), 5),
      pad(pct(c.fairwayHits, c.fairwayTries), 5), pad(pct(c.c1xMakes, c.c1xTries), 5), pad(pct(c.c2Makes, c.c2Tries), 5),
      pad(`${pct(c.in33Makes, c.in33Tries)}/${c.in33Tries}`, 9), pad(c.obPerRound.toFixed(2), 6), pad(c.driveMean.toFixed(0), 6),
      pad(c.teeShotMean.toFixed(0), 5), pad(`${(100 * c.blowupRate).toFixed(1)}%`, 6), pad(c.treeHitsPerRound.toFixed(1), 6),
      pad(c.msPerRound.toFixed(0), 7), pad(`${c.caddieMeanMs.toFixed(0)}/${c.caddieMaxMs.toFixed(0)}`, 11),
      pad(`${c.puttMeanMs.toFixed(0)}/${c.puttMaxMs.toFixed(0)}`, 9),
    ].join(' '));
  }
}

function printHoles(c: CellStats): void {
  console.log('');
  console.log(`Per hole: ${c.spec.course}, ${c.spec.difficulty}, ${c.spec.persona}, ${c.spec.golfer}, ${c.spec.mechanic}, ${c.wind} (${c.rounds} rounds)`);
  const w = 6;
  console.log(padR('hole', 6) + c.holes.map((h) => pad(h, w)).join(''));
  console.log(padR('par', 6) + c.pars.map((p) => pad(p, w)).join(''));
  console.log(padR('mean', 6) + c.holeMeans.map((m) => pad(m.toFixed(2), w)).join(''));
  console.log(padR('+/-', 6) + c.holeMeans.map((m, k) => pad(fmtPar(m - c.pars[k]), w)).join(''));
}

/**
 * Holes where the caddie itself looks at fault: its own perfect preview ended OB or wet, met a
 * trunk, or flew through crowns; or the bot three-putted from inside circle 1.
 */
function printCaddieFlags(cells: CellSpec[], reports: RoundReport[][]): void {
  type Flag = { ob: number; trunk: number; crowns: number; threePutt: number; n: number; rounds: number };
  const flags = new Map<string, Flag>();
  cells.forEach((spec, i) => {
    for (const r of reports[i]) {
      for (const p of r.players) {
        const byHole = new Map<number, typeof p.throws>();
        for (const t of p.throws) {
          const key = `${spec.course} ${t.hole}`;
          let f = flags.get(key);
          if (!f) flags.set(key, (f = { ob: 0, trunk: 0, crowns: 0, threePutt: 0, n: 0, rounds: 0 }));
          f.n++;
          if (t.planOb) f.ob++;
          if (t.planBlocked) f.trunk++;
          if (t.planCanopy > 0.5) f.crowns++;
          const list = byHole.get(t.hole) ?? [];
          list.push(t);
          byHole.set(t.hole, list);
        }
        for (const [hole, list] of byHole) {
          const f = flags.get(`${spec.course} ${hole}`)!;
          f.rounds++;
          const close = list.findIndex((t) => !t.onTee && t.distanceToBasket <= 10);
          if (close >= 0 && list.length - close >= 3) f.threePutt++;
        }
      }
    }
  });
  const score = (f: Flag) => f.ob * 3 + f.trunk * 2 + f.crowns + f.threePutt * 2;
  const rows = [...flags.entries()].filter(([, f]) => score(f) > 0).sort((a, b) => score(b[1]) - score(a[1])).slice(0, 15);
  console.log('');
  if (rows.length === 0) {
    console.log('Caddie watch: no planned OB, no planned trunk hits, no lines through crowns, no three-putts from circle 1.');
    return;
  }
  console.log('Caddie watch: plans whose own perfect preview went OB or wet, met a trunk, or crossed crowns (strike chance over 50%),');
  console.log('and three-putts from inside 10 m. Counts are throws (three-putts are holes) over all rounds.');
  console.log(`${padR('hole', 20)}${pad('planOB', 8)}${pad('trunk', 7)}${pad('crowns', 8)}${pad('3-putt', 8)}${pad('throws', 8)}${pad('rounds', 8)}`);
  for (const [k, f] of rows) console.log(`${padR(k, 20)}${pad(f.ob, 8)}${pad(f.trunk, 7)}${pad(f.crowns, 8)}${pad(f.threePutt, 8)}${pad(f.n, 8)}${pad(f.rounds, 8)}`);
}

function printTargets(stats: CellStats[]): void {
  const rows = evaluateTargets(stats);
  console.log('');
  console.log('Targets (DESIGN §19)');
  const w = Math.max(...rows.map((r) => r.name.length));
  const mw = Math.min(60, Math.max(...rows.map((r) => r.measured.length)));
  console.log(`${padR('', 10)}${padR('target', w + 2)}${padR('want', 22)}${padR('measured', mw + 2)}result`);
  for (const r of rows) {
    console.log(`${padR(r.group, 10)}${padR(r.name, w + 2)}${padR(r.want, 22)}${padR(r.measured, mw + 2)}${r.status}`);
  }
  const pass = rows.filter((r) => r.status === 'PASS').length;
  const fail = rows.filter((r) => r.status === 'FAIL').length;
  console.log(`${pass} pass, ${fail} fail, ${rows.length - pass - fail} not run.`);
}
