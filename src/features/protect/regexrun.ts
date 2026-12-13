/**
 * Runs a user-typed regular expression off the main thread.
 *
 * A pattern such as `(\w+\s?)+:` backtracks exponentially on ordinary page text, and RegExp#exec
 * cannot be interrupted: on the main thread it would freeze the app (Stop included) for minutes. The
 * search runs in a small dedicated worker instead (inline, from a blob: URL, which the CSP allows for
 * workers) that Stop, closing the dialog or the per-page time budget terminate. Only match offsets
 * come back; rects and snippets are computed on the main thread.
 *
 * Where workers are unavailable (tests under jsdom) the search runs synchronously.
 */

/** The search was stopped (Stop or the dialog closed). */
export class RegexCancelled extends Error {
  constructor() {
    super('Search stopped');
    this.name = 'RegexCancelled';
  }
}

/** The pattern did not finish on one page within the time budget. */
export class RegexTimeout extends Error {
  constructor(public ms: number) {
    super('The pattern takes too long to search');
    this.name = 'RegexTimeout';
  }
}

export interface RegexRun {
  /** [start, end) offsets of the matches. */
  spans: [number, number][];
  /** More matches than `max` exist. */
  capped: boolean;
}

const WORKER_SOURCE = `
self.onmessage = (e) => {
  const { id, source, flags, text, max } = e.data;
  let re;
  try {
    re = new RegExp(source, flags.includes('g') ? flags : flags + 'g');
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
    return;
  }
  const out = [];
  let capped = false;
  let m;
  while ((m = re.exec(text))) {
    if (!m[0].length) { re.lastIndex++; continue; }
    if (out.length >= max * 2) { capped = true; break; }
    out.push(m.index, m.index + m[0].length);
  }
  const spans = new Int32Array(out);
  self.postMessage({ id, spans, capped }, [spans.buffer]);
};
`;

/** Synchronous fallback (also the reference behaviour). */
export function runRegexSync(re: RegExp, text: string, max: number): RegexRun {
  const r = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const spans: [number, number][] = [];
  let m: RegExpExecArray | null;
  while ((m = r.exec(text))) {
    if (!m[0].length) {
      r.lastIndex++;
      continue;
    }
    if (spans.length >= max) return { spans, capped: true };
    spans.push([m.index, m.index + m[0].length]);
  }
  return { spans, capped: false };
}

interface Job {
  id: number;
  resolve: (r: RegexRun) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RegexRunner {
  private worker: Worker | null = null;
  private url: string | null = null;
  private job: Job | null = null;
  private seq = 0;
  private broken = false;

  /** `timeoutMs`: budget per call (one page). */
  constructor(private timeoutMs = 4000) {}

  static available(): boolean {
    return typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  }

  private start(): Worker | null {
    if (this.worker) return this.worker;
    if (this.broken || !RegexRunner.available()) return null;
    try {
      this.url ??= URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
      const w = new Worker(this.url);
      w.onmessage = (e: MessageEvent) => this.settle(e.data);
      w.onerror = (e: ErrorEvent) => {
        e.preventDefault?.();
        this.kill();
        this.fail(new Error(e.message || 'The search could not run'));
      };
      this.worker = w;
      return w;
    } catch (err) {
      console.warn('[inkpad] regex worker unavailable; searching on the main thread', err);
      this.broken = true;
      return null;
    }
  }

  private settle(data: { id: number; spans?: Int32Array; capped?: boolean; error?: string }) {
    const j = this.job;
    if (!j || data?.id !== j.id) return;
    clearTimeout(j.timer);
    this.job = null;
    if (data.error) return j.reject(new Error(data.error));
    const flat = data.spans ?? new Int32Array(0);
    const spans: [number, number][] = [];
    for (let i = 0; i + 1 < flat.length; i += 2) spans.push([flat[i], flat[i + 1]]);
    j.resolve({ spans, capped: !!data.capped });
  }

  private fail(err: Error) {
    const j = this.job;
    if (!j) return;
    clearTimeout(j.timer);
    this.job = null;
    j.reject(err);
  }

  private kill() {
    this.worker?.terminate();
    this.worker = null;
  }

  /** Match offsets of `re` in `text` (at most `max`). Rejects with RegexTimeout or RegexCancelled. */
  run(re: RegExp, text: string, max: number): Promise<RegexRun> {
    if (this.job) this.cancel();
    const w = this.start();
    if (!w) return Promise.resolve(runRegexSync(re, text, max));
    const id = ++this.seq;
    return new Promise<RegexRun>((resolve, reject) => {
      const timer = setTimeout(() => {
        // exec cannot be interrupted: the only way out is to drop the worker.
        this.kill();
        this.fail(new RegexTimeout(this.timeoutMs));
      }, this.timeoutMs);
      this.job = { id, resolve, reject, timer };
      w.postMessage({ id, source: re.source, flags: re.flags, text, max });
    });
  }

  /** Stop a running search now. */
  cancel() {
    if (!this.job) return;
    this.kill();
    this.fail(new RegexCancelled());
  }

  dispose() {
    this.cancel();
    this.kill();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }
}

/** Names used by tests. */
export const __test = { WORKER_SOURCE };
