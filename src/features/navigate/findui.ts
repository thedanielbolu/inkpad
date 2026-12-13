/** Find bar (overlay at the top-right of the stage) and the Search results panel. */
import { CaseSensitive, ChevronDown, ChevronUp, ListTree, WholeWord, X } from 'lucide-static';
import type { App } from '../../core/app';
import { h } from '../../core/ui';
import { debounce } from '../../core/util';
import { snippet } from './match';
import type { SearchController } from './search';
import { keepInView, leftPanelVisible } from './shared';

function statusText(s: SearchController) {
  if (!s.query.trim()) return '';
  const n = s.hits.length;
  if (!n) return s.running ? 'Searching…' : 'No results';
  const cur = s.current >= 0 ? `${s.current + 1} of ${n}` : `${n} found`;
  return s.running ? `${cur}…` : cur;
}

function toggleBtn(icon: string, label: string, on: () => boolean, set: (v: boolean) => void) {
  const b = h('button', { class: 'navigate-fb-btn navigate-fb-toggle', type: 'button', title: label, 'aria-label': label, 'aria-pressed': 'false', html: icon });
  const sync = () => {
    b.setAttribute('aria-pressed', String(on()));
    b.classList.toggle('on', on());
  };
  b.addEventListener('click', () => {
    set(!on());
    sync();
  });
  sync();
  return Object.assign(b, { sync });
}

export class FindBar {
  el: HTMLElement;
  private input: HTMLInputElement;
  private count: HTMLElement;
  private toggles: { sync(): void }[] = [];
  open = false;

  constructor(private app: App, private s: SearchController, private onShowPanel: () => void) {
    this.input = h('input', { class: 'navigate-fb-input', type: 'search', placeholder: 'Find in document', 'aria-label': 'Find in document', spellcheck: false, autocomplete: 'off' });
    this.count = h('span', { class: 'navigate-fb-count', 'aria-live': 'polite' });
    const push = debounce(() => s.set(this.input.value), 160);
    this.input.addEventListener('input', push);
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.input.value.trim() !== s.query.trim()) s.set(this.input.value);
        else if (e.shiftKey) s.prev();
        else s.next();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });
    const mk = (icon: string, label: string, run: () => void) => h('button', { class: 'navigate-fb-btn', type: 'button', title: label, 'aria-label': label, html: icon, onclick: run });
    const caseBtn = toggleBtn(CaseSensitive, 'Match case', () => !!s.opts.matchCase, (v) => s.set(s.query, { ...s.opts, matchCase: v }));
    const wordBtn = toggleBtn(WholeWord, 'Whole words only', () => !!s.opts.wholeWords, (v) => s.set(s.query, { ...s.opts, wholeWords: v }));
    this.toggles = [caseBtn, wordBtn];
    this.el = h('div', { class: 'navigate-findbar', role: 'search', hidden: true },
      this.input,
      this.count,
      h('span', { class: 'navigate-fb-sep' }),
      mk(ChevronUp, 'Previous result (Shift+Enter)', () => s.prev()),
      mk(ChevronDown, 'Next result (Enter)', () => s.next()),
      caseBtn,
      wordBtn,
      mk(ListTree, 'Show all results', () => onShowPanel()),
      mk(X, 'Close (Esc)', () => this.close()),
    );
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });
    s.on('update', () => this.sync());
    s.on('current', () => this.sync());
    app.store.on('doc', () => {
      if (!app.store.isOpen) this.close();
    });
    app.on('view', (v) => {
      if (v !== 'pages') this.close();
    });
  }

  sync() {
    this.count.textContent = statusText(this.s);
    this.el.classList.toggle('navigate-fb-none', !!this.s.query.trim() && !this.s.running && !this.s.hits.length);
    if (document.activeElement !== this.input && this.input.value !== this.s.query) this.input.value = this.s.query;
    this.toggles.forEach((t) => t.sync());
  }

  show(prefill?: string) {
    if (!this.el.isConnected) this.app.shell.stage.append(this.el);
    if (this.app.activeView !== 'pages') this.app.showView('pages');
    this.open = true;
    this.el.hidden = false;
    if (prefill && prefill.trim() && prefill.length < 200) {
      this.input.value = prefill.trim();
      this.s.set(this.input.value);
    } else if (!this.input.value && this.s.query) this.input.value = this.s.query;
    this.sync();
    this.input.focus();
    this.input.select();
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.el.hidden = true;
    if (!leftPanelVisible('search')) this.s.clear();
    if (this.el.contains(document.activeElement)) this.app.viewer?.el.focus();
  }

}

const PAGE_LIMIT = 400;

