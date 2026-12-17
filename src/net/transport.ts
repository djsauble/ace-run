/**
 * How the screens of one room reach each other. The session speaks only to this interface.
 *
 * Two transports: the real one, WebRTC data channels between the browsers (Trystero finds the peers
 * through public relays, so the game still needs no server of its own), and a same-browser one over
 * a BroadcastChannel for tests and for working offline. `memoryHub` joins sessions inside one
 * process, for unit tests.
 */
import { parseMessage, type NetMessage } from './protocol';

export interface Transport {
  /** Resolves with this screen's peer id once the room is joined. Rejects when it cannot be. */
  readonly ready: Promise<string>;
  /** To one peer, or to everyone in the room. Never to this screen. */
  send(msg: NetMessage, to?: string): void;
  onMessage: ((msg: NetMessage, from: string) => void) | null;
  onJoin: ((peer: string) => void) | null;
  onLeave: ((peer: string) => void) | null;
  /** A problem worth telling the player; the room may still work. */
  onTrouble: ((text: string) => void) | null;
  close(): void;
}

export type TransportFactory = (code: string) => Transport;

/* ───────────── In memory (unit tests) ───────────── */

export interface MemoryHub {
  join(id: string): Transport;
}

/** Transports that reach each other directly. Delivery is synchronous and in order. */
export function memoryHub(): MemoryHub {
  const peers = new Map<string, Transport>();
  return {
    join(id) {
      let open = true;
      const t: Transport = {
        ready: Promise.resolve(id),
        onMessage: null,
        onJoin: null,
        onLeave: null,
        onTrouble: null,
        send(msg, to) {
          if (!open) return;
          // Through JSON, as on the wire: nothing shared by reference, nothing JSON cannot carry.
          const wire = JSON.stringify(msg);
          for (const [pid, p] of [...peers]) {
            if (pid === id || (to !== undefined && pid !== to)) continue;
            const m = parseMessage(wire);
            if (m) p.onMessage?.(m, id);
          }
        },
        close() {
          if (!open) return;
          open = false;
          peers.delete(id);
          for (const p of [...peers.values()]) p.onLeave?.(id);
        },
      };
      const before = [...peers];
      peers.set(id, t);
      // After the caller has set its handlers, as a real join lands later than the call.
      queueMicrotask(() => {
        if (!open) return;
        for (const [pid, p] of before) {
          if (!peers.has(pid)) continue;
          p.onJoin?.(id);
          t.onJoin?.(pid);
        }
      });
      return t;
    },
  };
}

/* ───────────── Same browser (tests, offline) ───────────── */

type LocalFrame =
  | { k: 'join' | 'here' | 'leave'; from: string; to?: string }
  | { k: 'msg'; from: string; to?: string; body: NetMessage };

/** Tabs of one browser, one channel per room. No network at all. */
export function localTransport(code: string): Transport {
  const id = `local-${Math.random().toString(36).slice(2, 10)}`;
  const ch = new BroadcastChannel(`ace-run-room:${code}`);
  const seen = new Set<string>();
  let open = true;
  const t: Transport = {
    ready: Promise.resolve(id),
    onMessage: null,
    onJoin: null,
    onLeave: null,
    onTrouble: null,
    send(body, to) {
      if (open) ch.postMessage({ k: 'msg', from: id, to, body } satisfies LocalFrame);
    },
    close() {
      if (!open) return;
      open = false;
      ch.postMessage({ k: 'leave', from: id } satisfies LocalFrame);
      ch.close();
      removeEventListener('pagehide', onHide);
    },
  };
  const meet = (peer: string): void => {
    if (seen.has(peer)) return;
    seen.add(peer);
    t.onJoin?.(peer);
  };
  ch.onmessage = (e: MessageEvent<LocalFrame>) => {
    const f = e.data;
    if (!open || !f || f.from === id || (f.to !== undefined && f.to !== id)) return;
    if (f.k === 'join') {
      ch.postMessage({ k: 'here', from: id, to: f.from } satisfies LocalFrame);
      meet(f.from);
    } else if (f.k === 'here') {
      meet(f.from);
    } else if (f.k === 'leave') {
      if (seen.delete(f.from)) t.onLeave?.(f.from);
    } else if (f.k === 'msg') {
      // A message can outrun the peer's 'here' when both tabs open at once.
      meet(f.from);
      t.onMessage?.(f.body, f.from);
    }
  };
  const onHide = (): void => t.close();
  addEventListener('pagehide', onHide);
  // After the caller has set its handlers.
  queueMicrotask(() => {
    if (open) ch.postMessage({ k: 'join', from: id } satisfies LocalFrame);
  });
  return t;
}

