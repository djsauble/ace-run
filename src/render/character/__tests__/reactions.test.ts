import { describe, expect, it } from 'vitest';
import type { GolferDef, ReactionMood, ThrowOutcome } from '../../../core/types';
import { GOLFERS, golferById } from '../../../data/golfers';
import { CLIPS } from '../clips';
import { bi } from '../rig';
import { checkClip, clipSampler } from '../reactions-check';
import { LIBRARY_NAMES } from '../reactions-clips';
import {
  DEFAULT_REACTIONS, MOODS, pickReaction, ReactionChooser, REACTIONS, reactionChoices, reactionMood, signatureOf,
} from '../reactions';

const BUILT_IN = new Set(['idle', 'celebrate', 'fistPump', 'dejected', 'shrug', 'wave']);

/** Every clip id a golfer can play, with the golfer who plays it (so hats, hair, and height are theirs). */
function playedClips(): [GolferDef, string][] {
  const out: [GolferDef, string][] = [];
  const seen = new Set<string>();
  for (const g of GOLFERS) {
    for (const mood of MOODS) {
      for (const id of reactionChoices(g, mood)) {
        const key = `${g.id}|${id}`;
        if (seen.has(key) || BUILT_IN.has(id)) continue;
        seen.add(key);
        out.push([g, id]);
      }
    }
  }
  // Library clips nobody uses yet still have to be sound.
  const bo = golferById('bo');
  for (const id of LIBRARY_NAMES) if (!seen.has(`bo|${id}`)) out.push([bo, id]);
  return out;
}

describe('reaction library', () => {
  it('has at least twenty new clips, each with a motion, and the catalog and motions agree', () => {
    expect(LIBRARY_NAMES.length).toBeGreaterThanOrEqual(20);
    for (const id of LIBRARY_NAMES) expect(REACTIONS[id], id).toBeDefined();
    for (const [id, info] of Object.entries(REACTIONS)) {
      if (info.builtIn) expect(BUILT_IN.has(id), id).toBe(true);
      else expect(LIBRARY_NAMES, id).toContain(id);
      // A real motion, not the idle stand-in for unknown ids.
      expect(CLIPS[id], id).not.toBe(CLIPS.idle);
    }
  });

  it('gives each golfer exactly one signature, used by nobody else', () => {
    const sigs = Object.entries(REACTIONS).filter(([, i]) => i.signature);
    expect(sigs.length).toBe(GOLFERS.length);
    const owners = new Set(sigs.map(([, i]) => i.signature));
    for (const g of GOLFERS) expect(owners.has(g.id), g.id).toBe(true);
  });

  it('builds variants with modifiers, and refuses modifiers on the built-in clips', () => {
    const base = CLIPS.nodClap;
    const slow = CLIPS['nodClap:slow:small'];
    expect(slow).not.toBe(CLIPS.idle);
    expect(slow.end).toBeGreaterThan(base.end);
    expect(CLIPS['celebrate:slow']).toBe(CLIPS.idle);
    expect(CLIPS['noSuchClip']).toBe(CLIPS.idle);
  });
});

describe('reaction poses', () => {
  const clips = playedClips();

  it('start and end near idle, so they blend in and out', () => {
    for (const [g, id] of clips) {
      const r = checkClip(g, id);
      expect(r.startFromIdle, `${g.id} ${id} start`).toBeLessThan(0.03);
      expect(r.endFromIdle, `${g.id} ${id} end`).toBeLessThan(0.03);
    }
  }, 60000);

  it('keep both feet on or above the ground and planted feet still', () => {
    for (const [g, id] of clips) {
      const r = checkClip(g, id);
      expect(r.foot.m, `${g.id} ${id} at ${r.foot.t.toFixed(2)}`).toBeGreaterThan(-0.01);
      expect(r.slides, `${g.id} ${id}`).toEqual([]);
    }
  }, 60000);

  it('never put a hand inside the head or the torso, sampled at 60 Hz', () => {
    for (const [g, id] of clips) {
      const r = checkClip(g, id);
      expect(r.hits, `${g.id} ${id}`).toEqual([]);
    }
  }, 60000);

  it('never lock an elbow, fold a wrist, or snap a joint between frames', () => {
    for (const [g, id] of clips) {
      const r = checkClip(g, id);
      expect(r.elbow.deg, `${g.id} ${id} elbow at ${r.elbow.t.toFixed(2)}`).toBeLessThan(174);
      expect(r.wrist.deg, `${g.id} ${id} wrist at ${r.wrist.t.toFixed(2)}`).toBeLessThan(100);
      expect(r.jump.m, `${g.id} ${id} ${r.jump.joint} at ${r.jump.t.toFixed(2)}`).toBeLessThan(0.2);
    }
  }, 60000);

  it('mirror for a left-hander', () => {
    const kofi = golferById('kofi');
    const rightKofi: GolferDef = { ...kofi, id: 'kofi-right', handedness: 'right' };
    const L = clipSampler(kofi), Rt = clipSampler(rightKofi);
    for (const id of ['shadowBox', 'pointChains', 'flex', 'hatTip']) {
      for (const t of [0.3, 0.8, 1.3]) {
        const a = L.at(id, t), b = Rt.at(id, t);
        for (const [l, r] of [['hand_L', 'hand_R'], ['forearm_L', 'forearm_R'], ['foot_L', 'foot_R'], ['head', 'head']]) {
          const pl = a.pos[bi(l)], pr = b.pos[bi(r)];
          expect(pl.x, `${id} ${t} ${l}`).toBeCloseTo(-pr.x, 5);
          expect(pl.y, `${id} ${t} ${l}`).toBeCloseTo(pr.y, 5);
          expect(pl.z, `${id} ${t} ${l}`).toBeCloseTo(pr.z, 5);
        }
      }
    }
  });
});

