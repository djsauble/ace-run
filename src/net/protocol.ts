/**
 * What crosses between the screens of an online round, and the invite link that brings them together.
 * Pure: no DOM beyond btoa and atob, which Node has too, so it runs in tests.
 *
 * There is no server. The host's screen is the lobby's authority (who is in, in what order, and
 * when the round starts); once a round is on, every screen runs it whole and only throws cross.
 */
import type {
  DifficultyId, FlightEvent, RoundConfig, ShotSetup, SwingMechanic, SwingResult, TeeId, ThrowResult, ThrowStats,
} from '../core/types';

/** Bumped whenever a message or the round's rules change, so two builds never play one round. */
export const PROTOCOL = 2;

/** The URL parameter that carries a room code. */
export const ROOM_PARAM = 'room';
/** `?net=local` joins screens in one browser through a BroadcastChannel instead of the network: tests and offline work. */
export const NET_PARAM = 'net';

export const CODE_LENGTH = 6;
/** No 0, O, 1, I, or L: a code read aloud or typed from a phone has no look-alikes. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A fresh room code. `random` returns [0, 1); the default is the platform's strong source. */
export function makeRoomCode(random: () => number = strongRandom): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) out += ALPHABET[Math.min(ALPHABET.length - 1, Math.floor(random() * ALPHABET.length))];
  return out;
}

function strongRandom(): number {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c?.getRandomValues) return Math.random();
  return c.getRandomValues(new Uint32Array(1))[0] / 0x1_0000_0000;
}

/** A code from a link, tidied: upper case, separators dropped. Null unless it is a whole code. */
export function parseRoomCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.toUpperCase().replace(/[\s-]/g, '');
  return s.length === CODE_LENGTH && [...s].every((ch) => ALPHABET.includes(ch)) ? s : null;
}

/** The room code in a page URL's query, or null. */
export function roomFromUrl(href: string): string | null {
  try {
    return parseRoomCode(new URL(href).searchParams.get(ROOM_PARAM));
  } catch {
    return null;
  }
}

/** True when the page URL asks for the same-browser transport. */
export function localNetFromUrl(href: string): boolean {
  try {
    return new URL(href).searchParams.get(NET_PARAM) === 'local';
  } catch {
    return false;
  }
}

/**
 * The link a host shares: this page, with the room code and nothing else of the host's own query
 * (a quick-start or debug parameter must not follow the link to a friend).
 */
export function inviteUrl(href: string, code: string): string {
  const u = new URL(href);
  const local = u.searchParams.get(NET_PARAM) === 'local';
  u.search = '';
  u.hash = '';
  u.searchParams.set(ROOM_PARAM, code);
  if (local) u.searchParams.set(NET_PARAM, 'local');
  return u.toString();
}

/** The page URL without the room code, for when a guest leaves the room. */
export function withoutRoom(href: string): string {
  const u = new URL(href);
  u.searchParams.delete(ROOM_PARAM);
  return u.toString();
}

/* ───────────── Lobby ───────────── */

/** What one player picks for themself. An empty name means the golfer's own. */
export interface OnlinePrefs {
  golferId: string;
  swing: SwingMechanic;
  difficulty: DifficultyId;
  tee: TeeId;
  name: string;
}

export interface OnlinePlayer {
  /** The peer id of the screen this player is on. */
  peer: string;
  prefs: OnlinePrefs;
  ready: boolean;
}

/** The round the host set up, without the players or the day's seed. */
export type OnlineRules = Omit<RoundConfig, 'players' | 'seed'>;

/* ───────────── Messages ───────────── */

/** A flight as it crosses: the samples as base64 of little-endian float32s. */
export interface WireFlight {
  hz: number;
  count: number;
  samples: string;
  events: FlightEvent[];
  firstGround: number;
  rest: ThrowResult['rest'];
  stats: ThrowStats;
}

export type NetMessage =
  /** A guest to the host: here I am, with my picks. Sent again whenever they change. */
  | { t: 'hello'; v: number; prefs: OnlinePrefs; ready: boolean }
  /** The host to everyone: the lobby as it stands. */
  | { t: 'lobby'; v: number; rules: OnlineRules; players: OnlinePlayer[] }
  /** The host to one guest who cannot come in. */
  | { t: 'refuse'; why: 'full' | 'playing' | 'version' }
  /** The host to everyone: the round begins. `owners[i]` is the peer that plays seat i. */
  | { t: 'start'; v: number; config: RoundConfig; owners: string[] }
  | { t: 'aim'; n: number; seat: number; setup: ShotSetup; power: number | null }
  | { t: 'throw'; n: number; seat: number; setup: ShotSetup; swing: SwingResult; flight: WireFlight }
  /** Someone pressed Next on a shared beat (an outcome, a flyover, a hole summary). */
  | { t: 'next'; k: string }
  /** Leaving on purpose, so nobody waits for the connection to time out. */
  | { t: 'bye' };

/** A message off the wire, or null when it is not one of ours. Only the shape that routing needs is checked here. */
export function parseMessage(raw: unknown): NetMessage | null {
  let m: unknown = raw;
  if (typeof raw === 'string') {
    try {
      m = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!m || typeof m !== 'object') return null;
  const t = (m as { t?: unknown }).t;
  if (t !== 'hello' && t !== 'lobby' && t !== 'refuse' && t !== 'start' && t !== 'aim' && t !== 'throw' && t !== 'next' && t !== 'bye') return null;
  return m as NetMessage;
}

/* ───────────── Flights ───────────── */

const FLOATS_PER_SAMPLE = 7;
/** Bytes per String.fromCharCode call: under every engine's argument limit. */
const CHUNK = 0x2000;

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

function fromBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Only the samples in use cross: the simulation's buffer is longer than the flight. */
export function encodeFlight(r: ThrowResult): WireFlight {
  const n = r.count * FLOATS_PER_SAMPLE;
  // A copy, so the bytes are little-endian float32s from offset zero whatever the source view was.
  const floats = new Float32Array(n);
  floats.set(r.samples.subarray(0, n));
  return {
    hz: r.sampleHz,
    count: r.count,
    samples: toBase64(new Uint8Array(floats.buffer)),
    events: r.events,
    firstGround: r.firstGround,
    rest: r.rest,
    stats: r.stats,
  };
}

/** The flight back as the director plays it. Throws when the samples do not match the count. */
export function decodeFlight(w: WireFlight): ThrowResult {
  const bytes = fromBase64(w.samples);
  if (!Number.isInteger(w.count) || w.count < 1 || bytes.length !== w.count * FLOATS_PER_SAMPLE * 4) throw new Error('a flight arrived damaged');
  const samples = new Float32Array(bytes.buffer, 0, w.count * FLOATS_PER_SAMPLE);
  return { sampleHz: w.hz, count: w.count, samples, events: w.events, firstGround: w.firstGround, rest: w.rest, stats: w.stats };
}
