/**
 * The Players lobby as a pure model, so it runs in Node tests.
 *
 * Four slots. A device claims a slot by pressing confirm, and from then on every press on that
 * device moves only its own slot, so everyone picks at once. One device may hold several slots
 * (pass-and-play); it drives the newest of them that is not ready, and Back walks back through
 * them (see `backTarget`). The screen turns each device's
 * presses into a `LobbyPress`, calls `applyPress`, and acts on the effects (rumble, name entry, start).
 */
import { PLAYER_COLORS } from '../core/constants';
import type { DeviceId, DifficultyId, GameMode, GolferDef, PlayerConfig, SwingMechanic, TeeId } from '../core/types';
import { DIFFICULTIES } from '../data/difficulty';
import { DIFFS, SWINGS, TEES, cycle, golferOrder } from './setupModel';

export const SLOT_COUNT = 4;
export const DEVICE_IDS: readonly DeviceId[] = ['kbm', 'pad0', 'pad1', 'pad2', 'pad3'];
export const LOBBY_KEY = 'lobby';
export const NAME_MAX = 16;

/** How many may play each mode. */
export const MODE_PLAYERS: Record<GameMode, { min: number; max: number }> = {
  stroke: { min: 1, max: 4 },
  match: { min: 2, max: 2 },
  skins: { min: 2, max: 4 },
  practice: { min: 1, max: 1 },
};

/** The name people see for a device. A pad's number is its place in the browser's list. */
export function deviceName(id: DeviceId): string {
  return id === 'kbm' ? 'Keyboard' : `Controller ${Number(id.slice(3)) + 1}`;
}

/** What a slot keeps between visits. An empty name means the golfer's own. */
export interface SlotPrefs {
  golferId: string;
  swing: SwingMechanic;
  difficulty: DifficultyId;
  tee: TeeId;
  name: string;
}

export interface LobbySlot extends SlotPrefs {
  readonly index: number;
  /** The device that plays this slot. Null when the slot is free or its device dropped. */
  device: DeviceId | null;
  /** The device that dropped, while the slot waits for a press to reclaim it. */
  droppedFrom: DeviceId | null;
  /** Join order. Back on a shared device un-readies its newest ready slot first. */
  seq: number;
  /**
   * When its device last turned to this slot: on joining, and when Back un-readied it. A shared
   * device drives its not-ready slot with the latest turn, so Back can reach an older player
   * without removing the newer ones.
   */
  turn: number;
  ready: boolean;
  /** Index into slotRows(slot). Zero is the golfer; past it, the options are open. */
  cursor: number;
}

export interface LobbyState {
  mode: GameMode;
  slots: LobbySlot[];
  /** Golfer ids in picker order: friends first, then the roster. */
  order: string[];
  seq: number;
  /** A device with no slot pressed Back while others were in; the next such Back leaves for Setup. */
  exitArmed: boolean;
}

/** One frame of one device, already mapped from its bindings. */
export interface LobbyPress {
  device: DeviceId;
  /** Confirm: A on a pad, Enter or Space on the keyboard. */
  join: boolean;
  /** Add a player on the same device: X on a pad, Tab on the keyboard. */
  add: boolean;
  back: boolean;
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
}

export type LobbyEffect =
  | { kind: 'joined'; slot: number; device: DeviceId; reclaimed: boolean }
  | { kind: 'left'; slot: number; device: DeviceId }
  | { kind: 'ready'; slot: number }
  | { kind: 'unready'; slot: number }
  | { kind: 'changed'; slot: number }
  | { kind: 'editName'; slot: number }
  | { kind: 'full'; device: DeviceId }
  | { kind: 'start' }
  /** Back from a device with no slot while others are in: say that one more Back leaves. */
  | { kind: 'armExit'; device: DeviceId }
  | { kind: 'exit' };

export type SlotRow = 'golfer' | 'swing' | 'difficulty' | 'tee' | 'name';

const PAD_ROWS: readonly SlotRow[] = ['golfer', 'swing', 'difficulty', 'tee'];
// Only a keyboard can type, so only a keyboard slot gets a name row.
const KBM_ROWS: readonly SlotRow[] = ['golfer', 'swing', 'difficulty', 'tee', 'name'];

export function slotRows(slot: LobbySlot): readonly SlotRow[] {
  return slot.device === 'kbm' ? KBM_ROWS : PAD_ROWS;
}

