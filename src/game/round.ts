import { CIRCLE1_M, CIRCLE2_M } from '../core/constants';
import { clamp, degToRad, dist2D, wrapAngle } from '../core/math';
import { createRng, hashSeed } from '../core/rng';
import type {
  Callout, CourseDef, FlightEvent, GolferDef, HoleDef, HoleWorld, LieInfo, PlayerRoundState, RoundConfig, RoundEngine, RoundPhase,
  RoundState, Scorecard, ShotSetup, Standing, SwingResult, TeeId, ThrowOutcome, ThrowResult, TurnInfo, Vec3, WindField,
  WindPresetId, WindState,
} from '../core/types';
import { buildHoleWorld } from '../course';
import { DEFAULT_AM_TEE_AT } from '../course/world';
import { COURSES } from '../courses';
import { GOLFERS } from '../data/golfers';
import { WIND_PRESETS } from '../data/wind';
import { createWindField, rollWind } from '../physics/wind';
import { TUNING } from '../tuning';
import { makeLie } from './lie';
import { holeOutReach } from './reach';
import { findMandoMiss, obReliefPoint, obstacleRelief, type ObstacleRelief } from './relief';
import { forScore, scoreCallout, type ForScoreReach } from './scoring';
import { BIG_DRIVE_M, C1X_MIN_M, PARKED_M, emptyStats } from './stats';

/** What createRound needs from other modules. Tests inject fakes; createRound uses the real ones. */
export interface RoundDeps {
  buildHoleWorld(course: CourseDef, holeNumber: number): HoleWorld;
  rollWind(preset: WindPresetId, seed: number): WindState;
  createWindField(state: WindState, world: HoleWorld, seed: number, scale?: number): WindField;
  courses: CourseDef[];
  golfers: GolferDef[];
}

/** Built at call time, not import time, so an import cycle cannot leave a hole in it. */
export function defaultRoundDeps(): RoundDeps {
  return {
    buildHoleWorld: (course, n) => buildHoleWorld(course, n),
    rollWind: (preset, seed) => rollWind(preset, seed),
    createWindField: (state, world, seed, scale) => createWindField(state, world, seed, scale),
    courses: COURSES,
    golfers: GOLFERS,
  };
}

export function createRound(config: RoundConfig): RoundEngine {
  return createRoundWith(config, {});
}

export function createRoundWith(config: RoundConfig, deps: Partial<RoundDeps>): RoundEngine {
  return new Round(config, { ...defaultRoundDeps(), ...deps });
}

/** A ThrowOutcome plus what the contract has no slot for: free relief from an obstacle. */
export interface RuledOutcome extends ThrowOutcome {
  /** Set when the next lie was moved out of a shrub, or off a trunk, rock, or wall. */
  relief: ObstacleRelief | null;
}

/** The relief on an outcome from this engine, or null. */
export function reliefOf(o: ThrowOutcome | null | undefined): ObstacleRelief | null {
  return (o as Partial<RuledOutcome> | null | undefined)?.relief ?? null;
}

/** Per-player facts about the hole in play that the contract state does not carry. */
interface HoleTrack {
  /** The tee shot did not rest on fairway or green. Null before the tee shot. */
  teeMissed: boolean | null;
  c1Reg: boolean;
}

interface Undo {
  state: RoundState;
  track: HoleTrack[];
}

class Round implements RoundEngine {
  readonly config: RoundConfig;
  readonly course: CourseDef;
  private readonly st: RoundState;
  private readonly deps: RoundDeps;
  private readonly golfers: GolferDef[];
  private readonly holeDefs: HoleDef[];
  private curWorld: HoleWorld | null = null;
  private curWind: WindField | null = null;
  private readonly dayWind: WindState;
  private holeWind: WindState;
  private readonly exactLengths = new Map<number, number>();
  /**
   * The tee the scorecard measures from. With everyone on the am tee the pro length would disagree with
   * the HUD, which shows each player's own tee; a mixed group keeps the pro length as the common yardstick.
   */
  private readonly cardTee: TeeId;
  private track: HoleTrack[] = [];
  private undo: Undo | null = null;

