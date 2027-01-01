/**
 * Remove Hidden Information (sanitize) and the protect-clean finalizeDoc hook.
 *
 * The Sanitize command removes comment objects from the document right away (undoable) and stores the
 * chosen options in `extras.protect.sanitize`; every later save then strips document metadata (Info +
 * XMP), attachments, JavaScript and automatic actions, comments and bookmarks in `finalizeDoc`. While they
 * are stored, comments that are already in the files don't show on screen either.
 *
 * pdf-lib writes every object it holds, even ones nothing refers to. So the hook also asks the export to clean up
 * after it (core/leftovers.ts). The same clean-up takes care of redacted pages, whose originals are replaced by images.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFRef } from 'pdf-lib';
import type { App } from '../../core/app';
import type { ExportOptions } from '../../core/export';
import { allAnnotations } from '../../core/pdf';
import { h } from '../../core/ui';
import { isCommentObj, NO_THREAD } from '../comments/model';
import { pageHasApplied } from './redact';

export interface SanitizeOptions {
  metadata: boolean;
  attachments: boolean;
  scripts: boolean;
  comments: boolean;
  bookmarks: boolean;
}

export const SANITIZE_LABELS: Record<keyof SanitizeOptions, { label: string; help: string }> = {
  metadata: { label: 'Metadata', help: 'Title, author, subject, keywords, creator, dates and XMP metadata.' },
  attachments: { label: 'Attached files', help: 'Files embedded in the PDF.' },
  scripts: { label: 'JavaScript and actions', help: 'Scripts, actions that run on open or on events, and form submission.' },
  comments: { label: 'Comments and markups', help: 'Notes, highlights, drawings, stamps and other annotations (links and form fields stay).' },
  bookmarks: { label: 'Bookmarks', help: 'The document outline.' },
};

const N = (s: string) => PDFName.of(s);

export function sanitizeOptions(app: App): SanitizeOptions | null {
  const s = app.store.state.extras?.protect?.sanitize;
  return s && typeof s === 'object' ? (s as SanitizeOptions) : null;
}

// ------------------------------------------------------------------ pdf-lib helpers (pure, tested)

function lookupDict(pdf: PDFDocument, v: PDFObject | undefined): PDFDict | undefined {
  const o = v instanceof PDFRef ? pdf.context.lookup(v) : v;
  return o instanceof PDFDict ? o : undefined;
}
function lookupArray(pdf: PDFDocument, v: PDFObject | undefined): PDFArray | undefined {
  const o = v instanceof PDFRef ? pdf.context.lookup(v) : v;
  return o instanceof PDFArray ? o : undefined;
}

/** What the boxes for comments and attached files take off the pages, by annotation subtype. */
const isComment = (subtype: string) => subtype !== 'Link' && subtype !== 'Widget';
const isAttachment = (subtype: string) => subtype === 'FileAttachment';
const BAD_ACTIONS = new Set(['/JavaScript', '/Launch', '/SubmitForm', '/ImportData', '/Rendition', '/GoToE', '/RichMediaExecute']);

function actionIsBad(pdf: PDFDocument, a: PDFObject | undefined): boolean {
  const d = lookupDict(pdf, a);
  if (!d) return false;
  const s = d.get(N('S'));
  if (s instanceof PDFName && BAD_ACTIONS.has(s.toString())) return true;
  const next = d.get(N('Next'));
  if (!next) return false;
  const arr = lookupArray(pdf, next);
  return arr ? arr.asArray().some((x) => actionIsBad(pdf, x)) : actionIsBad(pdf, next);
}

function annotName(d: PDFDict): string {
  const nm = d.get(N('NM')) as any;
  try {
    return nm && typeof nm.decodeText === 'function' ? String(nm.decodeText()) : '';
  } catch {
    return '';
  }
}

/**
 * Take removed annotations out of the tags of an accessible PDF, which point to them. A tag that held nothing else
 * only keeps its place, because its alternative text can say the same as the comment.
 */
function untag(pdf: PDFDocument, gone: Set<PDFObject>) {
  const place = new Set(['Type', 'S', 'P', 'Pg'].map(N));
  for (const [, tag] of pdf.context.enumerateIndirectObjects()) {
    const k = tag instanceof PDFDict ? tag.get(N('K')) : undefined;
    if (!k) continue;
    const kids = lookupArray(pdf, k)?.asArray() ?? [k];
    const left = kids.filter((v) => !gone.has(lookupDict(pdf, v)?.get(N('Obj')) as PDFObject));
    if (left.length === kids.length) continue;
    const d = tag as PDFDict;
    if (left.length) d.set(N('K'), pdf.context.obj(left));
    else for (const key of d.keys()) if (!place.has(key)) d.delete(key);
  }
}

