/**
 * One screen's part in an online room: the lobby before the round, and the round's link once it is on.
 *
 * The host's screen decides the lobby. A guest says who they are (`hello`), the host answers
 * everyone with the lobby as it stands, and `start` hands every screen the same round. From there
 * each screen runs the whole round itself, and a throw crosses from the screen that made it as the
 * flight it flew, so every screen sees the same disc come to rest in the same place.
 *
 * Someone who leaves mid-round is not waited for: their players pass to the screen that holds the
 * lowest seat still here, which plays them as pass-and-play does. Every screen works that out alike.
 *
 * No DOM and no clock of its own, so it runs in Node tests.
 */
import { PLAYER_COLORS } from '../core/constants';
import { hashSeed } from '../core/rng';
import type { DeviceId, GameMode, PlayerConfig, RemoteAim, RemoteThrow, RoundConfig, RoundLink } from '../core/types';
import {
  PROTOCOL, decodeFlight, encodeFlight, type NetMessage, type OnlinePlayer, type OnlinePrefs, type OnlineRules,
} from './protocol';
import type { Transport } from './transport';

/** How many may play each mode online. Practice is a one-screen thing. */
export const ONLINE_PLAYERS: Record<GameMode, { min: number; max: number }> = {
  stroke: { min: 1, max: 4 },
  match: { min: 2, max: 2 },
  skins: { min: 2, max: 4 },
  practice: { min: 1, max: 1 },
};

const NAME_MAX = 16;
/**
 * How long an inherited seat waits before its new screen may throw for it (ms). The player who left
 * may have thrown as they went, and that throw may have reached only some screens; they pass it on
 * in this time.
 */
export const TAKEOVER_MS = 2000;

export type SessionStatus = 'connecting' | 'lobby' | 'round' | 'closed';

export interface SessionOpts {
  role: 'host' | 'guest';
  code: string;
  transport: Transport;
  prefs: OnlinePrefs;
  /** The host's round. A guest learns it from the host. */
  rules?: OnlineRules;
  /** A golfer's first name, for players who typed none. */
  golferName(golferId: string): string;
  /** Milliseconds, for the takeover wait. */
  now?: () => number;
}

export class Session {
  readonly role: 'host' | 'guest';
  readonly code: string;
  status: SessionStatus = 'connecting';
  selfId = '';
  rules: OnlineRules | null;
  /** The lobby in seat order. The host's own copy is the truth; a guest holds the host's last word. */
  players: OnlinePlayer[] = [];
  /** Why the room closed, or a passing problem. Empty when all is well. */
  note = '';
  /** Whether `note` is the reason the room is closed, or only a passing problem. */
  fatal = false;
  /** Something changed that the lobby screen should redraw. */
  onChange: (() => void) | null = null;
  /** The round begins. `config` names 'kbm' on every seat; the screen puts its own device there. */
  onStart: ((config: RoundConfig, link: RoundLink) => void) | null = null;

  private readonly transport: Transport;
  private readonly golferName: (id: string) => string;
  private readonly now: () => number;
  private prefs: OnlinePrefs;
  private ready = false;
  private hostId = '';
  private peers = new Set<string>();
  private starts = 0;

  // The round.
  private owners: string[] = [];
  private names: string[] = [];
  private holdUntil: number[] = [];
  private throws = new Map<number, RemoteThrow>();
  private aims = new Map<number, RemoteAim>();
  private nexts = new Set<string>();
  private lastThrow: Extract<NetMessage, { t: 'throw' }> | null = null;
  private notices: string[] = [];
  /** A new link per round, so one left over from the last round cannot speak into this one. */
  private linkGen = 0;

  constructor(opts: SessionOpts) {
    this.role = opts.role;
    this.code = opts.code;
    this.transport = opts.transport;
    this.prefs = { ...opts.prefs };
    this.rules = opts.rules ?? null;
    this.golferName = opts.golferName;
    this.now = opts.now ?? (() => Date.now());
    const t = this.transport;
    t.onMessage = (m, from) => this.receive(m, from);
    t.onJoin = (peer) => this.joined(peer);
    t.onLeave = (peer) => this.left(peer);
    t.onTrouble = (text) => {
      if (this.status === 'closed') return;
      this.note = text;
      this.changed();
    };
    t.ready.then(
      (id) => {
        if (this.status !== 'connecting') return;
        this.selfId = id;
        this.status = 'lobby';
        if (this.role === 'host') {
          this.hostId = id;
          this.players = [{ peer: id, prefs: { ...this.prefs }, ready: true }];
          // Anyone already here said hello before there was a lobby to join; this brings them in.
          this.publish();
        } else if (!this.players.some((p) => p.peer === id)) {
          // Peers met while the room was still opening were greeted then; once more, now that the
          // host's answer can be recognised.
          this.sayHello();
        }
        this.changed();
      },
      (err: unknown) => {
        if (this.status === 'closed') return;
        console.warn('online room failed to open', err);
        this.end('Could not open the room. Check the connection and try again.');
      },
    );
  }