  constructor(config: RoundConfig, deps: RoundDeps) {
    if (config.players.length === 0) throw new Error('a round needs at least one player');
    if (config.holes.length === 0) throw new Error('a round needs at least one hole');
    this.config = config;
    this.deps = deps;
    const course = deps.courses.find((c) => c.id === config.courseId);
    if (!course) throw new Error(`unknown course: ${config.courseId}`);
    this.course = course;
    this.holeDefs = config.holes.map((n) => {
      const h = course.holes.find((d) => d.number === n);
      if (!h) throw new Error(`course ${course.id} has no hole ${n}`);
      return h;
    });
    this.golfers = config.players.map((p) => {
      const g = deps.golfers.find((d) => d.id === p.golferId);
      if (!g) throw new Error(`unknown golfer: ${p.golferId}`);
      return g;
    });
    this.dayWind = deps.rollWind(config.wind, hashSeed(config.seed, 'wind'));
    this.holeWind = this.dayWind;
    this.cardTee = config.players.every((p) => p.tee === 'am') ? 'am' : 'pro';

    const n = config.holes.length;
    this.st = {
      phase: 'intro',
      holeIndex: 0,
      players: config.players.map((): PlayerRoundState => ({
        scores: new Array<number>(n).fill(0),
        penalties: new Array<number>(n).fill(0),
        holeStrokes: 0,
        holedOut: false,
        pickedUp: false,
        lie: null,
        prevLie: null,
        stats: emptyStats(),
      })),
      teeOrder: config.players.map((_, i) => i),
      current: -1,
      skinsPot: 1,
      skinsWon: config.players.map(() => 0),
      holesWon: config.players.map(() => 0),
    };
    this.setupHole(0);
  }

  get state(): RoundState {
    return this.st;
  }

  world(): HoleWorld {
    if (!this.curWorld) {
      const n = this.config.holes[this.st.holeIndex];
      this.curWorld = this.deps.buildHoleWorld(this.course, n);
      this.exactLengths.set(n, this.curWorld.lengthM[this.cardTee]);
    }
    return this.curWorld;
  }

  wind(): WindField {
    if (!this.curWind) {
      const n = this.config.holes[this.st.holeIndex];
      this.curWind = this.deps.createWindField(this.holeWind, this.world(), hashSeed(this.config.seed, 'windField', n));
    }
    return this.curWind;
  }

  windState(): WindState {
    return this.holeWind;
  }

  startHole(): void {
    if (this.st.phase !== 'intro') return;
    this.st.phase = 'turn';
    this.st.current = this.pickNext();
  }

  turn(): TurnInfo | null {
    const st = this.st;
    if (st.phase !== 'turn' || st.current < 0) return null;
    const p = st.players[st.current];
    if (p.holedOut || p.pickedUp || !p.lie) return null;
    const throwNumber = p.holeStrokes + 1;
    return {
      playerIndex: st.current,
      lie: p.lie,
      throwNumber,
      forScore: forScore(throwNumber, this.par(), this.reachFor(st.current, p.lie)),
      isPutt: p.lie.inCircle2 && !p.lie.onTee,
    };
  }

  /** From the tee the hole is as long as its path; elsewhere, straight to the basket. */
  private reachFor(pi: number, lie: LieInfo): ForScoreReach {
    const world = this.world();
    const tee = this.config.players[pi].tee;
    const distanceM = lie.onTee ? Math.max(lie.distanceToBasket, world.lengthM[tee] ?? 0) : lie.distanceToBasket;
    return { distanceM, reachM: holeOutReach(this.golfers[pi], lie) };
  }