/**
 * What the value under the cursor means, shown under the open options: the labels alone ("Tour",
 * "Analog", "Am tee") tell a first-timer nothing, and Tour leaves every disc and shape to the
 * player. Empty for rows that need no note.
 */
export function optionNote(slot: LobbySlot, row: SlotRow): string {
  if (row === 'swing') {
    if (slot.swing === 'threeClick') return 'Press to start, press to set power, press on the line.';
    // The keyboard's analog swing is the mouse's drag (DESIGN §15).
    return slot.device === 'kbm' ? 'Drag the mouse down, then flick it up.' : 'Pull the right stick back, then flick it up.';
  }
  if (row === 'difficulty') return DIFFICULTIES[slot.difficulty].blurb;
  if (row === 'tee') return slot.tee === 'pro' ? 'Full length.' : 'Shorter holes, from a tee up the fairway.';
  return '';
}

/* ───────────── Memory ───────────── */

/** Defaults per slot: different roster golfers, so a friend added to the data changes no one's default. */
export function defaultPrefs(golfers: readonly GolferDef[]): SlotPrefs[] {
  const roster = golfers.some((g) => !g.custom) ? golfers.filter((g) => !g.custom) : golfers;
  const out: SlotPrefs[] = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    out.push({
      golferId: roster.length ? roster[(roster.length > 5 ? 5 + i : i) % roster.length].id : '',
      swing: 'threeClick',
      difficulty: 'amateur',
      tee: 'pro',
      name: '',
    });
  }
  return out;
}

function pickOf<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

/**
 * Stored prefs over the defaults, dropping anything the data no longer has. With no lobby memory
 * yet, the players of an older saved Setup seed it, so an upgrade keeps everyone's golfer.
 */
export function sanitizePrefs(raw: unknown, golfers: readonly GolferDef[], legacySetup?: unknown): SlotPrefs[] {
  const d = defaultPrefs(golfers);
  let list: unknown = raw && typeof raw === 'object' ? (raw as { slots?: unknown }).slots : undefined;
  if (!Array.isArray(list) && legacySetup && typeof legacySetup === 'object') list = (legacySetup as { players?: unknown }).players;
  if (!Array.isArray(list)) return d;
  return d.map((dp, i) => {
    const p = list[i] as Partial<SlotPrefs> | undefined;
    if (!p || typeof p !== 'object') return dp;
    return {
      golferId: golfers.some((g) => g.id === p.golferId) ? (p.golferId as string) : dp.golferId,
      swing: pickOf(p.swing, SWINGS, dp.swing),
      difficulty: pickOf(p.difficulty, DIFFS, dp.difficulty),
      tee: pickOf(p.tee, TEES, dp.tee),
      name: typeof p.name === 'string' ? p.name.trim().slice(0, NAME_MAX) : '',
    };
  });
}

/** What to save: every slot's last picks, joined or not. */
export function lobbyMemory(s: LobbyState): { slots: SlotPrefs[] } {
  return { slots: s.slots.map((x) => ({ golferId: x.golferId, swing: x.swing, difficulty: x.difficulty, tee: x.tee, name: x.name })) };
}

/* ───────────── State ───────────── */

/** A fresh lobby: every slot free, each holding its remembered picks. Nobody is joined. */
export function createLobby(mode: GameMode, prefs: readonly SlotPrefs[], golfers: readonly GolferDef[]): LobbyState {
  const slots: LobbySlot[] = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    const p = prefs[i] ?? defaultPrefs(golfers)[i];
    slots.push({ ...p, index: i, device: null, droppedFrom: null, seq: 0, turn: 0, ready: false, cursor: 0 });
  }
  return { mode, slots, order: golferOrder(golfers).map((g) => g.id), seq: 0, exitArmed: false };
}

export function openSlots(s: LobbyState): number {
  return Math.min(SLOT_COUNT, MODE_PLAYERS[s.mode].max);
}

export function isFree(slot: LobbySlot): boolean {
  return slot.device === null && slot.droppedFrom === null;
}

export function isJoined(slot: LobbySlot): boolean {
  return !isFree(slot);
}

/** Joined slots, dropped ones included, in slot order. */
export function joinedSlots(s: LobbyState): LobbySlot[] {
  return s.slots.filter(isJoined);
}

