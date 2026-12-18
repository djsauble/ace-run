/**
 * Who lives on a hole, and where they start. Each theme has its cast; the quality tier sets how
 * many (Low drops the many-small kinds: sandpipers, juncos and sparrows, lizards, and the fishing
 * pelican). Placement is deterministic for a hole and seed.
 */
import { createRng, hashSeed } from '../../core/rng';
import type { GraphicsQuality, ThemeId, TreeInstance, WallBox, WaterBody } from '../../core/types';
import {
  B_FOLD, B_HEADP, B_NECK, B_RETRACT, B_TUCK, makeAnimal, makeGroup, M_TAIL, POSE, setMode,
  type Animal, type Group,
} from './animal';
import { birdBrain, GROUND, HANG, LINE, nextLeg, P_FISH, P_FLOAT, P_LEAD, P_LINE, P_STAND, PERCH, SOAR, SWIM } from './birds';
import { D_GRAZE, D_LOOK, deerBrain, deerGround, roomFor, ROLE_BUCK } from './deer';
import { crownAt, F_DEEP, F_DIRT, F_DRY, F_FAIR, F_FOREST, F_NEAR, F_OPEN, F_ROCK, F_ROUGH, F_SAND, F_SEA, F_SHORE, F_WATER, F_WET, inPond, span, THEME_LIFE, wallSpan } from './habitat';

const F_OPEN_NEAR = F_OPEN | F_NEAR;
import { floatY, KINDS, reach, standY, type KindDef, type KindId } from './kinds';
import { L_BASK, lizardBrain, R_GRAZE, rabbitBrain, S_CLING, S_FORAGE, squirrelBrain } from './mammals';
import type { WildlifeSim } from './sim';

type Tier = [low: number, medium: number, high: number, ultra: number];

/** Counts per tier. Pelicans are required wherever a hole meets the sea, so they never drop to zero. */
const CAST: Record<ThemeId, Partial<Record<string, Tier>>> = {
  forest: {
    squirrel: [2, 3, 4, 5],
    robin: [2, 2, 3, 3],
    junco: [0, 3, 4, 4],
    crow: [2, 2, 2, 2],
    ducks: [1, 1, 1, 1],
    deer: [1, 2, 3, 3],
  },
  links: {
    gull: [3, 4, 5, 6],
    rabbit: [1, 1, 2, 2],
    pelLine: [3, 4, 5, 5],
    pelLine2: [0, 3, 3, 3],
    pelFloat: [1, 2, 2, 3],
    pelStand: [1, 1, 2, 2],
    pelFish: [0, 1, 1, 1],
    sanderling: [0, 4, 6, 7],
  },
  desert: {
    hawk: [1, 1, 1, 1],
    raven: [2, 2, 2, 2],
    quail: [4, 5, 7, 8],
    lizard: [0, 1, 2, 2],
    jackrabbit: [1, 1, 1, 1],
    muledeer: [1, 2, 3, 3],
  },
  // The park: more squirrels than the woods, sparrows round the paths, mallards on a pond, a
  // rabbit or two at the edge of the lawns, and no deer.
  urban: {
    squirrel: [3, 4, 5, 6],
    robin: [2, 2, 3, 3],
    sparrow: [0, 3, 4, 5],
    crow: [2, 2, 2, 3],
    ducks: [1, 1, 1, 1],
    rabbit: [1, 1, 2, 2],
  },
  // The oak grove: squirrels after acorns, robins and juncos, crows, and deer that wander through.
  savanna: {
    squirrel: [3, 4, 5, 6],
    robin: [2, 2, 3, 3],
    junco: [0, 3, 4, 4],
    crow: [2, 2, 2, 3],
    ducks: [1, 1, 1, 1],
    deer: [1, 2, 3, 3],
  },
  // The moor: red deer, a hare, a covey of grouse in the heather, ravens, and a buzzard overhead.
  highlands: {
    buzzard: [1, 1, 1, 1],
    raven: [2, 2, 2, 2],
    grouse: [3, 4, 5, 6],
    hare: [1, 1, 1, 2],
    reddeer: [1, 2, 3, 3],
  },
};

const TIER: Record<GraphicsQuality, number> = { low: 0, medium: 1, high: 2, ultra: 3 };

/** Of a course's 18 holes, how many have deer. */
const DEER_HOLES = 12;

/** The least a pond measures across, both ways, for a pair of mallards to live on it (m). */
export const DUCK_POND_M = 8;

/** A pond a pair of ducks can live on. */
export function duckPond(b: WaterBody): boolean {
  if (b.kind !== 'pond') return false;
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const p of b.polygon) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.z < z0) z0 = p.z;
    if (p.z > z1) z1 = p.z;
  }
  return x1 - x0 >= DUCK_POND_M && z1 - z0 >= DUCK_POND_M;
}

/**
 * Whether a hole has deer: its hash ranked among the course's 18, so it is the same every time and
 * exactly two holes in three have them (a plain coin per hole can leave a course nearly empty).
 */
export function deerHole(courseId: string, number: number): boolean {
  const mine = createRng(hashSeed('deer', courseId, number)).next();
  let below = 0;
  for (let n = 1; n <= 18; n++) if (n !== number && createRng(hashSeed('deer', courseId, n)).next() < mine) below++;
  return below < DEER_HOLES;
}

export function castFor(theme: ThemeId, quality: GraphicsQuality): Record<string, number> {
  const out: Record<string, number> = {};
  const t = TIER[quality] ?? 2;
  for (const [k, v] of Object.entries(CAST[theme])) out[k] = v![t];
  return out;
}