  resolveThrow(setup: ShotSetup, _swing: SwingResult, result: ThrowResult): RuledOutcome {
    const st = this.st;
    if (st.phase !== 'turn' || st.current < 0) throw new Error(`resolveThrow outside a turn (phase ${st.phase})`);
    const pi = st.current;
    const p = st.players[pi];
    const lie = p.lie;
    if (!lie || p.holedOut || p.pickedUp) throw new Error(`player ${pi} has finished the hole`);
    this.undo = { state: structuredClone(st), track: structuredClone(this.track) };

    const h = st.holeIndex;
    const world = this.world();
    const golfer = this.golfers[pi];
    const par = this.par();
    const track = this.track[pi];
    const isTeeShot = p.holeStrokes === 0;

    p.prevLie = lie;
    p.holeStrokes += 1;
    p.stats.throws += 1;

    const rest = result.rest.position;
    const startD = lie.distanceToBasket;
    const restD = dist2D(rest.x, rest.z, world.basket.x, world.basket.z);
    const distanceThrownM = dist2D(lie.position.x, lie.position.z, rest.x, rest.z);
    const ev = new Set(result.events.map((e) => e.type));

    let holedByThrow = false;
    let penalty = 0;
    let reason: ThrowOutcome['reason'] = null;
    let newLie: LieInfo | null = null;
    let relief: ObstacleRelief | null = null;
    // Gimmes off still taps in a disc against the basket (DESIGN §9 "Tap-ins").
    const gimmeM = Math.max(0, this.config.gimmeM);
    const givenM = Math.max(gimmeM, TUNING.lie.tapInM);
    // A lie in a shrub or against a trunk, rock, or wall gets free relief to the nearest playable spot.
    const lieFrom = (at: Vec3): { lie: LieInfo; relief: ObstacleRelief | null } => {
      // A putt that will be given needs no relief, and relief must not carry it out of gimme range.
      const given = dist2D(at.x, at.z, world.basket.x, world.basket.z) <= givenM;
      const r = given ? null : obstacleRelief(world, at, lie.position);
      return { lie: r ? makeLie(world, r.to.x, r.to.z, false, golfer) : makeLie(world, at.x, at.z, false, golfer), relief: r };
    };

    const mando = findMandoMiss(world, result);
    if (mando) {
      penalty = 1;
      reason = 'mando';
      newLie = mando.dropZone ? makeLie(world, mando.dropZone.x, mando.dropZone.z, false, golfer) : lie;
    } else if (result.rest.inBasket) {
      holedByThrow = true;
    } else {
      const ob = world.obAt(rest.x, rest.z);
      if (result.rest.inWater || ob === 1) {
        penalty = 1;
        const wet = result.rest.inWater || result.rest.surface === 'water' || world.surfaceAt(rest.x, rest.z) === 'water';
        reason = wet ? 'water' : 'ob';
        const back = world.dropZone ? null : obReliefPoint(world, result);
        if (world.dropZone) newLie = makeLie(world, world.dropZone.x, world.dropZone.z, false, golfer);
        else if (back) ({ lie: newLie, relief } = lieFrom({ x: back.x, y: world.heightAt(back.x, back.z), z: back.z }));
        else newLie = lie;
      } else {
        if (ob === 2) {
          penalty = 1;
          reason = 'hazard';
        }
        ({ lie: newLie, relief } = lieFrom(rest));
      }
    }
    p.holeStrokes += penalty;
    p.penalties[h] += penalty;

    let holed = holedByThrow;
    let gimme = false;
    let tapIn = false;
    let pickedUp = false;
    if (!holed) {
      const limit = this.config.maxOverPar > 0 ? par + this.config.maxOverPar : Infinity;
      if (p.holeStrokes >= limit) {
        pickedUp = true;
        p.holeStrokes = limit;
      } else if (newLie && newLie.distanceToBasket <= givenM) {
        gimme = true;
        // Only a putt the gimme setting would not have given is called a tap-in.
        tapIn = !(gimmeM > 0 && newLie.distanceToBasket <= gimmeM);
        holed = true;
        p.holeStrokes += 1;
      }
    }
    const strokes = p.holeStrokes;
    // A gimme reports the length of the putt it gave.
    const distanceLeftM = holedByThrow ? 0 : newLie?.distanceToBasket ?? restD;

    // Fairway: a clean tee shot that stays on fairway or green, or goes in.
    const cleanRest = !holedByThrow && reason !== 'ob' && reason !== 'water' && reason !== 'mando' && reason !== 'hazard';
    const fairwayHit = holedByThrow || (cleanRest && (result.rest.surface === 'fairway' || result.rest.surface === 'green'));
    if (isTeeShot) track.teeMissed = !fairwayHit;
    const fairwayTry = isTeeShot && par >= 4;
    const treeHit = ev.has('trunk') || ev.has('foliage');
    const lostDisc = reason === 'ob' || reason === 'water' || reason === 'mando';

    // Stats.
    const s = p.stats;
    if (fairwayTry) {
      s.fairwayTries += 1;
      if (fairwayHit) s.fairwayHits += 1;
    }
    if (startD > C1X_MIN_M && startD <= CIRCLE1_M) {
      s.c1xTries += 1;
      if (holedByThrow) s.c1xMakes += 1;
    } else if (startD > CIRCLE1_M && startD <= CIRCLE2_M) {
      s.c2Tries += 1;
      if (holedByThrow) s.c2Makes += 1;
    }
    if (reason === 'ob' || reason === 'water') s.obCount += 1;
    if (treeHit) s.treeHits += 1;
    if (!lostDisc) s.longestThrowM = Math.max(s.longestThrowM, distanceThrownM);
    if (holedByThrow && !lie.onTee && (setup.shot === 'putt' || startD <= CIRCLE2_M)) {
      s.longestPuttM = Math.max(s.longestPuttM, startD);
    }
    if (!track.c1Reg && strokes <= par - 2 && (holed || (newLie !== null && newLie.distanceToBasket <= CIRCLE1_M))) {
      track.c1Reg = true;
      s.c1InReg += 1;
    }
    if (holedByThrow && strokes === 1) s.aces += 1;

    // Callouts, headline first.
    const callouts: Callout[] = [];
    if (holedByThrow) {
      if (strokes === 1) callouts.push('ace');
      callouts.push(scoreCallout(strokes, par));
      if (strokes !== 1) {
        if (startD > CIRCLE2_M) callouts.push('throwIn');
        else if (startD > CIRCLE1_M) callouts.push('longPutt');
      }
    }
    if (reason) callouts.push(reason);
    if (!holedByThrow && !reason && startD > CIRCLE2_M && restD <= PARKED_M) callouts.push('parked');
    if (ev.has('chains')) callouts.push(holedByThrow ? 'chains' : 'spitOut');
    if (fairwayTry && fairwayHit && !holedByThrow) callouts.push('fairway');
    if (distanceThrownM > BIG_DRIVE_M && !lostDisc) callouts.push('bigDrive');
    if (treeHit) callouts.push('treeHit');
    if (ev.has('wall')) callouts.push(...wallCallouts(world, result.events));
    if (ev.has('skip')) callouts.push('skip');
    if (ev.has('roll') && setup.shot !== 'putt') callouts.push('roller');
    if (gimme) callouts.push(tapIn ? 'tapIn' : 'gimme', scoreCallout(strokes, par));
    if (pickedUp) callouts.push('pickup');

    let holeScore: number | null = null;
    if (holed || pickedUp) {
      holeScore = strokes;
      p.scores[h] = strokes;
      p.holedOut = holed;
      p.pickedUp = pickedUp;
      p.lie = null;
      if (holed && strokes <= par - 1) s.birdiesOrBetter += 1;
      if (track.teeMissed) {
        s.scrambleTries += 1;
        if (holed && strokes <= par) s.scrambles += 1;
      }
    } else {
      p.lie = newLie;
    }

    return {
      holed,
      penalty,
      reason,
      newLie: holed || pickedUp ? null : newLie,
      gimme,
      pickedUp,
      distanceThrownM,
      distanceLeftM,
      callouts,
      holeScore,
      relief: holed || pickedUp ? null : relief,
    };
  }

