/**
 * Find & Redact: search every page for text, a regular expression or a preset pattern (email, phone,
 * SSN, card numbers with Luhn check, dates, URLs), review the matches grouped by page, and mark the
 * checked ones for redaction (one mark per match, one undo step).
 *
 * Regular expressions the user types run in a worker (regexrun.ts) that Stop and a per-page time
 * budget can terminate, so a catastrophically backtracking pattern cannot freeze the app. Nothing is
 * silently left out: when the match limit stops a search, the page and the status line say so.
 */
import type { App } from '../../core/app';
import type { Rect } from '../../core/types';
import { h } from '../../core/ui';
import { nextFrame } from '../../core/util';
import { buildPageText, snippet } from '../navigate/match';
import { coveredBy, padTextRect } from './geom';
import { collectMatches, compileQuery, PRESETS, preset, scanPage, type CompiledQuery, type SearchMode } from './patterns';
import { createMarks, isRedact } from './redact';
import { RegexCancelled, RegexRunner, RegexTimeout } from './regexrun';

interface Hit {
  pageId: string;
  pageNo: number;
  rects: Rect[];
  text: string;
  before: string;
  after: string;
  on: boolean;
}

const MAX_HITS = 10000;
const MAX_ROWS = 1500;
/** Time budget for a typed regular expression on one page. */
const REGEX_BUDGET_MS = 4000;
/** Raw matches a typed regular expression may return for one page (before skipping marked text). */
const REGEX_MAX_RAW = 100000;
let lastQuery: { mode: SearchMode; text: string; matchCase: boolean; wholeWords: boolean } = { mode: 'text', text: '', matchCase: false, wholeWords: false };

