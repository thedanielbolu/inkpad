/**
 * qpdf (WebAssembly) runner, loaded lazily once and shared by every operation.
 *
 * The package is an Emscripten CommonJS bundle. In the app it is loaded as a classic script from its
 * own URL (works in dev, in the build and from the Electron app:// scheme without CJS interop), with
 * `locateFile` pointing at the bundled qpdf.wasm. Tests call `configureQpdf` with a Node loader.
 *
 * Files live in Emscripten's in-memory FS only for the duration of one call. Calls are serialised.
 * qpdf's stdout/stderr are captured (needed for --show-encryption and error messages) by handing the
 * module console wrappers while it initialises: it binds console.log/error once at start-up.
 */
import qpdfJsUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.js?url';
import qpdfWasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';

interface QpdfModule {
  callMain(args: string[]): number;
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
  };
}
type Factory = (arg: Record<string, any>) => Promise<QpdfModule>;
export type QpdfLoader = () => Promise<{ factory: Factory; wasm: string }>;

let loader: QpdfLoader | null = null;
let instance: Promise<QpdfModule> | null = null;
let sink: string[] | null = null;
let chain: Promise<unknown> = Promise.resolve();
let seq = 0;

/** Replace the loader (tests run qpdf from node_modules in Node). Resets the instance. */
export function configureQpdf(l: QpdfLoader | null) {
  loader = l;
  instance = null;
}

function loadScript(url: string): Promise<Factory> {
  return new Promise((resolve, reject) => {
    const w = window as any;
    const had = 'Module' in w;
    const prev = w.Module;
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => {
      const f = w.Module;
      if (had) w.Module = prev;
      s.remove();
      if (typeof f === 'function') resolve(f as Factory);
      else reject(new Error('The PDF security engine did not load'));
    };
    s.onerror = () => {
      s.remove();
      reject(new Error('The PDF security engine could not be loaded'));
    };
    document.head.append(s);
  });
}

const browserLoader: QpdfLoader = async () => ({ factory: await loadScript(qpdfJsUrl), wasm: qpdfWasmUrl });

function getInstance(): Promise<QpdfModule> {
  if (!instance) {
    instance = (async () => {
      const { factory, wasm } = await (loader || browserLoader)();
      const log = console.log, err = console.error;
      const fmt = (a: unknown[]) => a.map((x) => String(x)).join(' ');
      console.log = (...a: unknown[]) => (sink ? void sink.push(fmt(a)) : log.apply(console, a));
      console.error = (...a: unknown[]) => (sink ? void sink.push(fmt(a)) : err.apply(console, a));
      let p: Promise<QpdfModule>;
      try {
        p = factory({ locateFile: () => wasm, noInitialRun: true });
      } finally {
        console.log = log;
        console.error = err;
      }
      return await p;
    })();
    instance.catch(() => (instance = null));
  }
  return instance;
}

/** Start loading qpdf in the background (e.g. when a protected file is opened). */
export function preloadQpdf() {
  getInstance().catch(() => {});
}

export interface QpdfResult {
  /** 0 = success, 3 = success with warnings, 2 = error. */
  code: number;
  /** stdout + stderr lines. */
  output: string[];
  /** The output file when one was requested and qpdf succeeded. */
  bytes: Uint8Array | null;
}

/**
 * Run qpdf. `build` receives a function mapping a file name to its FS path and returns argv.
 * `inputs` are written before the call; `outName` (if any) is read back afterwards.
 */
export function runQpdf(build: (path: (name: string) => string) => string[], inputs: Record<string, Uint8Array>, outName?: string): Promise<QpdfResult> {
  const job = chain.then(async (): Promise<QpdfResult> => {
    const q = await getInstance();
    const id = ++seq;
    const path = (name: string) => `/inkpad-${id}-${name.replace(/[^\w.-]/g, '_')}`;
    const names = [...Object.keys(inputs), ...(outName ? [outName] : [])];
    const lines: string[] = [];
    const g = globalThis as any;
    const prevExit = g.process?.exitCode;
    let code = 2;
    try {
      for (const [name, data] of Object.entries(inputs)) q.FS.writeFile(path(name), data);
      sink = lines;
      try {
        code = q.callMain(build(path));
      } finally {
        sink = null;
        // Under Node, Emscripten's exit() sets process.exitCode; keep the host's value.
        if (g.process && typeof g.process === 'object' && 'exitCode' in g.process) g.process.exitCode = prevExit;
      }
      let bytes: Uint8Array | null = null;
      if (outName && (code === 0 || code === 3)) {
        try {
          bytes = q.FS.readFile(path(outName)).slice();
        } catch {
          bytes = null;
        }
      }
      return { code, output: lines, bytes };
    } catch (err) {
      // A crashed runtime cannot be reused.
      instance = null;
      lines.push(err instanceof Error ? err.message : String(err));
      return { code: 2, output: lines, bytes: null };
    } finally {
      for (const n of names) {
        try {
          q.FS.unlink(path(n));
        } catch {
          /* not created */
        }
      }
    }
  });
  chain = job.catch(() => {});
  return job;
}

// ------------------------------------------------------------------ permissions