  retry(): void {
    if (this.config.mode !== 'practice' || !this.undo) return;
    const u = this.undo;
    this.undo = null;
    if (u.state.holeIndex !== this.st.holeIndex) return;
    Object.assign(this.st, u.state);
    this.track = u.track;
  }

  advance(): RoundPhase {
    const st = this.st;
    switch (st.phase) {
      case 'intro':
        this.startHole();
        break;
      case 'turn':
        if (st.players.every((p) => p.holedOut || p.pickedUp)) {
          this.finishHole();
          st.phase = 'holeDone';
          st.current = -1;
        } else {
          st.current = this.pickNext();
        }
        break;
      case 'holeDone':
        if (st.holeIndex >= this.config.holes.length - 1) {
          st.phase = 'roundDone';
          st.current = -1;
          this.undo = null;
        } else {
          this.setupHole(st.holeIndex + 1);
        }
        break;
      case 'roundDone':
        break;
    }
    return st.phase;
  }

  scorecard(): Scorecard {
    const pars = this.holeDefs.map((d) => d.par);
    return {
      courseName: this.course.name,
      mode: this.config.mode,
      holeNumbers: this.config.holes.slice(),
      pars,
      lengths: this.holeDefs.map((d) => this.exactLengths.get(d.number) ?? pathLength(d, this.cardTee)),
      rows: this.st.players.map((p, i) => {
        const t = this.totals(p);
        return {
          name: this.config.players[i].name,
          golferId: this.config.players[i].golferId,
          color: this.config.players[i].color,
          scores: p.scores.slice(),
          total: t.total,
          toPar: t.toPar,
          thru: t.thru,
        };
      }),
      currentHole: this.st.holeIndex,
    };
  }

