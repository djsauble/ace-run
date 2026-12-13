/**
 * Players: the lobby (DESIGN §14, §15). A device joins by pressing confirm, and from then on its
 * presses move only its own slot, so everyone picks at once on the controller they will play with.
 * Nobody picks a device from a list: the slot names the device that joined it, and lights up
 * while that device has anything held, so anyone can press a button and see which slot is theirs.
 *
 * The rules live in lobbyModel.ts. This file reads the devices, draws the slots, and starts the round.
 */
import '../styles/lobby.css';
import { PLAYER_COLORS } from '../core/constants';
import { loadJSON, saveJSON } from '../core/storage';
import type { DeviceId, DeviceState, GolferDef, InputAction } from '../core/types';
import { DIFFICULTIES } from '../data/difficulty';
import { ACTIONS, AXES } from '../input/bindings';
import type { HintSpec, Screen, UiCtx } from './ctx';
import { h, setClass, setShown, setStyle, setText } from './dom';
import { SWING_LABEL, TEE_LABEL } from './format';
import { deviceKind, glyphEl, glyphLabel, type GlyphKind } from './glyphs';
import {
  DEVICE_IDS, LOBBY_KEY, NAME_MAX, SLOT_COUNT, activeSlot, adjustRow, applyPress, backTarget, canStart, claim, createLobby, deviceName,
  displayNames, fullText, isFree, isShared, joinedSlots, leave, lobbyMemory, lobbyPlayers, lobbyStatus, openSlots, optionNote,
  sanitizePrefs, slotRows, syncDevices, unready, type LobbyEffect, type LobbyPress, type LobbySlot, type LobbyState, type SlotRow,
} from './lobbyModel';
import { screenShell } from './menus';
import { Nav } from './nav';
import {
  STORAGE_KEY as SETUP_KEY, golferMeta, golferNickname, golferPosition, toRoundConfig, validateRoundConfig, type SetupState,
} from './setupModel';

export interface PlayersScreen extends Screen {
  /** Reads each device on its own. The UI calls this each frame instead of the shared menu navigation. */
  drive(dt: number): void;
  state(): LobbyState;
  /** Tests and debug scenes: change the lobby, then redraw. */
  debugApply(fn: (s: LobbyState) => void): void;
}

const ATTRS: { key: keyof GolferDef['attributes']; label: string }[] = [
  { key: 'power', label: 'Power' },
  { key: 'accuracy', label: 'Accuracy' },
  { key: 'control', label: 'Control' },
  { key: 'putting', label: 'Putting' },
  { key: 'forehand', label: 'Forehand' },
  { key: 'scramble', label: 'Scramble' },
];

const ROW_LABEL: Record<SlotRow, string> = { golfer: 'Golfer', swing: 'Swing', difficulty: 'Difficulty', tee: 'Tee', name: 'Name' };
/** A stick past this counts as held for the lit state; under the menu threshold, so a light touch moves nothing. */
const LIT_AXIS = 0.2;
/** Seconds a "no room" note stays in the status line. */
const NOTE_S = 3;
/** Rumble when a device joins: enough to feel in the hand, short enough not to startle. */
const JOIN_RUMBLE = { strength: 0.6, ms: 160 };
/**
 * The lobby's join, ready, and start button: A on a pad, Space on the keyboard (Enter is confirm).
 * That is the swing binding. Next in a round (skip) is B, which is Back here.
 */
const JOIN: InputAction = 'swing';

const KEYBOARD_SVG =
  '<svg viewBox="0 0 26 16" width="26" height="16" aria-hidden="true"><rect x="1" y="1" width="24" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 5.5h2M9 5.5h2M13 5.5h2M17 5.5h2M21 5.5h0M5 9h2M9 9h2M13 9h2M17 9h2M8 12h10" stroke="currentColor" stroke-width="2"/></svg>';
const PAD_SVG =
  '<svg viewBox="0 0 26 16" width="26" height="16" aria-hidden="true"><path d="M7 1.5h12a5.5 5.5 0 0 1 5.5 5.5v1.5a5.5 5.5 0 0 1-9.6 3.6h-3.8a5.5 5.5 0 0 1-9.6-3.6V7A5.5 5.5 0 0 1 7 1.5z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7 5v5M4.5 7.5h5" stroke="currentColor" stroke-width="2"/><circle cx="17.5" cy="6" r="1.4" fill="currentColor"/><circle cx="20" cy="8.6" r="1.4" fill="currentColor"/></svg>';

interface OptRow {
  el: HTMLElement;
  value: HTMLElement;
}

