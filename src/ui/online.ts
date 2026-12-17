/**
 * Online: the room before an online round. The host comes here from Setup and gets a link to share;
 * a guest comes here by opening that link. Everyone picks their own golfer on their own screen, and
 * the host starts the round once the guests are ready.
 *
 * The rules of the room live in src/net/session.ts. This file draws it and starts the round.
 */
import '../styles/online.css';
import { PLAYER_COLORS } from '../core/constants';
import { loadJSON, saveJSON } from '../core/storage';
import type { DeviceId, GolferDef, RoundConfig, RoundLink } from '../core/types';
import { DIFFICULTIES } from '../data/difficulty';
import {
  inviteUrl, localNetFromUrl, makeRoomCode, roomFromUrl, withoutRoom, type OnlinePrefs, type OnlineRules,
} from '../net/protocol';
import { ONLINE_PLAYERS, Session } from '../net/session';
import { localTransport, networkTransport, type TransportFactory } from '../net/transport';
import type { HintSpec, Screen, UiCtx } from './ctx';
import { h, setClass, setShown, setText } from './dom';
import { MODE_LABEL, SWING_LABEL, TEE_LABEL } from './format';
import { LOBBY_KEY, NAME_MAX, deviceName, sanitizePrefs } from './lobbyModel';
import { screenShell } from './menus';
import { Nav } from './nav';
import {
  DIFFS, SWINGS, TEES, cycle, golferMeta, golferOrder, holesLabel, toRoundConfig, validateRoundConfig, type SetupState,
} from './setupModel';
import { button, choice, type Row } from './widgets';

export const ONLINE_KEY = 'online';

export interface OnlineScreen extends Screen {
  /** Tests: the room this screen is in, or null. */
  session(): Session | null;
}

/** How long "Link copied." stays in the status line (s). */
const NOTE_S = 3;

function firstName(g: GolferDef | undefined): string {
  if (!g) return 'Player';
  return g.name.trim().split(/\s+/)[0] || g.name;
}