  standings(): Standing[] {
    const mode = this.config.mode;
    const st = this.st;
    const rows = st.players.map((p, i) => ({ i, ...this.totals(p) }));
    // Lower key ranks higher.
    const key = (i: number): number => {
      if (mode === 'match') return -st.holesWon[i];
      if (mode === 'skins') return -st.skinsWon[i];
      return rows[i].toPar;
    };
    const out: Standing[] = rows.map((r) => ({
      playerIndex: r.i,
      name: this.config.players[r.i].name,
      color: this.config.players[r.i].color,
      toPar: r.toPar,
      total: r.total,
      thru: r.thru,
      rank: 1 + rows.filter((o) => key(o.i) < key(r.i)).length,
      detail: this.detail(r.i),
    }));
    return out.sort((a, b) => a.rank - b.rank || a.playerIndex - b.playerIndex);
  }

  /* ── internals ── */

  private par(): number {
    return this.holeDefs[this.st.holeIndex].par;
  }

  private totals(p: PlayerRoundState): { total: number; toPar: number; thru: number } {
    let total = 0;
    let parSum = 0;
    let thru = 0;
    for (let k = 0; k < p.scores.length; k++) {
      if (p.scores[k] > 0) {
        total += p.scores[k];
        parSum += this.holeDefs[k].par;
        thru += 1;
      }
    }
    return { total, toPar: total - parSum, thru };
  }

  private detail(i: number): string {
    const st = this.st;
    if (this.config.mode === 'skins') {
      const n = st.skinsWon[i];
      return `${n} ${n === 1 ? 'skin' : 'skins'}`;
    }
    if (this.config.mode === 'match') {
      let best = -Infinity;
      st.holesWon.forEach((w, j) => {
        if (j !== i) best = Math.max(best, w);
      });
      if (best === -Infinity) return 'AS';
      const margin = st.holesWon[i] - best;
      if (margin === 0) return 'AS';
      return margin > 0 ? `${margin} UP` : `${-margin} DN`;
    }
    return '';
  }

