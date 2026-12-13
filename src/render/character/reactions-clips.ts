/**
 * The reaction library's motions, by name (catalog and moods in reactions.ts). Every clip starts and
 * ends at REST so it blends in and out of idle. Modifiers make variants of a shared clip: `:slow`
 * and `:quick` stretch time; `:small` and `:big` scale how far the pelvis, hips, spine, head, and
 * heels move from REST, leaving the arms' targets alone so a hand never ends up somewhere new.
 */
import { REST } from './clips-base';
import { Motion, type Key, type V3 } from './motion';
import type { PoseSpec } from './pose';
import { parseReactionId, type Modifier } from './reactions';
import type { ClipDef } from './reactions-keys';
import { CHEER } from './reactions-lib-cheer';
import { FRUSTRATION } from './reactions-lib-frustration';
import { SIGNATURE } from './reactions-lib-signature';
import { reachPost } from './reactions-reach';

const LIB: Record<string, ClipDef> = { ...SIGNATURE, ...CHEER, ...FRUSTRATION };

const TEMPO: Partial<Record<Modifier, number>> = { slow: 1.25, quick: 0.82 };
const SIZE: Partial<Record<Modifier, number>> = { small: 0.6, big: 1.2 };

/** A key with its body channels moved toward (f < 1) or away from (f > 1) REST. */
function scaleBody(k: Key, f: number): Key {
  if (f === 1) return k;
  const lv = (a: V3 | undefined, r: V3): V3 | undefined => (a ? [r[0] + (a[0] - r[0]) * f, r[1] + (a[1] - r[1]) * f, r[2] + (a[2] - r[2]) * f] : a);
  const out: Key = { ...k, pelvis: lv(k.pelvis, REST.pelvis!), hips: lv(k.hips, REST.hips!), chest: lv(k.chest, REST.chest!), look: lv(k.look, REST.look!) };
  if (k.fr) out.fr = [k.fr[0], k.fr[1], k.fr[2], k.fr[3] * f, k.fr[4] * f];
  if (k.fl) out.fl = [k.fl[0], k.fl[1], k.fl[2], k.fl[3] * f, k.fl[4] * f];
  return out;
}

/** Build a clip id (library name plus modifiers) into a motion, or null for an id not in the library. */
export function buildReaction(id: string): Motion | null {
  const p = parseReactionId(id);
  const def = p ? LIB[p.base] : undefined;
  if (!p || !def) return null;
  let tempo = 1, size = 1;
  for (const m of p.mods) {
    tempo *= TEMPO[m] ?? 1;
    size *= SIZE[m] ?? 1;
  }
  const keys = def.keys.map((k) => scaleBody({ ...k, u: k.u * tempo }, size));
  const start = keys[0].u, end = keys[keys.length - 1].u;
  const reach = def.reach ? reachPost(def.reach, tempo) : null;
  return new Motion(keys, {
    post: (spec, u, scale, solver) => {
      // The head looks where the keys say once the clip is under way; at its ends it matches idle's head.
      spec.lookFix = Math.min(smooth(start, start + 0.22, u), smooth(end, end - 0.3, u));
      if (FLAPPED.has(solver.rig.app.headwear.style)) limitHeadBack(spec);
      reach?.(spec, u, scale, solver);
    },
  });
}

/** Hats with a neck flap. The flap is rigid on the head, so a head thrown back pushes it into the upper back. */
const FLAPPED: ReadonlySet<string> = new Set(['sunHat']);
/** How far such a head may tip back from the line of the chest (deg); past it, only a little more gets through. */
const FLAP_BACK_DEG = 8;

function limitHeadBack(spec: PoseSpec): void {
  const floor = spec.hips.y + spec.chest.y - FLAP_BACK_DEG;
  if (spec.look.y < floor) spec.look.y = floor + (spec.look.y - floor) * 0.15;
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Library names that have motions here (the six built in live in clips.ts). */
export const LIBRARY_NAMES: readonly string[] = Object.keys(LIB);