export function slotsOf(s: LobbyState, device: DeviceId): LobbySlot[] {
  return s.slots.filter((x) => x.device === device);
}

/** The slot a device drives: the not-ready one it turned to last, else its newest. */
export function activeSlot(s: LobbyState, device: DeviceId): LobbySlot | null {
  let best: LobbySlot | null = null;
  let bestReady: LobbySlot | null = null;
  for (const x of s.slots) {
    if (x.device !== device) continue;
    if (!x.ready && (!best || x.turn > best.turn)) best = x;
    if (!bestReady || x.seq > bestReady.seq) bestReady = x;
  }
  return best ?? bestReady;
}

export type BackAct = 'close' | 'unready' | 'leave';

/**
 * What Back does next on a device, and to whom. Back walks back through the device's players in
 * join order: open options close first; a ready player it drives is un-readied; then the nearest
 * older player who is ready is un-readied and handed the controller; only when no older player is
 * ready does the one it drives leave. So on a shared pad with two ready players, Back, Back reaches
 * the older one without removing the newer one. Null when the device has no players.
 */
export function backTarget(s: LobbyState, device: DeviceId): { slot: LobbySlot; act: BackAct } | null {
  const driven = activeSlot(s, device);
  if (!driven) return null;
  if (driven.ready) return { slot: driven, act: 'unready' };
  if (driven.cursor > 0) return { slot: driven, act: 'close' };
  let older: LobbySlot | null = null;
  for (const x of s.slots) {
    if (x.device === device && x.ready && x.seq < driven.seq && (!older || x.seq > older.seq)) older = x;
  }
  if (older) return { slot: older, act: 'unready' };
  return { slot: driven, act: 'leave' };
}

/** Un-ready a slot and turn its device to it. */
export function unready(s: LobbyState, slot: LobbySlot): void {
  slot.ready = false;
  slot.cursor = 0;
  slot.turn = ++s.seq;
}

export function isShared(s: LobbyState, slot: LobbySlot): boolean {
  return slot.device !== null && slotsOf(s, slot.device).length > 1;
}

/**
 * Give a device a slot. A dropped slot comes first (its own device's before any other), so a
 * reconnected or spare controller picks up where the lost one left off. Else the lowest free slot,
 * or `prefer` when that one is free (a click on a particular slot). Null when there is no room.
 */
export function claim(s: LobbyState, device: DeviceId, prefer?: number): { slot: LobbySlot; reclaimed: boolean } | null {
  const open = openSlots(s);
  let slot: LobbySlot | undefined;
  if (prefer !== undefined && prefer < open && s.slots[prefer].device === null) slot = s.slots[prefer];
  slot ??= s.slots.find((x) => x.droppedFrom === device) ?? s.slots.find((x) => x.droppedFrom !== null);
  slot ??= s.slots.find((x) => x.index < open && isFree(x));
  if (!slot) return null;
  const reclaimed = slot.droppedFrom !== null;
  // A shared controller that comes back brings all its players back, in their old order, so one
  // press restores pass-and-play. A different controller takes one spot.
  const back = slot.droppedFrom === device ? s.slots.filter((x) => x.droppedFrom === device).sort((a, b) => a.seq - b.seq) : [slot];
  for (const x of back) {
    x.device = device;
    x.droppedFrom = null;
    x.ready = false;
    x.cursor = 0;
    x.seq = ++s.seq;
    x.turn = x.seq;
  }
  return { slot, reclaimed };
}

/** Free a slot. Its picks stay, so the next person to join it starts from them. */
export function leave(slot: LobbySlot): void {
  slot.device = null;
  slot.droppedFrom = null;
  slot.ready = false;
  slot.cursor = 0;
}

// Shared empties: the lobby runs every frame, and most frames change nothing.
const NO_SLOTS: readonly LobbySlot[] = [];
const NO_EFFECTS: readonly LobbyEffect[] = [];

/** Mark slots whose device is gone as dropped. Returns the slots that changed. */
export function syncDevices(s: LobbyState, connected: (id: DeviceId) => boolean): readonly LobbySlot[] {
  let changed: LobbySlot[] | null = null;
  for (const x of s.slots) {
    if (x.device === null || connected(x.device)) continue;
    x.droppedFrom = x.device;
    x.device = null;
    x.ready = false;
    x.cursor = 0;
    (changed ??= []).push(x);
  }
  return changed ?? NO_SLOTS;
}