describe('choosing a reaction', () => {
  it('never repeats a clip back to back, for any golfer and any run of moods', () => {
    for (const g of GOLFERS) {
      const c = new ReactionChooser(3);
      let last = '';
      for (let i = 0; i < 200; i++) {
        const mood = MOODS[(i * 7 + (i >> 2)) % MOODS.length];
        const id = c.next(g, mood);
        expect(id, `${g.id} ${mood} after ${last}`).not.toBe(last);
        last = id;
      }
    }
  });

  it('keeps each signature for aces and great moments', () => {
    for (const g of GOLFERS) {
      const sig = Object.keys(REACTIONS).find((id) => REACTIONS[id].signature === g.id)!;
      expect(pickReaction(g, 'ace', 1), g.id).toBe(sig);
      const greats = new Set(Array.from({ length: 60 }, (_, s) => pickReaction(g, 'great', s)));
      expect(greats.has(sig), g.id).toBe(true);
      for (const mood of ['good', 'ok', 'bad', 'awful'] as ReactionMood[]) {
        for (let s = 0; s < 60; s++) {
          const id = pickReaction(g, mood, s);
          expect(signatureOf(id), `${g.id} ${mood}`).toBeUndefined();
        }
      }
    }
  });

  it('never hands one golfer another golfer’s signature, even if a list says so', () => {
    const mara = golferById('mara');
    const greedy: GolferDef = { ...mara, reactions: { ace: ['cannonRoar'], good: ['sightLine', 'cannonRoar'] } };
    expect(pickReaction(greedy, 'ace', 0)).not.toBe('cannonRoar');
    for (let s = 0; s < 20; s++) expect(signatureOf(pickReaction(greedy, 'good', s))).toBeUndefined();
  });

  it('starts each round on its own seed, so rounds do not replay the same run', () => {
    const tomas = golferById('tomas');
    const run = (seed: number) => {
      const c = new ReactionChooser();
      c.reseed(seed);
      return Array.from({ length: 8 }, () => c.next(tomas, 'good')).join(',');
    };
    const runs = new Set([1, 2, 3, 4, 5, 6].map(run));
    expect(runs.size).toBeGreaterThan(1);
    expect(run(4)).toBe(run(4));
  });

  it('falls back on the library defaults for golfers without a list', () => {
    const plain: GolferDef = { ...golferById('bo'), reactions: undefined };
    for (const mood of MOODS) expect(DEFAULT_REACTIONS[mood]).toContain(pickReaction(plain, mood, 5));
  });
});

describe('moods from outcomes', () => {
  const o = (callouts: ThrowOutcome['callouts'], extra: Partial<ThrowOutcome> = {}): ThrowOutcome => ({
    holed: false, penalty: 0, reason: null, newLie: null, gimme: false, pickedUp: false,
    distanceThrownM: 50, distanceLeftM: 30, callouts, holeScore: null, ...extra,
  });

  it('maps outcomes the way a golfer would feel them', () => {
    expect(reactionMood(o(['ace'], { holed: true }))).toBe('ace');
    expect(reactionMood(o(['eagle', 'chains'], { holed: true }))).toBe('great');
    expect(reactionMood(o(['throwIn', 'birdie'], { holed: true }))).toBe('great');
    expect(reactionMood(o(['longPutt', 'par'], { holed: true }))).toBe('great');
    expect(reactionMood(o(['birdie', 'chains'], { holed: true }))).toBe('good');
    expect(reactionMood(o(['parked']))).toBe('good');
    expect(reactionMood(o(['par'], { holed: true }))).toBe('ok');
    expect(reactionMood(o(['bogey'], { holed: true }))).toBe('bad');
    expect(reactionMood(o(['spitOut']))).toBe('bad');
    expect(reactionMood(o(['ob'], { penalty: 1, reason: 'ob' }))).toBe('awful');
    expect(reactionMood(o(['water'], { penalty: 1, reason: 'water' }))).toBe('awful');
    expect(reactionMood(o(['doubleBogey'], { holed: true }))).toBe('awful');
    expect(reactionMood(o(['worse'], { holed: true }))).toBe('awful');
    expect(reactionMood(o(['fairway']))).toBeNull();
    // A missed putt stings from inside the circle, not from a long way out.
    expect(reactionMood(o([], { distanceLeftM: 2 }), { startLeftM: 6, putt: true })).toBe('bad');
    expect(reactionMood(o([], { distanceLeftM: 3 }), { startLeftM: 15, putt: true })).toBeNull();
  });

  it('counts a tree hit as bad only when it cost the throw', () => {
    expect(reactionMood(o(['treeHit'], { distanceLeftM: 80 }), { startLeftM: 100 })).toBe('bad');
    expect(reactionMood(o(['treeHit'], { distanceLeftM: 20 }), { startLeftM: 100 })).toBeNull();
    expect(reactionMood(o(['treeHit'], { distanceLeftM: 80 }))).toBeNull();
  });
});
