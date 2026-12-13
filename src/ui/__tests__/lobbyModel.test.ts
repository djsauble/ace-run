import { describe, expect, it } from 'vitest';
import { PLAYER_COLORS } from '../../core/constants';
import { COURSES } from '../../courses';
import { GOLFERS } from '../../data';
import type { DeviceId, GameMode } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import {
  activeSlot, applyPress, backTarget, canStart, claim, createLobby, defaultPrefs, deviceName, displayNames, isShared, joinedSlots, lobbyMemory,
  lobbyPlayers, lobbyStatus, openSlots, optionNote, playersText, sanitizePrefs, slotRows, syncDevices, type LobbyPress, type LobbyState,
} from '../lobbyModel';
import { DIFFS, SWINGS, TEES, defaultSetup, golferOrder, toRoundConfig, validateRoundConfig } from '../setupModel';

const ORDER = golferOrder(GOLFERS).map((g) => g.id);

function lobby(mode: GameMode = 'stroke'): LobbyState {
  return createLobby(mode, defaultPrefs(GOLFERS), GOLFERS);
}

type Btn = Exclude<keyof LobbyPress, 'device'>;

/** One frame: each listed device presses its buttons. Returns every effect, in device order. */
function frame(s: LobbyState, presses: [DeviceId, ...Btn[]][]) {
  const could = canStart(s);
  return presses.flatMap(([device, ...btns]) => {
    const p: LobbyPress = { device, join: false, add: false, back: false, up: false, down: false, left: false, right: false };
    for (const b of btns) p[b] = true;
    return applyPress(s, p, could);
  });
}

const press = (s: LobbyState, device: DeviceId, ...btns: Btn[]) => frame(s, [[device, ...btns]]);
const kinds = (effects: { kind: string }[]) => effects.map((e) => e.kind);

describe('lobby: joining', () => {
  it('starts empty: nobody is joined until they press', () => {
    const s = lobby();
    expect(joinedSlots(s)).toHaveLength(0);
    expect(canStart(s)).toBe(false);
    expect(lobbyStatus(s, GOLFERS).text).toBe('Nobody has joined yet.');
  });

  it('gives each device that presses confirm the next free slot, in press order', () => {
    const s = lobby();
    expect(press(s, 'pad2', 'join')).toEqual([{ kind: 'joined', slot: 0, device: 'pad2', reclaimed: false }]);
    press(s, 'pad0', 'join');
    press(s, 'kbm', 'join');
    expect(s.slots.map((x) => x.device)).toEqual(['pad2', 'pad0', 'kbm', null]);
  });

  it('moves only the slot of the device that pressed', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    const before = s.slots.map((x) => x.golferId);
    press(s, 'pad1', 'right');
    expect(s.slots[0].golferId).toBe(before[0]);
    expect(s.slots[1].golferId).toBe(ORDER[(ORDER.indexOf(before[1]) + 1) % ORDER.length]);
    press(s, 'pad0', 'left');
    expect(s.slots[0].golferId).toBe(ORDER[(ORDER.indexOf(before[0]) - 1 + ORDER.length) % ORDER.length]);
    // A device with no slot moves nothing.
    const now = s.slots.map((x) => ({ ...x }));
    expect(press(s, 'pad3', 'right', 'down')).toEqual([]);
    expect(s.slots).toEqual(now);
  });

  it('lists friends first in the picker, as Setup did', () => {
    const s = lobby();
    expect(s.order.slice(0, GOLFERS.filter((g) => g.custom).length).every((id) => GOLFERS.find((g) => g.id === id)?.custom)).toBe(true);
  });

  it('lets two players pick the same golfer and numbers the second name', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    s.slots[1].golferId = s.slots[0].golferId;
    const names = displayNames(s, GOLFERS);
    const first = GOLFERS.find((g) => g.id === s.slots[0].golferId)!.name.split(' ')[0];
    expect(names.get(0)).toBe(first);
    expect(names.get(1)).toBe(`${first} 2`);
    // Typed names that clash are told apart the same way.
    s.slots[0].name = 'Ace';
    s.slots[1].name = 'ace';
    expect(displayNames(s, GOLFERS).get(1)).toBe('ace 2');
    // A typed name that looks numbered never collides with a numbered one.
    press(s, 'pad2', 'join');
    s.slots[0].name = 'Bo 2';
    s.slots[1].name = '';
    s.slots[2].name = '';
    s.slots[1].golferId = 'bo';
    s.slots[2].golferId = 'bo';
    expect([0, 1, 2].map((i) => displayNames(s, GOLFERS).get(i))).toEqual(['Bo 2', 'Bo', 'Bo 3']);
    expect(new Set(lobbyPlayers(s, GOLFERS).map((p) => p.name.toLowerCase())).size).toBe(3);
    // Long names keep within the limit with their number.
    s.slots[0].name = 'Q'.repeat(16);
    s.slots[1].name = 'q'.repeat(16);
    expect(displayNames(s, GOLFERS).get(1)).toBe(`${'q'.repeat(14)} 2`);
  });
});

