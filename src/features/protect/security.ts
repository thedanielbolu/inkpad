/**
 * Password protection with qpdf.
 *
 *  - prepareSource (order 50, after the forms hook): the bytes of an encrypted source, as they are
 *    handed on by earlier hooks (the original file, or the forms feature's incremental update of it),
 *    are decrypted with qpdf (with the password that opened them, or the empty password) so their
 *    pages stay vector, editable content on save.
 *  - postProcess (order 800): the final bytes are encrypted when the user chose a password
 *    (Protect with Password) or, for a file that was protected when opened and whose protection was
 *    not removed, re-protected with exactly the original encryption (same passwords, permissions and
 *    keys, via qpdf --copy-encryption). If that fails it falls back to the same open password and
 *    permissions, and tells the user when the permissions password had to change. Every exported file
 *    ('save', 'extract', 'export') is protected unless opts.protect === false, so Extract, Split and
 *    Reduce File Size cannot produce an unprotected copy; print and preview output stays readable.
 *
 * Passwords live only in this module's memory: never in the store, extras or settings. They are
 * dropped when another document is opened.
 */
import { Lock, LockOpen, ShieldCheck } from 'lucide-static';
import type { App } from '../../core/app';
import type { ExportOptions } from '../../core/export';
import type { Source } from '../../core/types';
import { h, svgEl } from '../../core/ui';
import {
  ALL_PERMISSIONS,
  isLegacyPassword,
  isUnrestricted,
  permsFromFlags,
  preloadQpdf,
  qpdfCopyEncryption,
  qpdfDecrypt,
  qpdfEncrypt,
  qpdfShowEncryption,
  randomPassword,
  type EncryptionInfo,
  type EncryptOptions,
  type Permissions,
} from './qpdf';

type Action = 'none' | 'keep' | 'set' | 'remove';

interface State {
  /** Primary source this state belongs to. */
  src: Source | null;
  action: Action;
  set: EncryptOptions | null;
  /** qpdf's view of the opened file (undefined = not inspected yet, null = could not). */
  info: EncryptionInfo | null | undefined;
  /** The user proved they may change security (or nothing restricts it). */
  ownerOk: boolean;
  /** "Kept the original protection" toast shown. */
  told: boolean;
  /** Security changed since the last save. */
  pending: boolean;
}

const st: State = { src: null, action: 'none', set: null, info: undefined, ownerOk: false, told: false, pending: false };
/** Decrypted copies, keyed by the exact input bytes (null = qpdf rejected the password). */
const decrypted = new WeakMap<Uint8Array, Uint8Array | null>();
let badgeRefresh: (() => void) | null = null;

const encCache = new WeakMap<Source, boolean>();
const ENC_RE = /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/;

/**
 * True when a source is encrypted. Besides the core flag, scans the start of the file too: linearized
 * files often carry /Encrypt only in their first-page trailer, which the core's tail scan misses.
 */
export function isEncrypted(src: Source | null | undefined): src is Source {
  if (!src) return false;
  if (src.encrypted) return true;
  let v = encCache.get(src);
  if (v === undefined) {
    const head = new TextDecoder('latin1').decode(src.bytes.subarray(0, Math.min(src.bytes.length, 65536)));
    const tail = new TextDecoder('latin1').decode(src.bytes.subarray(Math.max(0, src.bytes.length - 65536)));
    v = ENC_RE.test(head) || ENC_RE.test(tail);
    encCache.set(src, v);
  }
  return v;
}

function primary(app: App): Source | null {
  const id = app.store.recoveryBaseId ?? app.store.primarySourceId;
  if (!id || !app.store.isOpen) return null;
  try {
    return app.store.source(id);
  } catch {
    return null;
  }
}

/** Current state, reset whenever a different document becomes the primary source. */
export function securityState(app: App): State {
  const src = primary(app);
  if (src !== st.src) {
    st.src = src;
    st.action = isEncrypted(src) ? 'keep' : 'none';
    st.set = null;
    st.info = undefined;
    st.ownerOk = false;
    st.told = false;
    st.pending = false;
    if (st.action === 'keep') preloadQpdf();
  }
  return st;
}

