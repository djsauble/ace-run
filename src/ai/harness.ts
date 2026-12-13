/**
 * Headless bot rounds (DESIGN §19). Plays a whole round through the real pieces, exactly as the
 * live game does: createRound, the caddie and bot, computeRelease, simulateThrow, resolveThrow.
 * Wind per hole, the difficulty's wind scale, gimmes, and pickups all come from the round engine.
 */
import { hashSeed } from '../core/rng';
import type {
  BotPersona, Callout, CaddieContext, DiscDef, PlayerStats, RoundConfig, ShotType, SurfaceType, SwingQuality,
  ThrowOutcome, ThrowResult, ThrowStyle, WindField,
} from '../core/types';
import { courseById } from '../courses';
import { DIFFICULTIES } from '../data/difficulty';
import { discById } from '../data/discs';
import { golferById } from '../data/golfers';
import { PERSONAS } from '../data/personas';
import { createRound } from '../game';
import { simulateThrow } from '../physics/sim';
import { computeRelease } from '../physics/throwModel';
import { steadyWind, throwWind } from '../app/round/wind';
import { createWindField } from '../physics/wind';
import { type BotPlay, createDetailedBot, type DetailedBot } from './bot';

/** Hard stop for a hole that will not end. */
export const THROW_CAP = 20;

export type ThrowResultKind = 'holed' | 'gimme' | 'ob' | 'water' | 'hazard' | 'mando' | 'pickup' | 'capped' | 'play';

/** One throw, for balance work. */
export interface ThrowRecord {
  hole: number;
  holeIndex: number;
  par: number;
  throwNumber: number;
  onTee: boolean;
  lieSurface: SurfaceType;
  /** Lie and rest on the ground (hole frame, m). */
  lieX: number;
  lieZ: number;
  restX: number;
  restZ: number;
  distanceToBasket: number;
  disc: string;
  style: ThrowStyle;
  shot: ShotType;
  /** The caddie's power and what the swing locked. */
  plannedPower: number;
  power: number;
  quality: SwingQuality;
  timing: number;
  path: number;
  tempo: number;
  slipDeg: number;
  /** What the caddie aimed at, and the strokes it expected after this throw. */
  aimKind: string;
  /** Wall time for the caddie and the swing (ms). Not deterministic. */
  caddieMs: number;
  planCost: number;
  /** Where the perfect preview said it would rest, from the basket (m). */
  plannedLeftM: number;
  /** The perfect preview itself ended OB or wet, met a trunk, or flew through crowns (branch-strike chance). */
  planOb: boolean;
  planBlocked: boolean;
  planCanopy: number;
  distanceThrownM: number;
  distanceLeftM: number;
  restSurface: SurfaceType;
  result: ThrowResultKind;
  penalty: number;
  treeHit: boolean;
  callouts: Callout[];
}

/** One player's bot round. */
export interface PlayerReport {
  playerIndex: number;
  persona: BotPersona['id'];
  golferId: string;
  difficulty: string;
  mechanic: string;
  /** Strokes per hole in play order. */
  scores: number[];
  total: number;
  toPar: number;
  /** Holes finished at par plus four or worse. */
  blowups: number;
  /** Tee shot distance per hole (m). */
  drives: number[];
  stats: PlayerStats;
  /** Hole numbers that hit the throw cap. */
  capped: number[];
  throws: ThrowRecord[];
}

/** Result of simulateRound. */
export interface RoundReport {
  config: RoundConfig;
  seed: number;
  courseId: string;
  holes: number[];
  pars: number[];
  players: PlayerReport[];
  /** Wall time to simulate (ms). */
  elapsedMs: number;
}

/**
 * Play a round with bots in every seat. `personas[i]` drives player i (the last one repeats).
 * `seed` drives everything, the day's wind included: it replaces config.seed.
 */
export function simulateRound(config: RoundConfig, personas: BotPersona['id'][], seed: number): RoundReport {
  return simulateRoundWith(config, personas.map((id) => PERSONAS[id]), seed);
}

