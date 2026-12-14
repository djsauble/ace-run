/**
 * Balance tables (DESIGN §19): roll bot rounds up into per-cell stats and check them against the
 * targets. Pure, so the playtest tool and tests share it.
 */
import type { BotPersona, DifficultyId, SwingMechanic, ThemeId, WindPresetId } from '../core/types';
import { courseById } from '../courses';
import { ROSTER } from '../data/golfers';
import type { RoundReport } from './harness';

export interface CellSpec {
  course: string;
  /** Hole numbers, in play order. */
  holes: number[];
  difficulty: DifficultyId;
  persona: BotPersona['id'];
  golfer: string;
  mechanic: SwingMechanic;
  /** A preset, or 'default' for the course's own wind. */
  wind: WindPresetId | 'default';
}

export function cellKey(c: CellSpec): string {
  return `${c.course}|${c.holes.join(',')}|${c.difficulty}|${c.persona}|${c.golfer}|${c.mechanic}|${c.wind}`;
}

export interface CellStats {
  spec: CellSpec;
  theme: ThemeId;
  /** The wind preset actually played. */
  wind: WindPresetId;
  rounds: number;
  toParMean: number;
  toParSd: number;
  holes: number[];
  pars: number[];
  holeMeans: number[];
  fairwayHits: number;
  fairwayTries: number;
  c1xMakes: number;
  c1xTries: number;
  c2Makes: number;
  c2Tries: number;
  /** Putts from inside 3.3 m that were thrown (gimmes are not thrown). */
  in33Makes: number;
  in33Tries: number;
  obPerRound: number;
  treeHitsPerRound: number;
  /** Mean over rounds of the round's longest throw and longest holed putt (m), as the results screen shows them. */
  longestThrowMean: number;
  longestPuttMean: number;
  /** Mean tee shot on par 4s and 5s, and on every hole (m). */
  driveMean: number;
  teeShotMean: number;
  blowupRate: number;
  throwsPerRound: number;
  scrambles: number;
  scrambleTries: number;
  c1InReg: number;
  birdiesPerRound: number;
  cappedHoles: number;
  /** Mean wall time per round (ms). */
  msPerRound: number;
  /** Caddie time per throw (ms): mean, and the worst, for full throws and for putts. */
  caddieMeanMs: number;
  caddieMaxMs: number;
  puttMeanMs: number;
  puttMaxMs: number;
}