/**
 * Apply sanitize options to a document (in place). `idsByPage` holds the (safe) ids of the editor's
 * current objects, page by page: annotations written for them (/NM = id, or id-replyId) are kept when
 * comments are removed, so comments added after sanitizing still save like the editor shows them.
 */
export function sanitizePdf(pdf: PDFDocument, o: Partial<SanitizeOptions>, idsByPage: Set<string>[] = []) {
  const cat = pdf.catalog;
  const names = lookupDict(pdf, cat.get(N('Names')));
  const pages = pdf.getPages();
  if (o.metadata) {
    const info = lookupDict(pdf, pdf.context.trailerInfo.Info as PDFObject | undefined);
    if (info) for (const k of info.keys()) info.delete(k);
    cat.delete(N('Metadata'));
    cat.delete(N('PieceInfo'));
    for (const p of pages) {
      p.node.delete(N('Metadata'));
      p.node.delete(N('PieceInfo'));
    }
  }
  if (o.attachments) {
    names?.delete(N('EmbeddedFiles'));
    cat.delete(N('AF'));
    for (const p of pages) p.node.delete(N('AF'));
  }
  if (o.scripts) {
    // The other ones are videos, sounds, icons and slideshows. Only scripts can use those by name.
    for (const key of ['JavaScript', 'Renditions', 'AP', 'AlternatePresentations']) names?.delete(N(key));
    cat.delete(N('OpenAction'));
    cat.delete(N('AA'));
    const acro = lookupDict(pdf, cat.get(N('AcroForm')));
    acro?.delete(N('XFA'));
    const fields = acro ? lookupArray(pdf, acro.get(N('Fields'))) : undefined;
    const stack = fields ? [...fields.asArray()] : [];
    const seen = new Set<PDFObject>();
    while (stack.length) {
      const f = stack.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const d = lookupDict(pdf, f);
      if (!d) continue;
      d.delete(N('AA'));
      if (actionIsBad(pdf, d.get(N('A')))) d.delete(N('A'));
      const kids = lookupArray(pdf, d.get(N('Kids')));
      if (kids) stack.push(...kids.asArray());
    }
    for (const p of pages) p.node.delete(N('AA'));
    cleanOutlineActions(pdf, lookupDict(pdf, cat.get(N('Outlines'))));
  }
  // Every page the file still holds, also those left out of an extract: tags can point to a comment on any of them.
  // And the nodes above the pages, because pdf.js also shows the comments that a page inherits.
  const ids = new Map<PDFDict, Set<string> | undefined>(pages.map((p, i) => [p.node, idsByPage[i]]));
  const held = new Set<PDFDict>(ids.keys());
  for (const [, v] of pdf.context.enumerateIndirectObjects()) if (v instanceof PDFDict && isPageDict(v)) held.add(v);
  const gone = new Set<PDFObject>();
  for (const page of held) {
    const annots = lookupArray(pdf, page.get(N('Annots')));
    if (!annots) continue;
    const keep: PDFObject[] = [];
    const own = new Set<PDFObject>();
    const isOurs = (d: PDFDict) => {
      const nm = annotName(d);
      return !!nm && !!(ids.get(page)?.has(nm) || ids.get(page)?.has(nm.split('-')[0]));
    };
    // Parents first, so popups and replies can follow the comment of ours that they belong to. Links and fields stay
    // as well, but what another app wrote about one goes.
    const list = annots.asArray().map((a) => ({ a, d: lookupDict(pdf, a) }));
    list.sort((x, y) => Number(!!x.d?.get(N('Parent')) || !!x.d?.get(N('IRT'))) - Number(!!y.d?.get(N('Parent')) || !!y.d?.get(N('IRT'))));
    for (const { a, d } of list) {
      if (!d) continue;
      const sub = d.get(N('Subtype'));
      const st = sub instanceof PDFName ? sub.decodeText() : '';
      const parent = d.get(N('Parent')) || d.get(N('IRT'));
      const ours = isOurs(d) || (!!parent && own.has(parent));
      if ((isComment(st) && o.comments && !ours) || (isAttachment(st) && o.attachments)) {
        gone.add(a);
        continue;
      }
      if (o.scripts) {
        d.delete(N('AA'));
        if (actionIsBad(pdf, d.get(N('A')))) d.delete(N('A'));
      }
      keep.push(a);
      if (ours) own.add(a);
    }
    if (keep.length !== annots.size()) {
      if (keep.length) page.set(N('Annots'), pdf.context.obj(keep));
      else page.delete(N('Annots'));
    }
  }
  // Tags point to annotations, and actions can too. Whatever still does must not keep a removed one in the file.
  if (gone.size && cat.has(N('StructTreeRoot'))) untag(pdf, gone);
  for (const a of gone) if (a instanceof PDFRef) pdf.context.delete(a);
  if (o.bookmarks) {
    cat.delete(N('Outlines'));
    const mode = cat.get(N('PageMode'));
    if (mode instanceof PDFName && mode.toString() === '/UseOutlines') cat.set(N('PageMode'), N('UseNone'));
  }
}

