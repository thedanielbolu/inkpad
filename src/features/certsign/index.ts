/**
 * Certificate digital signatures (PKI): digital IDs, signing on save, and validation.
 *
 * Flow: sign-certificate → choose a digital ID + password + details → drag a box (or invisible) →
 * Save As. The signature is applied by a postProcess export hook at order 1000, the very last step of
 * saving, so the signed bytes are exactly what is written. The signed file is then reopened, so the
 * editor shows what was saved and the Signatures panel validates it.
 *
 * Building a file anew breaks its signatures. So a signed file, whether signed here or only opened, is
 * saved again byte for byte until something in it changes (the asIs export hook).
 *
 * Passwords live only in memory for the duration of one signing save.
 */
import { FileKey, IdCard, ShieldCheck } from 'lucide-static';
import type { App } from '../../core/app';
import { FONT_CSS } from '../../core/export';
import { getPdfPage } from '../../core/pdf';
import type { Feature, Tool, ToolEvent } from '../../core/registry';
import { h, touchText } from '../../core/ui';
import { fromBase64 } from './ids';
import { ensureId, openIdManager, signOptionsDialog, type SignChoice } from './dialogs';
import { overallSummary, renderPanel, type PanelState } from './panel';
import { ENCRYPTED_MESSAGE, SignRefusedError, layoutAppearance, measureHelvetica, signPdfBytes, winAnsiSafe, type Box, type VisiblePlacement } from './sign';
import { findSignatures, hasSignatures, validateSignatures } from './verify';
import './style.css';

const PLACE_TOOL = 'certsign-place';
const PANEL_ID = 'signatures';

interface Pending {
  choice: SignChoice;
  place?: { pageId: string; rect: Box };
  date: Date;
}

/** A signed file and the document state that stands for it (Store.checkpoint). */
interface SignedFile {
  bytes: Uint8Array;
  state: string;
}

/** Module state (one app per window). */
const S = {
  pending: null as Pending | null,
  /** True only while our own Save As runs. */
  armed: false,
  placing: false,
  /** What the current save signed. */
  signed: null as SignedFile | null,
  refused: null as string | null,
  /** First signing failure of the current save: the export engine retries a failed export with
   *  rasterised pages, and that retry must not produce a signed image-only copy. */
  failure: null as Error | null,
  justSigned: null as { name: string; bytes: Uint8Array } | null,
  panel: { phase: 'idle', reports: [] } as PanelState,
  panelEl: null as HTMLElement | null,
  // An ordinary save leaves the source untouched. Revalidate the written revision instead.
  savedRevision: null as Uint8Array | null,
  /** The signed file in the editor, handed out again while the document is in its state. Null without signatures,
   *  and once form values or the protection changed: those are not part of the state and can't be undone. */
  original: null as SignedFile | null,
  docToken: 0,
};

function needDoc(app: App): boolean {
  if (app.store.isOpen) return true;
  app.ui.toast('Open a PDF first.', { kind: 'info' });
  return false;
}