export function spawnWildlife(sim: WildlifeSim, only?: string[]): void {
  const w = sim.world;
  const cast = castFor(w.theme, sim.quality);
  const want = (k: string) => (!only || only.includes(k) || (k.startsWith('pel') && only.includes('pelican')) || (k === 'ducks' && (only.includes('drake') || only.includes('hen')))) ? cast[k] ?? 0 : 0;
  const rng = sim.rng.fork('spawn');
  const spots = new Spot(sim);

  const add = (id: KindId): Animal => {
    const k = KINDS[id];
    const a = makeAnimal(sim.animals.length, k, sim.rng.fork(`a${sim.animals.length}`), sim.animals.length * POSE);
    a.s = 1 + a.rng.range(-k.jitter, k.jitter);
    if (k.size !== undefined) a.s *= k.size;
    a.rch = reach(k.spec) * a.s;
    a.yaw = a.rng.range(-Math.PI, Math.PI);
    sim.animals.push(a);
    const b = k.base;
    sim.brains.push(
      b === 'squirrel' ? squirrelBrain : b === 'rabbit' || b === 'jackrabbit' ? rabbitBrain : b === 'lizard' ? lizardBrain : k.wary ? deerBrain : birdBrain,
    );
    return a;
  };
  const group = (): Group => {
    const g = makeGroup();
    sim.groups.push(g);
    return g;
  };
  const onGround = (a: Animal, x: number, z: number) => {
    a.x = a.hx = x;
    a.z = a.hz = z;
    a.y = sim.habitat.groundY(x, z) + standY(a.kind.spec, a.kind.standPitch) * a.s;
    a.hy = a.y;
    a.pitch = a.kind.standPitch;
  };
  /** One small group of deer on about two holes in three, chosen by the hole so it is the same every time. */
  const deer = (id: 'deer' | 'muledeer' | 'reddeer') => {
    const n = want(id);
    if (n <= 0) return;
    if (!deerHole(w.courseId, w.number)) return;
    const pr = createRng(hashSeed('deer-group', w.courseId, w.number));
    const size = sim.quality === 'high' ? (pr.next() < 0.5 ? 2 : 3) : n;
    const buck = size >= 2 && (sim.quality === 'high' || sim.quality === 'ultra') && pr.next() < 0.5;
    if (!spots.deer(rng, KINDS[id])) return;
    // A bigger kind stands further apart.
    const sz = KINDS[id].size ?? 1;
    const g = group();
    g.cx = spots.x;
    g.cz = spots.z;
    for (let i = 0; i < size; i++) {
      const a = add(id);
      let x = g.cx;
      let z = g.cz;
      if (i > 0) {
        // A few meters from the others: far enough that their bodies stay 1.2 m apart however they turn.
        let ok = false;
        for (let t = 0; t < 40 && !ok; t++) {
          const ang = a.rng.range(0, Math.PI * 2);
          const r = a.rng.range(3.6 * sz, 6.5 * sz);
          x = g.cx + Math.cos(ang) * r;
          z = g.cz + Math.sin(ang) * r;
          // Seen from where the group was placed to be seen, while that can be had.
          ok = deerGround(sim, a.kind, x, z, 0.7) && g.members.every((b) => Math.hypot(b.x - x, b.z - z) > 3.4 * sz) && (t >= 30 || spots.inView(x, z));
          // By a wall, room to walk clear of one that comes to stand inside it; else a smaller group.
          if (ok && sim.habitat.walled) ok = roomFor(sim, a.kind, x, z);
        }
        if (!ok) {
          sim.animals.pop();
          sim.brains.pop();
          continue;
        }
      }
      a.group = g;
      g.members.push(a);
      if (buck && i === size - 1) {
        a.role = ROLE_BUCK;
        a.s *= 1.08;
        a.rch = reach(a.kind.spec) * a.s;
      }
      onGround(a, x, z);
      a.cx = x;
      a.cz = z;
      a.rank = -1;
      // Its steering starts straight (the defaults are a bird's circling radius and height).
      a.cr = 0;
      a.ch = 0;
      setMode(a, a.rng.next() < 0.7 ? D_GRAZE : D_LOOK, a.rng.range(2, 6));
      if (a.mode === D_GRAZE) a.md = 1e9;
      a.st = a.rng.range(0, 6);
    }
  };
  /** Squirrels, each by a climbable trunk near the fairway; some start up it. */
  const squirrels = () => {
    for (let i = 0; i < want('squirrel'); i++) {
      const t = spots.climbTree(rng);
      if (!t) break;
      const a = add('squirrel');
      a.tree = t;
      if (!sim.pickGround(a, t.x, t.z, 1.2, 5, F_FOREST | F_ROUGH | F_DIRT, 0, 0, 0.35, 'air')) {
        sim.animals.pop();
        sim.brains.pop();
        continue;
      }
      onGround(a, a.tx, a.tz);
      setMode(a, S_FORAGE, 1);
      a.st = a.rng.range(0, 3);
      if (rng.next() < 0.3) {
        // Some start up a trunk, clinging and watching.
        setMode(a, S_CLING, a.rng.range(4, 20));
        a.ta = a.rng.range(-Math.PI, Math.PI);
        a.th = a.rng.range(1.5, 3.5);
        a.sub = rng.next() < 0.5 ? 1 : -1;
      }
    }
  };
  /** A flock of each small songbird at the fairway's edge: a thrush on the grass, finches by the cover. */
  const songbirds = (ids: readonly ('robin' | 'junco' | 'sparrow')[]) => {
    for (const id of ids) {
      const n = want(id);
      if (n === 0) continue;
      const thrush = KINDS[id].base === 'robin';
      const need = thrush ? F_FAIR | F_ROUGH : F_FOREST | F_ROUGH;
      if (!spots.edge(rng, need, spots.from(25), 0.92, thrush ? -2 : 1, thrush ? 4 : 9)) continue;
      const g = group();
      g.cx = spots.x;
      g.cz = spots.z;
      for (let i = 0; i < n; i++) {
        const a = add(id);
        a.group = g;
        g.members.push(a);
        if (!sim.pickGround(a, g.cx, g.cz, 0, 4, need, 0, 0, 0.3, 'air') && !sim.pickGround(a, g.cx, g.cz, 0, 6, 0, 0, 0, 0.3, 'air')) {
          a.tx = g.cx;
          a.tz = g.cz;
        }
        onGround(a, a.tx, a.tz);
        setMode(a, GROUND, a.rng.range(10, 40));
        a.st = a.rng.range(0, 2);
      }
    }
  };
  /**
   * Crows or ravens: a group on the ground beside the fairway, some up on a treetop, a wall, or a
   * standing stone. `edge` is where along and past the fairway the group starts (as Spot.edge).
   */
  const corvids = (id: 'crow' | 'raven', need: number, edge: [a0: number, a1: number, o0: number, o1: number], spread: number, perch: number, perchFar: number) => {
    if (!(want(id) > 0 && spots.edge(rng, need, edge[0], edge[1], edge[2], edge[3]))) return;
    const g = group();
    g.cx = spots.x;
    g.cz = spots.z;
    for (let i = 0; i < want(id); i++) {
      const a = add(id);
      a.group = g;
      g.members.push(a);
      if (!sim.pickGround(a, g.cx, g.cz, spread, 5, 0, 0, 0, 0.3, 'air')) {
        a.tx = g.cx + i;
        a.tz = g.cz;
        // Never by a wall: the group's own spot is clear of them.
        if (!sim.habitat.clearOfWalls(a.tx, a.tz, sim.keep(a.kind))) a.tx = g.cx;
      }
      onGround(a, a.tx, a.tz);
      setMode(a, GROUND, a.rng.range(15, 50));
      const p = rng.next() < perch ? sim.pickPerch(a, g.cx, g.cz, 3, perchFar, true, false, false) : null;
      if (p) {
        a.perch = p;
        a.x = p.x;
        a.y = p.y;
        a.z = p.z;
        setMode(a, PERCH, a.rng.range(10, 40));
      }
    }
  };
  /**
   * A drake and a hen afloat on a pond or a creek in sight of the fairway; `pond`: a pond only, and
   * one at least DUCK_POND_M across (a fountain's basin is not a duck pond).
   */
  const ducks = (pond: boolean) => {
    if (!(want('ducks') > 0 && spots.water(rng, false, pond))) return;
    const g = group();
    g.cx = spots.x;
    g.cz = spots.z;
    for (const id of ['drake', 'hen'] as const) {
      const a = add(id);
      a.group = g;
      g.members.push(a);
      a.lvl = w.waterLevelAt(g.cx, g.cz);
      if (!sim.pickWater(a, g.cx, g.cz, 0, 4, false)) {
        a.tx = g.cx;
        a.tz = g.cz;
      }
      a.x = a.hx = a.tx;
      a.z = a.hz = a.tz;
      a.lvl = w.waterLevelAt(a.x, a.z);
      a.y = a.hy = a.lvl + floatY(a.kind.spec) * a.s;
      setMode(a, SWIM, a.rng.range(20, 60));
    }
  };
  /** A hawk or a buzzard soaring in circles over the back half of the hole. */
  const soarers = (id: 'hawk' | 'buzzard') => {
    for (let i = 0; i < want(id); i++) {
      const a = add(id);
      const m = w.path[Math.floor(w.path.length * rng.range(0.5, 0.95))];
      a.cx = a.hx = m.x + rng.range(-25, 25);
      a.cz = a.hz = m.z + rng.range(-25, 25);
      a.ch = rng.range(22, 34);
      a.cr = rng.range(28, 42);
      a.x = a.cx + a.cr;
      a.z = a.cz;
      a.y = sim.floorAt(a.x, a.z) + a.ch;
      a.air = true;
      a.spd = 8;
      setMode(a, SOAR, rng.range(30, 60));
      a.sub = rng.next() < 0.5 ? 1 : -1;
    }
  };
  /** One covey of quail or grouse on the ground just off the fairway. */
  const covey = (id: 'quail' | 'grouse', need: number, o0: number, o1: number) => {
    const nq = want(id);
    if (!(nq > 0 && spots.edge(rng, need, spots.from(28), 0.92, o0, o1))) return;
    const g = group();
    g.cx = spots.x;
    g.cz = spots.z;
    for (let i = 0; i < nq; i++) {
      const a = add(id);
      a.group = g;
      g.members.push(a);
      if (!sim.pickGround(a, g.cx, g.cz, 0, 3.5, 0, 0, 0, 0.3, 'air')) {
        a.tx = g.cx + i * 0.3;
        a.tz = g.cz;
        if (!sim.habitat.clearOfWalls(a.tx, a.tz, sim.keep(a.kind))) a.tx = g.cx;
      }
      onGround(a, a.tx, a.tz);
      setMode(a, GROUND, a.rng.range(30, 90));
    }
  };
  /** Rabbits or hares grazing apart, each `o0`..`o1` m past the fairway's edge on `need` ground. */
  const grazers = (id: 'rabbit' | 'hare', need: number, o0: number, o1: number) => {
    for (let i = 0; i < want(id); i++) {
      if (!spots.edge(rng, need, spots.from(30), 0.95, o0, o1)) break;
      const a = add(id);
      onGround(a, spots.x, spots.z);
      setMode(a, R_GRAZE, 1);
      a.st = a.rng.range(0, 4);
    }
  };

  switch (w.theme) {
    case 'forest':
    case 'savanna':
      squirrels();
      songbirds(['robin', 'junco']);
      corvids('crow', F_FAIR | F_ROUGH, [Math.max(0.35, spots.from(40)), 0.8, -8, 2], 0.5, 0.4, 35);
      ducks(false);
      deer('deer');
      break;
    case 'urban':
      // Tame: they let a golfer come nearer (THEME_LIFE), and keep to the lawns, off the paths.
      squirrels();
      songbirds(['robin', 'sparrow']);
      corvids('crow', F_FAIR | F_ROUGH, [Math.max(0.35, spots.from(40)), 0.8, -8, 2], 0.5, 0.45, 40);
      ducks(true);
      // Where the mown lawn gives way to the longer grass under the trees and hedges.
      grazers('rabbit', F_ROUGH, 3, 12);
      break;
    case 'highlands':
      soarers('buzzard');
      corvids('raven', F_DEEP | F_ROUGH | F_FAIR | F_ROCK, [Math.max(0.3, spots.from(40)), 0.85, -6, 8], 0.6, 0.5, 45);
      // In the heather, a few meters off the short turf.
      covey('grouse', F_DEEP, 2, 12);
      grazers('hare', F_DEEP | F_ROUGH, 3, 14);
      deer('reddeer');
      break;
    case 'links':
      links();
      break;
    case 'desert':
      soarers('hawk');
      corvids('raven', F_DIRT | F_FAIR | F_ROUGH, [Math.max(0.3, spots.from(40)), 0.85, -6, 6], 0.6, 0.5, 40);
      covey('quail', F_DIRT | F_SAND | F_ROUGH, 1, 8);
      for (let i = 0; i < want('lizard'); i++) {
        if (!spots.lizardRock(rng)) break;
        const a = add('lizard');
        onGround(a, spots.x, spots.z);
        setMode(a, L_BASK, 1);
        a.st = a.rng.range(3, 12);
      }
      for (let i = 0; i < want('jackrabbit'); i++) {
        if (!spots.edge(rng, F_DIRT | F_ROUGH, spots.from(30), 0.95, 2, 10)) break;
        const a = add('jackrabbit');
        onGround(a, spots.x, spots.z);
        setMode(a, R_GRAZE, 1);
      }
      deer('muledeer');
      break;
    default: {
      const none: never = w.theme;
      throw new Error(`No wildlife for theme ${String(none)}`);
    }
  }

  /** Gulls, rabbits in the marram, and, where the hole meets the sea, pelicans and sanderlings. */
  function links(): void {
    const coast = sim.habitat.coast;
    for (let i = 0; i < want('gull'); i++) {
      const a = add('gull');
      const stand = i % 5 < 2;
      // One on the beach where there is one, the rest out on the fairway's landing ground.
      const beach = coast && i % 5 === 0;
      const need = beach ? F_SHORE | F_SAND : F_SAND | F_FAIR | F_ROUGH;
      if (stand && (beach ? spots.cell(rng, need) : spots.edge(rng, need, Math.max(0.35, spots.from(40)), 0.9, -10, 6))) {
        onGround(a, spots.x, spots.z);
        setMode(a, GROUND, a.rng.range(20, 60));
      } else {
        spots.edge(rng, 0, 0.25, 1, 6, 28);
        a.cx = a.hx = spots.x;
        a.cz = a.hz = spots.z;
        a.ch = a.rng.range(7, 15);
        a.cr = a.rng.range(14, 26);
        a.x = a.cx + a.rng.range(-5, 5);
        a.z = a.cz + a.rng.range(-5, 5);
        a.y = sim.floorAt(a.x, a.z) + a.ch;
        a.air = true;
        setMode(a, HANG, a.rng.range(8, 30));
        a.sub = a.rng.next() < 0.5 ? 1 : -1;
      }
    }
    grazers('rabbit', F_DEEP, 1.5, 9);
    if (coast) {
      // Two lines on the better tiers, out of step, so one comes past the hole every half minute or so.
      for (const [key, phase] of [['pelLine', 0], ['pelLine2', 1]] as const) {
        const nLine = want(key);
        if (nLine <= 0) continue;
        const g = group();
        let lead: Animal | null = null;
        for (let i = 0; i < nLine; i++) {
          const a = add('pelican');
          a.group = g;
          g.members.push(a);
          a.rank = i;
          a.role = i === 0 ? P_LEAD : P_LINE;
          a.air = true;
          setMode(a, LINE, 1e9);
          if (!lead) {
            lead = a;
            // Somewhere on a pass, often already in sight of the hole; the second line on the far leg.
            a.sub = rng.next() < 0.5 ? 1 : -1;
            nextLeg(sim, a);
            const along = a.t2 - a.sub * (phase === 0 ? rng.range(120, 600) : rng.range(-40, 60));
            sim.habitat.shorePoint(along, a.cr, a);
            const ahead = { x: 0, z: 0 };
            sim.habitat.shorePoint(along + a.sub * 10, a.cr, ahead);
            a.yaw = Math.atan2(ahead.x - a.x, ahead.z - a.z);
            a.y = coast.level + a.ch;
          } else {
            const fx = Math.sin(lead.yaw);
            const fz = Math.cos(lead.yaw);
            a.x = lead.x - fx * 3.2 * i;
            a.z = lead.z - fz * 3.2 * i;
            a.y = lead.y;
            a.yaw = lead.yaw;
          }
          a.spd = a.kind.fly!.speed;
          a.hx = a.x;
          a.hz = a.z;
        }
      }
      for (let i = 0; i < want('pelFloat'); i++) {
        if (!spots.sea(rng, 10, 40, 90)) break;
        const a = add('pelican');
        a.role = P_FLOAT;
        a.x = a.hx = spots.x;
        a.z = a.hz = spots.z;
        a.lvl = coast.level;
        a.y = a.hy = a.lvl + floatY(a.kind.spec) * a.s;
        setMode(a, SWIM, a.rng.range(30, 90));
      }
      // Standers roost together on the beach nearest the play, a few meters apart.
      let roost: Animal | null = null;
      for (let i = 0; i < want('pelStand'); i++) {
        const probe = makeAnimal(-1, KINDS.pelican, rng, 0);
        const near = roost && sim.pickGround(probe, roost.x, roost.z, 1.8, 5, F_SHORE, 0, 0, 0.3, 'air');
        if (near) {
          spots.x = probe.tx;
          spots.z = probe.tz;
        } else if (!spots.beach(rng)) break;
        const a = add('pelican');
        a.role = P_STAND;
        roost ??= a;
        onGround(a, spots.x, spots.z);
        setMode(a, GROUND, a.rng.range(60, 150));
        a.st = a.rng.range(5, 20);
      }
      for (let i = 0; i < want('pelFish'); i++) {
        if (!spots.sea(rng, 30, 70, 140)) break;
        const a = add('pelican');
        a.role = P_FISH;
        a.cx = a.hx = spots.x;
        a.cz = a.hz = spots.z;
        a.cr = a.rng.range(15, 22);
        a.ch = a.rng.range(9, 14);
        a.x = a.cx + a.cr;
        a.z = a.cz;
        a.y = coast.level + a.ch;
        a.air = true;
        a.spd = 9;
        setMode(a, SOAR, a.rng.range(10, 25));
        a.sub = 1;
      }
      const nSand = want('sanderling');
      if (nSand > 0 && spots.cell(rng, F_WET)) {
        const g = group();
        g.cx = spots.x;
        g.cz = spots.z;
        for (let i = 0; i < nSand; i++) {
          const a = add('sanderling');
          a.group = g;
          g.members.push(a);
          if (!sim.pickGround(a, g.cx, g.cz, 0, 4, F_WET, 0, 0, 0.3, 'air')) {
            a.tx = g.cx + i * 0.3;
            a.tz = g.cz;
          }
          onGround(a, a.tx, a.tz);
          setMode(a, GROUND, a.rng.range(20, 50));
        }
      }
    }
  }

  sim.allocate();
  // Start each one in its pose, so nothing unfolds on the first frame.
  for (const a of sim.animals) {
    const P = sim.poses;
    const o = a.o;
    if (a.kind.spec.rig === 'bird') {
      const up = a.air;
      P[o + B_FOLD] = up ? 0.08 : 1;
      P[o + B_TUCK] = up ? 1 : a.mode === SWIM ? 0.7 : 0;
      if (a.kind.base === 'pelican') {
        P[o + B_RETRACT] = up ? 1 : 0.6;
        P[o + B_NECK] = up ? -0.55 : -0.15;
        P[o + B_HEADP] = up ? 0.55 : 1.2;
      }
    } else if (a.kind.base === 'squirrel') {
      P[o + M_TAIL] = 2.1;
    } else if (a.kind.base === 'jackrabbit') {
      P[o + M_TAIL] = -1.1;
    }
  }
}

