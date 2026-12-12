/** Small helpers shared by the navigate panels. */
import type { App } from '../../core/app';
import type { Page } from '../../core/types';

/** Scroll `item` into view inside `container` only (never scrolls outer, overflow-hidden ancestors). */
export function keepInView(container: HTMLElement, item: HTMLElement, margin = 8) {
  const c = container.getBoundingClientRect();
  const r = item.getBoundingClientRect();
  if (r.top < c.top + margin) container.scrollTop += r.top - c.top - margin;
  else if (r.bottom > c.bottom - margin) container.scrollTop += r.bottom - c.bottom + margin;
}

/** True when a left panel with this id is currently displayed. */
export function leftPanelVisible(id: string) {
  const p = document.querySelector(`.panel[data-panel="${id}"]`) as HTMLElement | null;
  return !!p && !p.hidden && !!p.closest('.side-left:not([hidden])');
}

/** Page labels (/PageLabels) of the primary source, loaded once per document. */
export class PageLabels {
  private labels: string[] | null = null;
  private srcId: string | null = null;
  private loading: Promise<void> | null = null;

  constructor(private app: App) {
    app.store.on('doc', () => {
      this.labels = null;
      this.srcId = null;
      this.loading = null;
    });
  }

  load(): Promise<void> {
    const st = this.app.store;
    const id = st.primarySourceId;
    if (!id) return Promise.resolve();
    if (this.srcId === id && this.loading) return this.loading;
    this.srcId = id;
    this.loading = st
      .source(id)
      .pdf.getPageLabels()
      .then((l) => {
        if (this.srcId === id) this.labels = l && l.some((s, i) => s && s !== String(i + 1)) ? l : null;
      })
      .catch(() => {
        this.labels = null;
      });
    return this.loading;
  }

  /** Label of a page or null when it has none (or it equals its number). */
  label(page: Page): string | null {
    if (!this.labels || page.src !== this.app.store.primarySourceId) return null;
    const l = this.labels[page.index];
    return l && l !== String(this.app.store.pageIndex(page.id) + 1) ? l : null;
  }

  /** Store page index for a label typed by the user (case-insensitive), or -1. */
  find(text: string): number {
    if (!this.labels) return -1;
    const t = text.trim().toLowerCase();
    return this.app.store.pages.findIndex((p) => this.label(p)?.toLowerCase() === t);
  }
}

/** First store page showing a given page of the primary source (or of `srcId`). */
export function pageForSourceIndex(app: App, index: number, srcId = app.store.primarySourceId): Page | undefined {
  return app.store.pages.find((p) => p.src === srcId && p.index === index);
}
