export type Units = 'ft' | 'm';

export const M_TO_FT = 3.28084;
export const MS_TO_MPH = 2.236936;
export const MS_TO_KMH = 3.6;

/** "312 ft" or "95 m". Under 10 units it keeps one decimal, because short putts need it. */
export function formatDistance(m: number, units: Units): string {
  const v = units === 'ft' ? m * M_TO_FT : m;
  const abs = Math.abs(v);
  let text = abs < 10 && abs > 0 ? v.toFixed(1) : String(Math.round(v));
  if (Number(text) === 0) text = text.replace('-', '');
  return `${text} ${units}`;
}

/** "45 mph" or "72 km/h". */
export function formatSpeed(ms: number, units: Units): string {
  if (units === 'ft') return `${Math.round(ms * MS_TO_MPH)} mph`;
  return `${Math.round(ms * MS_TO_KMH)} km/h`;
}

/** "E", "-2", "+1". */
export function formatToPar(toPar: number): string {
  const n = Math.round(toPar);
  if (n === 0) return 'E';
  return n > 0 ? `+${n}` : `${n}`;
}