describe('lobby: options, ready, and leaving', () => {
  it('opens the options with down and closes them with up or back; only a keyboard slot has a name row', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'kbm', 'join');
    expect(slotRows(s.slots[0])).toEqual(['golfer', 'swing', 'difficulty', 'tee']);
    expect(slotRows(s.slots[1])).toEqual(['golfer', 'swing', 'difficulty', 'tee', 'name']);
    press(s, 'pad0', 'down');
    press(s, 'pad0', 'right');
    expect(s.slots[0].swing).toBe('analog');
    press(s, 'pad0', 'down');
    press(s, 'pad0', 'left');
    expect(s.slots[0].difficulty).toBe('rookie');
    press(s, 'pad0', 'up');
    press(s, 'pad0', 'up');
    expect(s.slots[0].cursor).toBe(0);
    press(s, 'pad0', 'down', 'down');
    expect(kinds(press(s, 'pad0', 'back'))).toEqual(['changed']);
    expect(s.slots[0].cursor).toBe(0);
    expect(s.slots[0].device).toBe('pad0');
    // Confirm on the name row asks the screen for text entry instead of readying.
    for (let i = 0; i < 4; i++) press(s, 'kbm', 'down');
    expect(kinds(press(s, 'kbm', 'join'))).toEqual(['editName']);
    expect(s.slots[1].ready).toBe(false);
  });

  it('has defaults that need no options: 3-click, Amateur, pro tee, the golfer’s name', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    const [p] = lobbyPlayers(s, GOLFERS);
    expect(p).toMatchObject({ swing: 'threeClick', difficulty: 'amateur', tee: 'pro', device: 'pad0', color: PLAYER_COLORS[0] });
    expect(p.name).toBe(GOLFERS.find((g) => g.id === p.golferId)!.name.split(' ')[0]);
  });

  it('readies on confirm, un-readies on back, and leaves on a second back', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    expect(kinds(press(s, 'pad0', 'join'))).toEqual(['ready']);
    expect(s.slots[0].ready).toBe(true);
    // A ready slot is locked.
    const g = s.slots[0].golferId;
    press(s, 'pad0', 'right');
    expect(s.slots[0].golferId).toBe(g);
    expect(kinds(press(s, 'pad0', 'back'))).toEqual(['unready']);
    expect(kinds(press(s, 'pad0', 'back'))).toEqual(['left']);
    expect(joinedSlots(s)).toHaveLength(0);
    // A free slot keeps its last picks for whoever joins it next.
    expect(s.slots[0].golferId).toBe(g);
  });

  it('returns to Setup on back from a device with no slot', () => {
    const s = lobby();
    expect(kinds(press(s, 'pad1', 'back'))).toEqual(['exit']);
    expect(kinds(press(s, 'kbm', 'back'))).toEqual(['exit']);
  });

  it('with players in, warns on the first back from a device with no slot and leaves on the second', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    expect(press(s, 'pad1', 'back')).toEqual([{ kind: 'armExit', device: 'pad1' }]);
    expect(kinds(press(s, 'kbm', 'back'))).toEqual(['exit']);
    // Any other press in between starts the warning over.
    const t = lobby();
    press(t, 'pad0', 'join');
    press(t, 'pad1', 'back');
    press(t, 'pad0', 'right');
    expect(kinds(press(t, 'pad1', 'back'))).toEqual(['armExit']);
    // A joined player's own back is never a step toward leaving the lobby.
    press(t, 'pad0', 'back');
    expect(joinedSlots(t)).toHaveLength(0);
    expect(kinds(press(t, 'pad0', 'back'))).toEqual(['exit']);
  });
});