export interface Permissions {
  print: 'none' | 'low' | 'full';
  /** Change page content ("modify other"). */
  modify: boolean;
  /** Copy text and images. */
  copy: boolean;
  /** Add and edit comments (also allows form filling). */
  annotate: boolean;
  /** Fill in form fields. */
  form: boolean;
  /** Insert, delete and rotate pages. */
  assemble: boolean;
}

export const ALL_PERMISSIONS: Permissions = { print: 'full', modify: true, copy: true, annotate: true, form: true, assemble: true };

/** pdf.js PermissionFlag values. */
const F = { PRINT: 0x04, MODIFY: 0x08, COPY: 0x10, ANNOT: 0x20, FORM: 0x100, ASSEMBLE: 0x400, PRINT_HQ: 0x800 };

/** Permissions from pdf.js `getPermissions()` (a Set in pdf.js 6, an array before; null = everything allowed). */
export function permsFromFlags(flags: Iterable<number> | null | undefined): Permissions {
  if (!flags) return { ...ALL_PERMISSIONS };
  const set = new Set(flags);
  const has = (f: number) => set.has(f);
  return {
    print: has(F.PRINT) ? (has(F.PRINT_HQ) ? 'full' : 'low') : 'none',
    modify: has(F.MODIFY),
    copy: has(F.COPY),
    annotate: has(F.ANNOT),
    form: has(F.FORM) || has(F.ANNOT),
    assemble: has(F.ASSEMBLE),
  };
}

export function isUnrestricted(p: Permissions) {
  return p.print === 'full' && p.modify && p.copy && p.annotate && p.form && p.assemble;
}

export interface EncryptOptions {
  /** Password to open the file ('' = opens without a password). */
  user: string;
  /** Permissions password (must be set). */
  owner: string;
  bits: 256 | 128;
  perms: Permissions;
}

/** True when every character is plain ASCII (passwords then mean the same bytes to every reader). */
export const isAsciiPassword = (pw: string) => /^[\x00-\x7f]*$/.test(pw);

/**
 * Characters allowed in AES-128 (and older) passwords. Those passwords are single bytes: pdf.js uses
 * the low byte of each character and Acrobat uses PDFDocEncoding, which agree on printable ASCII and
 * Latin-1 except U+00A0 (the euro sign in PDFDocEncoding) and the soft hyphen.
 */
export const isLegacyPassword = (pw: string) => /^[\x20-\x7e\xa1-\xac\xae-\xff]*$/.test(pw);

/**
 * A password as hex bytes the way pdf.js reads passwords of revision 2-4 files (low byte of each
 * character), for qpdf's --password-mode=hex-bytes.
 */
export function legacyPasswordHex(pw: string): string {
  let out = '';
  for (let i = 0; i < pw.length; i++) out += (pw.charCodeAt(i) & 0xff).toString(16).padStart(2, '0');
  return out;
}

/** qpdf argv fragment for encryption (between the input and the output file). */
export function encryptArgs(o: EncryptOptions): string[] {
  const yn = (b: boolean) => (b ? 'y' : 'n');
  // AES-128 passwords are bytes. qpdf would encode non-ASCII ones as UTF-8 (only warning that "most
  // readers will not be able to open this file"); pass the bytes pdf.js and Acrobat use instead.
  const hex = o.bits === 128 && !(isAsciiPassword(o.user) && isAsciiPassword(o.owner));
  const pw = (p: string) => (hex ? legacyPasswordHex(p) : p);
  const a = [...(hex ? ['--password-mode=hex-bytes'] : []), '--encrypt', `--user-password=${pw(o.user)}`, `--owner-password=${pw(o.owner)}`, `--bits=${o.bits}`];
  a.push(
    `--print=${o.perms.print}`,
    `--modify-other=${yn(o.perms.modify)}`,
    `--extract=${yn(o.perms.copy)}`,
    `--annotate=${yn(o.perms.annotate)}`,
    `--form=${yn(o.perms.form || o.perms.annotate)}`,
    `--assemble=${yn(o.perms.assemble)}`,
  );
  if (o.bits === 128) a.push('--use-aes=y');
  a.push('--');
  return a;
}

/** A random permissions password (when the user did not choose one). */
export function randomPassword(len = 32): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  return Array.from(buf, (v) => abc[v % abc.length]).join('');
}

function fail(what: string, r: QpdfResult): Error {
  const msg = r.output.map((l) => l.replace(/^.*?:\s*\/inkpad-\d+-[\w.-]+:\s*/, '').trim()).filter(Boolean).pop();
  return new Error(msg ? `${what} (${msg})` : what);
}

const isWrongPassword = (r: QpdfResult) => r.output.some((l) => /invalid password/i.test(l));

/**
 * Run a qpdf job that reads an encrypted file with `password`. qpdf passes non-ASCII passwords as
 * UTF-8, which is right for AES-256 but not for older files, whose passwords are single bytes (an
 * Acrobat file protected with "Müller" opens in pdf.js but qpdf rejects it). When the password is
 * rejected, retry with the bytes pdf.js uses (`--password-mode=hex-bytes`).
 */