export function aggregate(spec: CellSpec, reports: RoundReport[]): CellStats {
  const course = courseById(spec.course);
  const wind = spec.wind === 'default' ? course.defaultWind : spec.wind;
  const n = Math.max(1, reports.length);
  const holes = spec.holes;
  const pars = holes.map((h) => course.holes.find((d) => d.number === h)?.par ?? 3);
  const holeSums = holes.map(() => 0);
  const toPars: number[] = [];
  const c: CellStats = {
    spec, theme: course.theme, wind, rounds: reports.length, toParMean: 0, toParSd: 0, holes, pars, holeMeans: [],
    fairwayHits: 0, fairwayTries: 0, c1xMakes: 0, c1xTries: 0, c2Makes: 0, c2Tries: 0, in33Makes: 0, in33Tries: 0,
    obPerRound: 0, treeHitsPerRound: 0, longestThrowMean: 0, longestPuttMean: 0, driveMean: 0, teeShotMean: 0, blowupRate: 0, throwsPerRound: 0,
    scrambles: 0, scrambleTries: 0, c1InReg: 0, birdiesPerRound: 0, cappedHoles: 0, msPerRound: 0,
    caddieMeanMs: 0, caddieMaxMs: 0, puttMeanMs: 0, puttMaxMs: 0,
  };
  let cSum = 0, cN = 0, pSum = 0, pN = 0;
  let drives = 0, driveN = 0, tees = 0, teeN = 0, blow = 0, ob = 0, trees = 0, throws = 0, birdies = 0, ms = 0, longT = 0, longP = 0;
  for (const r of reports) {
    ms += r.elapsedMs / Math.max(1, r.players.length);
    for (const p of r.players) {
      toPars.push(p.toPar);
      p.scores.forEach((s, k) => { holeSums[k] += s; });
      const s = p.stats;
      c.fairwayHits += s.fairwayHits;
      c.fairwayTries += s.fairwayTries;
      c.c1xMakes += s.c1xMakes;
      c.c1xTries += s.c1xTries;
      c.c2Makes += s.c2Makes;
      c.c2Tries += s.c2Tries;
      c.scrambles += s.scrambles;
      c.scrambleTries += s.scrambleTries;
      c.c1InReg += s.c1InReg;
      ob += s.obCount;
      trees += s.treeHits;
      longT += s.longestThrowM;
      longP += s.longestPuttM;
      throws += s.throws;
      birdies += s.birdiesOrBetter;
      blow += p.blowups;
      c.cappedHoles += p.capped.length;
      p.drives.forEach((d, k) => {
        if (d <= 0) return;
        tees += d;
        teeN++;
        if (pars[k] >= 4) {
          drives += d;
          driveN++;
        }
      });
      for (const t of p.throws) {
        if (t.shot === 'putt') {
          pSum += t.caddieMs;
          pN++;
          c.puttMaxMs = Math.max(c.puttMaxMs, t.caddieMs);
        } else {
          cSum += t.caddieMs;
          cN++;
          c.caddieMaxMs = Math.max(c.caddieMaxMs, t.caddieMs);
        }
        if (!t.onTee && t.distanceToBasket <= 3.3) {
          c.in33Tries++;
          if (t.result === 'holed') c.in33Makes++;
        }
      }
    }
  }
  const players = Math.max(1, toPars.length);
  c.toParMean = toPars.reduce((a, b) => a + b, 0) / players;
  c.toParSd = Math.sqrt(toPars.reduce((a, b) => a + (b - c.toParMean) ** 2, 0) / Math.max(1, players - 1));
  c.holeMeans = holeSums.map((s) => s / players);
  c.obPerRound = (ob / players) * (18 / Math.max(1, holes.length));
  c.treeHitsPerRound = trees / players;
  c.longestThrowMean = longT / players;
  c.longestPuttMean = longP / players;
  c.driveMean = driveN ? drives / driveN : 0;
  c.teeShotMean = teeN ? tees / teeN : 0;
  c.blowupRate = blow / (players * Math.max(1, holes.length));
  c.throwsPerRound = throws / players;
  c.birdiesPerRound = birdies / players;
  c.msPerRound = ms / n;
  c.caddieMeanMs = cN ? cSum / cN : 0;
  c.puttMeanMs = pN ? pSum / pN : 0;
  return c;
}

/* ───────────────────────────── Targets ───────────────────────────── */

export interface TargetRow {
  group: string;
  name: string;
  want: string;
  measured: string;
  status: 'PASS' | 'FAIL' | 'n/a';
}

const COURSE_IDS = ['saltgrass-links', 'cedar-hollow', 'copper-mesa'];
const FULL = Array.from({ length: 18 }, (_, i) => i + 1);

function isDefaultWind(c: CellStats): boolean {
  return c.spec.wind === 'default' || c.wind === courseById(c.spec.course).defaultWind;
}

function full(c: CellStats): boolean {
  return c.holes.length === 18 && c.holes.every((h, i) => h === FULL[i]);
}

type Pick = Partial<Pick2>;
interface Pick2 { course: string; difficulty: DifficultyId; persona: BotPersona['id']; golfer: string; mechanic: SwingMechanic; wind: 'default' | WindPresetId }

function find(cells: CellStats[], q: Pick): CellStats[] {
  return cells.filter((c) => full(c)
    && (q.course === undefined || c.spec.course === q.course)
    && (q.difficulty === undefined || c.spec.difficulty === q.difficulty)
    && (q.persona === undefined || c.spec.persona === q.persona)
    && (q.golfer === undefined || c.spec.golfer === q.golfer)
    && (q.mechanic === undefined || c.spec.mechanic === q.mechanic)
    && (q.wind === undefined || (q.wind === 'default' ? isDefaultWind(c) : c.wind === q.wind)));
}