describe('lobby: one device for several players', () => {
  it('adds a player on the same device with the second button and drives the newest not ready', () => {
    const s = lobby();
    press(s, 'kbm', 'join');
    expect(press(s, 'kbm', 'add')).toEqual([{ kind: 'joined', slot: 1, device: 'kbm', reclaimed: false }]);
    expect(isShared(s, s.slots[0])).toBe(true);
    expect(activeSlot(s, 'kbm')).toBe(s.slots[1]);
    const g0 = s.slots[0].golferId;
    press(s, 'kbm', 'right');
    expect(s.slots[0].golferId).toBe(g0);
    press(s, 'kbm', 'join');
    expect(s.slots[1].ready).toBe(true);
    // The newest is ready, so the keyboard drives the first player again.
    expect(activeSlot(s, 'kbm')).toBe(s.slots[0]);
    press(s, 'kbm', 'right');
    expect(s.slots[0].golferId).not.toBe(g0);
    press(s, 'kbm', 'join');
    expect(canStart(s)).toBe(true);
    // Back un-readies the newest first.
    press(s, 'kbm', 'back');
    expect(s.slots.map((x) => x.ready)).toEqual([true, false, false, false]);
  });

  it('steps Back through a shared device newest first, un-readying everyone before removing anyone', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'add');
    press(s, 'pad0', 'add');
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'join');
    expect(s.slots.map((x) => x.ready)).toEqual([true, true, true, false]);
    // Each Back reaches one older player and hands them the controller; nobody leaves yet.
    expect(backTarget(s, 'pad0')).toEqual({ slot: s.slots[2], act: 'unready' });
    expect(press(s, 'pad0', 'back')).toEqual([{ kind: 'unready', slot: 2 }]);
    expect(activeSlot(s, 'pad0')).toBe(s.slots[2]);
    expect(press(s, 'pad0', 'back')).toEqual([{ kind: 'unready', slot: 1 }]);
    expect(activeSlot(s, 'pad0')).toBe(s.slots[1]);
    expect(press(s, 'pad0', 'back')).toEqual([{ kind: 'unready', slot: 0 }]);
    expect(activeSlot(s, 'pad0')).toBe(s.slots[0]);
    expect(joinedSlots(s)).toHaveLength(3);
    // The oldest is the one on the controller now: changing it leaves the others alone.
    const g = s.slots.map((x) => x.golferId);
    press(s, 'pad0', 'right');
    expect(s.slots[0].golferId).not.toBe(g[0]);
    expect(s.slots[1].golferId).toBe(g[1]);
    expect(s.slots[2].golferId).toBe(g[2]);
    // With nobody on it ready, Back removes the one it drives, and the controller turns to the next.
    expect(backTarget(s, 'pad0')).toEqual({ slot: s.slots[0], act: 'leave' });
    expect(press(s, 'pad0', 'back')).toEqual([{ kind: 'left', slot: 0, device: 'pad0' }]);
    expect(activeSlot(s, 'pad0')).toBe(s.slots[1]);
  });

  it('reaches an older ready player without removing the newer one, then picks up the newer one after', () => {
    const s = lobby();
    press(s, 'kbm', 'join');
    press(s, 'kbm', 'join');
    press(s, 'kbm', 'add');
    // Slot 0 is ready; slot 1 was just added and is on the keyboard.
    expect(activeSlot(s, 'kbm')).toBe(s.slots[1]);
    expect(backTarget(s, 'kbm')).toEqual({ slot: s.slots[0], act: 'unready' });
    press(s, 'kbm', 'back');
    expect(s.slots.map((x) => x.device)).toEqual(['kbm', 'kbm', null, null]);
    expect(activeSlot(s, 'kbm')).toBe(s.slots[0]);
    press(s, 'kbm', 'join');
    // Ready again, the keyboard goes back to the newer player where it left off.
    expect(activeSlot(s, 'kbm')).toBe(s.slots[1]);
    press(s, 'kbm', 'join');
    expect(canStart(s)).toBe(true);
  });

  it('lets the player on the controller leave when only newer players are ready', () => {
    const s = lobby();
    press(s, 'kbm', 'join');
    press(s, 'kbm', 'add');
    press(s, 'kbm', 'join');
    // Slot 1 is ready, so the keyboard drives slot 0; Back has no older player to reach.
    expect(activeSlot(s, 'kbm')).toBe(s.slots[0]);
    expect(backTarget(s, 'kbm')).toEqual({ slot: s.slots[0], act: 'leave' });
    press(s, 'kbm', 'back');
    expect(s.slots.map((x) => x.device)).toEqual([null, 'kbm', null, null]);
    expect(s.slots[1].ready).toBe(true);
  });

  it('closes open options before it reaches another player', () => {
    const s = lobby();
    press(s, 'pad1', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad1', 'add');
    press(s, 'pad1', 'down');
    expect(backTarget(s, 'pad1')).toEqual({ slot: s.slots[1], act: 'close' });
    press(s, 'pad1', 'back');
    expect(s.slots[1].cursor).toBe(0);
    expect(s.slots[0].ready).toBe(true);
  });

  it('keeps the single-player rule: Back un-readies, then leaves', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'join');
    expect(backTarget(s, 'pad0')).toEqual({ slot: s.slots[0], act: 'unready' });
    press(s, 'pad0', 'back');
    expect(backTarget(s, 'pad0')).toEqual({ slot: s.slots[0], act: 'leave' });
    press(s, 'pad0', 'back');
    expect(backTarget(s, 'pad0')).toBeNull();
    expect(joinedSlots(s)).toHaveLength(0);
  });

  it('acts only on the pressing device’s players', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad1', 'add');
    press(s, 'pad1', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad1', 'back');
    press(s, 'pad1', 'back');
    expect(s.slots.map((x) => x.ready)).toEqual([true, false, false, false]);
  });

  it('does not add a player for a device that has none yet', () => {
    const s = lobby();
    expect(press(s, 'pad0', 'add')).toEqual([]);
    expect(joinedSlots(s)).toHaveLength(0);
  });
});