/** Finds starting spots near the fairway. Writes x, z. */
class Spot {
  x = 0;
  z = 0;
  /** The viewpoint the deer spot was chosen to be seen from, if any. */
  view: View | null = null;
  private readonly near: TreeInstance[] = [];
  constructor(private readonly sim: WildlifeSim) {}

  /** Most of a deer at (x, z) shows from the chosen viewpoint (true when there is none). */
  inView(x: number, z: number): boolean {
    const v = this.view;
    return !v || sightFrom(this.sim, v.x, v.y, v.z, x, z, this.near) >= 0.66;
  }

  /** The fraction of the way down the fairway that is `m` meters from the tee, so nothing starts on top of it. */
  from(m: number): number {
    const L = Math.max(1, this.sim.world.path.length * 2);
    return Math.min(0.5, Math.max(0.08, m / L));
  }

  /** A spot beside the fairway, between `a0` and `a1` of the way down it, `o0`..`o1` m past its edge. */
  edge(rng: WildlifeSim['rng'], need: number, a0: number, a1: number, o0: number, o1: number): boolean {
    const w = this.sim.world;
    const probe = makeAnimal(-1, KINDS.robin, rng, 0);
    for (let i = 0; i < 60; i++) {
      const j = Math.floor(w.path.length * rng.range(a0, a1));
      const p = w.path[Math.min(w.path.length - 1, j)];
      const q = w.path[Math.min(w.path.length - 1, j + 1)];
      let tx = q.x - p.x;
      let tz = q.z - p.z;
      const l = Math.hypot(tx, tz) || 1;
      tx /= l;
      tz /= l;
      const side = rng.next() < 0.5 ? -1 : 1;
      const off = w.pathHalfWidth[Math.min(w.pathHalfWidth.length - 1, j)] + rng.range(o0, o1);
      const x = p.x - tz * off * side;
      const z = p.z + tx * off * side;
      if (!this.sim.groundOk(x, z, need, probe.kind, 0.4)) continue;
      this.x = x;
      this.z = z;
      return true;
    }
    return false;
  }