/** The one cell per course for a query, or null unless all three courses ran. */
function perCourse(cells: CellStats[], q: Pick): CellStats[] | null {
  const out: CellStats[] = [];
  for (const id of COURSE_IDS) {
    const f = find(cells, { ...q, course: id });
    if (f.length === 0) return null;
    out.push(f[0]);
  }
  return out;
}

const fmtPar = (v: number) => (Math.abs(v) < 0.05 ? 'E' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`);
const pct = (a: number, b: number) => (b > 0 ? (100 * a) / b : NaN);
const fmtPct = (v: number) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : '–');
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

function row(group: string, name: string, want: string, value: number | null, ok: (v: number) => boolean, fmt: (v: number) => string): TargetRow {
  if (value === null || !Number.isFinite(value)) return { group, name, want, measured: 'not run', status: 'n/a' };
  return { group, name, want, measured: fmt(value), status: ok(value) ? 'PASS' : 'FAIL' };
}

export function evaluateTargets(cells: CellStats[]): TargetRow[] {
  const out: TargetRow[] = [];
  const base = { golfer: 'bo', mechanic: 'threeClick' as const, wind: 'default' as const };

  const scoreRows: [DifficultyId, BotPersona['id'], number, number][] = [
    ['rookie', 'novice', -2, 6], ['rookie', 'casual', -8, -1], ['amateur', 'novice', 6, 16], ['amateur', 'casual', -1, 7],
    ['amateur', 'skilled', -9, -2], ['pro', 'skilled', -4, 4], ['pro', 'expert', -10, -3], ['tour', 'expert', -5, 3],
  ];
  for (const [d, p, lo, hi] of scoreRows) {
    const cs = perCourse(cells, { ...base, difficulty: d, persona: p });
    const v = cs ? mean(cs.map((c) => c.toParMean)) : null;
    out.push(row('Score', `${cap(d)}, ${p}: mean to par, three courses`, `${fmtPar(lo)} to ${fmtPar(hi)}`, v, (x) => x >= lo && x <= hi, fmtPar));
  }

  const ac = { ...base, difficulty: 'amateur' as const, persona: 'casual' as const };
  const acCells = find(cells, ac);
  {
    let worst = -Infinity;
    let where = '';
    for (const c of acCells) {
      c.holeMeans.forEach((m, k) => {
        const over = m - c.pars[k];
        if (over > worst) {
          worst = over;
          where = `${short(c.spec.course)} ${c.holes[k]}`;
        }
      });
    }
    out.push(row('Holes', 'Amateur casual: worst hole mean over par', 'par +1.0 or better', acCells.length ? worst : null, (x) => x <= 1, (x) => `${fmtPar(x)} (${where})`));
    const blow = acCells.length ? mean(acCells.map((c) => c.blowupRate)) * 100 : null;
    out.push(row('Holes', 'Amateur casual: holes at par +4 or worse', 'under 3%', blow, (x) => x < 3, (x) => `${x.toFixed(2)}%`));
  }

  {
    const sum = (f: (c: CellStats) => number) => acCells.reduce((a, c) => a + f(c), 0);
    const has = acCells.length > 0;
    out.push(row('Putting', 'Amateur casual: inside 3.3 m', '97% or better', has && sum((c) => c.in33Tries) > 0 ? pct(sum((c) => c.in33Makes), sum((c) => c.in33Tries)) : null, (x) => x >= 97, (x) => `${fmtPct(x)} of ${sum((c) => c.in33Tries)}`));
    out.push(row('Putting', 'Amateur casual: C1X (3.3–10 m)', '65% to 80%', has ? pct(sum((c) => c.c1xMakes), sum((c) => c.c1xTries)) : null, (x) => x >= 65 && x <= 80, fmtPct));
    out.push(row('Putting', 'Amateur casual: C2 (10–20 m)', '18% to 35%', has ? pct(sum((c) => c.c2Makes), sum((c) => c.c2Tries)) : null, (x) => x >= 18 && x <= 35, fmtPct));
  }

  const fw: Record<ThemeId, [number, number]> = { forest: [45, 65], links: [60, 80], desert: [55, 75], urban: [65, 90], highlands: [40, 65] };
  const obMax: Record<ThemeId, number> = { forest: 1.0, links: 2.0, desert: 1.5, urban: 1.0, highlands: 2.5 };
  for (const theme of ['forest', 'links', 'desert'] as ThemeId[]) {
    const cs = acCells.filter((c) => c.theme === theme);
    const [lo, hi] = fw[theme];
    const v = cs.length ? pct(cs.reduce((a, c) => a + c.fairwayHits, 0), cs.reduce((a, c) => a + c.fairwayTries, 0)) : null;
    out.push(row('Driving', `Amateur casual: fairway hits, ${theme}`, `${lo}% to ${hi}%`, v, (x) => x >= lo && x <= hi, fmtPct));
  }
  for (const theme of ['forest', 'links', 'desert'] as ThemeId[]) {
    const cs = acCells.filter((c) => c.theme === theme);
    const v = cs.length ? mean(cs.map((c) => c.obPerRound)) : null;
    out.push(row('OB', `Amateur casual: OB per 18, ${theme}`, `${obMax[theme].toFixed(1)} or less`, v, (x) => x <= obMax[theme], (x) => x.toFixed(2)));
  }

  // Golfers: skilled on Amateur, every roster golfer over all three courses.
  {
    const per = ROSTER.map((g) => ({ g, cs: perCourse(cells, { golfer: g.id, difficulty: 'amateur', persona: 'skilled', mechanic: 'threeClick', wind: 'default' }) }));
    if (per.every((p) => p.cs)) {
      const means = per.map((p) => mean(p.cs!.map((c) => c.toParMean)));
      const roster = mean(means);
      const worst = Math.max(...means.map((m) => Math.abs(m - roster)));
      const who = per[means.findIndex((m) => Math.abs(m - roster) === worst)].g.id;
      out.push(row('Golfers', 'Skilled, Amateur: farthest golfer from the roster mean', 'within 1.5 strokes', worst, (x) => x <= 1.5, (x) => `${x.toFixed(2)} (${who})`));
      // The stats the results screen shows (aces aside: nearly always zero, so a tie would hand every golfer a lead).
      const statsOf = (cs: CellStats[]) => ({
        score: -mean(cs.map((c) => c.toParMean)),
        longestThrow: mean(cs.map((c) => c.longestThrowMean)),
        longestPutt: mean(cs.map((c) => c.longestPuttMean)),
        fewTrees: -mean(cs.map((c) => c.treeHitsPerRound)),
        fairway: pct(cs.reduce((a, c) => a + c.fairwayHits, 0), cs.reduce((a, c) => a + c.fairwayTries, 0)),
        c1x: pct(cs.reduce((a, c) => a + c.c1xMakes, 0), cs.reduce((a, c) => a + c.c1xTries, 0)),
        c2: pct(cs.reduce((a, c) => a + c.c2Makes, 0), cs.reduce((a, c) => a + c.c2Tries, 0)),
        lowOb: -mean(cs.map((c) => c.obPerRound)),
        scramble: pct(cs.reduce((a, c) => a + c.scrambles, 0), cs.reduce((a, c) => a + c.scrambleTries, 0)),
        c1Reg: mean(cs.map((c) => c.c1InReg / Math.max(1, c.rounds))),
        birdies: mean(cs.map((c) => c.birdiesPerRound)),
      });
      const table = per.map((p) => statsOf(p.cs!));
      const keys = Object.keys(table[0]) as (keyof ReturnType<typeof statsOf>)[];
      const leads = per.map(() => [] as string[]);
      for (const k of keys) {
        let best = -Infinity;
        table.forEach((t) => { if (t[k] > best) best = t[k]; });
        table.forEach((t, i) => { if (t[k] === best) leads[i].push(k); });
      }
      const without = per.filter((_, i) => leads[i].length === 0).map((p) => p.g.id);
      out.push({
        group: 'Golfers', name: 'Each golfer leads the roster in a stat', want: 'all eight',
        measured: without.length ? `none for ${without.join(', ')}` : per.map((p, i) => `${p.g.id}: ${leads[i].join('/')}`).join('; '),
        status: without.length ? 'FAIL' : 'PASS',
      });
    } else {
      out.push({ group: 'Golfers', name: 'Skilled, Amateur: farthest golfer from the roster mean', want: 'within 1.5 strokes', measured: 'not run', status: 'n/a' });
      out.push({ group: 'Golfers', name: 'Each golfer leads the roster in a stat', want: 'all eight', measured: 'not run', status: 'n/a' });
    }
  }

  // Mechanics: the same persona on both, Amateur, Bo.
  let anyMech = false;
  for (const persona of ['novice', 'casual', 'skilled', 'expert'] as const) {
    const a = perCourse(cells, { golfer: 'bo', difficulty: 'amateur', persona, mechanic: 'analog', wind: 'default' });
    const b = perCourse(cells, { golfer: 'bo', difficulty: 'amateur', persona, mechanic: 'threeClick', wind: 'default' });
    if (!a || !b) continue;
    anyMech = true;
    const d = mean(a.map((c) => c.toParMean)) - mean(b.map((c) => c.toParMean));
    out.push(row('Mechanics', `Amateur ${persona}: analog minus 3-click`, 'within 2 strokes', d, (x) => Math.abs(x) <= 2, (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}`));
  }
  if (!anyMech) out.push({ group: 'Mechanics', name: 'Analog minus 3-click, same persona', want: 'within 2 strokes', measured: 'not run', status: 'n/a' });

  // Wind: windy against the course's default, Amateur casual, Bo.
  const windRows: [string, string, (x: number) => boolean][] = [['saltgrass-links', '+2 to +6', (x) => x >= 2 && x <= 6], ['cedar-hollow', '+3 or less', (x) => x <= 3]];
  for (const [id, want, ok] of windRows) {
    const w = find(cells, { ...ac, wind: 'windy', course: id });
    const d = find(cells, { ...ac, course: id });
    const v = w.length && d.length ? w[0].toParMean - d[0].toParMean : null;
    out.push(row('Wind', `Windy adds, ${short(id)}`, want, v, ok, (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}`));
  }

  {
    const cs = perCourse(cells, ac);
    if (cs) {
      const [s, c, m] = cs.map((x) => x.toParMean);
      out.push({
        group: 'Courses', name: 'Amateur casual: Saltgrass, then Cedar Hollow, then Copper Mesa', want: 'easiest to hardest',
        measured: `${fmtPar(s)}, ${fmtPar(c)}, ${fmtPar(m)}`, status: s < c && c < m ? 'PASS' : 'FAIL',
      });
    } else out.push({ group: 'Courses', name: 'Amateur casual: Saltgrass, then Cedar Hollow, then Copper Mesa', want: 'easiest to hardest', measured: 'not run', status: 'n/a' });
  }
  return out;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function short(id: string): string {
  return id === 'saltgrass-links' ? 'Saltgrass' : id === 'cedar-hollow' ? 'Cedar Hollow' : id === 'copper-mesa' ? 'Copper Mesa' : id;
}

/** Every cell the targets need, for `--suite targets`. */
export function targetSuite(): CellSpec[] {
  const out: CellSpec[] = [];
  const add = (c: Omit<CellSpec, 'holes'>) => {
    const spec = { ...c, holes: FULL };
    if (!out.some((o) => cellKey(o) === cellKey(spec))) out.push(spec);
  };
  const pairs: [DifficultyId, BotPersona['id']][] = [
    ['rookie', 'novice'], ['rookie', 'casual'], ['amateur', 'novice'], ['amateur', 'casual'],
    ['amateur', 'skilled'], ['pro', 'skilled'], ['pro', 'expert'], ['tour', 'expert'],
  ];
  for (const course of COURSE_IDS) {
    for (const [difficulty, persona] of pairs) add({ course, difficulty, persona, golfer: 'bo', mechanic: 'threeClick', wind: 'default' });
    for (const g of ROSTER) add({ course, difficulty: 'amateur', persona: 'skilled', golfer: g.id, mechanic: 'threeClick', wind: 'default' });
    for (const persona of ['casual', 'skilled'] as const) add({ course, difficulty: 'amateur', persona, golfer: 'bo', mechanic: 'analog', wind: 'default' });
    if (course !== 'copper-mesa') add({ course, difficulty: 'amateur', persona: 'casual', golfer: 'bo', mechanic: 'threeClick', wind: 'windy' });
  }
  return out;
}
