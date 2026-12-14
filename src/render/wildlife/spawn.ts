/**
 * Who lives on a hole, and where they start. Each theme has its cast; the quality tier sets how
 * many (Low drops the many-small kinds: sandpipers, juncos, lizards, and the fishing pelican).
 * Placement is deterministic for a hole and seed.
 */
import type { GraphicsQuality, ThemeId } from '../../core/types';
import {
  B_FOLD, B_HEADP, B_NECK, B_RETRACT, B_TUCK, makeAnimal, makeGroup, M_TAIL, POSE, setMode,
  type Animal, type Group,
} from './animal';
import { birdBrain, GROUND, HANG, LINE, nextLeg, P_FISH, P_FLOAT, P_LEAD, P_LINE, P_STAND, PERCH, SOAR, SWIM } from './birds';
import { F_DEEP, F_DIRT, F_FAIR, F_FOREST, F_NEAR, F_OPEN, F_ROCK, F_ROUGH, F_SAND, F_SHORE, F_WET } from './habitat';

const F_OPEN_NEAR = F_OPEN | F_NEAR;
import { floatY, KINDS, reach, standY, type KindId } from './kinds';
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
  },
  // Placeholder: borrowed from forest until the urban look is built.
  get urban(): Partial<Record<string, Tier>> { return CAST.forest; },
  // Placeholder: borrowed from desert until the highlands look is built.
  get highlands(): Partial<Record<string, Tier>> { return CAST.desert; },
};