/** Left panel listing every result with a snippet, grouped by page. */
export function mountSearchPanel(el: HTMLElement, app: App, s: SearchController) {
  const input = h('input', { class: 'ui-input navigate-sp-input', type: 'search', placeholder: 'Search text', 'aria-label': 'Search text', spellcheck: false, autocomplete: 'off' });
  const caseCb = h('input', { type: 'checkbox' });
  const wordCb = h('input', { type: 'checkbox' });
  const status = h('div', { class: 'navigate-sp-status', 'aria-live': 'polite' });
  const list = h('div', { class: 'navigate-sp-list', role: 'listbox', 'aria-label': 'Search results' });
  let limit = PAGE_LIMIT;
  const push = debounce(() => {
    limit = PAGE_LIMIT;
    s.set(input.value, { matchCase: caseCb.checked, wholeWords: wordCb.checked });
  }, 200);
  input.addEventListener('input', push);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      s.set(input.value, { matchCase: caseCb.checked, wholeWords: wordCb.checked });
      if (s.hits.length) e.shiftKey ? s.prev() : s.next();
    }
  });
  const opt = () => s.set(input.value, { matchCase: caseCb.checked, wholeWords: wordCb.checked });
  caseCb.addEventListener('change', opt);
  wordCb.addEventListener('change', opt);
  el.classList.add('navigate-sp');
  el.append(
    h('div', { class: 'navigate-sp-head' },
      input,
      h('div', { class: 'navigate-sp-opts' },
        h('label', { class: 'ui-check' }, caseCb, h('span', null, 'Match case')),
        h('label', { class: 'ui-check' }, wordCb, h('span', null, 'Whole words')),
      ),
      status,
    ),
    list,
  );

  const texts = new Map<string, string>();
  let rendered = '';
  const render = async () => {
    status.textContent = !s.query.trim()
      ? app.store.isOpen ? 'Type to search the document.' : 'Open a document to search it.'
      : s.running
        ? `Searching… page ${s.scanned} of ${s.total} · ${s.hits.length} found`
        : s.hits.length ? `${s.hits.length} result${s.hits.length === 1 ? '' : 's'} on ${new Set(s.hits.map((x) => x.pageId)).size} page${new Set(s.hits.map((x) => x.pageId)).size === 1 ? '' : 's'}` : 'No results.';
    const key = `${s.gen}|${s.query}|${s.opts.matchCase}|${s.opts.wholeWords}|${s.hits.length}|${limit}`;
    if (key === rendered) return markCurrent();
    rendered = key;
    const shown = s.hits.slice(0, limit);
    for (const id of new Set(shown.map((x) => x.pageId))) if (!texts.has(id)) texts.set(id, (await s.pageText(id)).text);
    if (rendered !== key) return;
    const frag = document.createDocumentFragment();
    let lastPage = '';
    shown.forEach((hit, i) => {
      if (hit.pageId !== lastPage) {
        lastPage = hit.pageId;
        const n = app.store.pageIndex(hit.pageId) + 1;
        frag.append(h('div', { class: 'navigate-sp-page' }, `Page ${n}`));
      }
      const sn = snippet(texts.get(hit.pageId) || '', hit.m.start, hit.m.end);
      frag.append(h('button', { class: 'navigate-sp-row', type: 'button', role: 'option', dataset: { i: String(i) }, onclick: () => s.setCurrent(i) },
        sn.before, h('mark', null, sn.match), sn.after));
    });
    if (s.hits.length > limit) {
      frag.append(h('button', { class: 'ui-btn navigate-sp-more', type: 'button', onclick: () => { limit += PAGE_LIMIT; void render(); } }, `Show more (${s.hits.length - limit} left)`));
    }
    list.replaceChildren(frag);
    markCurrent();
  };
  const markCurrent = () => {
    list.querySelectorAll('.navigate-sp-row.on').forEach((r) => {
      r.classList.remove('on');
      r.setAttribute('aria-selected', 'false');
    });
    const row = list.querySelector(`.navigate-sp-row[data-i="${s.current}"]`);
    if (row) {
      row.classList.add('on');
      row.setAttribute('aria-selected', 'true');
      if (list.offsetParent) keepInView(list, row as HTMLElement);
    }
  };
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.key === 'ArrowDown' ? s.next() : s.prev();
    (list.querySelector('.navigate-sp-row.on') as HTMLElement | null)?.focus();
  });
  s.on('update', () => {
    if (document.activeElement !== input && input.value !== s.query) input.value = s.query;
    caseCb.checked = !!s.opts.matchCase;
    wordCb.checked = !!s.opts.wholeWords;
    void render();
  });
  s.on('current', () => markCurrent());
  app.store.on('change', (c) => {
    if (c.structure) texts.clear();
  });
  app.store.on('doc', () => texts.clear());
  void render();
  return {
    focus() {
      if (!input.value && s.query) input.value = s.query;
      input.focus();
      input.select();
    },
  };
}