export function protectedOnSave(app: App) {
  const s = securityState(app);
  return s.action === 'keep' || s.action === 'set';
}

async function inspect(app: App): Promise<EncryptionInfo | null> {
  const s = securityState(app);
  if (!isEncrypted(s.src)) return null;
  if (s.info === undefined) {
    const src = s.src;
    s.info = await qpdfShowEncryption(src.bytes, src.password ?? '').catch((err) => {
      console.warn('[inkpad] could not inspect encryption', err);
      return null;
    });
  }
  return s.info;
}

/** inspect() with a progress overlay (the first call may have to load qpdf). */
async function inspectShown(app: App): Promise<EncryptionInfo | null> {
  if (securityState(app).info !== undefined) return inspect(app);
  const prog = app.ui.progress('Checking security');
  try {
    return await inspect(app);
  } finally {
    prog.close();
  }
}

function changed(app: App) {
  st.pending = true;
  app.store.markDirty();
  app.emit('externalChange', 'security');
  badgeRefresh?.();
}

// ------------------------------------------------------------------ export hooks

/**
 * Decrypt the bytes this hook receives. They are not always `src.bytes`: earlier prepareSource hooks
 * may hand on a changed copy (the forms feature writes typed values as an incremental update, which
 * pdf.js keeps encrypted), so the cache is keyed by the input itself, never by the source.
 */
async function decryptSource(src: Source, bytes: Uint8Array): Promise<Uint8Array | undefined> {
  if (!isEncrypted(src)) return undefined;
  if (decrypted.has(bytes)) return decrypted.get(bytes) ?? undefined;
  try {
    const out = await qpdfDecrypt(bytes, src.password ?? '');
    decrypted.set(bytes, out);
    return out ?? undefined;
  } catch (err) {
    console.warn('[inkpad] could not decrypt', src.name, err);
    return undefined;
  }
}

/** Every file InkPad writes out keeps the protection (unless the caller opts out); print and preview never. */
export function wantsProtection(opts: ExportOptions) {
  if (opts.purpose === 'print' || opts.purpose === 'preview') return false;
  return opts.protect !== false;
}

async function encryptOutput(bytes: Uint8Array, opts: ExportOptions, app: App): Promise<Uint8Array> {
  const s = securityState(app);
  if (!wantsProtection(opts)) return bytes;
  if (s.action === 'set' && s.set) {
    opts.onProgress?.(1, 'Encrypting');
    return qpdfEncrypt(bytes, s.set);
  }
  if (s.action !== 'keep' || !s.src) return bytes;
  const src = s.src;
  opts.onProgress?.(1, 'Re-applying password protection');
  let out: Uint8Array;
  try {
    out = await qpdfCopyEncryption(bytes, src.bytes, src.password ?? '');
  } catch (err) {
    console.warn('[inkpad] copy-encryption failed; re-encrypting with the same open password and permissions', err);
    out = await reEncryptLikeOriginal(app, src, bytes, err);
  }
  if (!s.told) {
    s.told = true;
    app.ui.toast(
      opts.purpose === 'save'
        ? 'This PDF was password protected, so the saved file keeps the same passwords and permissions. To save it without protection, use Protect › Remove Password.'
        : 'This PDF is password protected, so the new file keeps the same passwords and permissions.',
      { kind: 'info', ms: 9000 },
    );
  }
  return out;
}

/**
 * Fallback when qpdf could not copy the original encryption: the same open password, permissions and
 * strength. Never guesses: when the open password cannot be known it fails, and when the permissions
 * password has to change the user is told.
 */