/* ───────────── Picks ───────────── */

export function stepGolfer(s: LobbyState, slot: LobbySlot, dir: -1 | 1): void {
  const n = s.order.length;
  if (n === 0) return;
  const i = Math.max(0, s.order.indexOf(slot.golferId));
  slot.golferId = s.order[(((i + dir) % n) + n) % n];
}

/** Left and right on a row. Difficulty stops at the ends, like a scale; the rest wrap. */
export function adjustRow(s: LobbyState, slot: LobbySlot, row: SlotRow, dir: -1 | 1): boolean {
  switch (row) {
    case 'golfer':
      stepGolfer(s, slot, dir);
      return true;
    case 'swing':
      slot.swing = cycle(SWINGS, slot.swing, dir);
      return true;
    case 'difficulty': {
      const i = DIFFS.indexOf(slot.difficulty);
      const next = DIFFS[Math.min(DIFFS.length - 1, Math.max(0, i + dir))];
      if (next === slot.difficulty) return false;
      slot.difficulty = next;
      return true;
    }
    case 'tee':
      slot.tee = cycle(TEES, slot.tee, dir);
      return true;
    case 'name':
      return false;
  }
}

/* ───────────── Presses ───────────── */

/**
 * Apply one device's presses for one frame. `couldStart` is canStart() from before any press this
 * frame, so the press that readies the last player never also starts the round.
 */
export function applyPress(s: LobbyState, p: Readonly<LobbyPress>, couldStart: boolean): readonly LobbyEffect[] {
  if (!(p.join || p.add || p.back || p.up || p.down || p.left || p.right)) return NO_EFFECTS;
  // Any other press in between means the warning was not followed up.
  const armed = s.exitArmed;
  s.exitArmed = false;
  const join = (): LobbyEffect[] => {
    const got = claim(s, p.device);
    return got ? [{ kind: 'joined', slot: got.slot.index, device: p.device, reclaimed: got.reclaimed }] : [{ kind: 'full', device: p.device }];
  };
  if (slotsOf(s, p.device).length === 0) {
    if (p.join) return join();
    if (p.back) {
      // Leaving sends everyone back to join again, so with anyone in, a stray B on a spare
      // controller (or a Nintendo pad's A, the button an Xbox pad calls B) only warns first.
      if (armed || joinedSlots(s).length === 0) return [{ kind: 'exit' }];
      s.exitArmed = true;
      return [{ kind: 'armExit', device: p.device }];
    }
    return NO_EFFECTS;
  }
  // The second button: one more player on a device that already has one.
  if (p.add) return join();
  if (p.back) {
    const t = backTarget(s, p.device)!;
    if (t.act === 'unready') {
      unready(s, t.slot);
      return [{ kind: 'unready', slot: t.slot.index }];
    }
    if (t.act === 'close') {
      t.slot.cursor = 0;
      return [{ kind: 'changed', slot: t.slot.index }];
    }
    leave(t.slot);
    return [{ kind: 'left', slot: t.slot.index, device: p.device }];
  }
  const slot = activeSlot(s, p.device)!;
  if (p.join) {
    if (!slot.ready) {
      if (slotRows(slot)[slot.cursor] === 'name') return [{ kind: 'editName', slot: slot.index }];
      slot.ready = true;
      slot.cursor = 0;
      return [{ kind: 'ready', slot: slot.index }];
    }
    // Every slot on this device is ready; its next confirm starts, once the whole lobby is.
    return couldStart && canStart(s) ? [{ kind: 'start' }] : NO_EFFECTS;
  }
  if (slot.ready) return NO_EFFECTS;
  const rows = slotRows(slot);
  if (p.up || p.down) {
    const next = Math.min(rows.length - 1, Math.max(0, slot.cursor + (p.down ? 1 : -1)));
    if (next === slot.cursor) return NO_EFFECTS;
    slot.cursor = next;
    return [{ kind: 'changed', slot: slot.index }];
  }
  if (p.left || p.right) {
    return adjustRow(s, slot, rows[slot.cursor], p.left ? -1 : 1) ? [{ kind: 'changed', slot: slot.index }] : NO_EFFECTS;
  }
  return NO_EFFECTS;
}

/* ───────────── Names, start, and words ───────────── */

