import { describe, expect, it } from 'vitest';
import type { GolferDef, ReactionMood } from '../../core/types';
import { CLIPS } from '../../render/character/clips';
import { MOODS, parseReactionId, reactionInfo, REACTIONS } from '../../render/character/reactions';
import { hasBrim } from '../../render/character/reactions-reach';
import { FRIENDS, GOLFERS, ROSTER } from '../index';

const ids = (g: GolferDef, mood: ReactionMood) => g.reactions?.[mood] ?? [];
const base = (id: string) => parseReactionId(id)?.base ?? id;

describe('personal reaction sets', () => {
  it('cover every golfer, roster and friends', () => {
    expect(GOLFERS.length).toBe(ROSTER.length + FRIENDS.length);
    for (const g of GOLFERS) for (const mood of MOODS) expect(ids(g, mood).length, `${g.id} ${mood}`).toBeGreaterThan(0);
  });

  it('name only clips the library has', () => {
    for (const g of GOLFERS) {
      for (const mood of MOODS) {
        for (const id of ids(g, mood)) {
          expect(reactionInfo(id), `${g.id} ${mood} ${id}`).not.toBeNull();
          expect(CLIPS[id], `${g.id} ${mood} ${id}`).not.toBe(CLIPS.idle);
        }
      }
    }
  });

  it('have one signature, the golfer’s own, for the ace and first among great moments, and nowhere else', () => {
    for (const g of GOLFERS) {
      const sig = Object.keys(REACTIONS).find((id) => REACTIONS[id].signature === g.id);
      expect(sig, g.id).toBeDefined();
      expect(ids(g, 'ace'), g.id).toEqual([sig]);
      expect(base(ids(g, 'great')[0]), g.id).toBe(sig);
      for (const mood of MOODS) {
        for (const id of ids(g, mood)) {
          const owner = reactionInfo(id)!.signature;
          if (owner) {
            expect(owner, `${g.id} ${mood} ${id}`).toBe(g.id);
            expect(mood === 'ace' || mood === 'great', `${g.id} ${mood} ${id}`).toBe(true);
          }
        }
      }
    }
  });

  it('give two or three more for good moments, one quiet clip for a par, and two for bad and for awful', () => {
    for (const g of GOLFERS) {
      expect(ids(g, 'great').length, g.id).toBeGreaterThanOrEqual(2);
      expect(ids(g, 'good').length, g.id).toBeGreaterThanOrEqual(2);
      expect(ids(g, 'good').length, g.id).toBeLessThanOrEqual(3);
      expect(ids(g, 'ok').length, g.id).toBe(1);
      expect(reactionInfo(ids(g, 'ok')[0])!.size, g.id).not.toBe('big');
      expect(ids(g, 'bad').length, g.id).toBe(2);
      expect(ids(g, 'awful').length, g.id).toBe(2);
      // Each list suits its mood.
      for (const mood of MOODS) for (const id of ids(g, mood)) expect(reactionInfo(id)!.moods, `${g.id} ${mood} ${id}`).toContain(mood === 'ace' ? 'ace' : mood);
    }
  });

  it('respect what each golfer wears', () => {
    for (const g of GOLFERS) {
      const a = g.appearance;
      const all = MOODS.flatMap((m) => ids(g, m)).map(base);
      // Hands go to a brim only where there is one.
      if (!hasBrim(a)) for (const id of all) expect(REACTIONS[id].brim ?? false, `${g.id} ${id}`).toBe(false);
      // Nothing up to the head through a raised hood, a neck flap, big hair, or a bun, braids, or ponytail behind.
      const crowded = a.top.hoodUp || a.headwear.style === 'sunHat' || ['afro', 'bun', 'braids', 'ponytail'].includes(a.hair.style);
      if (crowded) expect(all, g.id).not.toContain('handsOnHead');
      // No wiping a brow behind glasses or a brim.
      if (a.eyewear.style !== 'none' || hasBrim(a)) expect(all, g.id).not.toContain('browWipe');
      // A neck flap is rigid on the head: no throwing the head back at the sky in one.
      if (a.headwear.style === 'sunHat') expect(all, g.id).not.toContain('lookSky');
    }
  });

  it('use clips that move the head, not the built-in dejected, which cannot hang it', () => {
    for (const g of GOLFERS) for (const mood of MOODS) expect(ids(g, mood), `${g.id} ${mood}`).not.toContain('dejected');
  });

  it('keep the signatures plainly different from each other', () => {
    const sigs = GOLFERS.map((g) => ids(g, 'ace')[0]);
    expect(new Set(sigs).size).toBe(GOLFERS.length);
  });
});