describe('lobby: starting', () => {
  it('starts on a confirm once every joined slot is ready, but never on the press that readied the last', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad0', 'join');
    expect(kinds(press(s, 'pad0', 'join'))).toEqual([]);
    expect(lobbyStatus(s, GOLFERS).text).toMatch(/^Waiting on /);
    expect(kinds(press(s, 'pad1', 'join'))).toEqual(['ready']);
    expect(canStart(s)).toBe(true);
    expect(lobbyStatus(s, GOLFERS)).toEqual({ text: 'Everyone is ready.', ready: true });
    expect(kinds(press(s, 'pad1', 'join'))).toEqual(['start']);
  });

  it('does not start when another device readies the last player in the same frame', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad0', 'join');
    expect(kinds(frame(s, [['pad0', 'join'], ['pad1', 'join']]))).toEqual(['ready']);
    expect(kinds(frame(s, [['pad0', 'join']]))).toEqual(['start']);
  });

  it('does not start when another device un-readies in the same frame', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    expect(kinds(frame(s, [['pad0', 'back'], ['pad1', 'join']]))).toEqual(['unready']);
  });

  it('builds the round players in slot order with each slot’s device, golfer, options, name, and color', () => {
    const s = lobby();
    for (const d of ['pad2', 'pad0', 'pad3', 'pad1'] as DeviceId[]) press(s, d, 'join');
    press(s, 'pad0', 'right');
    press(s, 'pad3', 'down');
    press(s, 'pad3', 'right');
    const players = lobbyPlayers(s, GOLFERS);
    expect(players.map((p) => p.device)).toEqual(['pad2', 'pad0', 'pad3', 'pad1']);
    expect(players.map((p) => p.golferId)).toEqual(s.slots.map((x) => x.golferId));
    expect(players.map((p) => p.color)).toEqual([...PLAYER_COLORS]);
    expect(players[2].swing).toBe('analog');
    const cfg = toRoundConfig(defaultSetup(COURSES), COURSES, players, 9);
    expect(validateRoundConfig(cfg, COURSES, GOLFERS)).toEqual([]);
  });

  it('keeps colors with their slots when an earlier slot is free', () => {
    const s = lobby();
    claim(s, 'pad0', 2);
    claim(s, 'kbm', 0);
    expect(lobbyPlayers(s, GOLFERS).map((p) => [p.device, p.color])).toEqual([
      ['kbm', PLAYER_COLORS[0]],
      ['pad0', PLAYER_COLORS[2]],
    ]);
  });
});