  /** Any cell with all of `need`, in sight of the fairway and open to stand on. */
  cell(rng: WildlifeSim['rng'], need: number): boolean {
    const h = this.sim.habitat;
    const all = need | F_OPEN_NEAR;
    const hits: number[] = [];
    for (let i = 0; i < h.flags.length; i++) if ((h.flags[i] & all) === all) hits.push(i);
    const probe = makeAnimal(-1, KINDS.sanderling, rng, 0);
    for (let k = 0; k < 30 && hits.length > 0; k++) {
      const i = hits[rng.int(hits.length)];
      const x = h.x0 + ((i % h.cols) + rng.range(0.2, 0.8)) * 2;
      const z = h.z0 + (Math.floor(i / h.cols) + rng.range(0.2, 0.8)) * 2;
      if (!this.sim.groundOk(x, z, need, probe.kind, 0.3)) continue;
      this.x = x;
      this.z = z;
      return true;
    }
    return false;
  }

  /** Open water near the fairway: the sea, or a pond or creek (`pond`: a duck pond only). */
  water(rng: WildlifeSim['rng'], sea: boolean, pond = false): boolean {
    const w = this.sim.world;
    if (pond && !w.water.some(duckPond)) return false;
    const probe = makeAnimal(-1, KINDS.drake, rng, 0);
    for (let i = 0; i < 40; i++) {
      const p = w.path[rng.int(w.path.length)];
      if (this.sim.pickWater(probe, p.x, p.z, 0, 60, sea) && (!pond || inPond(w, probe.tx, probe.tz))) {
        this.x = probe.tx;
        this.z = probe.tz;
        return true;
      }
    }
    return false;
  }

