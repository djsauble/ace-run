/** A tiny typed event emitter. `Events` maps event names to payload types. */
export interface Emitter<Events extends object> {
  on<K extends keyof Events>(event: K, cb: (payload: Events[K]) => void): () => void;
  off<K extends keyof Events>(event: K, cb: (payload: Events[K]) => void): void;
  emit<K extends keyof Events>(event: K, payload: Events[K]): void;
  clear(): void;
}

export function createEmitter<Events extends object>(): Emitter<Events> {
  const map = new Map<keyof Events, Set<(payload: never) => void>>();
  return {
    on(event, cb) {
      let set = map.get(event);
      if (!set) map.set(event, (set = new Set()));
      set.add(cb as (payload: never) => void);
      return () => this.off(event, cb);
    },
    off(event, cb) {
      map.get(event)?.delete(cb as (payload: never) => void);
    },
    emit(event, payload) {
      const set = map.get(event);
      if (!set) return;
      // Copy so a listener may unsubscribe while we iterate.
      for (const cb of [...set]) (cb as (p: typeof payload) => void)(payload);
    },
    clear() {
      map.clear();
    },
  };
}
