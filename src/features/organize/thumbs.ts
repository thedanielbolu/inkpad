/**
 * Thumbnail renderer: renders source pages at small scale with pdf.js, keeps them as compressed
 * JPEG blob URLs (cheap for big documents) and serves them by "source:index" so duplicates,
 * moves and user rotation (CSS only) never re-render. Work is queued, two at a time, newest first.
 */
import type { App } from '../../core/app';
import { renderToCanvas } from '../../core/pdf';
import type { Page } from '../../core/types';

interface Entry {
  url: string;
  px: number;
}

interface Job {
  key: string;
  page: Page;
  px: number;
  cbs: ((url: string) => void)[];
  abort?: AbortController;
}

/** Long side of the rendered bitmap in device pixels, bucketed so slider moves rarely re-render. */
export function bucketPx(cssSize: number, dpr = globalThis.devicePixelRatio || 1) {
  return Math.min(1000, Math.ceil((cssSize * dpr) / 96) * 96);
}

export class Thumbs {
  /** Goes up when pages look different. Pictures from before that don't count. */
  private look = 0;
  private cache = new Map<string, Entry>();
  private queue: Job[] = [];
  private running = new Map<string, Job>();
  private gen = 0;

  constructor(private app: App) {}

  key(p: Page) {
    return `${p.src}:${p.index}:${this.look}`;
  }

  /** Best cached URL for a page (any resolution), or null. */
  cached(p: Page): Entry | null {
    return this.cache.get(this.key(p)) || null;
  }

  /**
   * Ask for a thumbnail at least `px` pixels on its long side. Calls `cb` when ready (immediately
   * when cached). Returns a cancel function.
   */
  request(p: Page, px: number, cb: (url: string) => void): () => void {
    const key = this.key(p);
    const hit = this.cache.get(key);
    if (hit && hit.px >= px) {
      cb(hit.url);
      return () => {};
    }
    let job = this.running.get(key) || this.queue.find((j) => j.key === key);
    if (job && job.px >= px) job.cbs.push(cb);
    else if (job && !this.running.has(key)) {
      job.px = px;
      job.cbs.push(cb);
    } else {
      job = { key, page: p, px, cbs: [cb] };
      this.queue.push(job);
    }
    const j = job;
    this.pump();
    return () => {
      j.cbs = j.cbs.filter((c) => c !== cb);
      if (!j.cbs.length && !this.running.has(j.key)) this.queue = this.queue.filter((x) => x !== j);
    };
  }

  private pump() {
    while (this.running.size < 2 && this.queue.length) {
      const job = this.queue.pop()!; // newest first: what the user just scrolled to
      this.running.set(job.key, job);
      void this.run(job, this.gen);
    }
  }

  private async run(job: Job, gen: number) {
    try {
      const src = this.app.store.sources.get(job.page.src);
      if (!src) return;
      const long = Math.max(job.page.w, job.page.h) || 1;
      const canvas = document.createElement('canvas');
      job.abort = new AbortController();
      const ok = await renderToCanvas(src, job.page.index, canvas, job.px / long, { signal: job.abort.signal, leaveOut: this.app.removedAnnotations });
      if (!ok || gen !== this.gen) return;
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.86));
      canvas.width = canvas.height = 0;
      if (!blob || gen !== this.gen || job.key !== this.key(job.page)) return; // or the pages look different by now
      const url = URL.createObjectURL(blob);
      const old = this.cache.get(job.key);
      this.cache.set(job.key, { url, px: job.px });
      for (const cb of job.cbs) cb(url);
      if (old) setTimeout(() => URL.revokeObjectURL(old.url), 1000);
    } catch (err) {
      console.warn('[inkpad] organize: thumbnail failed', err);
    } finally {
      this.running.delete(job.key);
      if (gen === this.gen) this.pump();
    }
  }

  /** The pages look different now. What is being drawn is finished, but not used. */
  renew() {
    this.look++;
    this.queue = [];
    for (const e of this.cache.values()) URL.revokeObjectURL(e.url);
    this.cache.clear();
  }

  /** Forget everything (document closed or replaced). */
  clear() {
    this.gen++;
    for (const j of this.running.values()) j.abort?.abort();
    this.running.clear();
    this.renew();
  }
}
