import { describe, expect, it } from 'vitest';
import type { RoundConfig, RoundLink, ThrowResult } from '../../core/types';
import {
  decodeFlight, encodeFlight, inviteUrl, makeRoomCode, parseMessage, parseRoomCode, roomFromUrl, withoutRoom, type OnlinePrefs,
  type OnlineRules,
} from '../protocol';
import { Session, TAKEOVER_MS } from '../session';
import { memoryHub, type MemoryHub } from '../transport';

const RULES: OnlineRules = {
  courseId: 'cedar-hollow', holes: [1, 2, 3], mode: 'stroke', wind: 'calm', timeOfDay: 'midday', gimmeM: 2, maxOverPar: 4,
};
const prefs = (golferId: string, name = ''): OnlinePrefs => ({ golferId, swing: 'threeClick', difficulty: 'amateur', tee: 'pro', name });
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface Seat {
  s: Session;
  started: { config: RoundConfig; link: RoundLink }[];
}

function seat(hub: MemoryHub, id: string, role: 'host' | 'guest', clock: { t: number }, rules: OnlineRules = RULES, p = prefs('bo')): Seat {
  const started: Seat['started'] = [];
  const s = new Session({
    role, code: 'ABCDEF', transport: hub.join(id), prefs: p, rules: role === 'host' ? rules : undefined,
    golferName: (g) => g.charAt(0).toUpperCase() + g.slice(1), now: () => clock.t,
  });
  s.onStart = (config, link) => started.push({ config, link });
  return { s, started };
}

