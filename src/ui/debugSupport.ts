/**
 * Debug-scene helpers for the UI: a small input shim for when the real input module is not ready,
 * and mock round data. Only debug scenes import this file.
 */
import { DEFAULT_GIMME_M, PLAYER_COLORS } from '../core/constants';
import { defaultSettings } from '../core/storage';
import { COURSES, courseById } from '../courses';
import { DISCS, GOLFERS } from '../data';
import { createInput } from '../input';
import type {
  DeviceId, DeviceState, GolferDef, HudViewModel, InputAction, InputAxis, InputManager, PlayerStats, Scorecard, Standing,
  SwingInput, UiDeps,
} from '../core/types';

/* ───────────── Input ───────────── */

const KEYS: Partial<Record<string, InputAction[]>> = {
  Enter: ['confirm', 'skip'],
  ' ': ['swing', 'confirm'],
  Escape: ['back', 'pause'],
  ArrowUp: ['menuUp', 'launchUp'],
  ArrowDown: ['menuDown', 'launchDown'],
  ArrowLeft: ['menuLeft'],
  ArrowRight: ['menuRight'],
  w: ['menuUp'],
  s: ['menuDown'],
  a: ['menuLeft'],
  d: ['menuRight'],
  q: ['tabPrev', 'discPrev'],
  e: ['tabNext', 'discNext'],
  Tab: ['scorecard'],
};

/** Standard-mapping button index to actions. */
const PAD_BUTTONS: Record<number, InputAction[]> = {
  0: ['confirm', 'swing'],
  1: ['back', 'skip'],
  2: ['styleCycle'],
  3: ['shotCycle'],
  4: ['tabPrev', 'discPrev'],
  5: ['tabNext', 'discNext'],
  9: ['pause'],
  12: ['menuUp'],
  13: ['menuDown'],
  14: ['menuLeft'],
  15: ['menuRight'],
};

const REPEAT_DELAY = 0.35;
const REPEAT_RATE = 0.09;

class ShimDevice implements DeviceState {
  readonly label: string;
  connected = true;
  pointer = null;
  private held_ = new Set<InputAction>();
  private prevHeld = new Set<InputAction>();
  private heldFor = new Map<InputAction, number>();
  private repeatFire = new Set<InputAction>();
  /** Actions that went down and up again between two frames. */
  private tapped = new Set<InputAction>();

  constructor(readonly id: DeviceId, readonly kind: 'kbm' | 'gamepad') {
    this.label = kind === 'kbm' ? 'Keyboard and mouse' : `Gamepad ${Number(id.slice(3)) + 1}`;
  }

  setHeld(next: Set<InputAction>, dt: number): void {
    this.prevHeld = this.held_;
    this.held_ = new Set([...next, ...this.tapped]);
    this.tapped.clear();
    this.repeatFire.clear();
    for (const a of this.held_) {
      const was = this.heldFor.get(a);
      if (was === undefined) {
        this.heldFor.set(a, 0);
        this.repeatFire.add(a);
      } else {
        const t = was + dt;
        this.heldFor.set(a, t);
        if (t >= REPEAT_DELAY && Math.floor((t - REPEAT_DELAY) / REPEAT_RATE) !== Math.floor((was - REPEAT_DELAY) / REPEAT_RATE)) {
          this.repeatFire.add(a);
        }
      }
    }
    for (const a of [...this.heldFor.keys()]) if (!this.held_.has(a)) this.heldFor.delete(a);
  }

  tap(a: InputAction): void {
    this.tapped.add(a);
  }

  pressed(a: InputAction): boolean {
    return this.held_.has(a) && !this.prevHeld.has(a);
  }
  held(a: InputAction): boolean {
    return this.held_.has(a);
  }
  released(a: InputAction): boolean {
    return !this.held_.has(a) && this.prevHeld.has(a);
  }
  repeat(a: InputAction): boolean {
    return this.repeatFire.has(a);
  }
  axis(_a: InputAxis): number {
    return 0;
  }
  swingInput(): SwingInput {
    return { press: false, held: false, stickX: 0, stickY: 0, dragX: 0, dragY: 0 };
  }
}