  /** On the sea, `d0`..`d1` m out from the water's edge, within `span` m along the shore of the play. */
  sea(rng: WildlifeSim['rng'], d0: number, d1: number, span: number): boolean {
    const h = this.sim.habitat;
    const c = h.coast;
    if (!c) return false;
    const probe = makeAnimal(-1, KINDS.pelican, rng, 0);
    const p = { x: 0, z: 0 };
    for (let i = 0; i < 40; i++) {
      // Widen the search if the stretch by the play has no room.
      const along = c.play + rng.range(-span, span) * (1 + i * 0.05);
      h.shorePoint(along, rng.range(d0, d1), p);
      if (this.sim.pickWater(probe, p.x, p.z, 0, 3, true)) {
        this.x = probe.tx;
        this.z = probe.tz;
        return true;
      }
    }
    return false;
  }

  /**
   * Open beach by the sea, the best of a few tries: in the aim camera's view from the tee and not
   * far off if there is such a beach, else the shore nearest the play.
   */
  beach(rng: WildlifeSim['rng']): boolean {
    const h = this.sim.habitat;
    const c = h.coast;
    if (!c) return false;
    const p = { x: 0, z: 0 };
    h.shorePoint(c.play, 0, p);
    const tee = this.sim.world.tees.pro;
    const fx = Math.sin(tee.heading);
    const fz = -Math.cos(tee.heading);
    let best = Infinity;
    let bx = 0;
    let bz = 0;
    for (let k = 0; k < 24; k++) {
      if (!this.cell(rng, F_SHORE | F_SAND)) break;
      const dx = this.x - tee.x;
      const dz = this.z - tee.z;
      const dt = Math.hypot(dx, dz);
      const cos = (dx * fx + dz * fz) / (dt || 1);
      // Inside about 38 degrees of the line off the tee, and past the golfer's own space.
      const seen = cos > 0.79 && dt > 30;
      const d = seen ? dt : 60 + Math.hypot(this.x - p.x, this.z - p.z);
      if (d < best) {
        best = d;
        bx = this.x;
        bz = this.z;
      }
    }
    if (best === Infinity) return false;
    this.x = bx;
    this.z = bz;
    return true;
  }

