/**
 * What a planned throw does about the walls on its way, for the caddie's note: over one, through
 * a gate or a window, round the end of one, or, for a layup, short of one it leaves for the next
 * throw. Read from the perfect flight the plan previews, and nothing when that flight meets a wall
 * or a trunk. Lamp posts are trees as far as the note goes; a gate pier counts only as a jamb, so
 * two of them either side of the flight are a gate. Standing stones are never a gate.
 */
import { dist2D } from '../core/math';
import type { HoleWorld, Vec3, WallBox, WallKind } from '../core/types';
import type { FieldInfo } from './field';
import type { Probe } from './probe';
import { boxDistance, type Clip, clipBox, isPillar, type Pass, passBox } from './walls';

export type WallPlay = 'overWall' | 'gate' | 'window' | 'wallEnd' | 'wall';

/** A wall passed this close (m) on both sides is a gate passed through; on one side, an end gone round. */
const JAMB_M = 8;
const END_M = 10;
/** A layup is short of a wall that stands this close past its rest (m), on the way to the basket. */
const AHEAD_M = 40;

const near: WallBox[] = [];
const clip: Clip = { s0: 0, s1: 0 };
const pass: Pass = { gap: 0, a: 0, side: 0 };

/** Bits per wall run (WallBox.wall), reset per note. */
const OVER = 1, UNDER = 2, AROUND = 16;
const marks = new Map<number, number>();
const kinds = new Map<number, WallKind>();
/** Jambs: boxes passed beside, by id: room, distance along the flight there, and side. */
const jambs = new Map<number, { gap: number; s: number; left: boolean; kind: WallKind; wall: number }>();
/** Jambs either side within this much of each other along the flight (m) frame one opening. */
const ACROSS_M = 3;
/** A run that ends this close to a lone box (m) hangs on it: the box is a gate pier. */
const PIER_M = 1;