function firstName(g: GolferDef | undefined): string {
  if (!g) return 'Player';
  return g.name.trim().split(/\s+/)[0] || g.name;
}

/**
 * The name each joined slot plays under: the typed name, else the golfer's first name. Repeats
 * get a number after the name, "Mara" and "Mara 2", so the HUD and scorecard never show two alike.
 */
export function displayNames(s: LobbyState, golfers: readonly GolferDef[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const x of s.slots) out.set(x.index, x.name.trim() || firstName(golfers.find((g) => g.id === x.golferId)));
  // Number only joined slots, in slot order, so a free slot never bumps anyone. Count up past any
  // name already taken, even a typed "Mara 2".
  const used = new Set<string>();
  for (const x of joinedSlots(s)) {
    const base = out.get(x.index)!;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, NAME_MAX - String(n).length - 1)} ${n}`;
    used.add(name.toLowerCase());
    out.set(x.index, name);
  }
  return out;
}

export function canStart(s: LobbyState): boolean {
  // Counted in a loop rather than with filters: this runs every frame.
  let joined = 0;
  for (const x of s.slots) {
    if (isFree(x)) continue;
    if (x.device === null || !x.ready) return false;
    joined++;
  }
  const { min, max } = MODE_PLAYERS[s.mode];
  return joined >= Math.max(1, min) && joined <= max;
}

/** The round's players: every joined slot in slot order, each in its slot's color. */
export function lobbyPlayers(s: LobbyState, golfers: readonly GolferDef[]): PlayerConfig[] {
  const names = displayNames(s, golfers);
  return joinedSlots(s)
    .filter((x) => x.device !== null)
    .map((x) => ({
      name: names.get(x.index)!,
      golferId: x.golferId,
      device: x.device!,
      swing: x.swing,
      difficulty: x.difficulty,
      tee: x.tee,
      color: PLAYER_COLORS[x.index],
    }));
}

const WORDS = ['no', 'one', 'two', 'three', 'four'];
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** "One to four players.", "Two players." */
export function playersText(mode: GameMode): string {
  const { min, max } = MODE_PLAYERS[mode];
  const n = min === max ? WORDS[min] : `${WORDS[min]} to ${WORDS[max]}`;
  return `${cap(n)} player${max === 1 ? '' : 's'}.`;
}

function joinWords(list: string[]): string {
  if (list.length <= 1) return list.join('');
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`;
}

const MODE_NAME: Record<GameMode, string> = { stroke: 'Stroke play', match: 'Match play', skins: 'Skins', practice: 'Practice' };

/**
 * One plain line about what the lobby still needs, or that it is ready. `confirm` is the pads' own
 * name for their confirm button ("A", "✕").
 */
export function lobbyStatus(s: LobbyState, golfers: readonly GolferDef[], confirm = 'A'): { text: string; ready: boolean } {
  const joined = joinedSlots(s);
  const { min, max } = MODE_PLAYERS[s.mode];
  const names = displayNames(s, golfers);
  if (joined.length === 0) return { text: 'Nobody has joined yet.', ready: false };
  const dropped = joined.filter((x) => x.device === null);
  if (dropped.length) {
    // A shared pad that drops leaves two spots but is one controller.
    const who = joinWords([...new Set(dropped.map((x) => deviceName(x.droppedFrom!)))]);
    return { text: `${who} dropped. Press ${confirm} on a free controller to take ${dropped.length > 1 ? 'those spots' : 'the spot'}.`, ready: false };
  }
  if (joined.length < min) {
    const need = min === max ? WORDS[min] : `${WORDS[min]} to ${WORDS[max]}`;
    const more = min - joined.length;
    return { text: `${MODE_NAME[s.mode]} needs ${need} players. ${cap(WORDS[more])} more to join.`, ready: false };
  }
  const waiting = joined.filter((x) => !x.ready).map((x) => names.get(x.index)!);
  if (waiting.length) return { text: `Waiting on ${joinWords(waiting)}.`, ready: false };
  return { text: joined.length === 1 ? 'Ready to play.' : 'Everyone is ready.', ready: true };
}

/** Said when a device presses to join and there is no room. */
export function fullText(mode: GameMode): string {
  if (mode === 'practice') return 'Practice is for one player.';
  if (mode === 'match') return 'Match play is for two players.';
  return 'Four players at most.';
}