  /* ───────────── Lobby, this screen's side ───────────── */

  get myPrefs(): OnlinePrefs {
    return this.prefs;
  }

  get myReady(): boolean {
    return this.role === 'host' ? true : this.ready;
  }

  /** True once a guest has heard from the host. */
  get inLobby(): boolean {
    return this.status === 'lobby' && this.players.some((p) => p.peer === this.selfId);
  }

  setPrefs(prefs: OnlinePrefs): void {
    this.prefs = { ...prefs, name: prefs.name.trim().slice(0, NAME_MAX) };
    this.announce();
  }

  setReady(ready: boolean): void {
    if (this.role === 'host') return;
    this.ready = ready;
    this.announce();
  }

  private announce(): void {
    if (this.status !== 'lobby') return;
    if (this.role === 'host') {
      const me = this.players.find((p) => p.peer === this.selfId);
      if (me) me.prefs = { ...this.prefs };
      this.publish();
    } else {
      this.sayHello();
      // Shown at once; the host's answer confirms it.
      const me = this.players.find((p) => p.peer === this.selfId);
      if (me) {
        me.prefs = { ...this.prefs };
        me.ready = this.ready;
      }
    }
    this.changed();
  }

  private sayHello(to?: string): void {
    this.transport.send({ t: 'hello', v: PROTOCOL, prefs: this.prefs, ready: this.ready }, to ?? (this.hostId || undefined));
  }

  /** Host: the lobby to everyone. */
  private publish(): void {
    if (this.role !== 'host' || !this.rules) return;
    this.transport.send({ t: 'lobby', v: PROTOCOL, rules: this.rules, players: this.players });
  }