/* ───────────── The network ───────────── */

/**
 * The same id for every build of the game, so any two copies can meet. The room code is the room,
 * and its password: only screens that hold the link can read the room's signaling.
 */
const APP_ID = 'ace-run-disc-golf';

/**
 * WebRTC between the browsers. The library loads on first use, so nobody who plays on one screen
 * pays for it. Messages cross as JSON text; Trystero splits and reassembles the long ones (flights).
 */
export function networkTransport(code: string): Transport {
  let open = true;
  let leaveRoom: (() => void) | null = null;
  let sendText: ((text: string, to?: string) => void) | null = null;
  // Anything sent before the room is up waits here. In practice nothing is: peers appear after it.
  const early: { text: string; to?: string }[] = [];
  const t: Transport = {
    ready: Promise.resolve(''),
    onMessage: null,
    onJoin: null,
    onLeave: null,
    onTrouble: null,
    send(msg, to) {
      if (!open) return;
      const text = JSON.stringify(msg);
      if (sendText) sendText(text, to);
      else early.push({ text, to });
    },
    close() {
      if (!open) return;
      open = false;
      removeEventListener('pagehide', onHide);
      leaveRoom?.();
    },
  };
  const onHide = (): void => t.close();
  addEventListener('pagehide', onHide);

  (t as { ready: Promise<string> }).ready = (async () => {
    const { joinRoom } = await import('trystero');
    if (!open) throw new Error('left before the room opened');
    // A fresh identity per tab: nothing is kept in the browser, and two tabs are two players.
    const room = joinRoom({ appId: APP_ID, password: code, identity: 'none' }, code);
    leaveRoom = () => void room.leave().catch(() => {});
    const wire = room.makeAction<string>('m');
    room.onError((err) => {
      if (!open) return;
      if (err.code === 'relay-failed') t.onTrouble?.('Could not reach the matchmaking relays. Check the connection.');
      else if (err.code === 'peer-connect-failed') t.onTrouble?.('Could not connect to a player. A strict network on either side can block it.');
      else console.warn('online room:', err.code, err.message);
    });
    wire.onMessage((data, ctx) => {
      if (!open) return;
      const m = parseMessage(data);
      if (m) t.onMessage?.(m, ctx.peerId);
    });
    room.onPeerJoin(({ peerId }) => {
      if (open) t.onJoin?.(peerId);
    });
    room.onPeerLeave(({ peerId }) => {
      if (open) t.onLeave?.(peerId);
    });
    await room.ready;
    const self = await room.getSelf();
    if (!open) {
      leaveRoom();
      throw new Error('left before the room opened');
    }
    sendText = (text, to) => {
      wire.send(text, to === undefined ? undefined : { target: to }).catch((err: unknown) => {
        // A peer that dropped mid-send is reported by onPeerLeave; nothing to do here.
        if (open) console.warn('online send failed', err);
      });
    };
    for (const e of early.splice(0)) sendText(e.text, e.to);
    return self.peerId;
  })();
  // The session awaits it; this keeps an unawaited failure from reaching the error panel as well.
  t.ready.catch(() => {});
  return t;
}
