/**
 * Tesseract wrapper. Everything is bundled locally (worker script and the wasm core, LSTM-only
 * builds with and without SIMD); only the language data (traineddata) is downloaded, once, from
 * tessdata.projectnaptha.com and then kept by Tesseract in IndexedDB.
 *
 * Cancellation terminates the web worker at any point, including while language data is still
 * downloading (tesseract.js only hands out its worker once loading has finished, so the Worker
 * instance is captured when it is spawned).
 */
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import coreSimdUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import coreUrl from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import type { TBlock } from './geom';

export const LANG_PATH = 'https://tessdata.projectnaptha.com/4.0.0';
/** IndexedDB key prefix for cached language data. */
const CACHE_PATH = 'inkpad-tessdata';
/** Approximate download size per language (MB), shown to the user. */
export const MB_PER_LANGUAGE = 10;

export class OcrCancelled extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'OcrCancelled';
  }
}

/** Raised when the engine or the language data could not be loaded. */
export class OcrLoadError extends Error {
  constructor(message: string, public phase: 'core' | 'language') {
    super(message);
    this.name = 'OcrLoadError';
  }
}

export interface OcrEngine {
  /** Recognise an image; `onProgress` gets 0..1. Resolves with Tesseract's blocks. */
  recognize(image: HTMLCanvasElement, dpi: number, onProgress?: (f: number) => void): Promise<TBlock[]>;
  terminate(): void;
}

let simdSupport: boolean | null = null;
/** WebAssembly SIMD (same probe as wasm-feature-detect). */
function hasSimd(): boolean {
  if (simdSupport === null) {
    try {
      simdSupport = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch {
      simdSupport = false;
    }
  }
  return simdSupport;
}

const abs = (u: string) => new URL(u, location.href).href;

/**
 * Start a worker with `langs` loaded. `onStatus` reports Tesseract's loading steps.
 * Rejects with OcrCancelled when `signal` aborts, OcrLoadError when loading fails.
 */
export async function createEngine(langs: string[], signal: AbortSignal, onStatus?: (status: string, progress: number) => void): Promise<OcrEngine> {
  if (signal.aborted) throw new OcrCancelled();
  const mod: any = await import('tesseract.js');
  if (signal.aborted) throw new OcrCancelled();
  const createWorker = mod.createWorker || mod.default?.createWorker;
  if (typeof createWorker !== 'function') throw new OcrLoadError('The text recognition engine could not be loaded.', 'core');

  const state: { phase: 'core' | 'language' } = { phase: 'core' };
  let onJobProgress: ((f: number) => void) | null = null;
  let fail!: (err: unknown) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  const cancelled = new Promise<never>((_, reject) => {
    const onAbort = () => reject(new OcrCancelled());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  failed.catch(() => {});
  cancelled.catch(() => {});

  const logger = (m: { status?: string; progress?: number }) => {
    const status = m.status || '';
    if (/language|traineddata/i.test(status)) state.phase = 'language';
    if (status === 'recognizing text') onJobProgress?.(m.progress ?? 0);
    else onStatus?.(status, m.progress ?? 0);
  };
  const errorHandler = (err: unknown) => fail(err);

  // Capture the Worker tesseract.js spawns (synchronously, inside createWorker) so it can be
  // terminated even if loading never finishes.
  let spawned: Worker | null = null;
  const NativeWorker = globalThis.Worker;
  const Capturing = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      spawned = this;
    }
  };
  let pending: Promise<any>;
  (globalThis as any).Worker = Capturing;
  try {
    pending = createWorker(langs, 1 /* OEM.LSTM_ONLY */, {
      workerPath: abs(workerUrl),
      corePath: abs(hasSimd() ? coreSimdUrl : coreUrl),
      langPath: LANG_PATH,
      cachePath: CACHE_PATH,
      cacheMethod: 'write',
      gzip: true,
      workerBlobURL: false,
      logger,
      errorHandler,
    });
  } finally {
    (globalThis as any).Worker = NativeWorker;
  }
  const kill = () => {
    try {
      (spawned as Worker | null)?.terminate();
    } catch {
      /* already gone */
    }
  };
  if (spawned) (spawned as Worker).addEventListener('error', (e) => fail(e.message || 'The text recognition engine stopped.'));

  let worker: any;
  try {
    worker = await Promise.race([pending, failed, cancelled]);
  } catch (err) {
    kill();
    pending.then((w) => w?.terminate?.()).catch(() => {});
    if (err instanceof OcrCancelled) throw err;
    console.warn('[inkpad] OCR engine failed to load', err);
    throw new OcrLoadError(
      state.phase === 'language'
        ? 'Could not download the language data. Check your internet connection and try again.'
        : 'The text recognition engine could not be started.',
      state.phase,
    );
  }

  let dead = false;
  return {
    async recognize(image, dpi, onProgress) {
      if (dead) throw new OcrCancelled();
      onJobProgress = onProgress || null;
      try {
        await Promise.race([worker.setParameters({ user_defined_dpi: String(Math.round(dpi)) }), failed, cancelled]);
        const res: any = await Promise.race([worker.recognize(image, {}, { blocks: true, text: false }), failed, cancelled]);
        return (res?.data?.blocks as TBlock[]) || [];
      } finally {
        onJobProgress = null;
      }
    },
    terminate() {
      if (dead) return;
      dead = true;
      try {
        void worker.terminate();
      } catch {
        /* ignore */
      }
      kill();
    },
  };
}