async function withPassword(password: string, job: (pwArgs: (flag: string) => string[]) => Promise<QpdfResult>): Promise<QpdfResult> {
  const r = await job((flag) => [`${flag}=${password}`]);
  if (!isWrongPassword(r) || isAsciiPassword(password)) return r;
  return job((flag) => ['--password-mode=hex-bytes', `${flag}=${legacyPasswordHex(password)}`]);
}

/** Decrypt with a password ('' for files that open without one). Null when the password is wrong. */
export async function qpdfDecrypt(bytes: Uint8Array, password: string): Promise<Uint8Array | null> {
  const r = await withPassword(password, (pw) => runQpdf((p) => ['--decrypt', ...pw('--password'), p('in.pdf'), p('out.pdf')], { 'in.pdf': bytes }, 'out.pdf'));
  if (r.bytes) return r.bytes;
  if (isWrongPassword(r)) return null;
  throw fail('Could not decrypt the PDF', r);
}

/** Encrypt bytes. */
export async function qpdfEncrypt(bytes: Uint8Array, o: EncryptOptions): Promise<Uint8Array> {
  const r = await runQpdf((p) => [p('in.pdf'), ...encryptArgs(o), p('out.pdf')], { 'in.pdf': bytes }, 'out.pdf');
  // A password qpdf could not encode is only a warning (the file would not open with it): refuse.
  const pwWarning = r.output.find((l) => /warning/i.test(l) && /password/i.test(l));
  if (pwWarning) throw new Error(`Could not apply password protection (${pwWarning.replace(/^.*?WARNING:\s*/i, '').trim()})`);
  if (!r.bytes) throw fail('Could not apply password protection', r);
  return r.bytes;
}

/** Encrypt `bytes` with the exact encryption (passwords, permissions, keys) of `from`. */
export async function qpdfCopyEncryption(bytes: Uint8Array, from: Uint8Array, password: string): Promise<Uint8Array> {
  const r = await withPassword(password, (pw) =>
    runQpdf(
      (p) => [p('in.pdf'), `--copy-encryption=${p('from.pdf')}`, ...pw('--encryption-file-password'), p('out.pdf')],
      { 'in.pdf': bytes, 'from.pdf': from },
      'out.pdf',
    ),
  );
  if (!r.bytes) throw fail('Could not re-apply the original protection', r);
  return r.bytes;
}

export interface EncryptionInfo {
  encrypted: boolean;
  /** Security handler revision (6 = AES-256). */
  R?: number;
  /** e.g. 'AES-256', 'AES-128', 'RC4'. */
  method?: string;
  /** True when the supplied password is the permissions (owner) password. */
  ownerMatched: boolean;
  userMatched: boolean;
  /** Present when qpdf could recover it (not possible for AES-256 opened with the owner password). */
  userPassword?: string;
  perms: Permissions;
}

/** Parse `qpdf --show-encryption` output. */
export function parseShowEncryption(lines: string[]): EncryptionInfo {
  const text = lines.join('\n');
  const info: EncryptionInfo = { encrypted: !/File is not encrypted/i.test(text), ownerMatched: false, userMatched: false, perms: { ...ALL_PERMISSIONS } };
  if (!info.encrypted) return info;
  const get = (label: string) => {
    const m = new RegExp(`^${label}\\s*[:=]\\s*(.*)$`, 'mi').exec(text);
    return m ? m[1].trim() : undefined;
  };
  const allowed = (label: string) => !/not allowed/i.test(get(label) ?? 'allowed');
  const R = Number(get('R'));
  if (Number.isFinite(R)) info.R = R;
  const m = /^User password = (.*)$/m.exec(text);
  // qpdf prints the raw password bytes; a non-UTF-8 (Latin-1) password comes back garbled, so drop it.
  if (m && m[1] && !m[1].includes('\ufffd')) info.userPassword = m[1];
  info.ownerMatched = /Supplied password is owner password/i.test(text);
  info.userMatched = /Supplied password is user password/i.test(text);
  const method = get('file encryption method') || get('stream encryption method') || '';
  info.method = /AESv3/i.test(method) ? 'AES-256' : /AESv2/i.test(method) ? 'AES-128' : /RC4/i.test(method) ? 'RC4' : method || undefined;
  info.perms = {
    print: allowed('print high resolution') ? 'full' : allowed('print low resolution') ? 'low' : 'none',
    modify: allowed('modify other'),
    copy: allowed('extract for any purpose'),
    annotate: allowed('modify annotations'),
    form: allowed('modify forms'),
    assemble: allowed('modify document assembly'),
  };
  return info;
}

/** Inspect a file's encryption with a password. Null when the password is wrong. */
export async function qpdfShowEncryption(bytes: Uint8Array, password: string): Promise<EncryptionInfo | null> {
  const r = await withPassword(password, (pw) => runQpdf((p) => ['--show-encryption', ...pw('--password'), p('in.pdf')], { 'in.pdf': bytes }));
  if (isWrongPassword(r)) return null;
  if (r.code !== 0 && r.code !== 3) throw fail('Could not read the PDF’s security settings', r);
  return parseShowEncryption(r.output);
}