  /** Who throws next: tee order until everyone has teed, then farthest from the basket. */
  private pickNext(): number {
    const st = this.st;
    let best = -1;
    let bestD = -Infinity;
    for (const i of st.teeOrder) {
      const p = st.players[i];
      if (p.holedOut || p.pickedUp) continue;
      if (p.holeStrokes === 0) return i;
      const d = p.lie ? p.lie.distanceToBasket : 0;
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  private finishHole(): void {
    const st = this.st;
    const h = st.holeIndex;
    const scores = st.players.map((p) => p.scores[h]);
    const winner = uniqueMin(scores);
    if (this.config.mode === 'match' && winner >= 0) st.holesWon[winner] += 1;
    if (this.config.mode === 'skins') {
      if (winner >= 0) {
        st.skinsWon[winner] += st.skinsPot;
        st.skinsPot = 1;
      } else {
        st.skinsPot += 1;
      }
    }
  }

  private setupHole(index: number): void {
    const st = this.st;
    if (index > 0) {
      // Lowest score on the last hole tees first; ties keep the order they teed in.
      const prev = st.teeOrder.slice();
      const last = index - 1;
      st.teeOrder = prev.slice().sort(
        (a, b) => st.players[a].scores[last] - st.players[b].scores[last] || prev.indexOf(a) - prev.indexOf(b),
      );
    }
    st.holeIndex = index;
    st.phase = 'intro';
    st.current = -1;
    this.curWorld = null;
    this.curWind = null;
    this.undo = null;
    this.holeWind = this.nudgeWind(this.config.holes[index]);

    const world = this.world();
    st.players.forEach((p, i) => {
      const tee = world.tees[this.config.players[i].tee];
      const lie = makeLie(world, tee.x, tee.z, true, this.golfers[i]);
      lie.position.y = tee.y;
      lie.elevationToBasket = world.basket.y - tee.y;
      p.holeStrokes = 0;
      p.holedOut = false;
      p.pickedUp = false;
      p.lie = lie;
      p.prevLie = null;
    });
    this.track = st.players.map(() => ({ teeMissed: null, c1Reg: false }));
  }

  /** The day's wind, turned and stretched a little for this hole. */
  private nudgeWind(holeNumber: number): WindState {
    const day = this.dayWind;
    const tun = TUNING.lie.holeWind;
    const rng = createRng(hashSeed(this.config.seed, 'holeWind', holeNumber));
    const heading = wrapAngle(day.heading + degToRad(tun.headingSdDeg) * rng.gauss());
    const range = WIND_PRESETS[this.config.wind]?.speed ?? [0, Infinity];
    const lo = Math.max(0, Math.min(range[0], day.speed));
    const hi = Math.max(range[1], day.speed);
    const speed = clamp(day.speed * (1 + tun.speedSd * rng.gauss()), lo, hi);
    return { heading, speed, gust: day.gust };
  }
}

/** Index of the single lowest value, or -1 on a tie. */
function uniqueMin(values: number[]): number {
  let best = -1;
  let tie = false;
  for (let i = 0; i < values.length; i++) {
    if (best < 0 || values[i] < values[best]) {
      best = i;
      tie = false;
    } else if (values[i] === values[best]) {
      tie = true;
    }
  }
  return tie ? -1 : best;
}

/** Tee-to-basket length along the authored path, until the real world has been built. */
function pathLength(d: HoleDef, tee: TeeId): number {
  let len = 0;
  for (let i = 1; i < d.path.length; i++) {
    len += Math.hypot(d.path[i].x - d.path[i - 1].x, d.path[i].z - d.path[i - 1].z);
  }
  if (tee === 'pro') return len;
  // The same placement the world builder uses, so the number barely moves when the hole is built.
  return len * (1 - clamp(d.amTeeAt ?? DEFAULT_AM_TEE_AT, 0, 0.5));
}

const WALL_CALLOUT = { brick: 'brickHit', stone: 'stoneHit', railing: 'ironHit', post: 'ironHit', log: 'logHit' } as const;

/** One callout per kind of wall the throw struck, in the order it struck them. A wall hit is not a tree hit. */
export function wallCallouts(world: HoleWorld, events: readonly FlightEvent[]): Callout[] {
  const out: Callout[] = [];
  for (const e of events) {
    if (e.type !== 'wall' || e.wallId === undefined) continue;
    const box = world.walls[e.wallId]?.id === e.wallId ? world.walls[e.wallId] : world.walls.find((b) => b.id === e.wallId);
    if (!box) continue;
    const c = WALL_CALLOUT[box.kind];
    if (!out.includes(c)) out.push(c);
  }
  return out;
}
