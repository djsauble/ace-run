import { describe, expect, it } from 'vitest';
import { defaultSettings, loadJSON, saveJSON } from '../storage';

describe('storage in Node', () => {
  it('falls back without localStorage', () => {
    saveJSON('x', { a: 1 });
    expect(loadJSON('x', 7)).toBe(7);
  });
  it('defaults use feet and high graphics', () => {
    const s = defaultSettings();
    expect(s.units).toBe('ft');
    expect(s.graphics).toBe('high');
    expect(defaultSettings()).not.toBe(s);
  });
});