/** Drop JavaScript, Launch and other active actions from bookmarks (kept when bookmarks stay). */
function cleanOutlineActions(pdf: PDFDocument, root: PDFDict | undefined) {
  if (!root) return;
  const seen = new Set<PDFObject>();
  const stack: PDFObject[] = [];
  const push = (v: PDFObject | undefined) => {
    if (v && !seen.has(v)) stack.push(v);
  };
  push(root.get(N('First')));
  while (stack.length) {
    const v = stack.pop()!;
    if (seen.has(v)) continue;
    seen.add(v);
    const d = lookupDict(pdf, v);
    if (!d || seen.has(d)) continue;
    seen.add(d);
    d.delete(N('AA'));
    if (actionIsBad(pdf, d.get(N('A')))) d.delete(N('A'));
    push(d.get(N('First')));
    push(d.get(N('Next')));
  }
}

/** A page, or a node above pages. */
const isPageDict = (d: PDFDict) => {
  const t = d.get(N('Type'));
  return t instanceof PDFName && ['/Page', '/Pages'].includes(t.toString());
};

/** Which annotations are gone, by subtype, from the saved file and from the screen. An attached file is a comment too. */
export function removedAnnotations(app: App) {
  const s = sanitizeOptions(app);
  return s?.comments ? isComment : s?.attachments ? isAttachment : undefined;
}

/** beforeExport hook: say which annotations will be gone, for the self-check and for pages saved as images. */
export function announceRemovals(opts: ExportOptions, app: App) {
  opts.removedAnnotations = removedAnnotations(app) ?? opts.removedAnnotations;
}

/** finalizeDoc hook (runs last among document hooks). */
export function finalizeProtect(pdf: PDFDocument, opts: ExportOptions, app: App) {
  const pages = opts.pageIds ? opts.pageIds.map((id) => app.store.page(id)).filter((p): p is NonNullable<typeof p> => !!p) : app.store.pages;
  const redacted = pages.some(pageHasApplied);
  const s = sanitizeOptions(app);
  if (s) {
    sanitizePdf(pdf, s, pages.map((p) => new Set(p.objs.map((o) => o.id.replace(/[^\w.:-]/g, '_')))));
    opts.cleanUp = true;
  }
  if (redacted) {
    // Tagged-PDF structure can carry /ActualText and /Alt copies of redacted text.
    pdf.catalog.delete(N('StructTreeRoot'));
    pdf.catalog.delete(N('MarkInfo'));
  }
}

// ------------------------------------------------------------------ command

interface Found {
  metadata: number;
  attachments: number;
  scripts: number;
  comments: number;
  bookmarks: number;
}