async function reEncryptLikeOriginal(app: App, src: Source, bytes: Uint8Array, cause: unknown): Promise<Uint8Array> {
  const why = cause instanceof Error ? ` (${cause.message})` : '';
  const again = 'Use Protect › Protect with Password to set the protection again, or Protect › Remove Password to save without it.';
  const info = await inspect(app);
  if (!info) throw new Error(`Could not re-apply this PDF’s password protection${why}. ${again}`);
  const pw = src.password ?? '';
  // Opened with the permissions password: the open password is only known if qpdf could recover it.
  const user = info.userMatched ? pw : info.userPassword;
  if (user === undefined) throw new Error(`Could not re-apply this PDF’s open password${why}. ${again}`);
  const keepOwner = info.ownerMatched && !!pw;
  const bits = info.method === 'AES-128' || info.method === 'RC4' ? 128 : 256;
  const out = await qpdfEncrypt(bytes, { user, owner: keepOwner ? pw : randomPassword(), bits, perms: info.perms });
  if (!keepOwner && !isUnrestricted(info.perms)) {
    app.ui.toast('The original protection could not be copied exactly. The file keeps its open password and restrictions, but its permissions password was replaced, so the old one no longer lifts the restrictions.', { kind: 'warn', ms: 12000 });
  }
  return out;
}

// ------------------------------------------------------------------ permission gate

/** Files that restrict changes need their permissions password before security can be changed. */
async function ensureOwner(app: App): Promise<boolean> {
  const s = securityState(app);
  const src = s.src;
  if (!isEncrypted(src) || s.ownerOk || s.action !== 'keep') return true;
  const info = await inspectShown(app);
  if (!info) {
    // qpdf cannot read the security settings, so the permissions password cannot be checked: only
    // files pdf.js reports as unrestricted may be changed.
    const flags = await src.pdf.getPermissions().catch(() => null);
    if (isUnrestricted(permsFromFlags(flags))) {
      s.ownerOk = true;
      return true;
    }
    app.ui.toast(`The security settings of “${src.name}” could not be read, so its protection cannot be changed.`, { kind: 'error', ms: 9000 });
    return false;
  }
  if (info.ownerMatched || isUnrestricted(info.perms)) {
    s.ownerOk = true;
    return true;
  }
  let wrong = false;
  for (;;) {
    const pw = await app.ui.promptDialog('Permissions password required', {
      type: 'password',
      label: 'Permissions password',
      ok: 'Continue',
      message: wrong
        ? 'That is not the permissions password. Try again.'
        : `“${src.name}” restricts changes to its security settings. Enter its permissions password to change or remove the protection.`,
    });
    if (pw === null) return false;
    const i2 = await qpdfShowEncryption(src.bytes, pw).catch(() => null);
    if (i2?.ownerMatched) {
      s.ownerOk = true;
      return true;
    }
    wrong = true;
  }
}

// ------------------------------------------------------------------ dialogs

const PRINT_LABEL: Record<Permissions['print'], string> = { none: 'Not allowed', low: 'Low resolution (150 dpi)', full: 'High resolution' };

function strength(pw: string): { label: string; level: 0 | 1 | 2 | 3 } {
  if (!pw) return { label: '', level: 0 };
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const score = Math.min(pw.length, 20) / 4 + classes;
  if (pw.length < 6 || score < 4) return { label: 'Weak', level: 1 };
  if (score < 6.5) return { label: 'Fair', level: 2 };
  return { label: 'Strong', level: 3 };
}

function pwInput(label: string, autocomplete = 'new-password') {
  const input = h('input', { class: 'ui-input', type: 'password', autocomplete, spellcheck: 'false' });
  return { input, field: h('label', { class: 'ui-field' }, h('span', null, label), input) };
}

function check(label: string, checked: boolean) {
  const input = h('input', { type: 'checkbox', checked });
  return { input, el: h('label', { class: 'ui-check' }, input, h('span', null, label)) };
}