/** Everything about one throw, for tools that draw or dig. */
export interface ThrowTrace {
  record: ThrowRecord;
  playerIndex: number;
  ctx: CaddieContext;
  play: BotPlay;
  result: ThrowResult;
  outcome: ThrowOutcome;
}

/**
 * simulateRound with persona objects, so tools can play a made-up persona (a perfect one, say),
 * and an optional callback per throw.
 */
export function simulateRoundWith(
  config: RoundConfig, personas: BotPersona[], seed: number, onThrow?: (t: ThrowTrace) => void,
): RoundReport {
  const t0 = performance.now();
  const cfg: RoundConfig = { ...config, seed };
  const engine = createRound(cfg);
  const course = courseById(cfg.courseId);
  const players = cfg.players;
  const golfers = players.map((p) => golferById(p.golferId));
  const bags: DiscDef[][] = golfers.map((g) => g.bag.map((id) => discById(id)));
  const diffs = players.map((p) => DIFFICULTIES[p.difficulty]);
  const bots: DetailedBot[] = players.map((_, i) => {
    const persona = personas[Math.min(i, personas.length - 1)] ?? PERSONAS.casual;
    return createDetailedBot(persona, hashSeed(seed, 'bot', i));
  });
  const pars = cfg.holes.map((n) => course.holes.find((h) => h.number === n)?.par ?? 3);
  const reports: PlayerReport[] = players.map((p, i) => ({
    playerIndex: i,
    persona: bots[i].persona.id,
    golferId: p.golferId,
    difficulty: p.difficulty,
    mechanic: p.swing,
    scores: [],
    total: 0,
    toPar: 0,
    blowups: 0,
    drives: new Array<number>(cfg.holes.length).fill(0),
    stats: engine.state.players[i].stats,
    capped: [],
    throws: [],
  }));

  let windHole = -1;
  const winds = new Map<number, WindField>();
  const throwsOnHole = players.map(() => 0);
  let guard = 0;
  while (guard++ < 100000) {
    const st = engine.state;
    if (st.phase === 'roundDone') break;
    if (st.phase === 'intro') {
      engine.startHole();
      throwsOnHole.fill(0);
      continue;
    }
    if (st.phase === 'holeDone') {
      engine.advance();
      continue;
    }
    const turn = engine.turn();
    if (!turn) {
      engine.advance();
      continue;
    }
    const pi = turn.playerIndex;
    const h = st.holeIndex;
    const holeNumber = cfg.holes[h];
    const world = engine.world();
    if (windHole !== h) {
      winds.clear();
      windHole = h;
    }
    const diff = diffs[pi];
    let steady = winds.get(diff.windScale);
    if (!steady) {
      // As in the live game: the caddie and the preview read the steady wind, scaled by difficulty.
      // Nobody can read the next gust, so they fly with gusts off.
      steady = createWindField(steadyWind(engine.windState()), world, hashSeed(seed, 'windField', holeNumber), diff.windScale);
      winds.set(diff.windScale, steady);
    }
    const lie = turn.lie;
    const ctx: CaddieContext = { world, wind: steady, golfer: golfers[pi], bag: bags[pi], lie, difficulty: diff };

    throwsOnHole[pi]++;
    const rep = reports[pi];
    if (throwsOnHole[pi] > THROW_CAP) {
      // A hole that will not end: hole it out by fiat and flag it.
      const fake = holedResult(world.basket);
      const setup = { discId: bags[pi][0].id, style: 'backhand' as const, shot: 'putt' as const, heading: 0, hyzerDeg: 0, launchDeg: 0, noseDeg: 0 };
      engine.resolveThrow(setup, { mechanic: 'threeClick', power: 0, timing: 0, path: 0, tempo: 0, quality: 'perfect' }, fake);
      rep.capped.push(holeNumber);
      engine.advance();
      continue;
    }

    const tPlay = performance.now();
    const play = bots[pi].playDetailed(ctx, players[pi].swing);
    const caddieMs = performance.now() - tPlay;
    const disc = bags[pi].find((d) => d.id === play.setup.discId) ?? discById(play.setup.discId);
    const release = computeRelease({
      golfer: golfers[pi], disc, setup: play.setup, swing: play.swing, lie, difficulty: diff,
      seed: hashSeed(seed, 'release', h, pi, turn.throwNumber),
    });
    // Each real throw flies a fresh field with its own gusts, as the director's launch does.
    const tw = hashSeed(seed, 'throwWind', h, pi, turn.throwNumber);
    const gusts = createWindField(throwWind(engine.windState(), tw), world, tw, diff.windScale);
    const result = simulateThrow(world, gusts, disc, release, { seed: hashSeed(seed, 'sim', h, pi, turn.throwNumber) });
    const out = engine.resolveThrow(play.setup, play.swing, result);

    const B = world.basket;
    const pr = play.plan.prediction.rest;
    let kind: ThrowResultKind = 'play';
    if (out.holed) kind = out.gimme ? 'gimme' : 'holed';
    else if (out.pickedUp) kind = 'pickup';
    if (out.reason === 'ob' || out.reason === 'water' || out.reason === 'hazard' || out.reason === 'mando') {
      if (!out.holed && !out.pickedUp) kind = out.reason;
    }
    if (lie.onTee && turn.throwNumber === 1) rep.drives[h] = out.distanceThrownM;
    const record: ThrowRecord = {
      hole: holeNumber,
      holeIndex: h,
      par: pars[h],
      throwNumber: turn.throwNumber,
      onTee: lie.onTee,
      lieSurface: lie.surface,
      lieX: lie.position.x,
      lieZ: lie.position.z,
      restX: result.rest.position.x,
      restZ: result.rest.position.z,
      distanceToBasket: lie.distanceToBasket,
      disc: disc.id,
      style: play.setup.style,
      shot: play.setup.shot,
      plannedPower: play.plan.power,
      power: play.swing.power,
      quality: play.swing.quality,
      timing: play.swing.timing,
      path: play.swing.path,
      tempo: play.swing.tempo,
      slipDeg: play.slipDeg,
      aimKind: play.plan.kind,
      caddieMs,
      planCost: play.plan.cost,
      plannedLeftM: Math.hypot(pr.x - B.x, pr.z - B.z),
      planOb: play.plan.prediction.restOb,
      planBlocked: play.plan.prediction.blocked !== null,
      planCanopy: play.plan.canopy,
      distanceThrownM: out.distanceThrownM,
      distanceLeftM: out.distanceLeftM,
      restSurface: result.rest.surface,
      result: kind,
      penalty: out.penalty,
      treeHit: out.callouts.includes('treeHit'),
      callouts: out.callouts,
    };
    rep.throws.push(record);
    onThrow?.({ record, playerIndex: pi, ctx, play, result, outcome: out });
    engine.advance();
  }

  const finalPlayers = engine.state.players;
  for (const rep of reports) {
    const ps = finalPlayers[rep.playerIndex];
    rep.scores = ps.scores.slice();
    rep.total = rep.scores.reduce((a, b) => a + b, 0);
    rep.toPar = rep.total - pars.reduce((a, b) => a + b, 0);
    rep.blowups = rep.scores.filter((s, k) => s >= pars[k] + 4).length;
    rep.stats = { ...ps.stats };
  }
  return {
    config: cfg,
    seed,
    courseId: cfg.courseId,
    holes: cfg.holes.slice(),
    pars,
    players: reports,
    elapsedMs: performance.now() - t0,
  };
}

function holedResult(b: { x: number; y: number; z: number }): ThrowResult {
  const samples = new Float32Array([b.x, b.y + 0.9, b.z, 0, 0, 0, 1]);
  return {
    sampleHz: 120,
    count: 1,
    samples,
    events: [],
    firstGround: -1,
    rest: { position: { x: b.x, y: b.y + 0.9, z: b.z }, orientation: { x: 0, y: 0, z: 0, w: 1 }, surface: 'green', inBasket: true, inWater: false },
    stats: { releaseSpeed: 0, spinRpm: 0, carry: 0, total: 0, apex: 0, airTime: 0, totalTime: 0 },
  };
}