  climbTree(rng: WildlifeSim['rng']): import('../../core/types').TreeInstance | null {
    const list = this.sim.habitat.climbs;
    const w = this.sim.world;
    for (let i = 0; i < 40 && list.length > 0; i++) {
      const t = list[rng.int(list.length)];
      const pi = w.pathInfo(t.x, t.z);
      if (pi.along < 25) continue;
      if (Math.abs(pi.offset) - pi.halfWidth > 12) continue;
      if (this.sim.animals.some((a) => a.tree === t)) continue;
      return t;
    }
    return null;
  }

  /**
   * Where a group of deer grazes: beside the fairway but off it, well clear of the tee (so the
   * golfer there does not move them on) and of the basket, out of the line off the tee. In the
   * forest the edge of the trees, a clearing, or the margin of a creek or pond; in the desert open
   * flats and wash edges among the junipers; on the moor open heather and turf, against the sky
   * and the hill rather than among the pines and the gorse. Deer are there to be seen: a spot 30
   * to 80 m from the aim camera on the tee or where a drive lands, in its view and with most of the
   * body clear of trunks, crowns, brush, and walls, wins over any that is not. The best of a few
   * hundred tries.
   */
  deer(rng: WildlifeSim['rng'], k: KindDef): boolean {
    const sim = this.sim;
    const h = sim.habitat;
    const w = sim.world;
    // Out in the light at the very edge of the trees is the woods' own picture.
    const forest = w.theme === 'forest';
    const band = THEME_LIFE[w.theme].deerBand;
    const tee = w.tees.pro;
    const fx = Math.sin(tee.heading);
    const fz = -Math.cos(tee.heading);
    const bl = Math.hypot(w.basket.x - tee.x, w.basket.z - tee.z) || 1;
    const bx = (w.basket.x - tee.x) / bl;
    const bz = (w.basket.z - tee.z) / bl;
    const views = deerViews(sim);
    const near: TreeInstance[] = [];
    // Each hole its own picture: how far off the group likes to be seen and on which side, so they
    // are not in the same corner of the view hole after hole.
    const look = rng.fork('look');
    const dPref = look.range(46, 68);
    const sidePref = look.next() < 0.5 ? -1 : 1;
    const bend = bendOf(w.path);
    let best = -Infinity;
    let sx = 0;
    let sz = 0;
    let sv: View | null = null;
    let tries = 700;
    for (let n = 0; n < tries; n++) {
      // Nothing in view yet: a clearing in sight may be a small target, so look harder for one.
      if (n === 699 && best < VIEW_BONUS) tries = 1700;
      let x: number;
      let z: number;
      let f: number;
      if (n < 400 || n >= 700) {
        // Most tries in a viewpoint's field: a clearing in sight is a small target.
        const v = views[n & 1];
        const ang = Math.atan2(v.dx, v.dz) + rng.range(-VIEW_HALF, VIEW_HALF);
        const r = rng.range(VIEW_NEAR, VIEW_FAR);
        x = v.x + Math.sin(ang) * r;
        z = v.z + Math.cos(ang) * r;
        f = h.at(x, z);
      } else {
        const i = rng.int(h.flags.length);
        f = h.flags[i];
        x = h.x0 + ((i % h.cols) + rng.range(0.2, 0.8)) * 2;
        z = h.z0 + (Math.floor(i / h.cols) + rng.range(0.2, 0.8)) * 2;
      }
      if ((f & (F_DRY | F_OPEN)) !== (F_DRY | F_OPEN) || f & F_FAIR) continue;
      const dTee = Math.min(Math.hypot(x - tee.x, z - tee.z), Math.hypot(x - w.tees.am.x, z - w.tees.am.z));
      if (dTee < 42 || Math.hypot(x - w.basket.x, z - w.basket.z) < 30) continue;
      // Room to run on every side: a group against the edge of the world has nowhere to go.
      if (Math.min(x - w.bounds.minX, w.bounds.maxX - x, z - w.bounds.minZ, w.bounds.maxZ - z) < 14) continue;
      // Not in the line off the tee, toward the basket or down the fairway.
      const dx = x - tee.x;
      const dz = z - tee.z;
      let inLine = false;
      for (const [ux, uz] of [[fx, fz], [bx, bz]]) {
        const along = dx * ux + dz * uz;
        if (along > 0 && along < 70 && Math.abs(dx * uz - dz * ux) < 4 + along * 0.25) inLine = true;
      }
      if (inLine) continue;
      const pi = w.pathInfo(x, z);
      const off = Math.abs(pi.offset) - pi.halfWidth;
      if (off < 4 || off > band) continue;
      if (!deerGround(sim, k, x, z, 0.9)) continue;
      const trees = w.treesNear(x, z, 12, near);
      let tall = 0;
      let low = 0;
      for (const t of trees) {
        if (t.archetype === 'shrub') low++;
        else tall++;
      }
      let score = rng.next() * 0.6;
      switch (w.theme) {
        case 'forest':
        case 'savanna':
          // An edge: trees close by, the spot itself open.
          score += Math.min(1, tall / 4) * (1 - Math.min(1, h.shadeAt(x, z) * 1.5)) * 2;
          if (f & (F_DEEP | F_ROUGH)) score += 0.4;
          if (this.waterNear(x, z, 5)) score += 1.2;
          break;
        case 'highlands':
          // Out on the open moor: nothing tall about it, little gorse, on the heather or the turf.
          score += (tall === 0 ? 1.2 : 0) - Math.min(1, low / 4) * 0.8;
          if (f & (F_DEEP | F_ROUGH)) score += 0.4;
          if (this.waterNear(x, z, 5)) score += 0.6;
          break;
        case 'links':
        case 'urban':
          // No deer live here (CAST): nothing to choose between.
          break;
        case 'desert':
          // Among the junipers and the brush, by a sandy wash or a pond.
          score += Math.min(1, (tall + low * 0.5) / 3) * 1.5;
          if (this.flagNear(x, z, 3, F_SAND)) score += 0.6;
          if (f & (F_DIRT | F_ROUGH)) score += 0.3;
          if (this.waterNear(x, z, 5)) score += 1;
          break;
      }
      // The bend of a dogleg: where the eye goes on past the turn.
      if (bend && Math.hypot(x - bend.x, z - bend.z) < 25) score += 1;
      // Never behind the tee, even with nothing in view: a group there is never seen at all.
      const ahead = dx * fx + dz * fz;
      if (ahead < 25) score -= 2 + (25 - ahead) * 0.05;
      // Not behind the green, and not far past where the player looks, even where nothing is in view:
      // walking up, they come into sight.
      const bx0 = x - w.basket.x;
      const bz0 = z - w.basket.z;
      if (bx0 * bx + bz0 * bz > 0) score -= 1.5;
      score -= Math.max(0, Math.min(Math.hypot(x - views[0].x, z - views[0].z), Math.hypot(x - views[1].x, z - views[1].z)) - VIEW_FAR) * 0.03;
      // In plain view from a viewpoint, far ahead of anything that is not. Sight lines cost, so
      // only for a spot that could still win.
      let from: View | null = null;
      if (score + VIEW_BONUS + TEE_BONUS + 6 > best) {
        let seen = 0;
        let fromTee = 0;
        let fromLand = 0;
        let glimpse = 0;
        for (const v of views) {
          const ex = x - v.x;
          const ez = z - v.z;
          const d = Math.hypot(ex, ez);
          if (d < VIEW_NEAR - 5 || d > VIEW_FAR + 20) continue;
          if ((ex * v.dx + ez * v.dz) / d < Math.cos(VIEW_HALF)) continue;
          // Far enough from the golfer there to graze on rather than walk off.
          if (Math.hypot(x - v.gx, z - v.gz) < 40) continue;
          // Not behind the green: on a short hole the view down it ends at the basket.
          if (ex * v.bx + ez * v.bz > v.bd - 5) continue;
          const vis = sightFrom(sim, v.x, v.y, v.z, x, z, near);
          if (vis < 0.66 || d < VIEW_NEAR || d > VIEW_FAR) {
            // Where no spot shows well, one that shows in part, or a little nearer or farther.
            if (vis > 0.3) glimpse = Math.max(glimpse, vis);
            continue;
          }
          // Near this hole's own distance, and on its own side of the view.
          const right = ex * -v.dz + ez * v.dx > 0 ? 1 : -1;
          const here = vis + 1 - Math.abs(d - dPref) / 40 + (right === sidePref ? 1 : 0);
          if (v === views[0]) fromTee = here;
          else fromLand = here;
          if (here > seen) {
            seen = here;
            from = v;
          }
        }
        if (seen <= 0 && glimpse > 0) score += VIEW_BONUS * 0.5 + glimpse;
        if (seen > 0) {
          // The tee's view first: every player has it, and for longest. Seen from both is better
          // still; in the woods, out in the light at the very edge of the trees.
          score += VIEW_BONUS + (fromTee > 0 ? TEE_BONUS + fromTee * 1.5 : 0) + fromLand + (fromTee > 0 && fromLand > 0 ? 0.5 : 0);
          if (fromTee > 0) from = views[0];
          if (forest) score += (1 - Math.min(1, h.shadeAt(x, z) * 1.5)) + (off < 10 ? 0.6 : 0);
        }
      }
      // By a wall, only where the first of them has room to walk clear of another (see roomFor).
      if (score > best && (!h.walled || roomFor(sim, k, x, z))) {
        best = score;
        sx = x;
        sz = z;
        sv = from;
      }
    }
    if (best === -Infinity) return false;
    this.x = sx;
    this.z = sz;
    this.view = sv;
    return true;
  }