export async function openProtectDialog(app: App) {
  if (!app.store.isOpen) return;
  if (!(await ensureOwner(app))) return;
  const s = securityState(app);
  const info = s.action === 'keep' ? await inspectShown(app) : null;
  const prevPerms = s.action === 'set' && s.set ? s.set.perms : info ? info.perms : ALL_PERMISSIONS;
  const prevBits = s.action === 'set' && s.set ? s.set.bits : info?.method === 'AES-128' ? 128 : 256;
  // pdf.js only asks for a password when the file has an open password, so `src.password` tells.
  const hadOpen = s.action === 'set' && s.set ? !!s.set.user : s.action === 'keep' ? !!s.src?.password : true;

  const reqOpen = check('Require a password to open the document', hadOpen);
  const open1 = pwInput('Open password');
  const open2 = pwInput('Confirm open password');
  const meter = h('span', { class: 'protect-meter', 'aria-live': 'polite' });
  const openSet = h('fieldset', { class: 'protect-fieldset' }, open1.field, open2.field, meter);

  const restrict = check('Restrict printing, editing and copying', !isUnrestricted(prevPerms));
  const own1 = pwInput('Permissions password');
  const own2 = pwInput('Confirm permissions password');
  const print = h('select', { class: 'ui-input' }, (['none', 'low', 'full'] as const).map((v) => h('option', { value: v }, PRINT_LABEL[v])));
  print.value = prevPerms.print;
  const copy = check('Allow copying text and images', prevPerms.copy);
  const edit = check('Allow changing pages and page content', prevPerms.modify && prevPerms.assemble);
  const comment = check('Allow commenting', prevPerms.annotate);
  const forms = check('Allow filling in form fields and signing', prevPerms.form || prevPerms.annotate);
  const permSet = h('fieldset', { class: 'protect-fieldset' }, own1.field, own2.field, h('label', { class: 'ui-field' }, h('span', null, 'Printing'), print), copy.el, edit.el, comment.el, forms.el);

  const bits = h('select', { class: 'ui-input' }, h('option', { value: '256' }, 'AES-256 (Acrobat X and later, recommended)'), h('option', { value: '128' }, 'AES-128 (Acrobat 7 and later)'));
  bits.value = String(prevBits);
  const show = check('Show passwords', false);
  const err = h('p', { class: 'ui-error', hidden: true, role: 'alert' });
  const body = h('div', { class: 'ui-form protect-pw' },
    h('p', { class: 'ui-intro' }, 'Protection is applied when you save. Passwords cannot be recovered if they are forgotten, so keep them somewhere safe.'),
    reqOpen.el, openSet,
    restrict.el, permSet,
    h('label', { class: 'ui-field' }, h('span', null, 'Encryption'), bits),
    show.el,
    err,
  );
  const sync = () => {
    openSet.disabled = !reqOpen.input.checked;
    permSet.disabled = !restrict.input.checked;
    const t = show.input.checked ? 'text' : 'password';
    for (const i of [open1.input, open2.input, own1.input, own2.input]) i.type = t;
    const m = strength(open1.input.value);
    meter.textContent = m.label ? `Strength: ${m.label}` : '';
    meter.dataset.level = String(m.level);
  };
  for (const el of [reqOpen.input, restrict.input, show.input]) el.addEventListener('change', sync);
  open1.input.addEventListener('input', sync);
  sync();

  let result: EncryptOptions | null = null;
  const d = app.ui.dialog({
    title: 'Protect with Password',
    body,
    width: 500,
    focus: reqOpen.input.checked ? open1.input : restrict.input,
    actions: [
      { label: 'Cancel', value: 'cancel' },
      {
        label: 'Protect',
        primary: true,
        value: 'ok',
        run: () => {
          const fail = (msg: string, focus?: HTMLElement) => {
            err.textContent = msg;
            err.hidden = false;
            focus?.focus();
            return false;
          };
          const wantOpen = reqOpen.input.checked, wantRestrict = restrict.input.checked;
          const b = bits.value === '128' ? 128 : 256;
          if (!wantOpen && !wantRestrict) return fail('Choose an open password, restrictions, or both.');
          if (wantOpen && !open1.input.value) return fail('Enter an open password.', open1.input);
          if (wantOpen && open1.input.value !== open2.input.value) return fail('The open passwords don’t match.', open2.input);
          if (wantRestrict && !own1.input.value) return fail('Enter a permissions password.', own1.input);
          if (wantRestrict && own1.input.value !== own2.input.value) return fail('The permissions passwords don’t match.', own2.input);
          if (wantOpen && wantRestrict && open1.input.value === own1.input.value) return fail('The permissions password must be different from the open password.', own1.input);
          const chosen = [wantOpen ? open1.input.value : '', wantRestrict ? own1.input.value : ''];
          if (b === 128 && chosen.some((p) => p.length > 32)) return fail('AES-128 passwords can be at most 32 characters. Use AES-256 for longer passwords.');
          // AES-128 passwords are single bytes: other characters would make a file nobody can open.
          if (b === 128 && !chosen.every(isLegacyPassword)) return fail('AES-128 passwords can only use letters, digits and symbols of Western European languages. Use AES-256 for other characters.');
          const perms: Permissions = wantRestrict
            ? { print: print.value as Permissions['print'], copy: copy.input.checked, modify: edit.input.checked, assemble: edit.input.checked, annotate: comment.input.checked, form: forms.input.checked || comment.input.checked }
            : { ...ALL_PERMISSIONS };
          result = { user: wantOpen ? open1.input.value : '', owner: wantRestrict ? own1.input.value : randomPassword(), bits: b, perms };
        },
      },
    ],
  });
  const r = await d.result;
  // Do not leave passwords in detached inputs.
  for (const i of [open1.input, open2.input, own1.input, own2.input]) i.value = '';
  if (r !== 'ok' || !result) return;
  st.action = 'set';
  st.set = result;
  st.ownerOk = true;
  changed(app);
  app.ui.toast('Password protection will be applied when you save.', { kind: 'success', ms: 6000, action: { label: 'Save', run: () => void app.run('save') } });
}

