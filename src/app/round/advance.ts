/**
 * Moving a round along, and keeping a new turn's swing safe (DESIGN §17).
 *
 * The swing button (A, Space, left click) also confirms in menus, so a press meant for something
 * else is never far away. It therefore never moves the game along: Next, skipping a scripted beat,
 * and fast-forward live on `skip` (B, Enter), which does nothing during aim. Any device may press it.
 */
import type { DeviceState, SwingInput, SwingMechanic, SwingState } from '../../core/types';
import { TUNING } from '../../tuning';

/**
 * Whether a person's swing must be called off when the game resumes. An analog stick pulled back
 * before the pause is read as the rest it came back to: that crosses the lock line, and with no flick
 * through, the tempo timeout throws a weak shot nobody made. The 3-click meter waits on presses, not
 * on the stick, so it carries on.
 */
export function voidSwingOnResume(mechanic: SwingMechanic, phase: SwingState['phase']): boolean {
  return mechanic === 'analog' && (phase === 'backswing' || phase === 'forward');
}

/** Next after an outcome, or skip the flyover or a bot's aim. Swing and confirm never count. */
export function pressedNext(dev: Pick<DeviceState, 'pressed'>): boolean {
  return dev.pressed('skip');
}

/** Fast-forward a flight or a bot's swing while held. */
export function heldNext(dev: Pick<DeviceState, 'held'>): boolean {
  return dev.held('skip');
}

/** How long the swing stays shut once the player's swing input is up (s). */
export const SWING_GUARD_S = 1 / 3;

/**
 * A press still held from the last screen, or one that bounces, must not start a throw. Arm at the
 * start of each turn; while armed, the swing is shut until the player's swing input has been up for
 * SWING_GUARD_S of aim. Any touch of it in that time starts the wait again.
 */
export class SwingGuard {
  private armed = false;
  private left = 0;

  arm(): void {
    this.armed = true;
    this.left = SWING_GUARD_S;
  }

  get active(): boolean {
    return this.armed;
  }

  /**
   * One aim frame. `busy` says the swing input is down or was pressed this frame. Returns true when
   * this frame's swing input must be ignored. The check comes before the time is spent, so a press
   * that lands in the frame the wait runs out is still ignored.
   */
  blocks(dt: number, busy: boolean): boolean {
    if (!this.armed) return false;
    if (busy) {
      this.left = SWING_GUARD_S;
      return true;
    }
    if (this.left <= 0) {
      this.armed = false;
      return false;
    }
    this.left -= Math.max(0, dt);
    return true;
  }
}

/**
 * Whether a seat's swing input is in use: the button down or pressed, or for the analog swing, the
 * stick already pulled back past the line that starts a backswing. A mouse drag needs the button.
 */
export function swingBusy(input: SwingInput, analog: boolean): boolean {
  return input.press || input.held || (analog && input.stickY < TUNING.swing.analogStartY);
}