  /** Names as the round will show them: the typed name, else the golfer's, numbered when two are alike. */
  displayNames(): string[] {
    const used = new Set<string>();
    return this.players.map((p) => {
      const base = p.prefs.name.trim() || this.golferName(p.prefs.golferId) || 'Player';
      let name = base;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, NAME_MAX - String(n).length - 1)} ${n}`;
      used.add(name.toLowerCase());
      return name;
    });
  }

  /** Why the host cannot start yet, or '' when it can. */
  startBlock(): string {
    if (this.status !== 'lobby' || !this.rules) return 'The room is not open yet.';
    const { min, max } = ONLINE_PLAYERS[this.rules.mode];
    const n = this.players.length;
    if (n < min) return min - n === 1 ? 'One more player to join.' : `${min - n} more players to join.`;
    if (n > max) return 'Too many players for this mode.';
    const names = this.displayNames();
    const waiting = this.players.map((p, i) => (p.ready ? '' : names[i])).filter(Boolean);
    if (waiting.length) return `Waiting on ${waiting.join(', ')}.`;
    return '';
  }

  /** Host: begin the round for everyone. False when it cannot start yet. */
  start(): boolean {
    if (this.role !== 'host' || this.startBlock() !== '' || !this.rules) return false;
    const names = this.displayNames();
    const players: PlayerConfig[] = this.players.map((p, i) => ({
      name: names[i],
      golferId: p.prefs.golferId,
      // Each screen puts its own device here; the seat's owner is what says who plays it.
      device: 'kbm' as DeviceId,
      swing: p.prefs.swing,
      difficulty: p.prefs.difficulty,
      tee: p.prefs.tee,
      color: PLAYER_COLORS[i % PLAYER_COLORS.length],
    }));
    const config: RoundConfig = { ...this.rules, players, seed: hashSeed('online', this.code, this.now(), this.starts++) };
    const owners = this.players.map((p) => p.peer);
    this.transport.send({ t: 'start', v: PROTOCOL, config, owners });
    this.begin(config, owners);
    return true;
  }

  /** After a round: back in the room's lobby, to play again with the same people. */
  backToLobby(): void {
    if (this.status !== 'round') return;
    this.linkGen++;
    this.status = 'lobby';
    this.ready = false;
    this.throws.clear();
    this.aims.clear();
    this.nexts.clear();
    this.lastThrow = null;
    if (this.role === 'host') {
      // Everyone readies again; those still looking at the results stay not ready until they come back.
      this.players = this.players.filter((p) => p.peer === this.selfId || this.peers.has(p.peer));
      for (const p of this.players) p.ready = p.peer === this.selfId;
      this.publish();
    } else {
      this.sayHello();
    }
    this.changed();
  }

  /** Leave the room. */
  close(): void {
    if (this.status === 'closed') return;
    this.transport.send({ t: 'bye' });
    this.end('');
  }

  private end(note: string): void {
    this.linkGen++;
    this.status = 'closed';
    this.note = note;
    this.fatal = note !== '';
    this.transport.close();
    this.changed();
  }

  private changed(): void {
    this.onChange?.();
  }

  /* ───────────── Peers ───────────── */

  private joined(peer: string): void {
    this.peers.add(peer);
    if (this.status === 'closed') return;
    // Whatever the trouble was, someone got through.
    if (this.note) {
      this.note = '';
      this.changed();
    }
    if (this.role === 'host') {
      // The newcomer says hello first; a lobby sent now would be one they are not in.
      return;
    }
    // A guest does not know yet which peer is the host: say hello to each, and the host answers.
    if (this.status !== 'round') this.sayHello(peer);
  }

  private left(peer: string): void {
    if (!this.peers.delete(peer)) return;
    if (this.status === 'closed') return;
    if (this.status === 'round') {
      this.inherit(peer);
      // Keep the lobby's list true for the next round.
      if (this.role === 'host') this.players = this.players.filter((p) => p.peer !== peer);
      return;
    }
    if (this.role === 'host') {
      const n = this.players.length;
      this.players = this.players.filter((p) => p.peer !== peer);
      if (this.players.length !== n) {
        this.publish();
        this.changed();
      }
    } else if (peer === this.hostId) {
      this.end('The host left, and the room closed with them.');
    }
  }

  private receive(m: NetMessage, from: string): void {
    if (this.status === 'closed') return;
    // A message is proof enough that the peer is here, should it outrun the join.
    this.peers.add(from);
    switch (m.t) {
      case 'hello':
        return this.onHello(m, from);
      case 'lobby':
        return this.onLobby(m, from);
      case 'refuse':
        if (this.role === 'guest' && this.status !== 'round' && !this.inLobby) {
          this.end(
            m.why === 'full' ? 'That round is full.'
              : m.why === 'playing' ? 'That round has already started.'
                : 'The host is on a different version of the game. Reload the page and try again.',
          );
        }
        return;
      case 'start':
        return this.onStartMsg(m, from);
      case 'aim':
        if (this.status === 'round' && this.owners[m.seat] === from) this.aims.set(m.n, { setup: m.setup, power: m.power });
        return;
      case 'throw':
        return this.onThrow(m);
      case 'next':
        if (this.status === 'round' && typeof m.k === 'string') this.nexts.add(m.k);
        return;
      case 'bye':
        return this.left(from);
    }
  }

  private onHello(m: Extract<NetMessage, { t: 'hello' }>, from: string): void {
    if (this.role !== 'host' || !this.rules || this.status === 'connecting') return;
    if (m.v !== PROTOCOL) return this.transport.send({ t: 'refuse', why: 'version' }, from);
    let p = this.players.find((x) => x.peer === from);
    if (this.status === 'round') {
      // Someone back from the results before the host is: they wait in the lobby for the host.
      if (!p) this.transport.send({ t: 'refuse', why: 'playing' }, from);
      return;
    }
    if (!p) {
      if (this.players.length >= ONLINE_PLAYERS[this.rules.mode].max) return this.transport.send({ t: 'refuse', why: 'full' }, from);
      p = { peer: from, prefs: m.prefs, ready: false };
      this.players.push(p);
    }
    p.prefs = { ...m.prefs, name: String(m.prefs.name ?? '').trim().slice(0, NAME_MAX) };
    p.ready = !!m.ready;
    this.publish();
    this.changed();
  }

  private onLobby(m: Extract<NetMessage, { t: 'lobby' }>, from: string): void {
    if (this.role !== 'guest' || this.status === 'round') return;
    if (m.v !== PROTOCOL) return this.end('The host is on a different version of the game. Reload the page and try again.');
    // The first lobby names the host; after that only the host's word counts.
    if (this.hostId && this.hostId !== from) return;
    this.hostId = from;
    this.rules = m.rules;
    this.players = m.players;
    // A lobby this screen is not in: its hello was lost, or sent before the host was up. A host with
    // no room answers with a refusal, which closes this side, so this cannot go round forever.
    // The same when the host's word on this screen's ready is stale (it readied everyone again after a
    // round). Not before this screen knows its own id: it could not tell whether it is in the list.
    const me = this.selfId ? m.players.find((p) => p.peer === this.selfId) : undefined;
    if (this.selfId && (!me || me.ready !== this.ready)) this.sayHello(from);
    this.changed();
  }

  private onStartMsg(m: Extract<NetMessage, { t: 'start' }>, from: string): void {
    if (this.role !== 'guest' || this.status !== 'lobby' || from !== this.hostId) return;
    if (m.v !== PROTOCOL) return this.end('The host is on a different version of the game. Reload the page and try again.');
    // Not in this round (still at the last round's results when the host began): nothing to play.
    if (!m.owners.includes(this.selfId)) return;
    this.begin(m.config, m.owners);
  }

  /* ───────────── The round ───────────── */

  private begin(config: RoundConfig, owners: string[]): void {
    this.status = 'round';
    this.owners = [...owners];
    this.names = config.players.map((p) => p.name);
    this.holdUntil = owners.map(() => 0);
    this.throws.clear();
    this.aims.clear();
    this.nexts.clear();
    this.lastThrow = null;
    this.notices = [];
    this.note = '';
    const gen = ++this.linkGen;
    const live = (): boolean => gen === this.linkGen && this.status === 'round';
    const link: RoundLink = {
      remote: (seat) => live() && (this.owners[seat] !== this.selfId || this.now() < this.holdUntil[seat]),
      takeThrow: (n) => {
        if (!live()) return null;
        const t = this.throws.get(n) ?? null;
        for (const k of [...this.throws.keys()]) if (k <= n && (k < n || t)) this.throws.delete(k);
        for (const k of [...this.aims.keys()]) if (k < n) this.aims.delete(k);
        return t;
      },
      aim: (n) => (live() ? this.aims.get(n) ?? null : null),
      sendAim: (n, seat, aim) => {
        if (live()) this.transport.send({ t: 'aim', n, seat, setup: aim.setup, power: aim.power });
      },
      sendThrow: (n, t) => {
        if (!live()) return;
        const msg: NetMessage = { t: 'throw', n, seat: t.seat, setup: t.setup, swing: t.swing, flight: encodeFlight(t.result) };
        this.lastThrow = msg;
        this.transport.send(msg);
      },
      hasThrow: (n) => live() && this.throws.has(n),
      sendNext: (beat) => {
        if (live()) this.transport.send({ t: 'next', k: beat });
      },
      hasNext: (beat) => live() && this.nexts.has(beat),
      takeNotice: () => (gen === this.linkGen ? this.notices.shift() ?? null : null),
      leave: () => {
        if (gen === this.linkGen) this.close();
      },
    };
    this.changed();
    this.onStart?.(config, link);
  }

  private onThrow(m: Extract<NetMessage, { t: 'throw' }>): void {
    if (this.status !== 'round' || this.throws.has(m.n)) return;
    // Not checked against the seat's owner: a throw passed on after its thrower left comes from someone else.
    try {
      this.throws.set(m.n, { seat: m.seat, setup: m.setup, swing: m.swing, result: decodeFlight(m.flight) });
    } catch (err) {
      console.warn('online: a throw could not be read', err);
      return;
    }
    if (!this.lastThrow || m.n >= this.lastThrow.n) this.lastThrow = m;
  }

  /** A screen left mid-round: its seats pass to the screen that holds the lowest seat still here. */
  private inherit(gone: string): void {
    const seats = this.owners.map((o, i) => (o === gone ? i : -1)).filter((i) => i >= 0);
    if (!seats.length) return;
    const here = (o: string): boolean => o === this.selfId || this.peers.has(o);
    const heir = this.owners.find((o) => o !== gone && here(o));
    if (!heir) return;
    const until = this.now() + TAKEOVER_MS;
    const heirSeat = this.owners.indexOf(heir);
    for (const i of seats) {
      this.owners[i] = heir;
      this.holdUntil[i] = until;
    }
    const who = seats.map((i) => this.names[i]).join(' and ');
    const by = heir === this.selfId ? 'You play' : `${this.names[heirSeat] ?? 'Another player'} plays`;
    this.notices.push(`${who} left. ${by} for them.`);
    // Their last throw may have reached this screen and not another.
    if (this.lastThrow) this.transport.send(this.lastThrow);
  }
}