export async function removePassword(app: App) {
  if (!app.store.isOpen) return;
  const s = securityState(app);
  if (!protectedOnSave(app)) {
    app.ui.toast(s.action === 'remove' ? 'Protection will already be removed when you save.' : 'This document is not password protected.', { kind: 'info' });
    return;
  }
  if (!(await ensureOwner(app))) return;
  const ok = await app.ui.confirmDialog('Remove password protection?', `After you save, anyone can open “${app.store.fileName || 'this document'}” and print, copy or change it without a password.`, { ok: 'Remove Protection', danger: true });
  if (!ok) return;
  st.action = isEncrypted(s.src) ? 'remove' : 'none';
  st.set = null;
  changed(app);
  app.ui.toast('Password protection will be removed when you save.', { kind: 'success', ms: 6000, action: { label: 'Save', run: () => void app.run('save') } });
}

function permLines(p: Permissions): [string, string][] {
  const yes = (b: boolean) => (b ? 'Allowed' : 'Not allowed');
  return [
    ['Printing', PRINT_LABEL[p.print]],
    ['Copying text and images', yes(p.copy)],
    ['Changing pages and content', yes(p.modify && p.assemble)],
    ['Commenting', yes(p.annotate)],
    ['Filling in forms', yes(p.form || p.annotate)],
  ];
}