/** Keyboard plus standard gamepads, menu actions only. Enough to walk the screens. */
export function createShimInput(target: Window): InputManager {
  const kb = new ShimDevice('kbm', 'kbm');
  const pads = [0, 1, 2, 3].map((i) => new ShimDevice(`pad${i}` as DeviceId, 'gamepad'));
  const merged = new ShimDevice('kbm', 'kbm');
  const keys = new Set<string>();
  let last: DeviceId = 'kbm';
  const listeners: (() => void)[] = [];
  const norm = (k: string) => (k.length === 1 ? k.toLowerCase() : k);
  const down = (e: KeyboardEvent) => {
    const k = norm(e.key);
    if (!keys.has(k)) for (const a of KEYS[k] ?? []) kb.tap(a);
    keys.add(k);
    last = 'kbm';
  };
  const up = (e: KeyboardEvent) => keys.delete(norm(e.key));
  const blur = () => keys.clear();
  target.addEventListener('keydown', down);
  target.addEventListener('keyup', up);
  target.addEventListener('blur', blur);
  let padSeen = 0;
  const any: DeviceState = {
    get id() {
      return last;
    },
    get kind() {
      return last === 'kbm' ? ('kbm' as const) : ('gamepad' as const);
    },
    label: 'Any',
    connected: true,
    pointer: null,
    pressed: (a) => kb.pressed(a) || pads.some((p) => p.pressed(a)),
    held: (a) => kb.held(a) || pads.some((p) => p.held(a)),
    released: (a) => kb.released(a) || pads.some((p) => p.released(a)),
    repeat: (a) => kb.repeat(a) || pads.some((p) => p.repeat(a)),
    axis: () => 0,
    swingInput: () => kb.swingInput(),
  };
  void merged;
  return {
    update(dt) {
      const ks = new Set<InputAction>();
      for (const k of keys) for (const a of KEYS[k] ?? []) ks.add(a);
      kb.setHeld(ks, dt);
      const gps = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      let seen = 0;
      pads.forEach((p, i) => {
        const g = gps[i];
        p.connected = !!g && g.connected;
        const set = new Set<InputAction>();
        if (g && g.connected) {
          seen |= 1 << i;
          g.buttons.forEach((b, bi) => {
            if (b.pressed) for (const a of PAD_BUTTONS[bi] ?? []) set.add(a);
          });
          const x = g.axes[0] ?? 0;
          const y = g.axes[1] ?? 0;
          if (y < -0.5) set.add('menuUp');
          if (y > 0.5) set.add('menuDown');
          if (x < -0.5) set.add('menuLeft');
          if (x > 0.5) set.add('menuRight');
          if (set.size) last = p.id;
        }
        p.setHeld(set, dt);
      });
      if (seen !== padSeen) {
        padSeen = seen;
        for (const cb of listeners) cb();
      }
    },
    devices: () => [kb, ...pads],
    device: (id) => (id === 'kbm' ? kb : pads[Number(id.slice(3))]),
    any: () => any,
    lastActive: () => last,
    onDevicesChanged: (cb) => listeners.push(cb),
    rumble: () => {},
    glyph: () => '',
    dispose() {
      target.removeEventListener('keydown', down);
      target.removeEventListener('keyup', up);
      target.removeEventListener('blur', blur);
    },
  };
}

/** The real input module when it works, else the shim. */
export function debugInput(forceShim = false): { input: InputManager; real: boolean } {
  if (forceShim) return { input: createShimInput(window), real: false };
  try {
    return { input: createInput(window), real: true };
  } catch {
    return { input: createShimInput(window), real: false };
  }
}

/* ───────────── Deps ───────────── */

/** A stand-in portrait: head and shoulders in the golfer's own colors. */
export function mockPortrait(g: GolferDef, size = 160): string {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const x = c.getContext('2d')!;
  const s = size / 160;
  x.fillStyle = '#e9e6df';
  x.fillRect(0, 0, size, size);
  x.fillStyle = g.appearance.top.color;
  x.beginPath();
  x.ellipse(80 * s, 168 * s, 62 * s, 44 * s, 0, 0, Math.PI * 2);
  x.fill();
  x.fillStyle = g.appearance.skinTone;
  x.fillRect(70 * s, 100 * s, 20 * s, 26 * s);
  x.beginPath();
  x.ellipse(80 * s, 72 * s, 30 * s, 37 * s, 0, 0, Math.PI * 2);
  x.fill();
  if (g.appearance.hair.style !== 'bald') {
    x.fillStyle = g.appearance.hair.color;
    x.beginPath();
    x.ellipse(80 * s, 52 * s, 32 * s, 20 * s, 0, Math.PI, 0);
    x.fill();
  }
  if (g.appearance.headwear.style !== 'none') {
    x.fillStyle = g.appearance.headwear.color;
    x.fillRect(48 * s, 36 * s, 64 * s, 14 * s);
  }
  return c.toDataURL('image/png');
}