function flight(x: number): ThrowResult {
  // A buffer longer than the flight, as the simulation's is.
  const samples = new Float32Array(7 * 8);
  for (let i = 0; i < 14; i++) samples[i] = x + i * 0.25;
  return {
    sampleHz: 120, count: 2, samples, events: [{ type: 'release', t: 0, position: { x, y: 1, z: 0 }, speed: 20, intensity: 1 }], firstGround: 1,
    rest: { position: { x, y: 0, z: 3 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, surface: 'fairway', inBasket: false, inWater: false },
    stats: { releaseSpeed: 20, spinRpm: 900, carry: 80, total: 85, apex: 6, airTime: 3, totalTime: 4 },
  };
}

const setup = { discId: 'd', style: 'backhand' as const, shot: 'drive' as const, heading: 0.5, hyzerDeg: 0, launchDeg: 8, noseDeg: -2 };
const swing = { mechanic: 'threeClick' as const, power: 0.9, timing: 0.1, path: 0, tempo: 0, quality: 'good' as const };

describe('room codes and links', () => {
  it('makes codes it can read back, without look-alike characters', () => {
    for (let i = 0; i < 200; i++) {
      const code = makeRoomCode();
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
      expect(parseRoomCode(code.toLowerCase())).toBe(code);
    }
    expect(parseRoomCode('abc')).toBeNull();
    expect(parseRoomCode('ABC1EF')).toBeNull();
    expect(parseRoomCode(null)).toBeNull();
  });

  it('builds an invite link under any base path and drops the host\'s own query', () => {
    const url = inviteUrl('https://example.github.io/ace-run/?quick=1&perf=1#x', 'ABCDEF');
    expect(url).toBe('https://example.github.io/ace-run/?room=ABCDEF');
    expect(roomFromUrl(url)).toBe('ABCDEF');
    expect(inviteUrl('http://localhost:5199/?net=local', 'ABCDEF')).toBe('http://localhost:5199/?room=ABCDEF&net=local');
    expect(withoutRoom('http://localhost:5199/?room=ABCDEF&net=local')).toBe('http://localhost:5199/?net=local');
  });

  it('carries a flight across exactly, and only the samples in use', () => {
    const r = flight(3);
    const wire = JSON.parse(JSON.stringify(encodeFlight(r)));
    const back = decodeFlight(wire);
    expect(back.count).toBe(2);
    expect(back.samples.length).toBe(14);
    expect([...back.samples]).toEqual([...r.samples.subarray(0, 14)]);
    expect(back.rest).toEqual(r.rest);
    expect(back.events).toEqual(r.events);
    expect(() => decodeFlight({ ...wire, count: 3 })).toThrow();
  });

  it('ignores what is not a message', () => {
    expect(parseMessage('not json')).toBeNull();
    expect(parseMessage('{"t":"nope"}')).toBeNull();
    expect(parseMessage('{"t":"bye"}')).toEqual({ t: 'bye' });
  });
});

describe('the lobby', () => {
  it('seats guests in the order they join and starts when they are ready', async () => {
    const hub = memoryHub();
    const clock = { t: 1000 };
    const host = seat(hub, 'h', 'host', clock);
    await tick();
    expect(host.s.status).toBe('lobby');
    expect(host.s.startBlock()).toBe('');

    const a = seat(hub, 'a', 'guest', clock, RULES, prefs('ingrid'));
    const b = seat(hub, 'b', 'guest', clock, RULES, prefs('ingrid', 'Sam'));
    await tick();
    expect(host.s.players.map((p) => p.peer)).toEqual(['h', 'a', 'b']);
    expect(a.s.inLobby).toBe(true);
    expect(a.s.rules).toEqual(RULES);
    expect(b.s.players.map((p) => p.peer)).toEqual(['h', 'a', 'b']);
    expect(host.s.startBlock()).toBe('Waiting on Ingrid, Sam.');
    expect(host.s.start()).toBe(false);

    a.s.setReady(true);
    b.s.setReady(true);
    a.s.setPrefs(prefs('bo'));
    expect(host.s.displayNames()).toEqual(['Bo', 'Bo 2', 'Sam']);
    expect(host.s.startBlock()).toBe('');
    expect(host.s.start()).toBe(true);

    for (const x of [host, a, b]) {
      expect(x.s.status).toBe('round');
      expect(x.started).toHaveLength(1);
      expect(x.started[0].config.players.map((p) => p.name)).toEqual(['Bo', 'Bo 2', 'Sam']);
      expect(x.started[0].config.seed).toBe(host.started[0].config.seed);
    }
    // Each screen plays its own seat and watches the others.
    expect([0, 1, 2].map((i) => host.started[0].link.remote(i))).toEqual([false, true, true]);
    expect([0, 1, 2].map((i) => a.started[0].link.remote(i))).toEqual([true, false, true]);
    expect([0, 1, 2].map((i) => b.started[0].link.remote(i))).toEqual([true, true, false]);
  });

  it('brings in a guest who arrived before the host was up', async () => {
    const hub = memoryHub();
    const clock = { t: 0 };
    const a = seat(hub, 'a', 'guest', clock);
    await tick();
    expect(a.s.inLobby).toBe(false);
    const host = seat(hub, 'h', 'host', clock);
    await tick();
    expect(host.s.players.map((p) => p.peer)).toEqual(['h', 'a']);
    expect(a.s.inLobby).toBe(true);
  });

  it('turns away a guest when the mode is full, and frees the seat of one who leaves', async () => {
    const hub = memoryHub();
    const clock = { t: 0 };
    const host = seat(hub, 'h', 'host', clock, { ...RULES, mode: 'match' });
    await tick();
    expect(host.s.startBlock()).toBe('One more player to join.');
    const a = seat(hub, 'a', 'guest', clock);
    await tick();
    const b = seat(hub, 'b', 'guest', clock);
    await tick();
    expect(b.s.status).toBe('closed');
    expect(b.s.note).toBe('That round is full.');
    expect(host.s.players).toHaveLength(2);
    a.s.close();
    expect(host.s.players.map((p) => p.peer)).toEqual(['h']);
  });

  it('closes a guest\'s room when the host leaves the lobby', async () => {
    const hub = memoryHub();
    const clock = { t: 0 };
    const host = seat(hub, 'h', 'host', clock);
    const a = seat(hub, 'a', 'guest', clock);
    await tick();
    host.s.close();
    expect(a.s.status).toBe('closed');
    expect(a.s.fatal).toBe(true);
  });
});

async function round(n: 2 | 3): Promise<{ hub: MemoryHub; clock: { t: number }; seats: Seat[]; links: RoundLink[] }> {
  const hub = memoryHub();
  const clock = { t: 1000 };
  const seats = [seat(hub, 'h', 'host', clock)];
  await tick();
  for (const id of ['a', 'b'].slice(0, n - 1)) {
    seats.push(seat(hub, id, 'guest', clock, RULES, prefs(id === 'a' ? 'ingrid' : 'kofi')));
    await tick();
  }
  for (const x of seats.slice(1)) x.s.setReady(true);
  expect(seats[0].s.start()).toBe(true);
  return { hub, clock, seats, links: seats.map((x) => x.started[0].link) };
}

describe('the round', () => {
  it('carries a throw and the aim before it to the other screens, once each', async () => {
    const { links } = await round(3);
    links[1].sendAim(0, 1, { setup, power: 0.8 });
    expect(links[0].aim(0)).toEqual({ setup, power: 0.8 });
    expect(links[2].aim(0)?.power).toBe(0.8);
    // An aim from a screen that does not play the seat is not believed.
    links[2].sendAim(0, 1, { setup: { ...setup, heading: 2 }, power: 0.1 });
    expect(links[0].aim(0)?.power).toBe(0.8);

    expect(links[0].takeThrow(0)).toBeNull();
    links[1].sendThrow(0, { seat: 1, setup, swing, result: flight(5) });
    const got = links[0].takeThrow(0)!;
    expect(got.seat).toBe(1);
    expect(got.swing).toEqual(swing);
    expect(got.result.rest.position.x).toBe(5);
    expect(got.result.samples.length).toBe(14);
    expect(links[0].takeThrow(0)).toBeNull();
    expect(links[2].takeThrow(0)?.result.rest.position.x).toBe(5);
    // The thrower's own screen has nothing to take.
    expect(links[1].takeThrow(0)).toBeNull();
  });

  it('shares a Next press with the other screens, for that beat only', async () => {
    const { links } = await round(3);
    expect(links[0].hasNext('o1')).toBe(false);
    links[1].sendNext('o1');
    expect(links[0].hasNext('o1')).toBe(true);
    expect(links[2].hasNext('o1')).toBe(true);
    expect(links[0].hasNext('o2')).toBe(false);
    expect(links[0].hasThrow(0)).toBe(false);
    links[1].sendThrow(0, { seat: 1, setup, swing, result: flight(1) });
    expect(links[0].hasThrow(0)).toBe(true);
    links[0].takeThrow(0);
    expect(links[0].hasThrow(0)).toBe(false);
  });

  it('keeps throws that arrive early, in order', async () => {
    const { links } = await round(2);
    links[1].sendThrow(0, { seat: 1, setup, swing, result: flight(1) });
    links[1].sendThrow(1, { seat: 1, setup, swing, result: flight(2) });
    expect(links[0].takeThrow(0)?.result.rest.position.x).toBe(1);
    expect(links[0].takeThrow(1)?.result.rest.position.x).toBe(2);
  });

  it('hands a leaver\'s seat to the lowest seat still here, after a wait', async () => {
    const { clock, seats, links } = await round(3);
    seats[2].s.close();
    // Both screens agree at once on who plays it; the heir waits before throwing.
    expect(links[1].remote(2)).toBe(true);
    expect(links[0].remote(2)).toBe(true);
    clock.t += TAKEOVER_MS + 1;
    expect(links[0].remote(2)).toBe(false);
    expect(links[1].remote(2)).toBe(true);
    expect(links[0].takeNotice()).toBe('Kofi left. You play for them.');
    expect(links[1].takeNotice()).toBe('Kofi left. Bo plays for them.');
    expect(links[0].takeNotice()).toBeNull();

    // The host leaves too: the last screen plays everyone.
    seats[0].s.close();
    clock.t += TAKEOVER_MS + 1;
    expect([0, 1, 2].map((i) => links[1].remote(i))).toEqual([false, false, false]);
    expect(seats[1].s.status).toBe('round');
  });

  it('passes on a leaver\'s last throw to a screen it did not reach', async () => {
    const { hub, seats, links } = await round(3);
    void hub;
    // b's throw reaches the host only (b's line to a dropped first).
    const t = seats[2].s as unknown as { transport: { send(m: unknown, to?: string): void } };
    const send = t.transport.send.bind(t.transport);
    t.transport.send = (m, to) => send(m, to ?? 'h');
    links[2].sendThrow(0, { seat: 2, setup, swing, result: flight(9) });
    expect(links[1].takeThrow(0)).toBeNull();
    seats[2].s.close();
    expect(links[1].takeThrow(0)?.result.rest.position.x).toBe(9);
  });

  it('goes back to the lobby for another round with the same people', async () => {
    const { seats, links } = await round(2);
    seats[0].s.backToLobby();
    expect(seats[0].s.status).toBe('lobby');
    expect(seats[0].s.startBlock()).toBe('Waiting on Ingrid.');
    // The last round's link is dead.
    expect(links[0].remote(1)).toBe(false);
    links[1].sendThrow(0, { seat: 1, setup, swing, result: flight(1) });
    expect(links[0].takeThrow(0)).toBeNull();

    seats[1].s.backToLobby();
    seats[1].s.setReady(true);
    expect(seats[0].s.startBlock()).toBe('');
    expect(seats[0].s.start()).toBe(true);
    expect(seats[1].started).toHaveLength(2);
    expect(seats[1].started[1].config.seed).not.toBe(seats[1].started[0].config.seed);
    expect(seats[1].started[1].link.remote(0)).toBe(true);
  });

  it('leaves the room through the link', async () => {
    const { seats, links } = await round(2);
    links[1].leave();
    expect(seats[1].s.status).toBe('closed');
    expect(links[0].takeNotice()).toBe('Ingrid left. You play for them.');
  });
});