/** Security summary (opened from the lock badge). */
export async function showSecurity(app: App) {
  const s = securityState(app);
  if (!app.store.isOpen) return;
  const info = s.action === 'keep' ? await inspectShown(app) : null;
  const rows: [string, string][] = [];
  let status = 'Not protected';
  if (s.action === 'set' && s.set) {
    status = s.pending ? 'Password protection is applied when you save' : 'Password protected';
    rows.push(['Encryption', `AES-${s.set.bits}`], ['Open password', s.set.user ? 'Required' : 'Not required'], ...permLines(s.set.perms));
  } else if (s.action === 'keep') {
    status = 'Password protected (saved with the original protection)';
    if (info) {
      rows.push(['Encryption', info.method || `Revision ${info.R ?? '?'}`], ['Open password', s.src?.password ? 'Required' : 'Not required'], ...permLines(info.perms));
    } else if (s.src) {
      rows.push(['Open password', s.src.password ? 'Required' : 'Not required'], ...permLines(permsFromFlags(await s.src.pdf.getPermissions().catch(() => null))));
    }
  } else if (s.action === 'remove') status = 'Protection is removed when you save';
  const body = h('div', { class: 'protect-sec' },
    h('p', { class: 'protect-sec-status' }, svgEl(protectedOnSave(app) ? Lock : LockOpen), h('span', null, status)),
    rows.length ? h('dl', { class: 'protect-sec-list' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])) : null,
  );
  const protectedNow = protectedOnSave(app);
  const d = app.ui.dialog({
    title: 'Document Security',
    body,
    width: 440,
    actions: [
      ...(protectedNow ? [{ label: 'Remove Protection…', value: 'remove', danger: true }] : []),
      { label: protectedNow ? 'Change…' : 'Protect…', value: 'change' },
      { label: 'Done', primary: true, value: 'done' },
    ],
  });
  const r = await d.result;
  if (r === 'remove') await removePassword(app);
  else if (r === 'change') await openProtectDialog(app);
}

// ------------------------------------------------------------------ lock badge

function badgeInfo(app: App): { label: string; title: string; kind: 'on' | 'pending' | 'off' } | null {
  if (!app.store.isOpen) return null;
  const s = securityState(app);
  if (s.action === 'keep') return { label: 'Protected', title: 'This PDF is password protected. Click for details.', kind: 'on' };
  if (s.action === 'set') return s.pending ? { label: 'Protected on save', title: 'Password protection is applied when you save. Click for details.', kind: 'pending' } : { label: 'Protected', title: 'Password protected. Click for details.', kind: 'on' };
  if (s.action === 'remove' && s.pending) return { label: 'Unprotected on save', title: 'Password protection is removed when you save. Click for details.', kind: 'off' };
  return null;
}

function setupBadge(app: App) {
  let observer: MutationObserver | null = null;
  const place = () => {
    const strip = app.shell?.strip;
    if (!strip) return;
    if (!observer) {
      observer = new MutationObserver(() => place());
      observer.observe(strip, { childList: true });
    }
    const info = app.activeMode === 'protect' ? badgeInfo(app) : null;
    const old = strip.querySelector<HTMLElement>(':scope > .protect-badge');
    if (!info) {
      old?.remove();
      return;
    }
    if (old && old.dataset.kind === info.kind && old.dataset.label === info.label) return;
    const b = h('button', {
      class: `protect-badge protect-badge-${info.kind}`,
      title: info.title,
      'aria-label': `${info.label}. Document security details`,
      dataset: { kind: info.kind, label: info.label },
      onclick: () => void showSecurity(app),
    }, svgEl(info.kind === 'off' ? LockOpen : info.kind === 'on' ? Lock : ShieldCheck), h('span', null, info.label));
    if (old) old.replaceWith(b);
    else {
      const tools = strip.querySelector(':scope > .strip-tools');
      if (tools) tools.after(b);
      else strip.append(b);
    }
  };
  const later = () => requestAnimationFrame(place);
  badgeRefresh = later;
  app.on('ready', later);
  app.on('mode', later);
  app.on('saved', () => {
    st.pending = false;
    later();
  });
  app.store.on('doc', later);
}

export function installSecurity(app: App) {
  // After the forms hook, which hands on the source with typed values written into it (an incremental
  // update that pdf.js keeps encrypted): decryptSource decrypts whatever bytes it receives.
  app.registerExportHook({ id: 'protect-decrypt', order: 50, prepareSource: (src, bytes) => decryptSource(src, bytes) });
  app.registerExportHook({ id: 'protect-encrypt', order: 800, postProcess: (bytes, opts, a) => encryptOutput(bytes, opts, a) });
  setupBadge(app);
  app.store.on('doc', () => {
    securityState(app);
  });
}

/** Names used by tests. */
export const __test = { decryptSource };