let course: typeof import('../course') | null = null;
/** Scenes await this before building the UI, so a broken course module only costs the maps. */
export async function loadCourseModule(): Promise<void> {
  try {
    course = await import('../course');
  } catch (err) {
    console.warn('Course module did not load; maps fall back.', err);
  }
}

export function mockDeps(input: InputManager): UiDeps {
  return {
    input,
    settings: defaultSettings(),
    courses: COURSES,
    golfers: GOLFERS,
    discs: DISCS,
    portrait: async (id) => mockPortrait(GOLFERS.find((g) => g.id === id) ?? GOLFERS[0]),
    drawHoleMap(canvas, courseId, holeNumber) {
      // Throws until the course module has loaded and works; the UI then draws its own plain map.
      if (!course) throw new Error('course module not loaded');
      const world = course.buildHoleWorld(courseById(courseId), holeNumber);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      course.drawHoleMap(ctx, world, { width: canvas.width, height: canvas.height, teeUp: true });
    },
  };
}

/* ───────────── Round data ───────────── */

const NAMES = ['Player 1', 'Mara', 'Dane', 'Priya'];
const PARS = [3, 4, 3, 5, 3, 4, 3, 3, 4, 3, 4, 3, 5, 3, 4, 3, 3, 4];
const LENGTHS = [88, 182, 104, 301, 76, 210, 121, 95, 176, 112, 198, 84, 288, 131, 205, 99, 117, 236];

/** With `friends`, players are named for and play as the custom golfers, so their screens can be checked. */
export function mockScorecard(players: number, holesDone: number, friends = false): { card: Scorecard; standings: Standing[]; stats: PlayerStats[] } {
  const custom = GOLFERS.filter((g) => g.custom);
  const strokes = [
    [3, 4, 2, 5, 3, 5, 3, 2, 4, 3, 4, 3, 6, 3, 4, 2, 3, 4],
    [2, 4, 3, 4, 3, 4, 4, 3, 4, 3, 5, 3, 5, 3, 4, 3, 3, 5],
    [3, 5, 3, 7, 3, 4, 3, 3, 4, 2, 4, 4, 5, 3, 3, 3, 3, 4],
    [3, 4, 3, 5, 4, 4, 3, 3, 5, 3, 4, 3, 4, 3, 4, 3, 2, 4],
  ];
  const rows: Scorecard['rows'] = [];
  for (let p = 0; p < players; p++) {
    const scores = strokes[p].map((s, i) => (i < holesDone ? s : 0));
    const total = scores.reduce((a, b) => a + b, 0);
    const parThru = PARS.slice(0, holesDone).reduce((a, b) => a + b, 0);
    const g = friends && custom.length ? custom[p % custom.length] : GOLFERS[(5 + p) % GOLFERS.length];
    const name = friends && custom.length ? g.name : NAMES[p];
    rows.push({ name, golferId: g.id, color: PLAYER_COLORS[p], scores, total, toPar: total - parThru, thru: holesDone });
  }
  const sorted = [...rows.keys()].sort((a, b) => rows[a].toPar - rows[b].toPar);
  const standings: Standing[] = rows.map((r, i) => ({
    playerIndex: i,
    name: r.name,
    color: r.color,
    toPar: r.toPar,
    total: r.total,
    thru: r.thru,
    rank: 1 + sorted.filter((j) => rows[j].toPar < r.toPar).length,
    detail: '',
  }));
  const card: Scorecard = {
    courseName: 'Cedar Hollow',
    mode: 'stroke',
    holeNumbers: PARS.map((_, i) => i + 1),
    pars: PARS,
    lengths: LENGTHS,
    rows,
    currentHole: Math.max(0, Math.min(17, holesDone - 1)),
  };
  const stats: PlayerStats[] = rows.map((_, i) => ({
    throws: 58 + i * 3,
    fairwayHits: 7 - i,
    fairwayTries: 12,
    c1InReg: 6 - i,
    c1xMakes: 7 - i,
    c1xTries: 10,
    c2Makes: 2,
    c2Tries: 7 + i,
    obCount: i,
    treeHits: 3 + i,
    longestThrowM: 128 - i * 9,
    longestPuttM: 14.2 - i,
    aces: i === 1 ? 1 : 0,
    birdiesOrBetter: 5 - i,
    scrambles: 3,
    scrambleTries: 6,
  }));
  void DEFAULT_GIMME_M;
  return { card, standings, stats };
}