interface SlotView {
  el: HTMLElement;
  share: HTMLElement;
  shareText: HTMLElement;
  shareGlyphs: HTMLElement;
  num: HTMLElement;
  title: HTMLElement;
  lit: HTMLElement;
  device: HTMLElement;
  deviceIcon: HTMLElement;
  deviceText: HTMLElement;
  free: HTMLElement;
  freePrompt: HTMLElement;
  freeGlyphs: HTMLElement;
  dropped: HTMLElement;
  droppedText: HTMLElement;
  droppedSub: HTMLElement;
  pick: HTMLElement;
  card: HTMLElement;
  img: HTMLImageElement;
  mono: HTMLElement;
  gName: HTMLElement;
  gTag: HTMLElement;
  gNick: HTMLElement;
  gPos: HTMLElement;
  gMeta: HTMLElement;
  attrs: HTMLElement;
  fills: HTMLElement[];
  nums: HTMLElement[];
  attrRows: HTMLElement[];
  more: HTMLElement;
  moreText: HTMLElement;
  moreGlyph: HTMLElement;
  opts: HTMLElement;
  optRows: Map<SlotRow, OptRow>;
  note: HTMLElement;
  nameInput: HTMLInputElement;
  readyBtn: HTMLElement;
  readyGlyph: HTMLElement;
  readyText: HTMLElement;
  hints: HTMLElement;
  shownGolfer: string;
  hintKey: string;
  /** The pad button names the free and dropped prompts were last drawn with. */
  wordsKey: string;
}

