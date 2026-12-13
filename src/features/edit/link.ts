/**
 * Links (Shift+L): drag an area, then choose a web address or a page. Saved as real /Link
 * annotations; links to pages get their destination in a finalizeDoc hook, once every output page
 * exists (pages may be reordered or left out of an extract).
 */
import { Link } from 'lucide-static';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFPage, PDFRef, PDFString } from 'pdf-lib';
import type { App } from '../../core/app';
import type { ExportHookEntry, ObjectType, PropSpec, Tool } from '../../core/registry';
import type { Obj, Rect } from '../../core/types';
import { uid } from '../../core/util';
import { dragRect, rectAround } from './drag';

export const LINK_TOOL = 'link';

/** Accept "example.com", "https://…", "mailto:…"; reject script-like schemes. */
export function normalizeUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^(https?|mailto|tel|ftp):/i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return `mailto:${s}`;
  if (/^[^\s]+\.[^\s]{2,}/.test(s)) return `https://${s}`;
  return null;
}

async function askTarget(app: App, o: Partial<Obj> = {}): Promise<{ url?: string; target?: string } | null> {
  const st = app.store;
  const curPage = o.target ? st.pageIndex(o.target) + 1 : 1;
  const v = await app.ui.formDialog({
    title: 'Link',
    fields: [
      { key: 'kind', label: 'Link to', kind: 'radio', value: o.target ? 'page' : 'url', options: [{ value: 'url', label: 'Web address' }, { value: 'page', label: 'Page in this document' }] },
      { key: 'url', label: 'Web address', kind: 'url', value: o.url || '', placeholder: 'https://example.com' },
      { key: 'page', label: 'Page', kind: 'number', value: Math.max(1, curPage), min: 1, max: st.pages.length, step: 1 },
    ],
    ok: 'Save link',
    validate: (x) => {
      if (x.kind === 'page') {
        const n = Number(x.page);
        if (!(n >= 1 && n <= st.pages.length)) return `Enter a page from 1 to ${st.pages.length}.`;
      } else if (!normalizeUrl(String(x.url || ''))) return 'Enter a web address such as https://example.com.';
    },
  });
  if (!v) return null;
  if (v.kind === 'page') return { target: st.pages[Number(v.page) - 1]?.id };
  return { url: normalizeUrl(String(v.url))! };
}

async function editLink(app: App, o: Obj) {
  const t = await askTarget(app, o);
  if (!t) return;
  app.store.updateObj(o.id, { url: t.url, target: t.target }, 'Edit link');
}

const PROPS: PropSpec[] = [{ key: 'url', label: 'Web address', kind: 'text', when: (o) => !o.target }];

// Pending page links per output document (resolved in finalizeDoc).
const pending = new WeakMap<PDFDocument, { ref: PDFRef; page: PDFPage; target: string }[]>();

export const linkType: ObjectType = {
  type: 'link',
  label: 'Link',
  props: PROPS,
  render(o, el, ctx) {
    el.classList.add('edit-link');
    const page = o.target ? ctx.app.store.pageIndex(o.target) + 1 : 0;
    el.title = o.target ? (page > 0 ? `Link to page ${page}` : 'Link to a deleted page') : `Link to ${o.url || '(none)'}`;
  },
  export(o, ctx) {
    const rect = ctx.rectToPdf(o.x, o.y, o.w, o.h);
    if (o.target) {
      const ref = ctx.addAnnotation({ Subtype: 'Link', Rect: rect, Border: [0, 0, 0] });
      const list = pending.get(ctx.out) || [];
      list.push({ ref, page: ctx.pdfPage, target: o.target });
      pending.set(ctx.out, list);
      return;
    }
    const url = normalizeUrl(String(o.url || ''));
    if (!url) return;
    ctx.addAnnotation({ Subtype: 'Link', Rect: rect, Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) } });
  },
  onDoubleClick: (o, _el, ctx) => void editLink(ctx.app, o),
  contextItems: (o, app) => [{ label: 'Edit link…', run: () => void editLink(app, o) }],
  describe: (o) => (o.target ? 'Link to a page' : `Link: ${o.url || ''}`),
};

export const linkExportHook: ExportHookEntry = {
  id: 'edit-links',
  finalizeDoc(pdf, opts, app) {
    const list = pending.get(pdf);
    if (!list?.length) return;
    pending.delete(pdf);
    const ids = (opts.pageIds as string[] | undefined) || app.store.state.pages.map((p) => p.id);
    const pages = pdf.getPages();
    const byId = new Map<string, PDFPage>();
    ids.forEach((id, i) => pages[i] && !byId.has(id) && byId.set(id, pages[i]));
    for (const p of list) {
      const dest = byId.get(p.target);
      const dict = pdf.context.lookup(p.ref);
      if (!(dict instanceof PDFDict)) continue;
      if (dest) {
        const arr = PDFArray.withContext(pdf.context);
        arr.push(dest.ref);
        arr.push(PDFName.of('XYZ'));
        arr.push(PDFNull);
        arr.push(PDFNull);
        arr.push(PDFNull);
        dict.set(PDFName.of('Dest'), arr);
      } else {
        // Target page not in this output: drop the dead link.
        p.page.node.removeAnnot(p.ref);
      }
    }
  },
};

export function linkTool(): Tool {
  return {
    id: LINK_TOOL,
    mode: 'edit',
    label: 'Link',
    icon: Link,
    shortcut: 'Shift+L',
    order: 40,
    cursor: 'crosshair',
    hint: 'Drag over the area that should be clickable, then choose a web address or a page.',
    pointerDown(e) {
      if (e.hit?.type === 'link') return false;
      const { app, page } = e;
      dragRect(e, 'edit-drag-link', (r: Rect, dragged) => {
        const rect = dragged && r.w > 4 && r.h > 4 ? r : rectAround(e.x, e.y, 120, 18, page.w, page.h);
        app.setTool('select');
        void askTarget(app).then((t) => {
          if (!t) return;
          app.store.addObj(page.id, { id: uid('ln'), type: 'link', ...rect, ...t }, { select: true, label: 'Add link' });
        });
      });
      return true;
    },
  };
}