describe('lobby: mode limits', () => {
  it('holds practice to one player', () => {
    const s = lobby('practice');
    expect(openSlots(s)).toBe(1);
    press(s, 'kbm', 'join');
    expect(press(s, 'pad0', 'join')).toEqual([{ kind: 'full', device: 'pad0' }]);
    expect(press(s, 'kbm', 'add')).toEqual([{ kind: 'full', device: 'kbm' }]);
    press(s, 'kbm', 'join');
    expect(canStart(s)).toBe(true);
  });

  it('holds match play to exactly two and says what is missing', () => {
    const s = lobby('match');
    expect(openSlots(s)).toBe(2);
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'join');
    expect(canStart(s)).toBe(false);
    expect(lobbyStatus(s, GOLFERS).text).toBe('Match play needs two players. One more to join.');
    press(s, 'pad1', 'join');
    expect(kinds(press(s, 'pad2', 'join'))).toEqual(['full']);
    press(s, 'pad1', 'join');
    expect(canStart(s)).toBe(true);
  });

  it('holds skins to two to four and stroke play to one to four', () => {
    const skins = lobby('skins');
    press(skins, 'pad0', 'join');
    press(skins, 'pad0', 'join');
    expect(lobbyStatus(skins, GOLFERS).text).toBe('Skins needs two to four players. One more to join.');
    for (const d of ['pad1', 'pad2', 'pad3'] as DeviceId[]) press(skins, d, 'join');
    expect(kinds(press(skins, 'kbm', 'join'))).toEqual(['full']);
    const stroke = lobby('stroke');
    press(stroke, 'kbm', 'join');
    press(stroke, 'kbm', 'join');
    expect(canStart(stroke)).toBe(true);
    expect(playersText('stroke')).toBe('One to four players.');
    expect(playersText('match')).toBe('Two players.');
    expect(playersText('skins')).toBe('Two to four players.');
    expect(playersText('practice')).toBe('One player.');
  });
});

describe('lobby: controllers that drop', () => {
  it('marks a dropped slot, blocks the start, and says so', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    expect(canStart(s)).toBe(true);
    const gone = syncDevices(s, (id) => id !== 'pad1');
    expect(gone.map((x) => x.index)).toEqual([1]);
    expect(s.slots[1]).toMatchObject({ device: null, droppedFrom: 'pad1', ready: false });
    expect(canStart(s)).toBe(false);
    expect(lobbyStatus(s, GOLFERS).text).toBe('Controller 2 dropped. Press A on a free controller to take the spot.');
    // Nothing the other pad does can start it now.
    expect(kinds(press(s, 'pad0', 'join'))).toEqual([]);
  });

  it('lets the next press of a reconnected or new controller reclaim the spot, golfer and all', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    press(s, 'pad1', 'right');
    const picked = s.slots[1].golferId;
    syncDevices(s, (id) => id !== 'pad1');
    // A brand-new controller takes the dropped spot before any free one.
    expect(press(s, 'pad3', 'join')).toEqual([{ kind: 'joined', slot: 1, device: 'pad3', reclaimed: true }]);
    expect(s.slots[1]).toMatchObject({ device: 'pad3', golferId: picked, ready: false });
    // The old controller comes back and joins as a new player.
    expect(press(s, 'pad1', 'join')).toEqual([{ kind: 'joined', slot: 2, device: 'pad1', reclaimed: false }]);
  });

  it('names a shared controller once when it drops, and brings all its players back on one press', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'add');
    press(s, 'pad1', 'join');
    press(s, 'pad0', 'right');
    syncDevices(s, (id) => id !== 'pad0');
    expect(lobbyStatus(s, GOLFERS, '✕').text).toBe('Controller 1 dropped. Press ✕ on a free controller to take those spots.');
    expect(press(s, 'pad0', 'join')).toEqual([{ kind: 'joined', slot: 0, device: 'pad0', reclaimed: true }]);
    expect(s.slots.map((x) => x.device)).toEqual(['pad0', 'pad0', 'pad1', null]);
    // Still the newest of the two first, as before the drop.
    expect(activeSlot(s, 'pad0')).toBe(s.slots[1]);
    // Another controller takes one spot, not every spot the lost one had.
    syncDevices(s, (id) => id !== 'pad0');
    press(s, 'pad3', 'join');
    expect(s.slots.map((x) => x.device)).toEqual(['pad3', null, 'pad1', null]);
  });

  it('prefers a reconnected controller’s own dropped slot', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad1', 'join');
    syncDevices(s, () => false);
    expect(press(s, 'pad1', 'join')[0]).toMatchObject({ slot: 1, reclaimed: true });
    expect(press(s, 'pad0', 'join')[0]).toMatchObject({ slot: 0, reclaimed: true });
  });
});

