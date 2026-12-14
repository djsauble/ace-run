/**
 * Sounds for walls that are not built-in SfxIds. Brick and stone play the built-in `wall` clack;
 * a railing or a lamp post plays `iron`, registered here the way wildlife registers its calls.
 */
import { registerSound } from './engine';
import { iron, IRON_SOUND } from './sfx';

/** Registers `iron` so AudioEngine.play plays it by name. Safe to call more than once. */
export function registerWallSounds(): void {
  registerSound(IRON_SOUND, iron, { cap: 3 });
}