export type HudPhase = HudViewModel['phase'];

export function mockHud(phase: HudPhase, players: number, device: DeviceId, putt: boolean, swingStage: string): HudViewModel {
  const disc = DISCS.find((d) => d.id === (putt ? 'anchor' : 'tempest'))!;
  const { standings } = mockScorecard(players, 6);
  const t = swingStage;
  const swing: HudViewModel['swing'] =
    phase !== 'swing'
      ? null
      : t === 'backswing'
        ? { phase: 'backswing', power: 0.71, lockedPower: null, marker: null, perfectZone: 0.375, goodZone: 1, elapsed: 0.9, result: null }
        : t === 'done'
          ? {
              phase: 'done', power: 0.84, lockedPower: 0.84, marker: 0.22, perfectZone: 0.375, goodZone: 1, elapsed: 2.1,
              result: { mechanic: 'threeClick', power: 0.84, timing: 0.22, path: 0, tempo: 0, quality: 'perfect' },
            }
          : t === 'over'
            ? { phase: 'backswing', power: 1.08, lockedPower: null, marker: null, perfectZone: 0.375, goodZone: 1, elapsed: 1.4, result: null }
            : { phase: 'forward', power: 0.84, lockedPower: 0.84, marker: -0.55, perfectZone: 0.375, goodZone: 1, elapsed: 1.9, result: null };
  const kbm = device === 'kbm';
  const aimHints: HudViewModel['hints'] = [
    { action: 'swing', label: 'Swing' },
    { action: 'discNext', label: 'Disc' },
    { action: 'styleCycle', label: 'Style' },
    { action: 'shotCycle', label: 'Shot' },
    { action: 'hyzerMore', label: 'Hyzer' },
    { action: 'launchUp', label: 'Launch' },
    { action: 'mapView', label: 'Map' },
    { action: 'resetAim', label: 'Caddie' },
  ];
  const hints: HudViewModel['hints'] =
    phase === 'aim'
      ? aimHints
      : phase === 'swing'
        // As the director says it: on a keyboard Esc pauses, so Backspace cancels.
        ? [{ action: 'swing', label: 'Press at the line' }, { action: 'back', label: 'Cancel', ...(kbm ? { glyph: 'Bksp' } : {}) }]
        : [{ action: 'skip', label: phase === 'flight' ? 'Hold to hurry' : 'Next' }];
  return {
    units: 'ft',
    phase,
    device,
    hole: { number: 7, par: 4, lengthM: 196, name: 'Long Shadow' },
    player: { name: 'Mara', color: PLAYER_COLORS[players > 1 ? 1 : 0], toPar: -2, throwNumber: putt ? 3 : 1, forScore: putt ? 'for birdie' : 'for birdie' },
    lie: putt
      ? { label: 'Green', distanceM: 8.6, elevationM: -0.4, isPutt: true }
      : { label: 'Tee', distanceM: 196, elevationM: 6.2, isPutt: false },
    wind: { speed: 4.2, rel: 0.9 },
    disc: { def: disc, index: putt ? 0 : 7, count: 10 },
    shot: putt
      ? { style: 'backhand', shot: 'putt', hyzerDeg: 0, launchDeg: 4, noseDeg: 0 }
      : { style: 'backhand', shot: 'drive', hyzerDeg: 6, launchDeg: 9, noseDeg: -1 },
    prediction: putt ? null : { carryM: 142, totalM: 151 },
    makeChance: putt ? 0.72 : null,
    swing,
    powerTarget: putt ? 0.58 : 0.86,
    flight: phase === 'flight' ? { distanceM: 87.3, heightM: 9.4, speed: 22.6 } : phase === 'result' ? { distanceM: 148.2, heightM: 0, speed: 0 } : null,
    standings: players > 1 ? standings : [],
    hints,
    caddieNote: putt ? 'Firm and straight. Center of the chains.' : 'Tempest, flat, right edge. It fades home.',
  };
}
