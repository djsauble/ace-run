import { describe, expect, it } from 'vitest';
import { COURSES } from '../../courses';
import { FRIENDS, GOLFERS, ROSTER } from '../../data';
import type { GolferDef } from '../../core/types';
import { defaultSetup, golferMeta, golferNickname, golferOrder, golferPosition, nameSuggestions } from '../setupModel';

const friend = FRIENDS[0];
const bo = GOLFERS.find((g) => g.id === 'bo')!;

describe('golfer picker', () => {
  it('lists friends first, then the roster, each in data order', () => {
    const order = golferOrder(GOLFERS);
    expect(order).toHaveLength(GOLFERS.length);
    expect(order.slice(0, FRIENDS.length).map((g) => g.id)).toEqual(FRIENDS.map((g) => g.id));
    expect(order.slice(FRIENDS.length).map((g) => g.id)).toEqual(ROSTER.map((g) => g.id));
    expect(order.slice(0, FRIENDS.length).every((g) => g.custom)).toBe(true);
  });

  it('says where a golfer sits and who each arrow leads to, wrapping at both ends', () => {
    const order = golferOrder(GOLFERS);
    const first = golferPosition(order, order[0].id);
    expect(first).toMatchObject({ index: 0, count: GOLFERS.length });
    expect(first.prev.id).toBe(order[order.length - 1].id);
    expect(first.next.id).toBe(order[1].id);
    const last = golferPosition(order, order[order.length - 1].id);
    expect(last.next.id).toBe(order[0].id);
    // An unknown id reads as the first, the same golfer Setup falls back to.
    expect(golferPosition(order, 'nobody').index).toBe(0);
  });

  it('leaves out a blank nickname and hometown, with no stray quotes or separators', () => {
    expect(friend.nickname).toBe('');
    expect(friend.hometown).toBe('');
    expect(golferNickname(friend)).toBe('');
    expect(golferMeta(friend)).toBe('Right-handed, backhand');
    expect(golferNickname(bo)).toBe('“Steady”');
    expect(golferMeta(bo)).toBe('Right-handed, backhand · Millbrook');
    const spaces: GolferDef = { ...bo, nickname: '  ', hometown: ' ' };
    expect(golferNickname(spaces)).toBe('');
    expect(golferMeta(spaces)).toBe('Right-handed, backhand');
  });

  it('never suggests a blank or repeated name', () => {
    expect(nameSuggestions(0, friend, '')).toEqual(['Player 1', friend.name]);
    expect(nameSuggestions(1, bo, '')).toEqual(['Player 2', 'Bo', 'Steady']);
    expect(nameSuggestions(0, friend, 'Ace')).toEqual(['Ace', 'Player 1', friend.name]);
    expect(nameSuggestions(0, friend, friend.name)).toEqual(['Player 1', friend.name]);
  });

  it('keeps default golfers on the roster, so adding friends changes no one', () => {
    const withFriends = defaultSetup(COURSES, GOLFERS).players.map((p) => p.golferId);
    const rosterOnly = defaultSetup(COURSES, ROSTER).players.map((p) => p.golferId);
    expect(withFriends).toEqual(rosterOnly);
    expect(new Set(withFriends).size).toBe(4);
  });
});