export function wallPlay(info: FieldInfo, lie: Vec3, p: Probe, layup: boolean): { play: WallPlay; kind: WallKind } | null {
  const w = info.world;
  const pts = p.points;
  const n = p.count;
  // A throw that meets a wall does not go over it, through it, or round it.
  if (p.wall || p.blocked) return null;
  marks.clear();
  kinds.clear();
  jambs.clear();
  let along = 0;
  const mark = (b: WallBox, bit: number) => {
    marks.set(b.wall, (marks.get(b.wall) ?? 0) | bit);
    kinds.set(b.wall, b.kind);
  };
  // The straight line from the lie to the rest: a wall the flight passes on the other side from it
  // was gone round.
  const cl = dist2D(lie.x, lie.z, p.rest.x, p.rest.z);
  const cx = cl > 1e-6 ? (p.rest.x - lie.x) / cl : 0;
  const cz = cl > 1e-6 ? (p.rest.z - lie.z) / cl : 0;
  for (let i = 1; i < n; i++) {
    const ax = pts[(i - 1) * 3], ay = pts[(i - 1) * 3 + 1], az = pts[(i - 1) * 3 + 2];
    const bx = pts[i * 3], by = pts[i * 3 + 1], bz = pts[i * 3 + 2];
    const seg = Math.hypot(bx - ax, bz - az);
    if (seg < 1e-6) continue;
    const ux = (bx - ax) / seg, uz = (bz - az) / seg;
    w.wallsNear((ax + bx) / 2, (az + bz) / 2, seg / 2 + END_M, near);
    for (let k = 0; k < near.length; k++) {
      const b = near[k];
      // A lamp post frames nothing; a gate pier or a standing stone may be a jamb, never a run.
      // Deadfall lies at shin height: any throw clears it, and nobody plans a shot round a log.
      if (b.kind === 'post' || b.kind === 'log') continue;
      const lone = isPillar(w, b);
      if (clipBox(b, ax, az, ux, uz, seg, 0, clip)) {
        if (lone) continue;
        const y = ay + ((by - ay) * (clip.s0 + clip.s1)) / (2 * seg);
        if (y > b.y + b.top) mark(b, OVER);
        else if (b.bottom > 0 && y < b.y + b.bottom) mark(b, UNDER);
        continue;
      }
      passBox(b, ax, az, ux, uz, seg, pass);
      const y = ay + ((by - ay) * pass.a) / seg;
      // Jambs: seen from above, that is the way it went, at any height short of a lintel over it.
      if (pass.gap < JAMB_M && !(b.bottom > 0 && y < b.y + b.bottom) && (lone ? pier(w, b) : endOfRun(w, b))) {
        const j = jambs.get(b.id);
        if (!j) jambs.set(b.id, { gap: pass.gap, s: along + pass.a, left: pass.side > 0, kind: b.kind, wall: b.wall });
        else if (pass.gap < j.gap) { j.gap = pass.gap; j.s = along + pass.a; j.left = pass.side > 0; }
      }
      if (lone) continue;
      if (y > b.y + b.top || (b.bottom > 0 && y < b.y + b.bottom)) continue;
      if (pass.gap < END_M && cl > 1e-6) {
        // Which side of the straight line the box stands on, against which side of the flight.
        const ahead = (b.x - lie.x) * cx + (b.z - lie.z) * cz;
        const chord = (b.x - lie.x) * cz - (b.z - lie.z) * cx;
        if (ahead > 0 && ahead < cl && Math.sign(chord) !== Math.sign(pass.side)) mark(b, AROUND);
      }
    }
    along += seg;
  }
  near.length = 0;
  let best: WallPlay | null = null;
  let kind: WallKind = 'brick';
  const rankOf = (q: WallPlay) => (q === 'window' ? 4 : q === 'gate' ? 3 : q === 'overWall' ? 2 : 1);
  for (const [wall, m] of marks) {
    let q: WallPlay | null = null;
    if (m & UNDER) q = m & OVER ? 'window' : 'gate';
    else if (m & OVER) q = 'overWall';
    else if (m & AROUND) q = 'wallEnd';
    if (q && (!best || rankOf(q) > rankOf(best))) { best = q; kind = kinds.get(wall)!; }
  }
  // Jambs on both sides, across the flight at about the same place: of one run, of two, or piers.
  // A run the flight went over or under frames nothing.
  const free = (j: { wall: number }) => ((marks.get(j.wall) ?? 0) & (OVER | UNDER)) === 0;
  if (!best || rankOf(best) < rankOf('gate')) {
    for (const a of jambs.values()) {
      if (!a.left || !free(a)) continue;
      let framed = false;
      for (const c of jambs.values()) if (!c.left && free(c) && Math.abs(c.s - a.s) < ACROSS_M && Math.min(a.s, c.s) > 0.5) { framed = true; break; }
      if (framed) { best = 'gate'; kind = a.kind; break; }
    }
  }
  if (best) return { play: best, kind };
  if (!layup) return null;
  // Nothing on the way: a wall a little past the rest, between it and the basket, is what it stops short of.
  const B = w.basket;
  const D = dist2D(p.rest.x, p.rest.z, B.x, B.z);
  if (D < 1) return null;
  const len = Math.min(AHEAD_M, D);
  const ux = (B.x - p.rest.x) / D, uz = (B.z - p.rest.z) / D;
  w.wallsNear(p.rest.x + (ux * len) / 2, p.rest.z + (uz * len) / 2, len / 2 + 0.5, near);
  let ahead: WallBox | null = null;
  for (let k = 0; k < near.length; k++) {
    const b = near[k];
    if (!pillar(w, b) && b.bottom <= 0 && clipBox(b, p.rest.x, p.rest.z, ux, uz, len, 0, clip)) { ahead = b; break; }
  }
  near.length = 0;
  return ahead ? { play: 'wall', kind: ahead.kind } : null;
}

const ends: WallBox[] = [];

/** Whether a box ends its run on one side or the other: an opening, or open ground, lies past it. */
function endOfRun(w: HoleWorld, b: WallBox): boolean {
  const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
  for (const sgn of [-1, 1]) {
    const ex = b.x + sgn * ux * (b.halfLength + 0.15);
    const ez = b.z + sgn * uz * (b.halfLength + 0.15);
    w.wallsNear(ex, ez, 0.5, ends);
    let joined = false;
    for (let k = 0; k < ends.length; k++) {
      const o = ends[k];
      if (o.id !== b.id && o.wall === b.wall && o.bottom <= 0.3 && boxDistance(o, ex, ez) < 0.1) { joined = true; break; }
    }
    ends.length = 0;
    if (!joined) return true;
  }
  return false;
}

/**
 * Whether a box on its own carries a fence or wall from its side: a gate pier. A standing stone or
 * a chimney stands clear of every run, so two of them are no gate.
 */
function pier(w: HoleWorld, b: WallBox): boolean {
  const r = Math.hypot(b.halfLength, b.halfThickness);
  w.wallsNear(b.x, b.z, r + PIER_M, ends);
  let found = false;
  for (let k = 0; k < ends.length; k++) {
    const o = ends[k];
    if (o.wall !== b.wall && o.kind !== 'post' && !isPillar(w, o) && boxDistance(o, b.x, b.z) < r + PIER_M) { found = true; break; }
  }
  ends.length = 0;
  return found;
}

/** A lamp post or a single standing stone: no run to go over or round. */
function pillar(w: HoleWorld, b: WallBox): boolean {
  return b.kind === 'post' || isPillar(w, b);
}
