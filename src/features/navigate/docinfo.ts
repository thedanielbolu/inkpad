/** Document Properties dialog, Go to Page prompt and the Attachments panel. */
import { Download } from 'lucide-static';
import type { App } from '../../core/app';
import { dialog, h, promptDialog, toast } from '../../core/ui';
import { fmtBytes } from '../../core/util';
import { formatPageSize, parsePdfDate } from './match';
import type { PageLabels } from './shared';

export async function goToPage(app: App, labels: PageLabels) {
  await labels.load();
  const st = app.store;
  const n = st.pages.length;
  const cur = app.viewer.currentPageIndex();
  const curLabel = labels.label(st.pages[cur]);
  const value = await promptDialog('Go to page', {
    label: `Page number (1–${n})${curLabel ? ' or label' : ''}`,
    value: curLabel || String(cur + 1),
    ok: 'Go',
  });
  if (value === null) return;
  const t = value.trim();
  if (!t) return;
  let idx = labels.find(t);
  if (idx < 0 && /^\d+$/.test(t)) idx = parseInt(t, 10) - 1;
  if (idx < 0 || idx >= n) {
    toast(`There is no page “${t}”. Enter a number from 1 to ${n}.`, { kind: 'warn' });
    return;
  }
  app.viewer.goToPage(idx);
}

const fmtDate = (v: unknown) => {
  const d = parsePdfDate(v);
  return d ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
};

export async function showProperties(app: App) {
  const st = app.store;
  const src = st.primarySourceId ? st.source(st.primarySourceId) : null;
  let info: Record<string, any> = {};
  if (src) {
    try {
      info = ((await src.pdf.getMetadata()).info || {}) as Record<string, any>;
    } catch {
      /* ignore */
    }
  }
  const meta = st.state.meta;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const initial = {
    title: meta.title ?? str(info.Title),
    author: meta.author ?? str(info.Author),
    subject: meta.subject ?? str(info.Subject),
    keywords: meta.keywords ?? str(info.Keywords),
  };
  const fields: { key: keyof typeof initial; label: string }[] = [
    { key: 'title', label: 'Title' },
    { key: 'author', label: 'Author' },
    { key: 'subject', label: 'Subject' },
    { key: 'keywords', label: 'Keywords' },
  ];
  const inputs = new Map<string, HTMLInputElement>();
  const editable = h('div', { class: 'navigate-props-grid' });
  for (const f of fields) {
    const input = h('input', { class: 'ui-input', type: 'text', value: initial[f.key], spellcheck: f.key !== 'keywords', id: `navigate-prop-${f.key}` });
    if (f.key === 'keywords') input.placeholder = 'Separate with commas';
    inputs.set(f.key, input);
    editable.append(h('label', { for: input.id }, f.label), input);
  }

  const curPage = st.pages[app.viewer.currentPageIndex()] || st.pages[0];
  const rot = curPage && curPage.rotate % 180 !== 0;
  const sizes = new Set(st.pages.map((p) => `${Math.round(p.w)}x${Math.round(p.h)}`));
  const ro: [string, string][] = [
    ['File', st.fileName || 'Untitled'],
    ...(st.filePath ? ([['Location', st.filePath]] as [string, string][]) : []),
    ['File size', src ? fmtBytes(src.bytes.length) : '—'],
    ['Pages', String(st.pages.length)],
    [sizes.size > 1 ? `Page size (page ${st.pageIndex(curPage.id) + 1})` : 'Page size', curPage ? formatPageSize(rot ? curPage.h : curPage.w, rot ? curPage.w : curPage.h) : '—'],
    ['PDF version', info.PDFFormatVersion ? String(info.PDFFormatVersion) : '—'],
    ['Producer', str(info.Producer) || '—'],
    ['Application', str(info.Creator) || meta.creator || '—'],
    ['Created', fmtDate(info.CreationDate) || '—'],
    ['Modified', fmtDate(info.ModDate) || '—'],
    ['Security', src?.encrypted ? 'Encrypted' : 'No security'],
  ];
  if (info.IsLinearized) ro.push(['Fast web view', 'Yes']);
  const dl = h('dl', { class: 'navigate-props-ro' });
  for (const [k, v] of ro) dl.append(h('dt', null, k), h('dd', { title: v }, v));

  const body = h('div', { class: 'navigate-props' },
    h('h3', { class: 'navigate-props-h' }, 'Description'),
    editable,
    h('h3', { class: 'navigate-props-h' }, 'Document'),
    dl,
  );
  const d = dialog({
    title: 'Document Properties',
    body,
    width: 520,
    focus: inputs.get('title'),
    actions: [
      { label: 'Cancel', value: 'cancel' },
      {
        label: 'OK',
        primary: true,
        run: () => {
          const patch: Record<string, string> = {};
          for (const f of fields) {
            const v = inputs.get(f.key)!.value.trim();
            if (v !== initial[f.key].trim()) patch[f.key] = v;
          }
          if (Object.keys(patch).length) st.setMeta(patch);
        },
      },
    ],
  });
  await d.result;
}

/** Left panel listing embedded files with Save buttons. */
export function mountAttachments(el: HTMLElement, app: App) {
  const list = h('div', { class: 'navigate-att' });
  el.append(list);
  let gen = 0;
  const render = async () => {
    const g = ++gen;
    const st = app.store;
    const msg = (t: string) => list.replaceChildren(h('p', { class: 'navigate-empty' }, t));
    if (!st.isOpen || !st.primarySourceId) return msg('Open a document to see its attachments.');
    const src = st.source(st.primarySourceId);
    let atts: Map<string, any> | null = null;
    try {
      const r: any = await src.pdf.getAttachments();
      atts = r instanceof Map ? r : r ? new Map(Object.entries(r)) : null;
    } catch (err) {
      console.warn('[inkpad] attachments failed', err);
    }
    if (g !== gen) return;
    if (!atts || !atts.size) return msg('This document has no attachments.');
    const frag = document.createDocumentFragment();
    for (const [id, a] of atts) {
      const name = String(a.filename || a.rawFilename || id || 'attachment');
      const save = async () => {
        try {
          let bytes: Uint8Array | null = a.content ?? null;
          if (!bytes) bytes = await (src.pdf as any).getAttachmentContent(id);
          if (!bytes) {
            toast('That attachment is empty.', { kind: 'warn' });
            return;
          }
          await app.saveCopy(bytes, name, 'Save attachment');
        } catch (err) {
          app.reportError('Could not save the attachment', err);
        }
      };
      const size = a.content?.length ? fmtBytes(a.content.length) : '';
      frag.append(h('div', { class: 'navigate-att-row' },
        h('div', { class: 'navigate-att-text' },
          h('div', { class: 'navigate-att-name', title: name }, name),
          a.description || size ? h('div', { class: 'navigate-att-desc' }, [a.description, size].filter(Boolean).join(' · ')) : null,
        ),
        h('button', { class: 'ui-btn navigate-att-save', type: 'button', title: `Save ${name}`, 'aria-label': `Save ${name}`, onclick: save, html: Download }),
      ));
    }
    list.replaceChildren(frag);
  };
  app.store.on('doc', () => void render());
  void render();
  return { onShow: () => void render() };
}
