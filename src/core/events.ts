/** Minimal typed event emitter. */
export type Handler<T = any> = (payload: T) => void;

export class Emitter<Events extends Record<string, any> = Record<string, any>> {
  private handlers = new Map<keyof Events, Set<Handler>>();

  on<K extends keyof Events>(event: K, fn: Handler<Events[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(fn);
    return () => this.off(event, fn);
  }

  once<K extends keyof Events>(event: K, fn: Handler<Events[K]>): () => void {
    const off = this.on(event, (p) => {
      off();
      fn(p);
    });
    return off;
  }

  off<K extends keyof Events>(event: K, fn: Handler<Events[K]>) {
    this.handlers.get(event)?.delete(fn);
  }

  emit<K extends keyof Events>(event: K, payload?: Events[K]) {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload as Events[K]);
      } catch (err) {
        console.error(`[inkpad] handler for "${String(event)}" failed`, err);
      }
    }
  }
}