function refreshPanel(app: App) {
  if (!S.panelEl) return;
  renderPanel(S.panelEl, app, S.panel, {
    sign: () => void app.run('sign-certificate'),
    validate: () => void app.run('validate-signatures'),
    manage: () => void app.run('certsign-ids'),
  });
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** The file as it was opened. The pages of a restored draft may come from an earlier one. */
function openedFile(app: App) {
  const id = app.store.recoveryBaseId ?? app.store.primarySourceId;
  return app.store.isOpen && id ? app.store.source(id) : null;
}

// ------------------------------------------------------------------ preview (editor) rendering

/** Same layout, metrics and characters as the PDF appearance (sign.ts), drawn with DOM text. */
function previewBox(p: Pending, scale: number) {
  const { rect } = p.place!;
  const c = p.choice;
  const name = winAnsiSafe(c.id.name);
  const L = layoutAppearance(rect.w, rect.h, { name, reason: c.reason && winAnsiSafe(c.reason), location: c.location && winAnsiSafe(c.location), date: p.date }, measureHelvetica);
  const box = h('div', { class: 'certsign-preview', style: `left:${rect.x * scale}px;top:${rect.y * scale}px;width:${rect.w * scale}px;height:${rect.h * scale}px` });
  const text = (s: string, x: number, top: number, size: number, w: number, bold = false) =>
    h('div', { class: `certsign-preview-text${bold ? ' bold' : ''}`, style: `left:${x * scale}px;top:${top * scale}px;width:${w * scale}px;font-size:${size * scale}px;line-height:${size * scale}px;font-family:${FONT_CSS.helvetica}` }, s);
  // Baselines as in the PDF (ascent ≈ 0.718 em), DOM line box top ≈ baseline − 0.846 em.
  const nameTop = L.name.y + (L.name.h - L.name.size * 0.718) / 2;
  box.append(text(name, L.name.x, nameTop + L.name.size * (0.718 - 0.846), L.name.size, L.name.w, true));
  const lh = L.details.size * 1.25;
  let top = L.details.y + Math.max(0, (L.details.h - lh * L.details.lines.length) / 2);
  for (const line of L.details.lines) {
    const base = top + L.details.size * 0.718 + (lh - L.details.size) / 2;
    box.append(text(line, L.details.x, base - L.details.size * 0.846, L.details.size, L.details.w));
    top += lh;
  }
  box.append(h('span', { class: 'certsign-preview-tag' }, 'Signed when you save'));
  return box;
}

// ------------------------------------------------------------------ placement tool

function cancelPlacement(app: App, quiet = false) {
  const had = !!S.pending && !S.armed;
  S.placing = false;
  if (!S.armed) S.pending = null;
  app.viewer?.refreshLayers();
  if (had && !quiet) app.ui.toast('Signing cancelled. The document was not signed.');
}

const DEFAULT_W = 200;
const DEFAULT_H = 56;

function boxAround(cx: number, cy: number, pw: number, ph: number): Box {
  const w = Math.min(DEFAULT_W, pw), hh = Math.min(DEFAULT_H, ph);
  return { x: Math.max(0, Math.min(pw - w, cx - w / 2)), y: Math.max(0, Math.min(ph - hh, cy - hh / 2)), w, h: hh };
}

function finishPlacement(app: App, pageId: string, rect: Box) {
  if (!S.pending) return;
  S.pending.place = { pageId, rect };
  S.placing = false;
  app.setTool('select');
  app.viewer?.refreshLayers(pageId);
  void runSigningSave(app);
}

function placeDrag(e: ToolEvent) {
  const { app, pv } = e;
  const s = () => app.viewer.scale;
  const pw = pv.page.w, ph = pv.page.h;
  const x0 = Math.max(0, Math.min(pw, e.x)), y0 = Math.max(0, Math.min(ph, e.y));
  const ghost = h('div', { class: 'certsign-drag' });
  let shown = false;
  const rectTo = (x: number, y: number): Box => {
    const cx = Math.max(0, Math.min(pw, x)), cy = Math.max(0, Math.min(ph, y));
    return { x: Math.min(x0, cx), y: Math.min(y0, cy), w: Math.abs(cx - x0), h: Math.abs(cy - y0) };
  };
  e.drag(
    (x, y) => {
      const r = rectTo(x, y);
      if (!shown && (r.w + r.h) * s() < 6) return;
      if (!shown) pv.objLayer.append(ghost), (shown = true);
      Object.assign(ghost.style, { left: `${r.x * s()}px`, top: `${r.y * s()}px`, width: `${r.w * s()}px`, height: `${r.h * s()}px` });
    },
    (x, y) => {
      ghost.remove();
      const r = rectTo(x, y);
      const rect = shown && r.w >= 24 && r.h >= 12 ? r : boxAround(x0, y0, pw, ph);
      finishPlacement(app, pv.page.id, rect);
    },
  );
}

const placeTool: Tool = {
  id: PLACE_TOOL,
  mode: 'certsign',
  label: 'Place certificate signature',
  icon: FileKey,
  cursor: 'crosshair',
  sticky: true,
  hint: 'Drag a box where the signature should appear, or click to place it. Press Return to place it on this page, Esc to cancel.',
  pointerDown(e) {
    placeDrag(e);
    return true;
  },
  keyDown(ev, app) {
    if (ev.key === 'Escape') {
      app.setTool('select');
      return true;
    }
    if (ev.key === 'Enter') {
      const id = app.viewer.currentPageId;
      const page = id ? app.store.page(id) : undefined;
      if (page) finishPlacement(app, page.id, boxAround(page.w / 2, page.h * 0.85, page.w, page.h));
      return true;
    }
  },
  deactivate(app) {
    if (S.placing) cancelPlacement(app);
  },
};

// ------------------------------------------------------------------ signing

async function signCommand(app: App) {
  if (!needDoc(app) || app.busy) return;
  if (app.commandEnabled('remove-password')) {
    await app.ui.dialog({ title: 'Remove the password first', body: h('p', null, ENCRYPTED_MESSAGE), actions: [{ label: 'OK', primary: true }] }).result;
    return;
  }
  const existing = S.panel.reports.length;
  if (existing) {
    const ok = await app.ui.confirmDialog(
      'Sign a signed document?',
      `This PDF already has ${n(existing, 'digital signature', 'digital signatures')}. Signing rewrites the file, so ${existing === 1 ? 'it' : 'they'} will no longer validate. Only your new signature will.`,
      { ok: 'Sign anyway' },
    );
    if (!ok) return;
  }
  if (!(await ensureId(app))) return;
  let choice: SignChoice | 'manage' | null;
  for (;;) {
    choice = await signOptionsDialog(app);
    if (choice !== 'manage') break;
    await openIdManager(app);
    if (!(await ensureId(app))) return;
  }
  if (!choice || !app.store.isOpen) return;
  S.pending = { choice, date: new Date() };
  if (!choice.visible) {
    await runSigningSave(app);
    return;
  }
  // Placing needs the page view (the launcher and Organize hide it).
  if (app.activeMode === 'tools' || app.activeView !== 'pages') app.setMode('fill');
  S.placing = true;
  app.setTool(PLACE_TOOL);
  app.ui.toast(touchText('Drag a box where the signature should appear, or click to place it. Press Esc to cancel.'), { ms: 6000 });
}

async function placementFor(app: App, place: NonNullable<Pending['place']>): Promise<VisiblePlacement | undefined> {
  const page = app.store.page(place.pageId);
  const pageIndex = app.store.pageIndex(place.pageId);
  if (!page || pageIndex < 0) throw new Error('The page chosen for the signature no longer exists.');
  const src = app.store.source(page.src);
  const pp = await getPdfPage(src, page.index);
  return { pageIndex, rect: place.rect, userRotate: page.rotate, view: [...pp.view], srcRotate: pp.rotate, pageSize: { w: page.w, h: page.h } };
}

/** The signed file itself while nothing in it was changed. Undoing every change counts as well. */
function unchangedFile(opts: { purpose: string; pageIds?: string[] }, app: App) {
  if (S.armed || opts.purpose !== 'save' || opts.pageIds) return;
  if (S.original && S.original.state === app.store.checkpoint()) return S.original.bytes;
}

async function postProcess(bytes: Uint8Array, opts: { purpose: string; pageIds?: string[]; onProgress?: (f: number, t?: string) => void }, app: App) {
  const req = S.pending;
  if (!req || !S.armed || opts.purpose !== 'save' || opts.pageIds) return bytes;
  if (S.refused) throw new SignRefusedError(S.refused);
  if (S.failure) throw S.failure;
  opts.onProgress?.(1, 'Signing');
  try {
    const c = req.choice;
    const out = await signPdfBytes(bytes, {
      p12: fromBase64(c.id.p12),
      password: c.password,
      name: c.id.name,
      reason: c.reason,
      location: c.location,
      contactInfo: c.contactInfo,
      signingTime: new Date(),
      visible: req.place ? await placementFor(app, req.place) : undefined,
      signatureLength: c.signatureLength,
    });
    S.signed = { bytes: out, state: app.store.checkpoint() };
    return out;
  } catch (err) {
    if (err instanceof SignRefusedError) S.refused = err.message;
    else S.failure = err instanceof Error ? err : new Error(String(err));
    throw err;
  }
}

async function runSigningSave(app: App) {
  if (!S.pending) return;
  S.armed = true;
  S.signed = null;
  S.refused = null;
  S.failure = null;
  let saved: { name: string; path?: string } | null = null;
  const off = app.on('saved', (p) => (saved = p));
  let ok = false;
  try {
    ok = await app.saveAs();
  } finally {
    off();
    S.armed = false;
    S.pending = null;
    app.viewer?.refreshLayers();
  }
  const refused = S.refused as string | null;
  const signed = S.signed as SignedFile | null;
  S.signed = null;
  S.refused = null;
  S.failure = null;
  if (refused) {
    await app.ui.dialog({ title: 'Can’t sign this PDF', body: h('p', null, refused), actions: [{ label: 'OK', primary: true }] }).result;
    return;
  }
  const info = saved as { name: string; path?: string } | null;
  if (!ok || !signed || !info) {
    // Once it was signed, only saving failed. On an iPad without a share window the signed copy may be downloaded.
    if (!ok) app.ui.toast(signed ? 'The document open here is not signed.' : 'The document was not signed.');
    return;
  }
  // Until the signed file is open, it stands for the document it was made from: saving that again
  // must not replace it with an unsigned one.
  S.original = signed;
  // Reopen the signed file: the editor then shows exactly what was saved, and later edits are
  // made on top of the signed version (and invalidate the signature when saved).
  S.justSigned = { name: info.name, bytes: signed.bytes };
  await app.openFiles([{ name: info.name, bytes: signed.bytes, path: info.path, handle: app.store.fileHandle ?? undefined }], { replace: true });
  // Reopening did not happen (cancelled or failed): still show the user what was saved.
  if (S.justSigned) void onDoc(app, signed.bytes);
}

// ------------------------------------------------------------------ validation

async function onDoc(app: App, saved?: Uint8Array) {
  const token = ++S.docToken;
  S.savedRevision = null;
  if (!saved) S.original = null;
  if (S.pending && !S.armed) {
    S.pending = null;
    if (app.activeTool === PLACE_TOOL) {
      S.placing = false;
      app.setTool('select');
    }
  }
  S.panel = { phase: 'idle', reports: [] };
  refreshPanel(app);
  const src = openedFile(app);
  if (!src) return;
  const bytes = saved ?? src.bytes;
  const fresh = S.justSigned?.bytes === bytes ? S.justSigned : null;
  S.justSigned = null;
  if (!hasSignatures(bytes)) {
    // No signatures to check. Don't retain a second copy of a potentially large document.
    if (saved) S.savedRevision = new Uint8Array();
    S.panel = { phase: 'done', reports: [], lost: !!saved && findSignatures(src.bytes).length > 0 };
    refreshPanel(app);
    return;
  }
  if (!saved) S.original = { bytes, state: app.store.checkpoint() };
  S.savedRevision = saved ?? null;
  S.panel = { phase: 'checking', reports: [] };
  refreshPanel(app);
  let reports;
  try {
    reports = await validateSignatures(bytes);
  } catch (err) {
    if (token !== S.docToken) return;
    S.panel = { phase: 'done', reports: [], error: 'The signatures in this file could not be read.' };
    refreshPanel(app);
    console.warn('[inkpad] signature validation failed', err);
    return;
  }
  if (token !== S.docToken) return;
  S.panel = { phase: 'done', reports };
  refreshPanel(app);
  if (!reports.length) return;
  const show = { label: 'Show', run: () => app.shell?.showRight(PANEL_ID) };
  if (fresh) {
    app.shell?.showRight(PANEL_ID);
    app.ui.toast(`Signed and saved ${fresh.name}. Saving it again or as a copy keeps the signature. Any change invalidates it, so sign again after editing.`, { kind: 'success', ms: 8000 });
    return;
  }
  const k = reports.length;
  const broken = reports.every((r) => r.status === 'changed' || r.status === 'invalid');
  const caution = ` If you change the document and save it, ${k === 1 ? 'the signature' : 'the signatures'} will no longer validate.`;
  app.ui.toast(`This document has ${n(k, 'digital signature', 'digital signatures')}. ${overallSummary(reports)}${broken ? '' : caution}`, { kind: 'warn', ms: 10000, action: show });
}

async function validateCommand(app: App) {
  if (!needDoc(app)) return;
  const src = openedFile(app);
  if (!src) return;
  const token = ++S.docToken;
  const { lost } = S.panel;
  const prog = app.ui.progress('Validating signatures');
  S.panel = { phase: 'checking', reports: [] };
  refreshPanel(app);
  let reports;
  try {
    reports = await validateSignatures(S.savedRevision ?? src.bytes, (d, t) => prog.set(t ? d / t : null, t ? `Signature ${Math.min(d + 1, t)} of ${t}` : undefined));
  } catch (err) {
    if (token !== S.docToken) return;
    S.panel = { phase: 'done', reports: [], error: 'The signatures in this file could not be read.' };
    refreshPanel(app);
    app.reportError('Could not validate the signatures', err);
    return;
  } finally {
    prog.close();
  }
  if (token !== S.docToken) return;
  S.panel = { phase: 'done', reports, lost };
  refreshPanel(app);
  app.shell?.showRight(PANEL_ID);
  const allValid = reports.length > 0 && reports.every((r) => r.status === 'valid');
  const asOpened = app.store.dirty && reports.length ? ' This check excludes unsaved changes.' : '';
  app.ui.toast(`${overallSummary(reports, lost)}${asOpened}`, { kind: !reports.length ? 'info' : allValid ? 'success' : 'warn', ms: 6000 });
}

// ------------------------------------------------------------------ feature

const feature: Feature = {
  id: 'certsign',
  install(app) {
    app.registerCommand({
      id: 'sign-certificate',
      label: 'Sign with Certificate…',
      menu: 'tools',
      icon: FileKey,
      keywords: 'digital signature certificate pki p12 pfx digital id sign',
      run: () => signCommand(app),
    });
    app.registerCommand({
      id: 'validate-signatures',
      label: 'Validate Signatures',
      menu: 'tools',
      icon: ShieldCheck,
      keywords: 'verify check digital signature certificate',
      run: () => validateCommand(app),
    });
    app.registerCommand({
      id: 'certsign-ids',
      label: 'Manage Digital IDs…',
      menu: 'tools',
      icon: IdCard,
      keywords: 'certificate p12 pfx import export create self-signed',
      enabled: () => true,
      run: () => openIdManager(app),
    });

    // "All tools" launcher (ids share the certsign- prefix so the Mac app groups them).
    const sign = (a: App) => void a.run('sign-certificate');
    app.registerTool({ id: 'certsign-sign', mode: 'tools', label: 'Sign with Certificate', icon: FileKey, order: 25, action: (a) => (needDoc(a) ? sign(a) : undefined) });
    app.registerTool({ id: 'certsign-validate', mode: 'tools', label: 'Validate Signatures', icon: ShieldCheck, order: 26, action: (a) => (needDoc(a) ? void a.run('validate-signatures') : undefined) });
    app.registerTool({ id: 'certsign-ids', mode: 'tools', label: 'Digital IDs', icon: IdCard, order: 27, action: (a) => void a.run('certsign-ids') });
    // Fill & Sign and Protect tool strips.
    app.registerTool({
      id: 'certsign-fill-sign',
      mode: 'fill',
      label: 'Certificate',
      icon: FileKey,
      order: 40,
      hint: 'Sign with a digital ID (certificate). Others can check the document was not changed after you signed.',
      action: (a) => (needDoc(a) ? sign(a) : undefined),
    });
    app.registerTool({
      id: 'certsign-protect-sign',
      mode: 'protect',
      label: 'Certificate',
      icon: FileKey,
      order: 40,
      hint: 'Sign with a digital ID (certificate).',
      action: (a) => (needDoc(a) ? sign(a) : undefined),
    });
    app.registerTool({
      id: 'certsign-protect-validate',
      mode: 'protect',
      label: 'Validate',
      icon: ShieldCheck,
      order: 41,
      hint: 'Check the digital signatures in this PDF.',
      action: (a) => (needDoc(a) ? void a.run('validate-signatures') : undefined),
    });
    app.registerTool(placeTool);

    app.registerPanel({
      id: PANEL_ID,
      side: 'right',
      title: 'Signatures',
      icon: ShieldCheck,
      order: 60,
      mount(el) {
        S.panelEl = el;
        refreshPanel(app);
        return () => {
          S.panelEl = null;
        };
      },
      onShow: () => refreshPanel(app),
    });

    // Preview of the pending visible signature (until the save finishes).
    app.registerPageLayer({
      id: 'certsign-pending',
      z: 45,
      render(el, pv) {
        const p = S.pending;
        if (!p?.place || p.place.pageId !== pv.page.id) {
          if (el.firstChild) el.replaceChildren();
          return;
        }
        el.replaceChildren(previewBox(p, pv.scale || app.viewer.scale));
      },
    });

    app.registerExportHook({ id: 'certsign-sign', order: 1000, asIs: unchangedFile, postProcess: (bytes, opts, a) => postProcess(bytes, opts, a) });
    app.on('externalChange', () => (S.original = null));

    app.store.on('doc', () => void onDoc(app));
    app.on('saved', ({ bytes }) => {
      // Saved as it was: the panel shows these very bytes already, or is still checking them.
      const shown = S.savedRevision ?? openedFile(app)?.bytes;
      if (!S.armed && bytes !== shown) void onDoc(app, bytes);
    });
  },
};

export default feature;
