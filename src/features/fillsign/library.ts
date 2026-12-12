/**
 * The user's saved signatures and initials, kept on this device in app.settings (localStorage).
 */
import type { App } from '../../core/app';
import { Emitter } from '../../core/events';
import { uid } from '../../core/util';

export type SigKind = 'signature' | 'initials';

export interface SavedSig {
  id: string;
  kind: SigKind;
  /** Trimmed transparent PNG data URL. */
  url: string;
  /** Pixel size of the PNG. */
  w: number;
  h: number;
  created: number;
  method: 'draw' | 'type' | 'image';
}

export const MAX_PER_KIND = 6;
const KEY = 'fillsign.library';

/** Validate entries read from storage (it may be old, hand-edited or corrupt). */
export function sanitizeLibrary(raw: unknown): SavedSig[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedSig[] = [];
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue;
    const s = it as Partial<SavedSig>;
    if (typeof s.id !== 'string' || (s.kind !== 'signature' && s.kind !== 'initials')) continue;
    if (typeof s.url !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.url)) continue;
    const w = Number(s.w), h = Number(s.h);
    if (!(w > 0 && h > 0)) continue;
    out.push({ id: s.id, kind: s.kind, url: s.url, w, h, created: Number(s.created) || 0, method: s.method === 'type' || s.method === 'image' ? s.method : 'draw' });
  }
  return out;
}

export class SigLibrary extends Emitter<{ change: void }> {
  constructor(private app: App) {
    super();
  }

  private cache: { raw: unknown; list: SavedSig[] } | null = null;

  all(): SavedSig[] {
    const raw = this.app.settings.get<unknown>(KEY, []);
    let c = this.cache;
    if (!c || c.raw !== raw) c = this.cache = { raw, list: sanitizeLibrary(raw) };
    return [...c.list];
  }

  list(kind: SigKind): SavedSig[] {
    return this.all().filter((s) => s.kind === kind);
  }

  get(id: string): SavedSig | undefined {
    return this.all().find((s) => s.id === id);
  }

  isFull(kind: SigKind) {
    return this.list(kind).length >= MAX_PER_KIND;
  }

  /**
   * Save a new entry (newest first). When the kind is full the oldest entry is dropped and returned.
   * `persisted` is false when the browser refused to store it (storage full); it stays usable this session.
   */
  add(e: Omit<SavedSig, 'id' | 'created'>): { item: SavedSig; dropped?: SavedSig; persisted: boolean } {
    const item: SavedSig = { ...e, id: uid('sig'), created: Date.now() };
    const all = this.all();
    const same = all.filter((s) => s.kind === e.kind);
    let dropped: SavedSig | undefined;
    if (same.length >= MAX_PER_KIND) dropped = [...same].sort((a, b) => a.created - b.created)[0];
    const next = [item, ...all.filter((s) => s !== dropped)];
    this.app.settings.set(KEY, next);
    this.emit('change');
    return { item, dropped, persisted: this.persisted(item.id) };
  }

  remove(id: string): { item: SavedSig; index: number } | null {
    const all = this.all();
    const index = all.findIndex((s) => s.id === id);
    if (index < 0) return null;
    const [item] = all.splice(index, 1);
    this.app.settings.set(KEY, all);
    this.emit('change');
    return { item, index };
  }

  /** Put back a removed entry (Undo). */
  restore(item: SavedSig, index: number) {
    const all = this.all().filter((s) => s.id !== item.id);
    all.splice(Math.max(0, Math.min(index, all.length)), 0, item);
    this.app.settings.set(KEY, all);
    this.emit('change');
  }

  /** Best-effort check that the settings store really wrote an entry to disk. */
  private persisted(id: string): boolean {
    try {
      const raw = localStorage.getItem('inkpad:settings');
      return raw !== null && raw.includes(id);
    } catch {
      return true;
    }
  }
}
