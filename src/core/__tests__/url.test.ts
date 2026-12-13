import { describe, expect, it } from 'vitest';
import { baseUrl, publicUrl } from '../url';

describe('publicUrl', () => {
  it('is a root path when the base is "/", as in tests and tools', () => {
    expect(baseUrl()).toBe('/');
    expect(publicUrl('/golfers/mara/portrait.png')).toBe('/golfers/mara/portrait.png');
    expect(publicUrl('golfers/mara/portrait.png')).toBe('/golfers/mara/portrait.png');
  });
  it('joins a subpath base with or without a leading slash on the path', () => {
    expect(publicUrl('/golfers/a.jpg', '/disc-golf-game/')).toBe('/disc-golf-game/golfers/a.jpg');
    expect(publicUrl('golfers/a.jpg', '/disc-golf-game/')).toBe('/disc-golf-game/golfers/a.jpg');
    expect(publicUrl('//golfers/a.jpg', '/disc-golf-game/')).toBe('/disc-golf-game/golfers/a.jpg');
  });
  it('adds the slash a base lacks, and treats an empty base as the root', () => {
    expect(publicUrl('golfers/a.jpg', '/disc-golf-game')).toBe('/disc-golf-game/golfers/a.jpg');
    expect(publicUrl('golfers/a.jpg', '')).toBe('/golfers/a.jpg');
  });
  it('keeps a relative or absolute base as given', () => {
    expect(publicUrl('golfers/a.jpg', './')).toBe('./golfers/a.jpg');
    expect(publicUrl('/golfers/a.jpg', 'https://cdn.example.com/game/')).toBe('https://cdn.example.com/game/golfers/a.jpg');
  });
});
