import { describe, expect, it } from 'vitest';
import { formatDistance, formatSpeed, formatToPar } from '../units';

describe('units', () => {
  it('formats distance', () => {
    expect(formatDistance(100, 'm')).toBe('100 m');
    expect(formatDistance(100, 'ft')).toBe('328 ft');
    expect(formatDistance(2.5, 'm')).toBe('2.5 m');
    expect(formatDistance(1, 'ft')).toBe('3.3 ft');
    expect(formatDistance(0, 'm')).toBe('0 m');
    expect(formatDistance(-0.01, 'm')).toBe('0.0 m');
  });
  it('formats speed', () => {
    expect(formatSpeed(10, 'ft')).toBe('22 mph');
    expect(formatSpeed(10, 'm')).toBe('36 km/h');
  });
  it('formats score to par', () => {
    expect(formatToPar(0)).toBe('E');
    expect(formatToPar(-2)).toBe('-2');
    expect(formatToPar(1)).toBe('+1');
  });
});