describe('lobby: memory', () => {
  it('remembers each slot’s picks but never who joined', () => {
    const s = lobby();
    press(s, 'pad0', 'join');
    press(s, 'pad0', 'right');
    s.slots[0].name = 'Hyzer';
    const mem = JSON.parse(JSON.stringify(lobbyMemory(s)));
    const again = createLobby('stroke', sanitizePrefs(mem, GOLFERS), GOLFERS);
    expect(again.slots[0]).toMatchObject({ golferId: s.slots[0].golferId, name: 'Hyzer', device: null, ready: false });
    expect(joinedSlots(again)).toHaveLength(0);
  });

  it('seeds from an older Setup save and drops what the data no longer has', () => {
    const legacy = { players: [{ name: 'Ace', golferId: 'kofi', swing: 'analog', difficulty: 'pro', tee: 'am', device: 'pad1' }, { golferId: 'nobody', swing: 'x' }] };
    const prefs = sanitizePrefs(null, GOLFERS, legacy);
    expect(prefs[0]).toEqual({ name: 'Ace', golferId: 'kofi', swing: 'analog', difficulty: 'pro', tee: 'am' });
    expect(prefs[1]).toMatchObject({ golferId: defaultPrefs(GOLFERS)[1].golferId, swing: 'threeClick' });
    expect(sanitizePrefs({ slots: [{ name: 'x'.repeat(40) }] }, GOLFERS)[0].name).toHaveLength(16);
  });
});

describe('device names', () => {
  it('names the keyboard and numbers controllers from one', () => {
    expect(deviceName('kbm')).toBe('Keyboard');
    expect(deviceName('pad0')).toBe('Controller 1');
    expect(deviceName('pad3')).toBe('Controller 4');
  });
});

describe('lobby: option notes', () => {
  it('explains every swing, difficulty, and tee value, in the device’s own terms', () => {
    const s = lobby();
    press(s, 'kbm', 'join');
    press(s, 'pad0', 'join');
    for (const slot of [s.slots[0], s.slots[1]]) {
      const seen = new Set<string>();
      for (const swing of SWINGS) {
        slot.swing = swing;
        seen.add(optionNote(slot, 'swing'));
      }
      for (const d of DIFFS) {
        slot.difficulty = d;
        expect(optionNote(slot, 'difficulty')).toBe(DIFFICULTIES[d].blurb);
        seen.add(optionNote(slot, 'difficulty'));
      }
      for (const t of TEES) {
        slot.tee = t;
        seen.add(optionNote(slot, 'tee'));
      }
      // Every value has its own note, and none is blank.
      expect(seen.size).toBe(SWINGS.length + DIFFS.length + TEES.length);
      expect([...seen].every((n) => n.length > 0 && n.endsWith('.'))).toBe(true);
      expect(optionNote(slot, 'golfer')).toBe('');
      expect(optionNote(slot, 'name')).toBe('');
    }
    s.slots[0].swing = 'analog';
    s.slots[1].swing = 'analog';
    expect(optionNote(s.slots[0], 'swing')).toContain('mouse');
    expect(optionNote(s.slots[1], 'swing')).toContain('stick');
  });
});
