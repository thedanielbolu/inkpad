/**
 * Remove Hidden Information (sanitize) and the protect-clean finalizeDoc hook.
 *
 * The Sanitize command removes comment objects from the document right away (undoable) and stores the
 * chosen options in `extras.protect.sanitize`; every later save then strips document metadata (Info +
 * XMP), attachments, JavaScript and automatic actions, comments and bookmarks in `finalizeDoc`.
 *
 * Because pdf-lib writes every object it holds, even ones nothing refers to, the same hook also
 * blanks original pages that were replaced (redacted pages are re-created as images) and deletes all
 * unreachable objects, so removed content does not linger in the file.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFRef, PDFStream } from 'pdf-lib';
import type { App } from '../../core/app';
import type { ExportOptions } from '../../core/export';
import { getPdfPage } from '../../core/pdf';
import { h } from '../../core/ui';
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
 * Apply sanitize options to a document (in place). `keepNames` holds the (safe) ids of the editor's
 * current objects: annotations written for them (/NM = id, or id-replyId) are kept when comments are
 * removed, so comments added after sanitizing still save like the editor shows them.
 */
export function sanitizePdf(pdf: PDFDocument, o: Partial<SanitizeOptions>, keepNames: Set<string> = new Set()) {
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
    names?.delete(N('JavaScript'));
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
  const held = new Set<PDFDict>(pages.map((p) => p.node));
  for (const [, v] of pdf.context.enumerateIndirectObjects()) if (v instanceof PDFDict && isPageDict(v)) held.add(v);
  const gone = new Set<PDFObject>();
  for (const page of held) {
    const annots = lookupArray(pdf, page.get(N('Annots')));
    if (!annots) continue;
    const keep: PDFObject[] = [];
    const kept = new Set<PDFObject>();
    const isOurs = (d: PDFDict) => {
      const nm = annotName(d);
      return !!nm && (keepNames.has(nm) || keepNames.has(nm.split('-')[0]));
    };
    // Parents first, so popups and replies can follow the annotation they belong to.
    const list = annots.asArray().map((a) => ({ a, d: lookupDict(pdf, a) }));
    list.sort((x, y) => Number(!!x.d?.get(N('Parent')) || !!x.d?.get(N('IRT'))) - Number(!!y.d?.get(N('Parent')) || !!y.d?.get(N('IRT'))));
    for (const { a, d } of list) {
      if (!d) continue;
      const sub = d.get(N('Subtype'));
      const st = sub instanceof PDFName ? sub.decodeText() : '';
      const parent = d.get(N('Parent')) || d.get(N('IRT'));
      const ours = isOurs(d) || (!!parent && kept.has(parent));
      if ((isComment(st) && o.comments && !ours) || (isAttachment(st) && o.attachments)) {
        gone.add(a);
        continue;
      }
      if (o.scripts) {
        d.delete(N('AA'));
        if (actionIsBad(pdf, d.get(N('A')))) d.delete(N('A'));
      }
      keep.push(a);
      kept.add(a);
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

const isPageDict = (d: PDFDict) => {
  const t = d.get(N('Type'));
  return t instanceof PDFName && t.toString() === '/Page';
};

/**
 * Remove form fields whose widgets sat only on pages that are no longer in the page tree (redacted
 * pages are re-created as images, so their fields would otherwise keep their values in /AcroForm).
 * Unlike /P-based pruning this also catches widgets without /P: a widget counts as gone when it is in
 * no live page's /Annots and either a removed page listed it or its /P names a removed page. Fields
 * that were never on any page are left alone. Run it before blankOrphanPages (which clears /Annots).
 */
export function pruneRemovedPageFields(pdf: PDFDocument): number {
  const acro = lookupDict(pdf, pdf.catalog.get(N('AcroForm')));
  const fields = acro ? lookupArray(pdf, acro.get(N('Fields'))) : undefined;
  if (!acro || !fields) return 0;
  const livePages = new Set<PDFObject>(pdf.getPages().map((p) => p.ref));
  const annotsOf = (d: PDFDict) => lookupArray(pdf, d.get(N('Annots')))?.asArray() ?? [];
  const liveAnnots = new Set<PDFObject>();
  for (const p of pdf.getPages()) for (const a of annotsOf(p.node)) liveAnnots.add(a);
  const removedPages = new Set<PDFObject>();
  const removedAnnots = new Set<PDFObject>();
  for (const [ref, obj] of pdf.context.enumerateIndirectObjects()) {
    if (livePages.has(ref) || !(obj instanceof PDFDict) || !isPageDict(obj)) continue;
    removedPages.add(ref);
    for (const a of annotsOf(obj)) removedAnnots.add(a);
  }
  if (!removedPages.size) return 0;
  const gone = (v: PDFObject, d: PDFDict) => {
    if (liveAnnots.has(v) || liveAnnots.has(d)) return false;
    const p = d.get(N('P'));
    return removedAnnots.has(v) || removedAnnots.has(d) || (!!p && removedPages.has(p));
  };
  const dropped = new Set<PDFObject>();
  const seen = new Set<PDFObject>();
  /** Prune a /Fields or /Kids array; true when it had entries and all of them went. */
  const prune = (arr: PDFArray): boolean => {
    const items = arr.asArray();
    if (!items.length) return false;
    for (let i = items.length - 1; i >= 0; i--) {
      const v = items[i];
      const d = lookupDict(pdf, v);
      if (!d || seen.has(v)) continue;
      seen.add(v);
      const kids = lookupArray(pdf, d.get(N('Kids')));
      const remove = kids && kids.size() ? prune(kids) : gone(v, d);
      if (remove) {
        arr.remove(i);
        dropped.add(v);
      }
    }
    return arr.size() === 0;
  };
  prune(fields);
  if (!dropped.size) return 0;
  const co = lookupArray(pdf, acro.get(N('CO')));
  if (co) for (let i = co.size() - 1; i >= 0; i--) if (dropped.has(co.get(i))) co.remove(i);
  return dropped.size;
}

/** Empty every /Page object that is no longer in the page tree (e.g. originals replaced by redacted images). */
export function blankOrphanPages(pdf: PDFDocument): number {
  const live = new Set(pdf.getPages().map((p) => p.ref));
  let n = 0;
  for (const [ref, obj] of pdf.context.enumerateIndirectObjects()) {
    if (live.has(ref) || !(obj instanceof PDFDict)) continue;
    const type = obj.get(N('Type'));
    if (!(type instanceof PDFName) || type.toString() !== '/Page') continue;
    for (const k of ['Contents', 'Resources', 'Annots', 'Thumb', 'Metadata', 'PieceInfo', 'B', 'StructParents', 'AA', 'AF']) obj.delete(N(k));
    obj.set(N('Resources'), pdf.context.obj({}));
    n++;
  }
  return n;
}

/** Delete every indirect object that cannot be reached from the trailer. Returns how many were removed. */
export function collectGarbage(pdf: PDFDocument): number {
  const ctx = pdf.context;
  const reached = new Set<PDFRef>();
  const stack: PDFObject[] = [];
  const t = ctx.trailerInfo as Record<string, any>;
  for (const k of ['Root', 'Info', 'Encrypt', 'ID']) if (t[k]) stack.push(t[k]);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      if (reached.has(o)) continue;
      reached.add(o);
      const v = ctx.lookup(o);
      if (v) stack.push(v);
    } else if (o instanceof PDFDict) {
      for (const v of o.values()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) stack.push(v);
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!reached.has(ref)) {
      ctx.delete(ref);
      removed++;
    }
  }
  return removed;
}

/** beforeExport hook: say which annotations will be gone, for the self-check and for pages saved as images. */
export function announceRemovals(opts: ExportOptions, app: App) {
  const s = sanitizeOptions(app);
  if (s?.comments || s?.attachments) opts.removedAnnotations = (subtype) => (s.comments && isComment(subtype)) || (s.attachments && isAttachment(subtype));
}

/** finalizeDoc hook (runs last among document hooks). */
export function finalizeProtect(pdf: PDFDocument, opts: ExportOptions, app: App) {
  const pages = opts.pageIds ? opts.pageIds.map((id) => app.store.page(id)).filter((p): p is NonNullable<typeof p> => !!p) : app.store.pages;
  const redacted = pages.some(pageHasApplied);
  const s = sanitizeOptions(app);
  if (s) sanitizePdf(pdf, s, new Set(app.store.allObjs().map((o) => o.id.replace(/[^\w.:-]/g, '_'))));
  if (redacted) {
    // Tagged-PDF structure can carry /ActualText and /Alt copies of redacted text.
    pdf.catalog.delete(N('StructTreeRoot'));
    pdf.catalog.delete(N('MarkInfo'));
  }
  if (redacted || s) {
    pruneRemovedPageFields(pdf);
    blankOrphanPages(pdf);
    collectGarbage(pdf);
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
  found.comments = app.store.allObjs().filter((o) => app.registry.objectTypes.get(o.type)?.isComment).length;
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
  const pages = await Promise.all(app.store.pages.map((p) => settle(getPdfPage(app.store.source(p.src), p.index).then((pg) => pg.getAnnotations({ intent: 'any' })))));
  const inFiles = pages.flatMap((a) => a ?? []).filter((a) => a.subtype !== 'Popup' && !a.inReplyTo);
  found.comments += inFiles.filter((a) => isComment(a.subtype)).length;
  found.attachments += inFiles.filter((a) => isAttachment(a.subtype)).length;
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
    h('p', { class: 'ui-intro' }, 'Remove information that is not visible on the pages. Comments added since you opened the file are removed now; everything else is stripped each time you save.'),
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
  }, { meta: true, pages: 'all' });
  if (commentIds.size) app.store.select(app.store.selection.filter((id) => !commentIds.has(id)));
  const what = keys.filter((k) => opts[k]).map((k) => SANITIZE_LABELS[k].label.toLowerCase());
  app.ui.toast(`${what.join(', ').replace(/^./, (c) => c.toUpperCase())} will be removed when you save.`, {
    kind: 'success',
    ms: 6000,
    action: { label: 'Save', run: () => void app.run('save') },
  });
}