const TIER: Record<GraphicsQuality, number> = { low: 0, medium: 1, high: 2, ultra: 3 };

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
    a.rch = reach(k.spec) * a.s;
    a.yaw = a.rng.range(-Math.PI, Math.PI);
    sim.animals.push(a);
    sim.brains.push(id === 'squirrel' ? squirrelBrain : id === 'rabbit' || id === 'jackrabbit' ? rabbitBrain : id === 'lizard' ? lizardBrain : birdBrain);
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

  if (w.theme === 'forest') {
    for (let i = 0; i < want('squirrel'); i++) {
      const t = spots.climbTree(rng);
      if (!t) break;
      const a = add('squirrel');
      a.tree = t;
      if (!sim.pickGround(a, t.x, t.z, 1.2, 5, F_FOREST | F_ROUGH | F_DIRT, 0, 0, 0.35)) {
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
    for (const id of ['robin', 'junco'] as const) {
      const n = want(id);
      if (n === 0) continue;
      const need = id === 'robin' ? F_FAIR | F_ROUGH : F_FOREST | F_ROUGH;
      if (!spots.edge(rng, need, spots.from(25), 0.92, id === 'robin' ? -2 : 1, id === 'robin' ? 4 : 9)) continue;
      const g = group();
      g.cx = spots.x;
      g.cz = spots.z;
      for (let i = 0; i < n; i++) {
        const a = add(id);
        a.group = g;
        g.members.push(a);
        if (!sim.pickGround(a, g.cx, g.cz, 0, 4, need) && !sim.pickGround(a, g.cx, g.cz, 0, 6, 0)) {
          a.tx = g.cx;
          a.tz = g.cz;
        }
        onGround(a, a.tx, a.tz);
        setMode(a, GROUND, a.rng.range(10, 40));
        a.st = a.rng.range(0, 2);
      }
    }
    if (want('crow') > 0 && spots.edge(rng, F_FAIR | F_ROUGH, Math.max(0.35, spots.from(40)), 0.8, -8, 2)) {
      const g = group();
      g.cx = spots.x;
      g.cz = spots.z;
      for (let i = 0; i < want('crow'); i++) {
        const a = add('crow');
        a.group = g;
        g.members.push(a);
        if (!sim.pickGround(a, g.cx, g.cz, 0.5, 5, 0)) {
          a.tx = g.cx + i;
          a.tz = g.cz;
        }
        onGround(a, a.tx, a.tz);
        setMode(a, GROUND, a.rng.range(15, 50));
        const p = rng.next() < 0.4 ? sim.pickPerch(a, g.cx, g.cz, 3, 35, true, false, false) : null;
        if (p) {
          a.perch = p;
          a.x = p.x;
          a.y = p.y;
          a.z = p.z;
          setMode(a, PERCH, a.rng.range(10, 40));
        }
      }
    }
    if (want('ducks') > 0 && spots.water(rng, false)) {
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
    }
  } else if (w.theme === 'links') {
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
    for (let i = 0; i < want('rabbit'); i++) {
      if (!spots.edge(rng, F_DEEP, spots.from(30), 0.95, 1.5, 9)) break;
      const a = add('rabbit');
      onGround(a, spots.x, spots.z);
      setMode(a, R_GRAZE, 1);
      a.st = a.rng.range(0, 4);
    }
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
        const near = roost && sim.pickGround(probe, roost.x, roost.z, 1.8, 5, F_SHORE);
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
          if (!sim.pickGround(a, g.cx, g.cz, 0, 4, F_WET)) {
            a.tx = g.cx + i * 0.3;
            a.tz = g.cz;
          }
          onGround(a, a.tx, a.tz);
          setMode(a, GROUND, a.rng.range(20, 50));
        }
      }
    }
  } else {
    for (let i = 0; i < want('hawk'); i++) {
      const a = add('hawk');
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
    if (want('raven') > 0 && spots.edge(rng, F_DIRT | F_FAIR | F_ROUGH, Math.max(0.3, spots.from(40)), 0.85, -6, 6)) {
      const g = group();
      g.cx = spots.x;
      g.cz = spots.z;
      for (let i = 0; i < want('raven'); i++) {
        const a = add('raven');
        a.group = g;
        g.members.push(a);
        if (!sim.pickGround(a, g.cx, g.cz, 0.6, 5, 0)) {
          a.tx = g.cx + i;
          a.tz = g.cz;
        }
        onGround(a, a.tx, a.tz);
        setMode(a, GROUND, a.rng.range(15, 50));
        const p = rng.next() < 0.5 ? sim.pickPerch(a, g.cx, g.cz, 3, 40, true, false, false) : null;
        if (p) {
          a.perch = p;
          a.x = p.x;
          a.y = p.y;
          a.z = p.z;
          setMode(a, PERCH, a.rng.range(10, 40));
        }
      }
    }
    const nq = want('quail');
    if (nq > 0 && spots.edge(rng, F_DIRT | F_SAND | F_ROUGH, spots.from(28), 0.92, 1, 8)) {
      const g = group();
      g.cx = spots.x;
      g.cz = spots.z;
      for (let i = 0; i < nq; i++) {
        const a = add('quail');
        a.group = g;
        g.members.push(a);
        if (!sim.pickGround(a, g.cx, g.cz, 0, 3.5, 0)) {
          a.tx = g.cx + i * 0.3;
          a.tz = g.cz;
        }
        onGround(a, a.tx, a.tz);
        setMode(a, GROUND, a.rng.range(30, 90));
      }
    }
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
      if (a.kind.id === 'pelican') {
        P[o + B_RETRACT] = up ? 1 : 0.6;
        P[o + B_NECK] = up ? -0.55 : -0.15;
        P[o + B_HEADP] = up ? 0.55 : 1.2;
      }
    } else if (a.kind.id === 'squirrel') {
      P[o + M_TAIL] = 2.1;
    }
  }
}

/** Finds starting spots near the fairway. Writes x, z. */
class Spot {
  x = 0;
  z = 0;
  constructor(private readonly sim: WildlifeSim) {}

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

  water(rng: WildlifeSim['rng'], sea: boolean): boolean {
    const probe = makeAnimal(-1, KINDS.drake, rng, 0);
    const w = this.sim.world;
    for (let i = 0; i < 40; i++) {
      const p = w.path[rng.int(w.path.length)];
      if (this.sim.pickWater(probe, p.x, p.z, 0, 60, sea)) {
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