export function onlineScreen(ctx: UiCtx, rules: () => SetupState): OnlineScreen {
  const { deps } = ctx;
  const golfers = deps.golfers;
  const order = golferOrder(golfers);
  const { el, head, body, foot } = screenShell('online', '', 'Online round');
  const nav = new Nav(el);
  const lead = h('p', 'online__lead');
  head.append(lead);

  let session: Session | null = null;
  let note = '';
  let noteS = 0;
  let editing = false;
  /** A room this screen was in closed by itself; its reason stays up until the player moves on. */
  let closedNote = '';

  /* ── This player's picks ── */

  function loadPrefs(): OnlinePrefs {
    // The first visit starts from the couch lobby's first slot, so a regular keeps their golfer.
    const couch = sanitizePrefs(loadJSON<unknown>(LOBBY_KEY, null), golfers)[0];
    const saved = sanitizePrefs({ slots: [loadJSON<unknown>(ONLINE_KEY, null)] }, golfers)[0];
    return loadJSON<unknown>(ONLINE_KEY, null) ? saved : couch;
  }
  let prefs: OnlinePrefs = loadPrefs();

  const locked = (): boolean => !session || session.status !== 'lobby' || (session.role === 'guest' && session.myReady);
  function change(fn: () => void): void {
    if (locked()) return;
    fn();
    saveJSON(ONLINE_KEY, prefs);
    session?.setPrefs(prefs);
    render();
  }

  const img = h('img', 'golfer__img');
  img.alt = '';
  img.decoding = 'async';
  img.addEventListener('error', () => (img.hidden = true));
  const mono = h('span', 'golfer__mono');
  const gName = h('div', 'online__gname');
  const gMeta = h('div', 'online__gmeta');
  const card = h('div', 'online__card', h('div', 'golfer__portrait online__portrait', mono, img), h('div', 'online__id', gName, gMeta));
  let shownGolfer = '';
  let shownDevice: DeviceId = 'kbm';

  const golfer = (): GolferDef => golfers.find((g) => g.id === prefs.golferId) ?? golfers[0];
  const rows: Row[] = [
    choice(nav, {
      label: 'Golfer',
      value: () => golfer().name,
      adjust: (d) =>
        change(() => {
          const i = Math.max(0, order.findIndex((g) => g.id === prefs.golferId));
          prefs = { ...prefs, golferId: order[(i + d + order.length) % order.length].id };
        }),
      disabled: locked,
    }),
    choice(nav, {
      label: 'Swing',
      value: () => SWING_LABEL[prefs.swing],
      adjust: (d) => change(() => (prefs = { ...prefs, swing: cycle(SWINGS, prefs.swing, d) })),
      disabled: locked,
    }),
    choice(nav, {
      label: 'Difficulty',
      value: () => DIFFICULTIES[prefs.difficulty].label,
      note: () => DIFFICULTIES[prefs.difficulty].blurb,
      adjust: (d) =>
        change(() => {
          const i = DIFFS.indexOf(prefs.difficulty);
          prefs = { ...prefs, difficulty: DIFFS[Math.min(DIFFS.length - 1, Math.max(0, i + d))] };
        }),
      disabled: locked,
    }),
    choice(nav, {
      label: 'Tee',
      value: () => TEE_LABEL[prefs.tee],
      adjust: (d) => change(() => (prefs = { ...prefs, tee: cycle(TEES, prefs.tee, d) })),
      disabled: locked,
    }),
  ];

  // The name: a row that turns into a text field on confirm, as the couch lobby's does.
  const nameValue = h('span', 'row__value');
  const nameInput = h('input', 'row__input online__input');
  nameInput.type = 'text';
  nameInput.maxLength = NAME_MAX;
  nameInput.spellcheck = false;
  nameInput.autocomplete = 'off';
  nameInput.hidden = true;
  nameInput.setAttribute('aria-label', 'Your name');
  const nameRow = h('div', 'row', h('span', 'row__label', 'Name'), h('span', 'row__control', nameValue, nameInput));
  const nameItem = nav.add({ el: nameRow, activate: () => beginEdit(), adjust: () => {}, disabled: locked });
  function beginEdit(): void {
    if (editing || locked()) return;
    editing = true;
    nameInput.value = prefs.name;
    nameInput.placeholder = firstName(golfer());
    nameValue.hidden = true;
    nameInput.hidden = false;
    nameInput.focus();
    nameInput.select();
    ctx.hintsChanged();
  }
  function endEdit(commit: boolean): void {
    if (!editing) return;
    editing = false;
    const typed = nameInput.value.trim().slice(0, NAME_MAX);
    nameInput.hidden = true;
    nameValue.hidden = false;
    // Enter and Esc are confirm and back: they must not also act on the row behind the field.
    ctx.waitForRelease();
    if (commit) change(() => (prefs = { ...prefs, name: typed }));
    nav.focus(nameItem);
    ctx.hintsChanged();
    render();
  }
  nameInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      endEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endEdit(false);
    }
  });
  nameInput.addEventListener('blur', () => endEdit(true));

  const device = h('p', 'online__device');
  const me = h(
    'div',
    'online__me',
    h('h2', 'online__h', 'You'),
    card,
    h('div', 'rows', ...rows.map((r) => r.el), nameRow),
    device,
  );

  /* ── The room ── */

  const linkField = h('input', 'online__link');
  linkField.type = 'text';
  linkField.readOnly = true;
  linkField.setAttribute('aria-label', 'Invite link');
  // A click selects the whole link, for a copy by hand where the clipboard is not allowed.
  linkField.addEventListener('focus', () => linkField.select());
  linkField.addEventListener('keydown', (e) => e.stopPropagation());
  const copy = button(nav, 'Copy link', () => copyLink());
  const inviteNote = h('p', 'online__sub');
  const invite = h('div', 'online__invite', h('h2', 'online__h', 'Invite'), h('div', 'online__linkrow', linkField, copy.el), inviteNote);

  interface PlayerView {
    el: HTMLElement;
    name: HTMLElement;
    you: HTMLElement;
    sub: HTMLElement;
    state: HTMLElement;
  }
  const playerViews: PlayerView[] = PLAYER_COLORS.map((color, i) => {
    const name = h('span', 'online__pname');
    const you = h('span', 'tag', 'You');
    const sub = h('span', 'online__psub');
    const state = h('span', 'online__pstate');
    const row = h('li', 'online__player', h('span', 'online__num', String(i + 1)), h('span', 'online__pid', h('span', null, name, you), sub), state);
    row.style.setProperty('--pc', color);
    return { el: row, name, you, sub, state };
  });
  const list = h('ol', 'online__players', ...playerViews.map((v) => v.el));
  const room = h('div', 'online__room', invite, h('h2', 'online__h', 'Players'), list);

  body.append(h('div', 'online', me, room));

  const status = h('p', 'lobby__status online__status');
  status.setAttribute('role', 'status');
  const leaveBtn = button(nav, 'Leave', () => exit(), 'lobby__btn');
  const go = button(nav, 'Start round', () => primary(), 'btn--start lobby__btn');
  foot.append(h('div', 'lobby__go', status, leaveBtn.el, go.el));

  /* ── Actions ── */

  function url(): string {
    return session ? inviteUrl(location.href, session.code) : '';
  }

  function setNote(text: string): void {
    note = text;
    noteS = NOTE_S;
    render();
  }

  function copyLink(): void {
    const text = url();
    if (!text) return;
    const fallback = (): void => {
      linkField.focus();
      linkField.select();
      setNote('Select the link and copy it by hand.');
    };
    try {
      navigator.clipboard.writeText(text).then(() => setNote('Link copied. Send it to your friends.'), fallback);
    } catch {
      fallback();
    }
  }

  function primary(): void {
    const s = session;
    if (!s || s.status !== 'lobby') {
      if (!s || s.status === 'closed') exit();
      return;
    }
    if (s.role === 'host') {
      const why = s.startBlock();
      if (why) setNote(why);
      else s.start();
      return;
    }
    if (!s.inLobby) return;
    s.setReady(!s.myReady);
    render();
  }

  /** The device this player is using here, and so the one that plays their turns. */
  function myDevice(): DeviceId {
    try {
      const id = deps.input.lastActive();
      return deps.input.device(id).connected ? id : 'kbm';
    } catch {
      return 'kbm';
    }
  }

  function begin(config: RoundConfig, link: RoundLink): void {
    // Every seat names this screen's device: the link says which seats are played here, and a seat
    // inherited from someone who left is then ready to play on it.
    const dev = myDevice();
    const mine: RoundConfig = { ...config, players: config.players.map((p) => ({ ...p, device: dev })) };
    const errs = validateRoundConfig(mine, deps.courses, golfers);
    if (errs.length) {
      link.leave();
      closedNote = `This round cannot be played here: ${errs[0]}. Reload the page to get the latest game.`;
      render();
      return;
    }
    if (editing) endEdit(false);
    ctx.online.round = true;
    const course = deps.courses.find((c) => c.id === mine.courseId);
    ctx.setLoading(0, `Walking to the first tee at ${course?.name ?? 'the course'}.`);
    ctx.show('loading');
    ctx.emit('startOnline', { config: mine, link });
  }

  function open(role: 'host' | 'guest', code: string, r?: OnlineRules): void {
    session?.close();
    closedNote = '';
    note = '';
    prefs = loadPrefs();
    const factory: TransportFactory = localNetFromUrl(location.href) ? localTransport : networkTransport;
    const s = new Session({
      role,
      code,
      transport: factory(code),
      prefs,
      rules: r,
      golferName: (id) => firstName(golfers.find((g) => g.id === id)),
    });
    session = s;
    s.onChange = () => {
      if (session !== s) return;
      if (s.status === 'closed') {
        ctx.online.round = false;
        closedNote = s.note;
        session = null;
      }
      if (!el.hidden) render();
    };
    s.onStart = (config, link) => {
      if (session === s) begin(config, link);
    };
  }

  function exit(): void {
    if (editing) endEdit(false);
    const wasGuest = session?.role === 'guest' || (!session && roomFromUrl(location.href) !== null);
    const s = session;
    session = null;
    s?.close();
    ctx.online.round = false;
    closedNote = '';
    // The link's code leaves the address bar with the guest, so a reload does not walk back in.
    if (roomFromUrl(location.href)) {
      try {
        history.replaceState(null, '', withoutRoom(location.href));
      } catch {
        // A sandboxed frame may refuse; the code in the bar is then only untidy.
      }
    }
    ctx.show(wasGuest || !s ? 'main' : 'setup');
  }

  /* ── Drawing ── */

  function rulesLine(r: OnlineRules | null): string {
    if (!r) return '';
    const c = deps.courses.find((x) => x.id === r.courseId);
    if (!c) return '';
    const all = r.holes.length === c.holes.length;
    const holes = all ? holesLabel('all', c.holes.length).toLowerCase() : r.holes.length === 1 ? `hole ${r.holes[0]}` : `holes ${r.holes[0]} to ${r.holes[r.holes.length - 1]}`;
    return `${c.name}, ${holes}. ${MODE_LABEL[r.mode]}.`;
  }

  function renderGolfer(): void {
    const g = golfer();
    if (shownGolfer === g.id) return;
    shownGolfer = g.id;
    setText(gName, g.name);
    setText(gMeta, golferMeta(g));
    setText(mono, g.name.split(/\s+/).filter(Boolean).map((p) => p[0]).join('').slice(0, 2));
    img.hidden = true;
    img.removeAttribute('src');
    const want = g.id;
    ctx.portrait(g.id).then(
      (src) => {
        if (shownGolfer !== want || !src) return;
        img.src = src;
        img.hidden = false;
      },
      () => {
        // The monogram stays.
      },
    );
  }

  function statusText(): { text: string; ready: boolean } {
    const s = session;
    if (!s) return { text: closedNote || 'Not in a room.', ready: false };
    if (s.status === 'connecting') return { text: s.role === 'host' ? 'Opening the room.' : 'Joining the room.', ready: false };
    if (s.status === 'round') return { text: 'The round is on.', ready: false };
    if (s.role === 'host') {
      const why = s.startBlock();
      if (why) return { text: s.players.length <= 1 && ONLINE_PLAYERS[s.rules!.mode].min <= 1 ? 'Share the link. Start when everyone is in.' : why, ready: false };
      return { text: s.players.length === 1 ? 'Share the link. Start when everyone is in.' : 'Everyone is ready.', ready: s.players.length > 1 };
    }
    if (!s.inLobby) return { text: 'Looking for the host. Their game must be open on this room.', ready: false };
    return s.myReady ? { text: 'Ready. Waiting for the host to start.', ready: true } : { text: 'Pick your golfer, then press Ready.', ready: false };
  }

  function render(): void {
    const s = session;
    const closed = !s;
    setText(lead, s?.rules ? rulesLine(s.rules) : closed ? '' : 'Joining a round.');
    renderGolfer();
    for (const r of rows) r.refresh();
    setText(nameValue, prefs.name || firstName(golfer()));
    setClass(nameRow, 'is-disabled', locked());
    shownDevice = myDevice();
    setText(device, `You play on ${shownDevice === 'kbm' ? 'the keyboard and mouse' : deviceName(shownDevice).toLowerCase()}. Touch another device to play on it instead.`);
    setShown(me, !closed);
    setShown(room, !closed);

    const link = url();
    if (linkField.value !== link) linkField.value = link;
    const max = s?.rules ? ONLINE_PLAYERS[s.rules.mode].max : PLAYER_COLORS.length;
    setText(inviteNote, `Anyone with the link can join, each on their own screen. ${max === 2 ? 'Two players.' : `Up to ${max === 4 ? 'four' : max} players.`}`);

    const names = s ? s.displayNames() : [];
    playerViews.forEach((v, i) => {
      setShown(v.el, i < max);
      const p = s?.players[i];
      setClass(v.el, 'is-open', !p);
      setClass(v.el, 'is-ready', !!p?.ready);
      if (!p) {
        setText(v.name, 'Open');
        setShown(v.you, false);
        setText(v.sub, '');
        setText(v.state, '');
        return;
      }
      const g = golfers.find((x) => x.id === p.prefs.golferId);
      setText(v.name, names[i]);
      setShown(v.you, p.peer === s!.selfId);
      setText(v.sub, `${g?.name ?? 'A golfer'} · ${DIFFICULTIES[p.prefs.difficulty]?.label ?? ''} · ${TEE_LABEL[p.prefs.tee] ?? ''}`);
      setText(v.state, i === 0 ? 'Host' : p.ready ? 'Ready' : 'Picking');
    });

    const st = statusText();
    const trouble = s && !s.fatal ? s.note : '';
    setText(status, note || trouble || st.text);
    setClass(status, 'is-ready', st.ready && !note && !trouble);
    const host = s?.role === 'host';
    setText(go.el, closed ? 'Main menu' : host ? 'Start round' : s.myReady ? 'Change picks' : 'Ready');
    const off = !closed && (s.status !== 'lobby' || (host ? s.startBlock() !== '' : !s.inLobby));
    setClass(go.el, 'is-off', off);
    go.el.setAttribute('aria-disabled', String(off));
    setShown(leaveBtn.el, !closed);
    nav.ensure();
  }

  addEventListener('pagehide', () => session?.close());

  return {
    id: 'online',
    el,
    nav,
    enter(from) {
      if (from === 'setup') {
        const r = rules();
        // Practice is a one-screen thing; Setup does not offer it on the way here.
        const cfg = toRoundConfig({ ...r, mode: r.mode === 'practice' ? 'stroke' : r.mode }, deps.courses, []);
        open('host', makeRoomCode(), {
          courseId: cfg.courseId, holes: cfg.holes, mode: cfg.mode, wind: cfg.wind, timeOfDay: cfg.timeOfDay, gimmeM: cfg.gimmeM,
          maxOverPar: cfg.maxOverPar,
        });
      } else if (session?.status === 'round') {
        // Back from a round, the room still open: play again with the same people.
        session.backToLobby();
      }
      if (!session && !closedNote && from !== 'online') {
        const code = roomFromUrl(location.href);
        if (code) open('guest', code);
        else closedNote = 'Not in a room. Host a round from the main menu, or open an invite link.';
      }
      shownGolfer = '';
      render();
      const s = session;
      nav.focus(!s ? go.item : s.role === 'host' ? copy.item : go.item);
    },
    back() {
      exit();
    },
    hints(): HintSpec[] {
      if (editing) return [{ action: 'confirm', label: 'Done' }, { action: 'back', label: 'Cancel' }];
      return [
        { action: ['menuUp', 'menuDown'], label: 'Move' },
        { action: ['menuLeft', 'menuRight'], label: 'Change' },
        { action: 'confirm', label: 'Select' },
        { action: 'back', label: 'Leave' },
      ];
    },
    update(dt) {
      if (myDevice() !== shownDevice) render();
      if (noteS > 0) {
        noteS -= dt;
        if (noteS <= 0) {
          note = '';
          render();
        }
      }
    },
    editing: () => editing,
    refresh: () => render(),
    session: () => session,
  };
}