export async function openRedactSearch(app: App) {
  if (!app.store.isOpen) return;
  const mode = h('select', { class: 'ui-input', 'aria-label': 'Search for' },
    h('option', { value: 'text' }, 'Words or phrase'),
    h('option', { value: 'regex' }, 'Regular expression'),
    h('optgroup', { label: 'Patterns' }, PRESETS.map((p) => h('option', { value: p.id }, p.label))),
  );
  mode.value = lastQuery.mode;
  const input = h('input', { class: 'ui-input', type: 'text', value: lastQuery.text, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Text to find' });
  const hint = h('small', { class: 'ui-help' });
  const matchCase = h('input', { type: 'checkbox', checked: lastQuery.matchCase });
  const wholeWords = h('input', { type: 'checkbox', checked: lastQuery.wholeWords });
  const findBtn = h('button', { class: 'ui-btn', type: 'button' }, 'Find');
  const status = h('p', { class: 'protect-status', role: 'status', 'aria-live': 'polite' }, 'Find text to redact on every page.');
  const results = h('div', { class: 'protect-results', role: 'group', 'aria-label': 'Matches' });
  const allToggle = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Select all matches' });
  const allRow = h('label', { class: 'protect-all', hidden: true }, allToggle, h('span', null, 'Select all'));
  const body = h('div', { class: 'ui-form protect-search' },
    h('div', { class: 'protect-search-row' }, h('label', { class: 'ui-field' }, h('span', null, 'Search for'), mode), h('label', { class: 'ui-field protect-grow' }, h('span', null, 'Text'), input), findBtn),
    hint,
    h('div', { class: 'protect-opts' },
      h('label', { class: 'ui-check' }, matchCase, h('span', null, 'Match case')),
      h('label', { class: 'ui-check' }, wholeWords, h('span', null, 'Whole words only')),
    ),
    status,
    allRow,
    results,
  );

  let hits: Hit[] = [];
  const runner = new RegexRunner(REGEX_BUDGET_MS);
  let stopRequested = false;
  let searching = false;
  let stale = true;

  const syncMode = () => {
    const p = preset(mode.value);
    input.disabled = !!p;
    input.placeholder = mode.value === 'regex' ? 'e.g. \\bAcct\\s*#?\\d{6,}\\b' : 'Words or phrase to find';
    hint.textContent = p ? `Finds ${p.label.toLowerCase()} such as ${p.example}.${p.id === 'card' ? ' Only numbers that pass the card checksum (Luhn) are listed.' : ''}` : mode.value === 'regex' ? 'JavaScript regular expression syntax.' : '';
    matchCase.disabled = wholeWords.disabled = !!p;
    stale = true;
  };
  mode.addEventListener('change', syncMode);
  for (const el of [input, matchCase, wholeWords]) {
    el.addEventListener('input', () => (stale = true));
    el.addEventListener('change', () => (stale = true));
  }
  syncMode();

  const d = app.ui.dialog({
    title: 'Find & Redact',
    body,
    width: 620,
    className: 'protect-search-dialog',
    focus: input.disabled ? mode : input,
    actions: [
      { label: 'Cancel', value: 'cancel' },
      {
        label: 'Mark Results',
        primary: true,
        value: 'mark',
        run: () => {
          // Enter in the dialog runs the search first; a second Enter marks the results.
          if (stale || searching) {
            if (!searching) void runFind();
            return false;
          }
          const chosen = hits.filter((x) => x.on);
          if (!chosen.length) {
            status.textContent = hits.length ? 'Select at least one match to mark.' : 'Nothing to mark. Search for something first.';
            return false;
          }
          const made = createMarks(app, chosen.map((x) => ({ pageId: x.pageId, rects: x.rects, text: x.text })), chosen.length === 1 ? 'Mark for redaction' : `Mark ${chosen.length} matches for redaction`);
          const n = made.length;
          if (n) {
            const pages = new Set(chosen.map((x) => x.pageId)).size;
            app.ui.toast(`Marked ${n} match${n === 1 ? '' : 'es'} on ${pages} page${pages === 1 ? '' : 's'} for redaction.`, {
              kind: 'success',
              ms: 7000,
              action: { label: 'Apply…', run: () => void app.run('redact-apply') },
            });
          }
        },
      },
    ],
  });
  const markBtn = d.el.querySelector<HTMLButtonElement>('.ui-dialog-actions .ui-btn-primary');
  input.select();

  function updateMark() {
    const n = hits.filter((x) => x.on).length;
    if (markBtn) markBtn.textContent = stale || !hits.length ? 'Mark Results' : `Mark ${n} Result${n === 1 ? '' : 's'}`;
    allRow.hidden = !hits.length;
    allToggle.checked = n === hits.length && n > 0;
    allToggle.indeterminate = n > 0 && n < hits.length;
  }

  allToggle.addEventListener('change', () => {
    for (const x of hits) x.on = allToggle.checked;
    for (const c of results.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) {
      c.checked = allToggle.checked;
      c.indeterminate = false;
    }
    updateMark();
  });

  function pageGroup(pageNo: number, list: Hit[], incomplete = false) {
    const head = h('input', { type: 'checkbox', checked: true, 'aria-label': `All matches on page ${pageNo}` });
    const rows = list.slice(0, Math.max(0, MAX_ROWS - results.querySelectorAll('.protect-hit').length)).map((x) => {
      const c = h('input', { type: 'checkbox', checked: x.on, 'aria-label': `Mark “${x.text}” on page ${pageNo}` });
      c.addEventListener('change', () => {
        x.on = c.checked;
        const on = list.filter((y) => y.on).length;
        head.checked = on === list.length;
        head.indeterminate = on > 0 && on < list.length;
        updateMark();
      });
      const show = h('button', { class: 'protect-hit-text', type: 'button', title: 'Show on the page' },
        h('span', { class: 'protect-ctx' }, x.before), h('mark', null, x.text), h('span', { class: 'protect-ctx' }, x.after));
      show.addEventListener('click', () => {
        const r = x.rects[0];
        if (r) app.viewer.revealRect(x.pageId, r);
      });
      return h('div', { class: 'protect-hit' }, c, show);
    });
    head.addEventListener('change', () => {
      for (const x of list) x.on = head.checked;
      for (const r of rows) {
        const c = r.querySelector('input')!;
        c.checked = head.checked;
      }
      updateMark();
    });
    const more = list.length > rows.length ? h('p', { class: 'protect-more' }, `…and ${list.length - rows.length} more on this page (included unless you uncheck the page)`) : null;
    const cut = incomplete ? h('p', { class: 'protect-more', role: 'note' }, 'This page has more matches than are listed. Mark these, then search again to find the rest.') : null;
    return h('section', { class: 'protect-page' },
      h('label', { class: 'protect-page-head' }, head, h('span', null, `Page ${pageNo}`), h('span', { class: 'protect-count' }, `${list.length}${incomplete ? '+' : ''} match${list.length === 1 && !incomplete ? '' : 'es'}`)),
      rows, more, cut);
  }

  async function runFind() {
    if (searching) {
      stopRequested = true;
      runner.cancel();
      return;
    }
    const q = compileQuery({ mode: mode.value as SearchMode, text: input.value, matchCase: matchCase.checked, wholeWords: wholeWords.checked });
    if (!q) {
      status.textContent = 'Type the words or pattern to find.';
      input.focus();
      return;
    }
    if ('error' in q) {
      status.textContent = q.error;
      input.focus();
      return;
    }
    lastQuery = { mode: mode.value as SearchMode, text: input.value, matchCase: matchCase.checked, wholeWords: wholeWords.checked };
    searching = true;
    stopRequested = false;
    stale = false;
    hits = [];
    results.replaceChildren();
    findBtn.textContent = 'Stop';
    updateMark();
    const pages = app.store.pages;
    let pagesWithHits = 0;
    let capped = false;
    const summary = () => {
      const n = hits.length;
      return `${n} match${n === 1 ? '' : 'es'} on ${pagesWithHits} page${pagesWithHits === 1 ? '' : 's'}`;
    };
    let i = 0;
    try {
      for (; i < pages.length; i++) {
        if (stopRequested || !d.el.isConnected) break;
        status.textContent = `Searching page ${i + 1} of ${pages.length}…`;
        const res = await searchPage(app, pages[i].id, i + 1, q, MAX_HITS - hits.length, runner);
        if (res.hits.length || res.capped) {
          pagesWithHits++;
          hits.push(...res.hits);
          results.append(pageGroup(i + 1, res.hits, res.capped));
          updateMark();
        }
        if (res.capped || hits.length >= MAX_HITS) {
          capped = true;
          break;
        }
        if (i % 3 === 2) await nextFrame();
      }
      const n = hits.length;
      status.textContent = stopRequested
        ? `Stopped. ${summary()} so far.`
        : capped
          ? `${summary()}. The search stopped at the match limit, so later matches are not listed: mark these, then search again for the rest.`
          : n
            ? `${summary()}. Uncheck any you want to keep.`
            : 'No matches found.';
    } catch (err) {
      if (err instanceof RegexCancelled) status.textContent = `Stopped. ${summary()} so far.`;
      else if (err instanceof RegexTimeout) {
        status.textContent = `The pattern is too slow on page ${i + 1} (over ${Math.round(err.ms / 1000)} seconds), so the search stopped. ${summary()} so far. Try a simpler pattern, for example without nested repeats like (\\w+\\s?)+.`;
      } else status.textContent = `Search failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      searching = false;
      findBtn.textContent = 'Find';
      updateMark();
    }
  }

  findBtn.addEventListener('click', () => void runFind());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && searching) e.preventDefault();
  });

  await d.result;
  stopRequested = true;
  runner.dispose();
}

/**
 * Matches on one page, skipping text already covered by redaction marks (before counting toward
 * `limit`, so searching again after marking reaches the matches a limit cut off).
 */
async function searchPage(app: App, pageId: string, pageNo: number, q: CompiledQuery, limit: number, runner: RegexRunner): Promise<{ hits: Hit[]; capped: boolean }> {
  const page = app.store.page(pageId);
  if (!page) return { hits: [], capped: false };
  const items = await app.getTextItems(pageId);
  if (!items.length) return { hits: [], capped: false };
  const pt = buildPageText(items);
  const existing = page.objs.filter(isRedact).flatMap((o) => o.rects as Rect[]);
  const padded = new WeakMap<object, Rect[]>();
  const keep = (m: { rects: Rect[] }) => {
    const rects = m.rects.map((r) => padTextRect(r, page));
    padded.set(m, rects);
    return !(existing.length && rects.every((r) => coveredBy(r, existing)));
  };
  let res;
  if (q.untrusted) {
    const raw = await runner.run(q.re, pt.text, REGEX_MAX_RAW);
    res = collectMatches(pt, raw.spans, { limit, keep });
    res.capped ||= raw.capped;
  } else res = scanPage(pt, q, { limit, keep });
  const hits = res.matches.map((m): Hit => {
    const sn = snippet(pt.text, m.start, m.end);
    return { pageId, pageNo, rects: padded.get(m) ?? m.rects.map((r) => padTextRect(r, page)), text: pt.text.slice(m.start, m.end).replace(/\s+/g, ' '), before: sn.before, after: sn.after, on: true };
  });
  return { hits, capped: res.capped };
}