export function playersScreen(ctx: UiCtx, rules: () => SetupState): PlayersScreen {
  const { deps } = ctx;
  const golfers = deps.golfers;
  const { el, head, body, foot } = screenShell('players', '', 'Players');
  // Focus here is per slot, drawn by this screen; the shared Nav stays empty so hover adds no ring.
  const nav = new Nav(el);
  // Finding your slot is the point of this screen, so the lead says how before anything else.
  const lead = h('p', 'lobby__lead');
  head.append(lead);

  // Read once, before Setup saves over it: an older save's players seed the lobby until it has memory of its own.
  const legacySetup = loadJSON<unknown>(SETUP_KEY, null);
  const loadPrefs = () => sanitizePrefs(loadJSON<unknown>(LOBBY_KEY, null), golfers, legacySetup);
  let s: LobbyState = createLobby('stroke', loadPrefs(), golfers);
  let note = '';
  let noteS = 0;
  let editing: { slot: number } | null = null;
  /** After typing a name, the keyboard waits until its keys are up, so Enter does not also ready. */
  let kbmWait = false;
  const dirty = new Set<number>();
  let statusDirty = true;
  /** Whether anyone has joined, as the footer hints last showed it. */
  let hintsJoined: boolean | null = null;
  /** The pads' own names for confirm and add ("A" and "X", "✕" and "□"), as the free slots last showed them. */
  let padWords = { join: 'A', add: 'X' };

  /* ── Layout ── */
  const grid = h('div', 'lobby');
  const views: SlotView[] = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    const v = buildSlot(i);
    views.push(v);
    grid.append(v.el);
  }
  body.append(grid);

  const status = h('p', 'lobby__status');
  status.setAttribute('role', 'status');
  const backBtn = h('button', 'btn lobby__btn', 'Back');
  backBtn.type = 'button';
  backBtn.addEventListener('click', () => exit());
  const startBtn = h('button', 'btn btn--start lobby__btn', 'Start round');
  startBtn.type = 'button';
  startBtn.addEventListener('click', () => {
    if (canStart(s)) startRound();
  });
  foot.append(h('div', 'lobby__go', status, backBtn, startBtn));

  function buildSlot(i: number): SlotView {
    const num = h('span', 'slot__num', String(i + 1));
    const title = h('span', 'slot__title');
    const lit = h('span', 'slot__lit', 'That’s you.');
    const deviceIcon = h('span', 'slot__icon');
    const deviceText = h('span', 'slot__devtext');
    const device = h('div', 'slot__device', deviceIcon, deviceText);

    const freeGlyphs = h('div', 'slot__glyphs');
    const joinBtn = h('button', 'btn slot__join', 'Join');
    joinBtn.type = 'button';
    joinBtn.dataset.act = 'join';
    // Adding a second player on a device lands them in an open slot, so the hint lives here.
    const shareGlyphs = h('div', 'slot__glyphs slot__glyphs--small');
    const shareText = h('p', 'slot__sub');
    const share = h('div', 'slot__share', shareText, shareGlyphs);
    const freePrompt = h('p', 'slot__prompt');
    const free = h('div', 'slot__free', freePrompt, freeGlyphs, joinBtn, share);

    const droppedText = h('p', 'slot__prompt');
    const droppedSub = h('p', 'slot__sub');
    const removeBtn = h('button', 'btn slot__join', 'Remove');
    removeBtn.type = 'button';
    removeBtn.dataset.act = 'remove';
    const dropped = h('div', 'slot__free slot__dropped', droppedText, droppedSub, removeBtn);

    const img = h('img', 'golfer__img');
    img.alt = '';
    img.decoding = 'async';
    // A missing photo leaves the monogram showing rather than a broken image.
    img.addEventListener('error', () => (img.hidden = true));
    const mono = h('span', 'golfer__mono');
    const portrait = h('div', 'golfer__portrait slot__portrait', mono, img);
    const gName = h('span', 'slot__gname');
    const gTag = h('span', 'tag tag--friend', 'Friend');
    const gNick = h('div', 'slot__nick');
    const gPos = h('div', 'slot__pos');
    const prev = h('span', 'slot__step', '‹');
    prev.dataset.act = 'golfer';
    prev.dataset.dir = '-1';
    const next = h('span', 'slot__step', '›');
    next.dataset.act = 'golfer';
    next.dataset.dir = '1';
    const card = h('div', 'slot__card', prev, portrait, h('div', 'slot__id', h('div', 'slot__name', gName, gTag), gNick, gPos), next);
    card.setAttribute('role', 'group');
    const gMeta = h('div', 'slot__meta');

    const attrs = h('div', 'attrs slot__attrs');
    const fills: HTMLElement[] = [];
    const nums: HTMLElement[] = [];
    const attrRows: HTMLElement[] = [];
    for (const a of ATTRS) {
      const fill = h('span', 'attr__fill');
      const n = h('span', 'attr__num');
      const row = h('div', 'attr', h('span', 'attr__label', a.label), h('span', 'attr__track', fill), n);
      fills.push(fill);
      nums.push(n);
      attrRows.push(row);
      attrs.append(row);
    }

    const moreText = h('span', 'slot__moretext');
    const moreGlyph = h('span', 'slot__moreglyph');
    const more = h('div', 'slot__more', moreText, moreGlyph);
    more.dataset.act = 'open';

    const optRows = new Map<SlotRow, OptRow>();
    const opts = h('div', 'slot__opts');
    const nameInput = h('input', 'row__input slot__input');
    nameInput.type = 'text';
    nameInput.maxLength = NAME_MAX;
    nameInput.spellcheck = false;
    nameInput.autocomplete = 'off';
    nameInput.hidden = true;
    nameInput.setAttribute('aria-label', `Player ${i + 1} name`);
    for (const r of ['swing', 'difficulty', 'tee', 'name'] as SlotRow[]) {
      const value = h('span', 'row__value');
      const rowEl =
        r === 'name'
          ? h('div', 'row slot__opt', h('span', 'row__label', ROW_LABEL[r]), h('span', 'row__control', value, nameInput))
          : h('div', 'row slot__opt', h('span', 'row__label', ROW_LABEL[r]), h('span', 'row__control', stepEl(-1, r), value, stepEl(1, r)));
      rowEl.dataset.act = r === 'name' ? 'name' : 'row';
      rowEl.dataset.row = r;
      optRows.set(r, { el: rowEl, value });
      opts.append(rowEl);
    }

    // What the value under the cursor means; the options hide the attributes, so it has room.
    const optNote = h('p', 'slot__note');
    optNote.hidden = true;

    const readyGlyph = h('span', 'slot__readyglyph');
    const readyText = h('span', 'slot__readytext');
    const readyBtn = h('div', 'slot__ready', readyGlyph, readyText);
    readyBtn.dataset.act = 'ready';
    const hints = h('div', 'hints slot__hints');
    const pick = h('div', 'slot__pick', card, gMeta, attrs, more, opts, optNote, h('div', 'slot__foot', readyBtn, hints));

    const slotEl = h('div', 'slot', h('div', 'slot__head', num, title, lit), device, free, dropped, pick);
    slotEl.dataset.slot = String(i);
    slotEl.style.setProperty('--pc', PLAYER_COLORS[i]);
    slotEl.addEventListener('click', (e) => onClick(i, e));

    nameInput.addEventListener('keydown', (e) => {
      // Keep typed letters away from every device's navigation.
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        endEdit(true, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        endEdit(false);
      }
    });
    nameInput.addEventListener('blur', () => endEdit(true));

    return {
      el: slotEl, share, shareText, shareGlyphs, num, title, lit, device, deviceIcon, deviceText, free, freePrompt, freeGlyphs, dropped,
      droppedText, droppedSub, pick, card, img, mono, gName, gTag, gNick, gPos, gMeta, attrs, fills, nums, attrRows, more, moreText,
      moreGlyph, opts, optRows, note: optNote, nameInput, readyBtn, readyGlyph, readyText, hints, shownGolfer: '', hintKey: '', wordsKey: '',
    };
  }

  function stepEl(dir: -1 | 1, row: SlotRow): HTMLElement {
    const e = h('span', 'row__step', dir < 0 ? '‹' : '›');
    e.dataset.act = 'row';
    e.dataset.row = row;
    e.dataset.dir = String(dir);
    return e;
  }

  /* ── Devices ── */

  function device(id: DeviceId): DeviceState | null {
    try {
      return deps.input.device(id);
    } catch {
      return null;
    }
  }

  function connected(id: DeviceId): boolean {
    const d = device(id);
    return !!d && d.connected && d.id === id;
  }

  function anyHeld(d: DeviceState, raw: ArrayLike<Gamepad | null> | null): boolean {
    for (const a of ACTIONS) if (d.held(a)) return true;
    for (const ax of AXES) if (Math.abs(d.axis(ax)) > LIT_AXIS) return true;
    // View reads as a tap or a long hold and Home as nothing, so no action is held while they are
    // down; "any button" means the pad's own buttons. The input reads pad N from index N.
    const gp = raw && d.kind === 'gamepad' ? raw[Number(d.id.slice(3))] : null;
    if (gp) for (const b of gp.buttons) if (b.pressed || b.value > 0.5) return true;
    return false;
  }

  function rawPads(): ArrayLike<Gamepad | null> | null {
    try {
      return navigator.getGamepads?.() ?? null;
    } catch {
      // Some sandboxed frames refuse; the actions above still light the slot.
      return null;
    }
  }

  /**
   * What the connected pads call confirm and add ("A" and "X" on Xbox, "✕" and "□" on PlayStation,
   * "B" and "Y" on Nintendo). Mixed families, or none, fall back to the Xbox names DESIGN §15 uses.
   */
  function readPadWords(): { join: string; add: string } {
    let id: DeviceId | null = null;
    let join = '';
    for (const d of DEVICE_IDS) {
      if (d === 'kbm' || !connected(d)) continue;
      const g = glyphLabel(deps.input, 'confirm', d);
      if (join && g !== join) return { join: 'A', add: 'X' };
      join = g;
      id = d;
    }
    return id ? { join, add: glyphLabel(deps.input, 'styleCycle', id) } : { join: 'A', add: 'X' };
  }

  // Space joins and readies as well as confirm. It shares the swing binding with the left click,
  // and a click acts through onClick, so a swing press right after a pointer press is the mouse's.
  let pointerAt = -Infinity;
  el.addEventListener('pointerdown', () => {
    pointerAt = performance.now();
  }, true);
  const POINTER_MS = 250;

  // One object, refilled per device per frame.
  const press: LobbyPress = { device: 'kbm', join: false, add: false, back: false, up: false, down: false, left: false, right: false };
  function pressOf(d: DeviceState): LobbyPress {
    const pad = d.kind === 'gamepad';
    press.device = d.id;
    press.join = d.pressed('confirm') || (d.pressed(JOIN) && (pad || performance.now() - pointerAt > POINTER_MS));
    press.add = d.pressed(pad ? 'styleCycle' : 'scorecard');
    press.back = d.pressed('back');
    press.up = d.repeat('menuUp');
    press.down = d.repeat('menuDown');
    press.left = d.repeat('menuLeft');
    press.right = d.repeat('menuRight');
    return press;
  }

  function kind(id: DeviceId): GlyphKind {
    return deviceKind(deps.input, id);
  }

  /* ── Effects ── */

  /** Act on what the model did. Returns what the frame must do next, if anything. */
  function apply(effects: readonly LobbyEffect[]): 'start' | 'exit' | null {
    let next: 'start' | 'exit' | null = null;
    for (const e of effects) {
      // Any newer change to the lobby says more than an old "no room" or "press again".
      if (e.kind !== 'full' && e.kind !== 'armExit' && note) {
        note = '';
        noteS = 0;
        s.exitArmed = false;
      }
      switch (e.kind) {
        case 'joined':
          // The buzz is how the person holding it knows the join was theirs, unless rumble is off.
          if (!ctx.settings.rumble) break;
          try {
            deps.input.rumble(e.device, JOIN_RUMBLE.strength, JOIN_RUMBLE.ms);
          } catch {
            // A pad that will not rumble still joins.
          }
          break;
        case 'editName':
          beginEdit(e.slot);
          break;
        case 'full':
          setNote(fullText(s.mode));
          break;
        case 'armExit':
          setNote(`Press ${glyphLabel(deps.input, 'back', e.device)} again to go back to Setup. Everyone will need to join again.`);
          break;
        case 'start':
          next ??= 'start';
          break;
        case 'exit':
          next = 'exit';
          break;
        default:
          break;
      }
    }
    if (effects.length) markAll();
    return next;
  }

  function markAll(): void {
    for (let i = 0; i < SLOT_COUNT; i++) dirty.add(i);
    statusDirty = true;
  }

  function setNote(text: string): void {
    note = text;
    noteS = NOTE_S;
    statusDirty = true;
    render();
  }

  /* ── Frame ── */

  function drive(dt: number): void {
    if (noteS > 0) {
      noteS -= dt;
      if (noteS <= 0) {
        note = '';
        // The warning is gone from the screen, so a later Back warns again.
        s.exitArmed = false;
        statusDirty = true;
      }
    }
    if (syncDevices(s, connected).length) markAll();
    // The whole lobby must already be ready before this frame's presses for a confirm to start it.
    const couldStart = canStart(s);
    let start = false;
    for (const id of DEVICE_IDS) {
      const d = device(id);
      if (!d || !d.connected || d.id !== id) continue;
      if (id === 'kbm') {
        if (editing) continue;
        if (kbmWait) {
          if (d.held('confirm') || d.held(JOIN) || d.held('back')) continue;
          kbmWait = false;
        }
      }
      const next = apply(applyPress(s, pressOf(d), couldStart));
      if (next === 'exit') {
        exit();
        return;
      }
      if (next === 'start') start = true;
    }
    // A Back on another device this same frame may have un-readied someone.
    if (start && canStart(s)) {
      startRound();
      return;
    }
    render();
  }

  /* ── Drawing ── */

  function render(): void {
    // Only when something changed: a pad that connects marks everything dirty.
    if (statusDirty || dirty.size) padWords = readPadWords();
    if (statusDirty) {
      statusDirty = false;
      renderStatus();
    }
    const open = openSlots(s);
    if (dirty.size) {
      setText(lead, `Press ${padWords.join} or Space to join. Hold any button to find your slot. Everyone picks at once.`);
      setStyle(grid, '--cols', String(open));
      setClass(grid, 'lobby--one', open === 1);
      setClass(grid, 'lobby--two', open === 2);
      const names = displayNames(s, golfers);
      for (let i = 0; i < SLOT_COUNT; i++) {
        setShown(views[i].el, i < open);
        if (i < open && dirty.has(i)) renderSlot(views[i], s.slots[i], names);
      }
      dirty.clear();
    }
    // Lit is read every frame: it follows whatever is held right now.
    let raw: ArrayLike<Gamepad | null> | null | undefined;
    for (let i = 0; i < open; i++) {
      const id = s.slots[i].device;
      const d = id ? device(id) : null;
      if (d && d.kind === 'gamepad' && raw === undefined) raw = rawPads();
      setClass(views[i].el, 'is-lit', !!d && d.connected && anyHeld(d, raw ?? null));
    }
  }

  function renderSlot(v: SlotView, slot: LobbySlot, names: Map<number, string>): void {
    const name = names.get(slot.index) ?? '';
    const free = isFree(slot);
    const dropped = slot.device === null && slot.droppedFrom !== null;
    const joined = slot.device !== null;
    setClass(v.el, 'is-free', free);
    setClass(v.el, 'is-dropped', dropped);
    setClass(v.el, 'is-joined', joined);
    setClass(v.el, 'is-ready', slot.ready);
    setClass(v.el, 'is-kbm', slot.device === 'kbm' || free || dropped);
    setShown(v.free, free);
    // Sharing only means something once a device has joined.
    setShown(v.share, free && joinedSlots(s).some((x) => x.device !== null));
    setShown(v.dropped, dropped);
    setShown(v.pick, joined);
    setShown(v.device, !free);
    setText(v.title, free ? 'Open' : dropped ? 'Waiting' : name);
    const words = `${padWords.join}|${padWords.add}`;
    if ((free || dropped) && v.wordsKey !== words) {
      v.wordsKey = words;
      setText(v.freePrompt, `Press ${padWords.join} or Space to join.`);
      v.freeGlyphs.replaceChildren(glyphEl(padWords.join, 'gamepad'), h('span', 'slot__or', 'or'), glyphEl('Space', 'kbm'));
      setText(v.shareText, `Sharing a device? Press ${padWords.add} or Tab on it to add a player.`);
      v.shareGlyphs.replaceChildren(glyphEl(padWords.add, 'gamepad'), h('span', 'slot__or', 'or'), glyphEl('Tab', 'kbm'));
      setText(v.droppedSub, `Press ${padWords.join} on a free controller to take this spot.`);
    }
    if (dropped) {
      setText(v.droppedText, `${deviceName(slot.droppedFrom!)} dropped.`);
      setIcon(v, slot.droppedFrom === 'kbm' ? 'kbm' : 'gamepad');
      setText(v.deviceText, `${deviceName(slot.droppedFrom!)}, not found`);
    }
    if (!joined) return;
    const id = slot.device!;
    const k = kind(id);
    setIcon(v, k);
    setText(v.deviceText, isShared(s, slot) ? `${deviceName(id)}, shared` : deviceName(id));

    // Only the slot its device drives shows a cursor; a ready slot is locked until Back.
    const driven = activeSlot(s, id) === slot && !slot.ready;
    const rows = slotRows(slot);
    const row = rows[slot.cursor] ?? 'golfer';
    const opened = slot.cursor > 0 && !slot.ready;
    setClass(v.card, 'is-cursor', driven && row === 'golfer');
    setClass(v.el, 'is-open', opened);
    setClass(v.el, 'is-driven', driven);

    const g = golfers.find((x) => x.id === slot.golferId) ?? golfers[0];
    if (v.shownGolfer !== g.id) renderGolfer(v, g);
    const pos = golferPosition(golferOrderOf(), g.id);
    // Where the next press lands, so a dozen golfers stay quick to walk on a pad. Beside the arrow,
    // not "Next, Ingrid", which reads like whose turn it is on a screen full of players.
    // Non-breaking spaces leave one place to wrap, after the dot, so the arrow never sits alone.
    setText(v.gPos, `${pos.index + 1} of ${pos.count} · ${pos.next.name.split(/\s+/)[0]} ›`);
    v.card.setAttribute('aria-label', `Player ${slot.index + 1}, golfer ${g.name}${g.custom ? ', friend' : ''}, ${pos.index + 1} of ${pos.count}.`);

    setText(v.moreText, `${SWING_LABEL[slot.swing]} · ${DIFFICULTIES[slot.difficulty].label} · ${TEE_LABEL[slot.tee]}`);
    const opt = (r: SlotRow, text: string) => {
      const o = v.optRows.get(r)!;
      setText(o.value, text);
      setShown(o.el, rows.includes(r));
      setClass(o.el, 'is-cursor', driven && row === r);
    };
    opt('swing', SWING_LABEL[slot.swing]);
    opt('difficulty', DIFFICULTIES[slot.difficulty].label);
    opt('tee', TEE_LABEL[slot.tee]);
    opt('name', name);
    const about = driven && opened ? optionNote(slot, row) : '';
    setText(v.note, about);
    setShown(v.note, about !== '');

    setText(v.readyText, 'Ready');
    renderHints(v, slot, driven, row, names);
  }

  function setIcon(v: SlotView, k: GlyphKind): void {
    if (v.deviceIcon.dataset.kind === k) return;
    v.deviceIcon.dataset.kind = k;
    v.deviceIcon.innerHTML = k === 'kbm' ? KEYBOARD_SVG : PAD_SVG;
  }

  function renderGolfer(v: SlotView, g: GolferDef): void {
    v.shownGolfer = g.id;
    // The id on the card lets an end-to-end test match the pick to the round's config.
    v.card.dataset.golfer = g.id;
    setText(v.gName, g.name);
    setShown(v.gTag, !!g.custom);
    const nick = golferNickname(g);
    setText(v.gNick, nick);
    setShown(v.gNick, !!nick);
    setText(v.gMeta, golferMeta(g));
    setText(v.mono, g.name.split(/\s+/).filter(Boolean).map((p) => p[0]).join('').slice(0, 2));
    const vals = ATTRS.map((a) => g.attributes[a.key]);
    // An all-round golfer has no standout, so no star.
    const best = Math.min(...vals) === Math.max(...vals) ? Infinity : Math.max(...vals);
    ATTRS.forEach((a, i) => {
      const val = g.attributes[a.key];
      setStyle(v.fills[i], 'transform', `scaleX(${(val / 99).toFixed(3)})`);
      setText(v.nums[i], String(val));
      v.attrRows[i].classList.toggle('is-best', val === best);
    });
    v.img.hidden = true;
    v.img.removeAttribute('src');
    const want = g.id;
    ctx.portrait(g.id).then(
      (url) => {
        if (v.shownGolfer !== want || !url) return;
        v.img.src = url;
        v.img.hidden = false;
      },
      () => {
        // The monogram stays.
      },
    );
  }

  let orderCache: GolferDef[] | null = null;
  function golferOrderOf(): GolferDef[] {
    orderCache ??= s.order.map((id) => golfers.find((g) => g.id === id)!).filter(Boolean);
    return orderCache;
  }

  /** The slot's own controls, in its own device's glyphs. Rebuilt only when what they say changes. */
  function renderHints(v: SlotView, slot: LobbySlot, driven: boolean, row: SlotRow, names: Map<number, string>): void {
    const id = slot.device!;
    const k = kind(id);
    const list: { glyphs: string[]; label: string; act: string }[] = [];
    const g = (a: InputAction) => glyphLabel(deps.input, a, id);
    // One cap for a pair of arrows keeps a slot's hints on one line in a narrow column.
    const pair = (a: InputAction, b: InputAction, padGlyph: string) => [k === 'gamepad' ? padGlyph : `${g(a)}${g(b)}`];
    if (editing?.slot === slot.index) {
      // The field has the keyboard: Space types a space here, and Enter and Esc are the way out.
      list.push({ glyphs: [g('confirm')], label: 'Done', act: '' });
      list.push({ glyphs: [g('back')], label: 'Cancel', act: '' });
    } else if (slot.ready) {
      if (canStart(s)) list.push({ glyphs: [g(JOIN)], label: 'Start', act: 'start' });
      // On a shared device Back reaches one ready player at a time, newest first; only that one says so.
      if (backTarget(s, id)?.slot === slot) list.push({ glyphs: [g('back')], label: 'Change', act: 'unready' });
    } else if (!driven) {
      // A shared device finishes its newest player first.
      const now = activeSlot(s, id);
      list.push({ glyphs: [], label: now ? `Picks after ${names.get(now.index)}.` : 'Waiting.', act: '' });
    } else if (row === 'golfer') {
      list.push({ glyphs: pair('menuLeft', 'menuRight', 'D←→'), label: 'Golfer', act: '' });
      // A ready player on the same device comes before anyone leaves; that slot shows the Back hint.
      if (backTarget(s, id)?.slot === slot) list.push({ glyphs: [g('back')], label: 'Leave', act: 'leave' });
    } else {
      // Up and down need no hint: the ring moves through rows that are plainly a list.
      if (row === 'name') list.push({ glyphs: [g(JOIN)], label: 'Type', act: 'name' });
      else list.push({ glyphs: pair('menuLeft', 'menuRight', 'D←→'), label: 'Change', act: '' });
      list.push({ glyphs: [g('back')], label: 'Close', act: 'close' });
    }
    // Confirm on the name row types; anywhere else it readies.
    const readyGlyph = !slot.ready && driven && row !== 'name';
    setShown(v.moreGlyph, driven && row === 'golfer');
    const key = `${k}|${slot.ready}|${readyGlyph}|${g(JOIN)}|${g('menuDown')}|${list.map((x) => `${x.glyphs.join('+')}:${x.label}`).join(',')}`;
    if (v.hintKey === key) return;
    v.hintKey = key;
    v.moreGlyph.replaceChildren(glyphEl(g('menuDown'), k));
    v.readyGlyph.replaceChildren(slot.ready ? h('span', 'slot__check', '✓') : readyGlyph ? glyphEl(g(JOIN), k) : '');
    const nodes = list.map((x) => {
      const hint = h('span', 'hint', ...x.glyphs.map((gl) => glyphEl(gl, k)), h('span', 'hint__label', x.label));
      if (x.act) hint.dataset.act = x.act;
      return hint;
    });
    v.hints.replaceChildren(...nodes);
  }

  function renderStatus(): void {
    const st = lobbyStatus(s, golfers, padWords.join);
    const text = note || (st.ready ? `${st.text} Press ${padWords.join} or Space to start.` : st.text);
    setText(status, text);
    // The footer hints are for a device with no player: Join and Back are only true for everyone
    // before anyone joins. After that, B on a joined pad leaves its slot, so they would mislead.
    const anyJoined = joinedSlots(s).length > 0;
    if (hintsJoined !== anyJoined) {
      hintsJoined = anyJoined;
      ctx.hintsChanged();
    }
    setClass(status, 'is-ready', st.ready && !note);
    const can = canStart(s);
    setClass(startBtn, 'is-off', !can);
    startBtn.setAttribute('aria-disabled', String(!can));
    // A ready slot's hints say Start once everyone is ready, so every joined slot redraws.
    for (const x of s.slots) if (x.device) dirty.add(x.index);
  }

  /* ── Mouse: a click acts as the keyboard and mouse ── */

  function onClick(i: number, e: MouseEvent): void {
    const t = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!t) return;
    const act = t.dataset.act ?? '';
    const slot = s.slots[i];
    const before = canStart(s);
    if (act === 'join' && slot.device === null) {
      const got = claim(s, 'kbm', i);
      if (got) apply([{ kind: 'joined', slot: got.slot.index, device: 'kbm', reclaimed: got.reclaimed }]);
      else setNote(fullText(s.mode));
    } else if (act === 'remove' && slot.droppedFrom !== null) {
      leave(slot);
      markAll();
    } else if (slot.device === 'kbm') {
      // A press on a device moves only that device's slot; the mouse is the keyboard's.
      clickOwn(slot, act, t, before);
    }
    render();
  }

  function clickOwn(slot: LobbySlot, act: string, t: HTMLElement, couldStart: boolean): void {
    const dir = (t.dataset.dir === '-1' ? -1 : 1) as -1 | 1;
    if (act === 'start') {
      if (couldStart) startRound();
      return;
    }
    if (act === 'unready' || (act === 'ready' && slot.ready)) {
      unready(s, slot);
      markAll();
      return;
    }
    if (act === 'leave') {
      leave(slot);
      markAll();
      return;
    }
    if (slot.ready) return;
    if (act === 'ready') {
      slot.ready = true;
      slot.cursor = 0;
      markAll();
    } else if (act === 'golfer') {
      slot.cursor = 0;
      adjustRow(s, slot, 'golfer', dir);
      markAll();
    } else if (act === 'open' || act === 'close') {
      slot.cursor = act === 'open' && slot.cursor === 0 ? 1 : 0;
      dirty.add(slot.index);
    } else if (act === 'row') {
      const row = t.dataset.row as SlotRow;
      slot.cursor = Math.max(0, slotRows(slot).indexOf(row));
      if (t.classList.contains('row__step')) adjustRow(s, slot, row, dir);
      markAll();
    } else if (act === 'name') {
      slot.cursor = Math.max(0, slotRows(slot).indexOf('name'));
      dirty.add(slot.index);
      beginEdit(slot.index);
    }
  }

  /* ── Names ── */

  function beginEdit(i: number): void {
    const slot = s.slots[i];
    if (slot.device !== 'kbm' || editing) return;
    editing = { slot: i };
    const v = views[i];
    const o = v.optRows.get('name')!;
    v.nameInput.value = slot.name;
    v.nameInput.placeholder = displayNames(s, golfers).get(i) ?? '';
    o.value.hidden = true;
    v.nameInput.hidden = false;
    o.el.classList.add('is-editing');
    v.nameInput.focus();
    v.nameInput.select();
  }

  /**
   * `close` (Enter in the field) also closes the options: the name is the last thing to set, and
   * on the Name row confirm types, so left open the next Enter would only reopen the field.
   */
  function endEdit(commit: boolean, close = false): void {
    if (!editing) return;
    const i = editing.slot;
    editing = null;
    const v = views[i];
    const o = v.optRows.get('name')!;
    if (commit) s.slots[i].name = v.nameInput.value.trim().slice(0, NAME_MAX);
    if (commit && close) s.slots[i].cursor = 0;
    v.nameInput.hidden = true;
    o.value.hidden = false;
    o.el.classList.remove('is-editing');
    kbmWait = true;
    markAll();
    render();
  }

  /* ── Leaving ── */

  function remember(): void {
    saveJSON(LOBBY_KEY, lobbyMemory(s));
  }

  function exit(): void {
    if (editing) endEdit(false);
    remember();
    ctx.show('setup');
  }

  function startRound(): void {
    const r = rules();
    const cfg = toRoundConfig(r, deps.courses, lobbyPlayers(s, golfers));
    const errs = validateRoundConfig(cfg, deps.courses, golfers);
    if (errs.length) {
      setNote(`Cannot start: ${errs[0]}.`);
      return;
    }
    if (editing) endEdit(true);
    remember();
    saveJSON(SETUP_KEY, r);
    const course = deps.courses.find((c) => c.id === cfg.courseId);
    // The loading screen shows at once; the director fills in real progress.
    ctx.setLoading(0, `Walking to the first tee at ${course?.name ?? 'the course'}.`);
    ctx.show('loading');
    ctx.emit('startRound', cfg);
  }

  function reset(): void {
    if (editing) endEdit(false);
    s = createLobby(rules().mode, loadPrefs(), golfers);
    orderCache = null;
    note = '';
    noteS = 0;
    kbmWait = false;
    hintsJoined = null;
    for (const v of views) {
      v.shownGolfer = '';
      v.hintKey = '';
      v.wordsKey = '';
    }
    markAll();
  }

  return {
    id: 'players',
    el,
    nav,
    enter(from) {
      // Every visit starts empty: people press to join, every time.
      if (from !== 'players') reset();
      render();
    },
    back() {
      exit();
    },
    hints: (): HintSpec[] =>
      joinedSlots(s).length
        ? []
        : [
            { action: 'confirm', label: 'Join' },
            { action: 'back', label: 'Back' },
          ],
    editing: () => editing !== null,
    refresh() {
      if (syncDevices(s, connected).length) markAll();
      for (const v of views) v.hintKey = '';
      markAll();
      render();
    },
    drive,
    state: () => s,
    debugApply(fn) {
      fn(s);
      orderCache = null;
      markAll();
      render();
    },
  };
}
