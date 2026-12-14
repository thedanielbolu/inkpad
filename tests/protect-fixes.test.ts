/**
 * Regression tests for the protect feature's review fixes (redaction of objects under marks, form
 * fields on redacted pages, bookmark actions, card numbers, search limits, regex worker, protection
 * of every written file, AES-128 passwords).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { App } from '../src/core/app';
import feature from '../src/features/protect';
import type { Obj, Page, TextItem } from '../src/core/types';
import { buildPageText } from '../src/features/navigate/match';
import { compileQuery, matchItems, matchPageText, matchString, scanPage, type CompiledQuery } from '../src/features/protect/patterns';
import { applyRedactions, REDACT, __test as redact } from '../src/features/protect/redact';
import { blankOrphanPages, collectGarbage, pruneRemovedPageFields, sanitizePdf } from '../src/features/protect/sanitize';
import { wantsProtection } from '../src/features/protect/security';
import { encryptArgs, isLegacyPassword, legacyPasswordHex, ALL_PERMISSIONS } from '../src/features/protect/qpdf';
import { RegexCancelled, RegexRunner, RegexTimeout, runRegexSync, __test as rx } from '../src/features/protect/regexrun';

const N = (s: string) => PDFName.of(s);
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

const q = (mode: string, text = '') => {
  const c = compileQuery({ mode: mode as any, text });
  if (!c || 'error' in c) throw new Error('bad query');
  return c as CompiledQuery;
};

// ------------------------------------------------------------------ search

describe('card numbers followed by other numbers', () => {
  it('reports the card when a short number follows it', () => {
    const card = q('card');
    expect(matchString('Card 5500 0000 0000 0004 12 2027', card)).toEqual(['5500 0000 0000 0004']);
    expect(matchString('4111 1111 1111 1111 1,234.56 and 4111 1111 1111 1111 12 2027', card)).toEqual(['4111 1111 1111 1111', '4111 1111 1111 1111']);
    expect(matchString('ref 4111-1111-1111-1111-12', card)).toEqual(['4111-1111-1111-1111']);
    // Still rejected when no prefix passes the checksum.
    expect(matchString('4111 1111 1111 1112 12', card)).toEqual([]);
  });

  it('marks only the card, not the number after it', () => {
    const items: TextItem[] = [{ str: '5500 0000 0000 0004 12 2027', x: 100, y: 200, w: 270, h: 12, fontSize: 12, angle: 0, origin: 'pdf' }];
    const res = matchItems(items, q('card'));
    expect(res.map((r) => r.text)).toEqual(['5500 0000 0000 0004']);
    const r = res[0].match.rects[0];
    expect(r.x + r.w).toBeLessThan(100 + 270 * (22 / 27));
  });
});

describe('match limits', () => {
  const text = Array.from({ length: 2500 }, (_, i) => String(i + 1)).join(' ');
  const pt = buildPageText([{ str: text, x: 0, y: 0, w: 5000, h: 10, fontSize: 10, angle: 0, origin: 'pdf' }]);

  it('no longer stops silently at 2000 matches on a page', () => {
    expect(matchPageText(pt, q('regex', '\\d+'))).toHaveLength(2500);
  });

  it('says when a limit cut a page off, and skips marked text before counting', () => {
    const all = scanPage(pt, q('regex', '\\d+'), { limit: 2500 });
    expect(all).toMatchObject({ capped: false });
    const cut = scanPage(pt, q('regex', '\\d+'), { limit: 100 });
    expect(cut.capped).toBe(true);
    expect(cut.matches).toHaveLength(100);
    // Matches already under a mark do not use up the limit, so searching again reaches the rest.
    const next = scanPage(pt, q('regex', '\\d+'), { limit: 100, keep: (m) => m.start >= cut.matches[99].end });
    expect(next.matches).toHaveLength(100);
    expect(next.matches[0].start).toBeGreaterThan(cut.matches[99].start);
  });
});

describe('typed regular expressions run where they can be stopped', () => {
  class FakeWorker {
    static hang = false;
    static last: FakeWorker | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    terminated = false;
    private scope: any = { postMessage: (data: unknown) => setTimeout(() => !this.terminated && this.onmessage?.({ data })) };
    constructor() {
      new Function('self', rx.WORKER_SOURCE)(this.scope);
      FakeWorker.last = this;
    }
    postMessage(data: unknown) {
      if (!FakeWorker.hang) setTimeout(() => this.scope.onmessage({ data }));
    }
    terminate() {
      this.terminated = true;
    }
  }
  const saved = { create: (URL as any).createObjectURL, revoke: (URL as any).revokeObjectURL };
  beforeEach(() => {
    FakeWorker.hang = false;
    vi.stubGlobal('Worker', FakeWorker);
    (URL as any).createObjectURL = () => 'blob:regex';
    (URL as any).revokeObjectURL = () => {};
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    (URL as any).createObjectURL = saved.create;
    (URL as any).revokeObjectURL = saved.revoke;
  });

  it('marks typed patterns as untrusted, presets and plain text not', () => {
    expect(q('regex', '(\\w+\\s?)+:').untrusted).toBe(true);
    expect(q('text', 'abc').untrusted).toBeFalsy();
    expect(q('card').untrusted).toBeFalsy();
  });

  it('returns the same matches from the worker as on the main thread', async () => {
    const runner = new RegexRunner(1000);
    const re = /\d+/giu;
    const text = 'a 12 b 345 c 6';
    expect(await runner.run(re, text, 10)).toEqual(runRegexSync(re, text, 10));
    expect(await runner.run(re, text, 2)).toEqual({ spans: [[2, 4], [7, 10]], capped: true });
    runner.dispose();
  });

  it('gives up on a page after the time budget and terminates the worker', async () => {
    FakeWorker.hang = true;
    const runner = new RegexRunner(30);
    await expect(runner.run(/(\w+\s?)+:/u, 'The quick brown fox jumps over the lazy dog', 10)).rejects.toBeInstanceOf(RegexTimeout);
    expect(FakeWorker.last!.terminated).toBe(true);
    runner.dispose();
  });

  it('stops a running search at once', async () => {
    FakeWorker.hang = true;
    const runner = new RegexRunner(60000);
    const p = runner.run(/(\w+\s?)+:/u, 'words words words', 10);
    runner.cancel();
    await expect(p).rejects.toBeInstanceOf(RegexCancelled);
    expect(FakeWorker.last!.terminated).toBe(true);
    runner.dispose();
  });
});

// ------------------------------------------------------------------ objects under redactions

function setup() {
  const app = new App();
  for (const [id, order] of [['protect', 50], ['tools', 60]] as const) app.registerMode({ id, label: id, order });
  feature.install(app);
  const asset = app.store.addAsset({ mime: 'image/png', url: 'data:image/png;base64,iVBORw0KGgo=', w: 10, h: 10 } as any);
  const text = (id: string, x: number, y: number, w: number, h: number, t: string, extra: Partial<Obj> = {}): Obj =>
    ({ id, type: 'textbox', x, y, w, h, text: t, family: 'helvetica', size: 10, color: '#000000', align: 'left', lineHeight: 1.2, padding: 0, widthMode: 'auto', ...extra }) as Obj;
  const mark = (id: string, r: { x: number; y: number; w: number; h: number }): Obj => ({ id, type: REDACT, ...r, rects: [r], color: '#000000', state: 'marked' }) as Obj;
  const page: Page = {
    id: 'p1', src: 's1', index: 0, rotate: 0, w: 400, h: 400,
    objs: [
      // A line edited with Edit Text: only the SSN is marked.
      text('te', 10, 10, 200, 12, 'Patient John Smith SSN 123-45-6789', { type: 'textedit', cover: { x: 9, y: 9, w: 202, h: 14 }, coverColor: '#ffffff' }),
      text('tb', 10, 40, 200, 12, 'Text box with 123-45-6789 in it'),
      { id: 'wo', type: 'whiteout', x: 150, y: 60, w: 100, h: 20 } as Obj,
      { id: 'im', type: 'image', asset: asset.id, x: 100, y: 80, w: 100, h: 60, rotation: 0 } as Obj,
      text('small', 160, 42, 20, 8, 'hid'),
      text('far2', 10, 300, 30, 10, 'Under the second mark'),
      mark('m1', { x: 150, y: 5, w: 80, h: 100 }),
      mark('m2', { x: 0, y: 290, w: 60, h: 30 }),
    ],
  };
  app.store.state.pages = [page];
  return { app, asset, text };
}

const ids = (app: App) => app.store.page('p1')!.objs.map((o) => o.id);
const obj = (app: App, id: string) => app.store.page('p1')!.objs.find((o) => o.id === id);

describe('applying redactions deals with objects partly under the marks', () => {
  it('plans: edited text loses its text, images are repainted, white-out stays, the rest goes', () => {
    const { app } = setup();
    const plan = redact.planUnder(app, ['p1'], new Set(['m1']), (o: Obj) => o.type === REDACT && o.state !== 'applied', false);
    expect(plan.blank.map((p) => p.obj.id)).toEqual(['te']);
    expect(plan.burn.map((p) => p.obj.id)).toEqual(['im']);
    expect(plan.remove.map((p) => p.obj.id)).toEqual(['tb']);
    expect(plan.hidden.map((o) => o.id)).toEqual(['small']);
  });

  it('leaves no live text under an applied mark and only applies the chosen marks', async () => {
    const { app, asset } = setup();
    expect(await applyRedactions(app, { confirm: false, ids: ['m1'] })).toBe(true);
    expect(obj(app, 'te')).toMatchObject({ text: '' });
    expect(obj(app, 'te')!.cover).toBeTruthy();
    expect(obj(app, 'tb')).toBeUndefined();
    expect(obj(app, 'small')).toBeUndefined();
    expect(obj(app, 'wo')).toBeTruthy();
    // jsdom cannot redraw images, so the image is removed instead of repainted; never kept as it was.
    const im = obj(app, 'im');
    expect(!im || (im.asset !== asset.id && im.redactBurn === redact.burnSig(im))).toBe(true);
    expect(obj(app, 'm1')).toMatchObject({ state: 'applied' });
    // The mark that stays a proposal keeps what is under it.
    expect(obj(app, 'm2')).toMatchObject({ state: 'marked' });
    expect(obj(app, 'far2')).toBeTruthy();
    const live = app.store.page('p1')!.objs.filter((o) => typeof o.text === 'string').map((o) => o.text).join(' ');
    expect(live).not.toContain('123-45-6789');
  });

  it('keeps the cover of an edited line whose text box is hidden but whose cover reaches past the mark', () => {
    const { app, text } = setup();
    const p = app.store.page('p1')!;
    p.objs = [text('te2', 20, 200, 30, 10, 'secret', { type: 'textedit', cover: { x: 0, y: 198, w: 300, h: 14 } }), { id: 'm3', type: REDACT, x: 10, y: 190, w: 60, h: 30, rects: [{ x: 10, y: 190, w: 60, h: 30 }], color: '#000000', state: 'marked' } as Obj];
    const plan = redact.planUnder(app, ['p1'], undefined, (o: Obj) => o.type === REDACT && o.state !== 'applied', false);
    expect(plan.hidden).toEqual([]);
    expect(plan.blank.map((x) => x.obj.id)).toEqual(['te2']);
  });
});

describe('objects changed under applied redactions before a file is written', () => {
  it('redacts objects moved under an applied redaction, for files only', async () => {
    const { app, text } = setup();
    await applyRedactions(app, { confirm: false, ids: ['m1'] });
    const p = app.store.page('p1')!;
    // A text box below the applied redaction (moved there after applying), partly covered.
    p.objs.unshift(text('late', 140, 20, 40, 10, 'moved secret'));
    await redact.beforeExportRedact({ purpose: 'print' }, app);
    expect(obj(app, 'late')).toBeTruthy();
    await redact.beforeExportRedact({ purpose: 'extract' }, app);
    expect(obj(app, 'late')).toBeUndefined();
    // Nothing left to do: a second export changes nothing.
    const before = JSON.stringify(app.store.page('p1')!.objs);
    await redact.beforeExportRedact({ purpose: 'export' }, app);
    expect(JSON.stringify(app.store.page('p1')!.objs)).toBe(before);
  });

  it('leaves images painted for the redaction alone until they move', async () => {
    const { app, asset } = setup();
    await applyRedactions(app, { confirm: false, ids: ['m1'] });
    const p = app.store.page('p1')!;
    const painted = { id: 'pim', type: 'image', asset: asset.id, x: 200, y: 60, w: 100, h: 60, rotation: 0 } as Obj;
    painted.redactBurn = redact.burnSig(painted);
    p.objs.unshift(painted);
    expect(redact.isInert(painted, true)).toBe(true);
    expect(redact.isInert(painted, false)).toBe(false);
    await redact.beforeExportRedact({ purpose: 'export' }, app);
    expect(obj(app, 'pim')).toBe(painted);
    painted.x += 5;
    expect(redact.isInert(painted, true)).toBe(false);
    await redact.beforeExportRedact({ purpose: 'export' }, app);
    const after = obj(app, 'pim');
    expect(!after || after.redactBurn === redact.burnSig(after)).toBe(true);
    expect(after?.asset === asset.id && after.x === painted.x && !after.redactBurn).toBe(false);
  });
});

describe('Apply This Redaction only hides objects under that mark', () => {
  it('ignores marks outside `only`', () => {
    const page = {
      id: 'p', objs: [
        { id: 'sig', type: 'signature', x: 10, y: 100, w: 40, h: 20 },
        { id: 'a', type: REDACT, x: 0, y: 0, w: 50, h: 20, rects: [{ x: 0, y: 0, w: 50, h: 20 }], state: 'marked' },
        { id: 'b', type: REDACT, x: 0, y: 90, w: 80, h: 40, rects: [{ x: 0, y: 90, w: 80, h: 40 }], state: 'marked' },
      ],
    } as any;
    expect(redact.hiddenUnderMarks(page).map((o: Obj) => o.id)).toEqual(['sig']);
    expect(redact.hiddenUnderMarks(page, new Set(['a']))).toEqual([]);
    expect(redact.hiddenUnderMarks(page, new Set(['b'])).map((o: Obj) => o.id)).toEqual(['sig']);
  });
});

// ------------------------------------------------------------------ PDF clean-up

describe('form fields on redacted pages', () => {
  it('removes fields whose widgets lack /P when their page was replaced', async () => {
    const pdf = await PDFDocument.create();
    const p1 = pdf.addPage([200, 200]);
    const p2 = pdf.addPage([200, 200]);
    const ctx = pdf.context;
    const widget = (extra: Record<string, any>) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [10, 10, 100, 30], ...extra }));
    // Merged field/widget without /P on page 1 (the page that gets redacted).
    const ssn = widget({ FT: 'Tx', T: PDFString.of('SSN'), V: PDFString.of('123-45-6789') });
    // Field with widget kids (no /P): one on page 1, one on page 2 -> the field stays.
    const both = ctx.register(ctx.obj({ FT: 'Tx', T: PDFString.of('Both'), V: PDFString.of('BothValue') }));
    const k1 = widget({ Parent: both });
    const k2 = widget({ Parent: both });
    (ctx.lookup(both) as PDFDict).set(N('Kids'), ctx.obj([k1, k2]));
    // Field only on page 2 and one on no page at all: kept.
    const name = widget({ FT: 'Tx', T: PDFString.of('Name'), V: PDFString.of('AnnValue') });
    const loose = ctx.register(ctx.obj({ FT: 'Tx', T: PDFString.of('Loose'), V: PDFString.of('LooseValue') }));
    p1.node.set(N('Annots'), ctx.obj([ssn, k1]));
    p2.node.set(N('Annots'), ctx.obj([k2, name]));
    pdf.catalog.set(N('AcroForm'), ctx.obj({ Fields: [ssn, both, name, loose], CO: [ssn, name] }));

    const doc = await PDFDocument.load(await pdf.save({ useObjectStreams: false }));
    expect(pruneRemovedPageFields(doc)).toBe(0); // nothing replaced yet
    // What the export does for a redacted page: the original leaves the tree, an image page replaces it.
    doc.removePage(0);
    doc.insertPage(0, [200, 200]);
    expect(pruneRemovedPageFields(doc)).toBeGreaterThanOrEqual(2); // SSN and the page-1 kid of Both
    blankOrphanPages(doc);
    collectGarbage(doc);
    const bytes = await doc.save({ useObjectStreams: false });
    const text = latin1(bytes);
    expect(text).not.toContain('123-45-6789');
    for (const s of ['BothValue', 'AnnValue', 'LooseValue']) expect(text).toContain(s);
    const back = await PDFDocument.load(bytes);
    const acro = back.context.lookup(back.catalog.get(N('AcroForm'))) as PDFDict;
    const fields = back.context.lookup(acro.get(N('Fields'))) as PDFArray;
    const names = fields.asArray().map((r) => (back.context.lookup(r) as PDFDict).get(N('T'))!.toString());
    expect(names).toEqual(['(Both)', '(Name)', '(Loose)']);
    const kids = back.context.lookup((back.context.lookup(fields.get(0)) as PDFDict).get(N('Kids'))) as PDFArray;
    expect(kids.size()).toBe(1);
    const co = back.context.lookup(acro.get(N('CO'))) as PDFArray;
    expect(co.size()).toBe(1);
  });
});

describe('bookmark actions', () => {
  it('removes JavaScript and Launch actions from bookmarks that are kept', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 200]);
    const ctx = pdf.context;
    const outlines = ctx.register(ctx.obj({ Type: 'Outlines' }));
    const run = ctx.register(ctx.obj({ Title: PDFString.of('Run'), Parent: outlines, A: { S: 'JavaScript', JS: PDFString.of('app.alert(42)') } }));
    const launch = ctx.register(ctx.obj({ Title: PDFString.of('Launch'), Parent: run, A: { S: 'Launch', F: PDFString.of('calc.exe') } }));
    const web = ctx.register(ctx.obj({ Title: PDFString.of('Web'), Parent: outlines, A: { S: 'URI', URI: PDFString.of('https://example.com/') } }));
    const get = (r: any) => ctx.lookup(r) as PDFDict;
    get(run).set(N('First'), launch);
    get(run).set(N('Next'), web);
    get(web).set(N('Next'), run); // malformed: a cycle must not hang the walk
    get(outlines).set(N('First'), run);
    get(outlines).set(N('Last'), web);
    pdf.catalog.set(N('Outlines'), outlines);
    sanitizePdf(pdf, { scripts: true, bookmarks: false });
    collectGarbage(pdf);
    expect(get(run).get(N('A'))).toBeUndefined();
    expect(get(launch).get(N('A'))).toBeUndefined();
    expect(get(web).get(N('A'))).toBeDefined();
    expect(pdf.catalog.get(N('Outlines'))).toBeDefined();
    const text = latin1(await pdf.save({ useObjectStreams: false }));
    expect(text).not.toContain('app.alert(42)');
    expect(text).not.toContain('calc.exe');
    expect(text).toContain('https://example.com/');
  });
});

// ------------------------------------------------------------------ password protection

describe('password protection of written files', () => {
  it('protects saved, extracted and exported files unless the caller opts out; print and preview never', () => {
    for (const purpose of ['save', 'extract', 'export'] as const) {
      expect(wantsProtection({ purpose })).toBe(true);
      expect(wantsProtection({ purpose, protect: false })).toBe(false);
      expect(wantsProtection({ purpose, protect: true })).toBe(true);
    }
    for (const purpose of ['print', 'preview'] as const) {
      expect(wantsProtection({ purpose })).toBe(false);
      expect(wantsProtection({ purpose, protect: true })).toBe(false);
    }
  });

  it('only allows AES-128 passwords every reader encodes the same way, and passes them as bytes', () => {
    expect(isLegacyPassword('Müller-Lüdenscheid!')).toBe(true);
    expect(isLegacyPassword('пароль')).toBe(false);
    expect(isLegacyPassword('密码')).toBe(false);
    expect(isLegacyPassword('é€ü')).toBe(false);
    expect(legacyPasswordHex('Mü')).toBe('4dfc');
    const a128 = encryptArgs({ user: 'Müller', owner: 'owner', bits: 128, perms: ALL_PERMISSIONS });
    expect(a128).toContain('--password-mode=hex-bytes');
    expect(a128).toContain(`--user-password=${legacyPasswordHex('Müller')}`);
    expect(a128).toContain(`--owner-password=${legacyPasswordHex('owner')}`);
    // AES-256 passwords are UTF-8 (qpdf's default) and ASCII AES-128 ones stay as typed.
    expect(encryptArgs({ user: 'Müller', owner: 'o', bits: 256, perms: ALL_PERMISSIONS })).toContain('--user-password=Müller');
    expect(encryptArgs({ user: 'plain', owner: 'o', bits: 128, perms: ALL_PERMISSIONS })).not.toContain('--password-mode=hex-bytes');
  });
});