async function scan(app: App): Promise<Partial<Found>> {
  const id = app.store.primarySourceId;
  const found: Partial<Found> = {};
  found.comments = app.store.allObjs().filter((o) => isCommentObj(o, app.registry.objectTypes.get(o.type)?.isComment)).length;
  if (!id) return found;
  const pdf = app.store.source(id).pdf;
  const settle = <T,>(p: Promise<T>) => p.catch(() => null);
  const [meta, att, js, open, outline] = await Promise.all([
    settle(pdf.getMetadata()),
    settle(pdf.getAttachments()),
    settle(pdf.getJSActions()),
    settle(pdf.getOpenAction()),
    settle(pdf.getOutline()),
  ]);
  const info = (meta?.info || {}) as Record<string, unknown>;
  found.metadata = Object.entries(info).filter(([k, v]) => !/^(PDFFormatVersion|Is[A-Z]\w*|Language|EncryptFilterName)$/.test(k) && v !== '' && v !== null && v !== undefined).length + (meta?.metadata ? 1 : 0);
  found.attachments = att ? (att instanceof Map ? att.size : Object.keys(att).length) : 0;
  found.scripts = (js ? (js instanceof Map ? js.size : Object.keys(js).length) : 0) + (open ? 1 : 0);
  const count = (items: any[] | null | undefined): number => (items || []).reduce((n, it) => n + 1 + count(it.items), 0);
  found.bookmarks = count(outline as any[]);
  // Comments that are already in the files, hidden ones too. Their windows and replies don't count on their own.
  for (const src of new Set(app.store.pages.map((p) => p.src))) {
    // How often each page is in the document. What is on a copied page counts again.
    const times = new Map<number, number>();
    for (const p of app.store.pages) if (p.src === src) times.set(p.index, (times.get(p.index) ?? 0) + 1);
    for (const a of (await settle(allAnnotations(app.store.source(src).pdf, [...times.keys()]))) ?? []) {
      if (a.subtype === 'Popup' || a.inReplyTo) continue;
      if (isComment(a.subtype)) found.comments += times.get(a.pageIndex)!;
      if (isAttachment(a.subtype)) found.attachments += times.get(a.pageIndex)!;
    }
  }
  return found;
}

export async function openSanitize(app: App) {
  if (!app.store.isOpen) return;
  const cur = sanitizeOptions(app);
  const found = await scan(app).catch(() => ({}) as Partial<Found>);
  const keys = Object.keys(SANITIZE_LABELS) as (keyof SanitizeOptions)[];
  const boxes = {} as Record<keyof SanitizeOptions, HTMLInputElement>;
  const rows = keys.map((k) => {
    const n = found[k];
    const c = h('input', { type: 'checkbox', checked: cur ? !!cur[k] : true });
    boxes[k] = c;
    const note = n === undefined ? '' : n ? ` · ${n} found` : ' · none found';
    return h('label', { class: 'protect-check' }, c, h('span', null, h('strong', null, SANITIZE_LABELS[k].label), h('span', { class: 'protect-found' }, note), h('small', { class: 'ui-help' }, SANITIZE_LABELS[k].help)));
  });
  const body = h('div', { class: 'ui-form protect-sanitize' },
    h('p', { class: 'ui-intro' }, 'Remove information that is not visible on the pages. Comments disappear from the pages now; everything you choose is stripped from the file each time you save.'),
    rows,
  );
  const d = app.ui.dialog({
    title: 'Remove Hidden Information',
    body,
    width: 480,
    actions: [
      ...(cur ? [{ label: 'Turn Off', value: 'off' }] : []),
      { label: 'Cancel', value: 'cancel' },
      { label: 'Remove', primary: true, danger: true, value: 'ok' },
    ],
  });
  const r = await d.result;
  if (r === 'off') {
    const extras = { ...(app.store.state.extras.protect || {}) };
    delete extras.sanitize;
    app.store.setExtra('protect', Object.keys(extras).length ? extras : undefined, 'Keep hidden information');
    app.ui.toast('Hidden information will be kept when you save.');
    return;
  }
  if (r !== 'ok') return;
  const opts = Object.fromEntries(keys.map((k) => [k, boxes[k].checked])) as unknown as SanitizeOptions;
  if (!keys.some((k) => opts[k])) return;
  const commentIds = opts.comments ? new Set(app.store.allObjs().filter((o) => app.registry.objectTypes.get(o.type)?.isComment).map((o) => o.id)) : new Set<string>();
  app.store.transact('Remove hidden information', (s) => {
    s.extras.protect = { ...(s.extras.protect || {}), sanitize: opts };
    if (commentIds.size) for (const p of s.pages) p.objs = p.objs.filter((o) => !commentIds.has(o.id));
    // What was written about a text box, a white-out or another object goes, and the object stays.
    if (opts.comments) for (const p of s.pages) for (const o of p.objs) if (isCommentObj(o, false)) Object.assign(o, NO_THREAD);
  }, { meta: true, pages: 'all' });
  if (commentIds.size) app.store.select(app.store.selection.filter((id) => !commentIds.has(id)));
  const what = keys.filter((k) => opts[k]).map((k) => SANITIZE_LABELS[k].label.toLowerCase());
  app.ui.toast(`${what.join(', ').replace(/^./, (c) => c.toUpperCase())} will be removed when you save.`, {
    kind: 'success',
    ms: 6000,
    action: { label: 'Save', run: () => void app.run('save') },
  });
}