  /** A pond or creek (not the sea) within `cells` raster cells. */
  private waterNear(x: number, z: number, cells: number): boolean {
    const h = this.sim.habitat;
    for (let r = -cells; r <= cells; r++) {
      for (let c = -cells; c <= cells; c++) {
        const f = h.at(x + c * 2, z + r * 2);
        if (f & F_WATER && !(f & F_SEA)) return true;
      }
    }
    return false;
  }

  private flagNear(x: number, z: number, cells: number, flag: number): boolean {
    const h = this.sim.habitat;
    for (let r = -cells; r <= cells; r++) for (let c = -cells; c <= cells; c++) if (h.at(x + c * 2, z + r * 2) & flag) return true;
    return false;
  }

  /** Bare slickrock beside a boulder, well down the hole. */
  lizardRock(rng: WildlifeSim['rng']): boolean {
    const rocks = this.sim.habitat.rocks;
    const w = this.sim.world;
    const probe = makeAnimal(-1, KINDS.lizard, rng, 0);
    for (let i = 0; i < 50 && rocks.length > 0; i++) {
      const r = rocks[rng.int(rocks.length)];
      if (w.pathInfo(r.x, r.z).along < 25) continue;
      const ang = rng.range(0, Math.PI * 2);
      const d = r.radius + rng.range(0.6, 2.5);
      const x = r.x + Math.cos(ang) * d;
      const z = r.z + Math.sin(ang) * d;
      if (!this.sim.groundOk(x, z, F_ROCK | F_DIRT | F_SAND, probe.kind, 0.15)) continue;
      if (this.sim.animals.some((a) => a.kind.id === 'lizard' && Math.hypot(a.x - x, a.z - z) < 8)) continue;
      this.x = x;
      this.z = z;
      return true;
    }
    return false;
  }
}

/** A deer spot counts as seen from 30 to 80 m off, inside 30 degrees of where the camera looks. */
const VIEW_NEAR = 30;
const VIEW_FAR = 80;
const VIEW_HALF = 0.52;
/** Being seen outweighs every other merit of a spot, and being seen from the tee more so. */
const VIEW_BONUS = 8;
const TEE_BONUS = 2.5;
/** Where a drive usually comes to rest (m from the tee), or most of the way down a short hole. */
const LAND_M = 80;

export interface View {
  /** The camera, and the unit direction it looks along the ground. */
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  /** Where the golfer stands for that view. */
  gx: number;
  gz: number;
  /** The unit direction to the basket and how far it is, so nothing counts as seen past it. */
  bx: number;
  bz: number;
  bd: number;
}

/**
 * The two places a player looks from on every hole: the aim camera behind the pro tee, and behind
 * where a drive usually comes to rest (LAND_M out, or 60% of the way down a short hole), looking on
 * down the fairway.
 */
export function deerViews(sim: WildlifeSim): View[] {
  const w = sim.world;
  const h = sim.habitat;
  const tee = w.tees.pro;
  const fx = Math.sin(tee.heading);
  const fz = -Math.cos(tee.heading);
  const view = (x: number, z: number, dx: number, dz: number, gx: number, gz: number): View => {
    const bd = Math.hypot(w.basket.x - x, w.basket.z - z) || 1;
    return { x, y: h.groundY(gx, gz) + 2.5, z, dx, dz, gx, gz, bx: (w.basket.x - x) / bd, bz: (w.basket.z - z) / bd, bd };
  };
  const out: View[] = [view(tee.x - fx * 7.6, tee.z - fz * 7.6, fx, fz, tee.x, tee.z)];
  let li = w.path.findIndex((q) => Math.hypot(q.x - tee.x, q.z - tee.z) > LAND_M);
  if (li < 0 || li > w.path.length * 0.6) li = Math.floor(w.path.length * 0.6);
  const p = w.path[li];
  const q = w.path[Math.min(w.path.length - 1, li + 25)];
  const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
  const dx = (q.x - p.x) / l;
  const dz = (q.z - p.z) / l;
  out.push(view(p.x - dx * 7.6, p.z - dz * 7.6, dx, dz, p.x, p.z));
  return out;
}

/** Sight lines to a standing deer: its rump, middle, and nose (m across the view) at its legs, body, and head (m up). */
const SIGHT_X = [-0.6, 0, 0.6];
const SIGHT_Y = [0.55, 0.95, 1.35];

const sightWalls: WallBox[] = [];

/**
 * How much of a deer standing at (x, z) shows from the eye at (ex, ey, ez), 0..1: of nine sight
 * lines (rump, middle, and nose; legs, body, and head), the share that no trunk, crown, shrub,
 * wall, or rise of the ground cuts. A trunk in front hides a strip of the deer, not all of it.
 */
export function sightFrom(sim: WildlifeSim, ex: number, ey: number, ez: number, x: number, z: number, near: TreeInstance[]): number {
  const w = sim.world;
  const gy = sim.habitat.groundY(x, z);
  const lx = x - ex;
  const lz = z - ez;
  const L = Math.hypot(lx, lz) || 1;
  // Across the view at the deer.
  const px = -lz / L;
  const pz = lx / L;
  const cut = new Array<boolean>(9).fill(false);
  let left = 9;
  const seen = new Set<number>();
  for (let s = 2; s < L + 4 && left > 0; s += 6) {
    for (const t of w.treesNear(ex + (lx * s) / L, ez + (lz * s) / L, 8, near)) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      const along = ((t.x - ex) * lx + (t.z - ez) * lz) / L;
      // Behind the deer it hides nothing.
      if (along < 0.5 || along > L + 0.4) continue;
      for (let i = 0; i < 3; i++) {
        // This line's end, and the tree's distance from it.
        const qx = lx + px * SIGHT_X[i];
        const qz = lz + pz * SIGHT_X[i];
        const ql = Math.hypot(qx, qz) || 1;
        const off = Math.abs((t.x - ex) * qz - (t.z - ez) * qx) / ql;
        for (let j = 0; j < 3; j++) {
          const k = i * 3 + j;
          if (cut[k]) continue;
          const ry = ey + ((gy + SIGHT_Y[j] - ey) * along) / L - t.y;
          // Brush is drawn a little fuller than its numbers, and a trunk flares at its foot.
          if (ry < 0 || ry > t.height * (t.archetype === 'shrub' ? 1.15 : 1)) continue;
          let hit: boolean;
          if (t.archetype === 'shrub') hit = off < t.canopyRadius * 1.15;
          else if (off < sim.habitat.trunkRadius(t, ry) + 0.05) hit = true;
          else hit = off < crownAt(t, ry);
          if (hit) {
            cut[k] = true;
            left--;
          }
        }
      }
    }
  }
  // A wall between hides the heights it stands over, for all three lines across (they are close together).
  const walls = sim.habitat.wallsAlong(ex, ez, x, z, 0.3, sightWalls);
  for (let k = 0; k < walls.length && left > 0; k++) {
    const b = walls[k];
    if (!wallSpan(b, ex, ez, lx, lz, 0.3)) continue;
    for (let j = 0; j < 3; j++) {
      const y0 = ey + (gy + SIGHT_Y[j] - ey) * span.t0;
      const y1 = ey + (gy + SIGHT_Y[j] - ey) * span.t1;
      if (Math.min(y0, y1) >= b.y + b.top || Math.max(y0, y1) <= b.y + b.bottom) continue;
      for (let i = 0; i < 3; i++) {
        if (!cut[i * 3 + j]) {
          cut[i * 3 + j] = true;
          left--;
        }
      }
    }
  }
  // The ground itself: a rise or the lip of a hollow between hides it as surely as a trunk.
  // Every half meter: the lip of a wash is narrow.
  for (let s = 1; s < L - 0.6 && left > 0; s += 0.5) {
    const g = sim.habitat.groundY(ex + (lx * s) / L, ez + (lz * s) / L);
    for (let j = 0; j < 3; j++) {
      if (g <= ey + ((gy + SIGHT_Y[j] - ey) * s) / L) continue;
      for (let i = 0; i < 3; i++) {
        if (!cut[i * 3 + j]) {
          cut[i * 3 + j] = true;
          left--;
        }
      }
    }
  }
  // Most of the body, and the middle of it at that: a deer seen only at nose and rump does not read.
  return cut[4] ? Math.min(left / 9, 0.6) : left / 9;
}

/** Where the fairway turns most, when it turns enough to call it a dogleg. */
function bendOf(path: readonly { x: number; z: number }[]): { x: number; z: number } | null {
  let best = 0.35;
  let at: { x: number; z: number } | null = null;
  for (let i = 10; i + 10 < path.length; i++) {
    const a = path[i - 10];
    const b = path[i];
    const c = path[i + 10];
    const t = Math.abs(Math.atan2((b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z)));
    if (t > best) {
      best = t;
      at = b;
    }
  }
  return at;
}
