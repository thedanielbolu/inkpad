import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { App } from '../src/core/app';
import { collectGarbage } from '../src/core/garbage';
import { orphanPages, removeLeftovers } from '../src/core/leftovers';
import feature from '../src/features/protect';
import type { Page, TextItem } from '../src/core/types';
import { compileQuery, luhnValid, matchItems, matchString, type CompiledQuery } from '../src/features/protect/patterns';
import { contrastColor, coveredBy, fitOverlay, padTextRect, pixelBox, textWidth1 } from '../src/features/protect/geom';
import { REDACT, paintRedactions, __test } from '../src/features/protect/redact';
import { sanitizePdf } from '../src/features/protect/sanitize';
import { encryptArgs, parseShowEncryption, permsFromFlags, ALL_PERMISSIONS } from '../src/features/protect/qpdf';

const q = (mode: string, text = '', o: { matchCase?: boolean; wholeWords?: boolean } = {}) => {
  const c = compileQuery({ mode: mode as any, text, ...o });
  if (!c || 'error' in c) throw new Error('bad query');
  return c as CompiledQuery;
};

describe('redaction patterns', () => {
  it('validates card numbers with the Luhn check', () => {
    expect(luhnValid('4111 1111 1111 1111')).toBe(true);
    expect(luhnValid('4111-1111-1111-1112')).toBe(false);
    expect(luhnValid('378282246310005')).toBe(true); // Amex
    expect(luhnValid('6011111111111117')).toBe(true);
    expect(luhnValid('0000000000000000')).toBe(false);
    expect(luhnValid('1234')).toBe(false);
    const card = q('card');
    expect(matchString('Visa 4111 1111 1111 1111, bad 4111 1111 1111 1112, amex 3782 822463 10005, id 12345678901234', card)).toEqual(['4111 1111 1111 1111', '3782 822463 10005']);
  });

  it('finds emails, phones, SSNs, dates and URLs', () => {
    expect(matchString('Write to jane.doe+x@mail.example.co.uk or bob@ex.com.', q('email'))).toEqual(['jane.doe+x@mail.example.co.uk', 'bob@ex.com']);
    expect(matchString('Call (555) 123-4567, 555.987.6543 or +44 20 7946 0958; SSN 123-45-6789; ISO 2024-03-14', q('phone'))).toEqual(['(555) 123-4567', '555.987.6543', '+44 20 7946 0958']);
    expect(matchString('SSN 123-45-6789 and 123 45 6789, not 000-12-3456, 666-12-3456, 123-45-67890 or 555-123-4567', q('ssn'))).toEqual(['123-45-6789', '123 45 6789']);
    expect(matchString('Due 03/14/2024, 14.03.24, 2024-03-14, March 14, 2024 and 1st Feb 2023; not 13/13/2024 or v1.2.3', q('date'))).toEqual(['03/14/2024', '14.03.24', '2024-03-14', 'March 14, 2024', '1st Feb 2023']);
    expect(matchString('See https://example.com/a?b=1. Or www.test.org/x, and http://x.io).', q('url'))).toEqual(['https://example.com/a?b=1', 'www.test.org/x', 'http://x.io']);
  });

  it('builds text and regex queries', () => {
    expect(matchString('Acme acme ACME acmes', q('text', 'acme', { wholeWords: true }))).toEqual(['Acme', 'acme', 'ACME']);
    expect(matchString('Acme acme', q('text', 'Acme', { matchCase: true }))).toEqual(['Acme']);
    expect(matchString('Acct #123456 and Acct 99', q('regex', 'Acct\\s*#?\\d{6,}'))).toEqual(['Acct #123456']);
    expect(compileQuery({ mode: 'regex', text: '(' })).toHaveProperty('error');
    expect(compileQuery({ mode: 'text', text: '   ' })).toBeNull();
  });

  it('maps matches to page rects through text items', () => {
    const items: TextItem[] = [
      { str: 'Contact: bob@ex.com now', x: 100, y: 200, w: 160, h: 12, fontSize: 12, angle: 0, origin: 'pdf' },
    ];
    const res = matchItems(items, q('email'));
    expect(res).toHaveLength(1);
    expect(res[0].text).toBe('bob@ex.com');
    const r = res[0].match.rects[0];
    expect(r.x).toBeGreaterThan(140);
    expect(r.x + r.w).toBeLessThan(240);
    expect(r.y).toBe(200);
  });
});

describe('redaction geometry', () => {
  it('fits overlay text into its box and centres it on the caps', () => {
    const r = { x: 10, y: 20, w: 100, h: 20 };
    const fit = fitOverlay('REDACTED', r)!;
    expect(fit.width).toBeLessThanOrEqual(100);
    expect(fit.size).toBeLessThanOrEqual(14);
    expect(fit.cx).toBe(60);
    expect(fit.baseline).toBeGreaterThan(30);
    expect(fit.baseline).toBeLessThan(40);
    expect(fitOverlay('REDACTED', { x: 0, y: 0, w: 6, h: 3 })).toBeNull();
    expect(textWidth1('MMM')).toBeCloseTo(2.499, 2);
  });

  it('pads text boxes, picks contrasting text and snaps to pixels', () => {
    const p = padTextRect({ x: 0.2, y: 10, w: 50, h: 10 }, { w: 100, h: 100 });
    expect(p.x).toBe(0);
    expect(p.y).toBeLessThan(10);
    expect(p.y + p.h).toBeGreaterThan(20);
    expect(contrastColor('#000000')).toBe('#ffffff');
    expect(contrastColor('#ffffff')).toBe('#000000');
    expect(pixelBox({ x: 1.1, y: 1.1, w: 1, h: 1 }, 2.5)).toEqual({ x: 2, y: 2, w: 4, h: 4 });
    expect(coveredBy({ x: 5, y: 5, w: 10, h: 10 }, [{ x: 0, y: 0, w: 12, h: 30 }, { x: 11, y: 0, w: 10, h: 30 }])).toBe(true);
    expect(coveredBy({ x: 5, y: 5, w: 10, h: 10 }, [{ x: 0, y: 0, w: 12, h: 30 }])).toBe(false);
  });
});

describe('protect feature wiring', () => {
  const app = new App();
  for (const [id, order] of [['protect', 50], ['tools', 60]] as const) app.registerMode({ id, label: id, order });
  feature.install(app);
  const reg = app.registry;

  it('registers commands, the Shift+R tool, launcher tools and hooks', () => {
    for (const id of ['redact-search', 'redact-apply', 'protect-password', 'remove-password', 'sanitize']) expect(reg.commands.has(id)).toBe(true);
    const mark = reg.tools.find((t) => t.shortcut === 'Shift+R')!;
    expect(mark.mode).toBe('protect');
    expect(mark.textSelect).toBe(true);
    expect(reg.tools.filter((t) => t.mode === 'tools').length).toBeGreaterThanOrEqual(3);
    expect(reg.tools.filter((t) => t.mode === 'protect' && t.action).length).toBeGreaterThanOrEqual(4);
    expect(reg.objectTypes.has(REDACT)).toBe(true);
    const hooks = Object.fromEntries(reg.exportHooks.map((h) => [h.id, h]));
    // Decryption runs after the forms hook (order 10), which hands on the source with typed values.
    expect(hooks['protect-decrypt'].order).toBeGreaterThan(10);
    expect(hooks['protect-encrypt'].order).toBe(800);
    expect(typeof hooks['protect-redact'].pageMode).toBe('function');
    expect(typeof hooks['protect-redact'].rasterPaint).toBe('function');
    expect(typeof hooks['protect-clean'].finalizeDoc).toBe('function');
  });

  it('rasterises pages with applied redactions and paints them at the raster scale', () => {
    const page: Page = { id: 'p1', src: 's', index: 0, rotate: 0, w: 200, h: 200, objs: [] };
    const hook = reg.exportHooks.find((h) => h.id === 'protect-redact')!;
    page.objs.push({ id: 'r1', type: REDACT, x: 10, y: 10, w: 40, h: 10, rects: [{ x: 10, y: 10, w: 40, h: 10 }], color: '#000000', state: 'marked' });
    expect(hook.pageMode!(page, { purpose: 'save' }, app)).toBeUndefined();
    page.objs[0].state = 'applied';
    expect(hook.pageMode!(page, { purpose: 'print' }, app)).toBe('raster');
    const calls: number[][] = [];
    const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillText() {}, fillRect: (...a: number[]) => calls.push(a) } as any;
    paintRedactions(page, ctx, 2);
    expect(calls).toEqual([[20, 20, 80, 20]]);
  });

  it('renders marks and applied overlays', () => {
    const type = reg.objectTypes.get(REDACT)!;
    const o = { id: 'r2', type: REDACT, x: 10, y: 10, w: 80, h: 20, rects: [{ x: 10, y: 10, w: 80, h: 20 }], color: '#000000', overlayText: 'REDACTED', state: 'applied', text: 'secret' } as any;
    const el = document.createElement('div');
    type.render(o, el, { app, page: {} as any, pv: {} as any, scale: 1, selected: false });
    expect(el.classList.contains('protect-applied')).toBe(true);
    expect(el.querySelectorAll('rect')).toHaveLength(1);
    expect(el.querySelector('text')!.textContent).toBe('REDACTED');
  });

  it('writes marked redactions as /Redact annotations and skips drawing applied ones on raster pages', async () => {
    const pdf = await PDFDocument.create();
    const pg = pdf.addPage([200, 200]);
    const ctxBase = {
      app, out: pdf, pdfPage: pg, index: 0, total: 1, w: 200, h: 200, flatten: false, opts: { purpose: 'save' },
      toPdf: (x: number, y: number) => ({ x, y: 200 - y }),
      rectToPdf: (x: number, y: number, w: number, h: number) => [x, 200 - y - h, x + w, 200 - y],
      pointsToPdf: (pts: number[][]) => pts.flatMap((p) => [p[0], 200 - p[1]]),
      addAnnotation: (d: Record<string, any>) => {
        const ref = pdf.context.register(pdf.context.obj({ Type: 'Annot', ...d }));
        pg.node.addAnnot(ref);
        return ref;
      },
      drawRect: () => { throw new Error('should not draw'); },
    } as any;
    const marked = { id: 'm1', type: REDACT, x: 10, y: 10, w: 40, h: 10, rects: [{ x: 10, y: 10, w: 40, h: 10 }], color: '#000000', overlayText: 'X', state: 'marked', text: 'secret' } as any;
    const page = { id: 'p', objs: [marked] } as any;
    await __test.exportRedact(marked, { ...ctxBase, page, mode: 'vector' });
    const annots = pg.node.Annots()!;
    expect(annots.size()).toBe(1);
    const a = pdf.context.lookup(annots.get(0)) as any;
    expect(a.get(PDFName.of('Subtype')).toString()).toBe('/Redact');
    expect(String(a.get(PDFName.of('Contents'))?.decodeText?.() ?? '')).not.toContain('secret');
    const applied = { ...marked, id: 'a1', state: 'applied' };
    await __test.exportRedact(applied, { ...ctxBase, page: { id: 'p', objs: [applied] }, mode: 'raster', flatten: true });
  });
});

describe('sanitize and clean-up', () => {
  it('strips metadata, scripts, attachments, comments and bookmarks', async () => {
    const pdf = await PDFDocument.create();
    pdf.setTitle('SecretTitle');
    pdf.setAuthor('SecretAuthor');
    const pg = pdf.addPage([200, 200]);
    pdf.catalog.set(PDFName.of('OpenAction'), pdf.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }));
    pdf.catalog.set(PDFName.of('Outlines'), pdf.context.register(pdf.context.obj({ Type: 'Outlines', Count: 0 })));
    await pdf.attach(btoa('SecretAttachment'), 'a.txt', { mimeType: 'text/plain' });
    const note = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 10, 10], Contents: PDFString.of('SecretNote'), NM: PDFString.of('foreign') }));
    const mine = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [0, 0, 10, 10], NM: PDFString.of('obj1') }));
    const link = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10] }));
    pg.node.set(PDFName.of('Annots'), pdf.context.obj([note, mine, link]));
    // Reload so the attachment is a real part of the file (pdf-lib embeds attachments on save).
    const src = await PDFDocument.load(await pdf.save({ useObjectStreams: false }));
    expect(new TextDecoder('latin1').decode(await src.save({ useObjectStreams: false }))).toContain('EmbeddedFiles');
    sanitizePdf(src, { metadata: true, attachments: true, scripts: true, comments: true, bookmarks: true }, new Set(['obj1']));
    collectGarbage(src);
    const bytes = await src.save({ useObjectStreams: false });
    const text = new TextDecoder('latin1').decode(bytes);
    for (const s of ['SecretTitle', 'SecretAuthor', 'app.alert', 'SecretNote', 'EmbeddedFiles']) expect(text).not.toContain(s);
    const back = await PDFDocument.load(bytes);
    const kept = back.getPage(0).node.Annots()!.asArray().map((r) => (back.context.lookup(r) as any).get(PDFName.of('Subtype')).toString());
    expect(kept).toEqual(['/Highlight', '/Link']);
    expect(back.catalog.get(PDFName.of('Outlines'))).toBeUndefined();
  });

  it('drops replaced pages and everything on them', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const p1 = pdf.addPage([200, 200]);
    p1.drawText('TOPSECRET', { x: 10, y: 100, size: 12, font });
    pdf.addPage([200, 200]);
    const saved = await PDFDocument.load(await pdf.save());
    const old = saved.getPage(0);
    const contents = old.node.get(PDFName.of('Contents'))!;
    const before = saved.getPages().map((p) => p.ref);
    saved.removePage(0);
    saved.insertPage(0, [200, 200]);
    expect(orphanPages(saved)).toEqual([before[0]]);
    await removeLeftovers(saved, before, [0, 1]);
    expect(orphanPages(saved)).toEqual([]);
    const again = await PDFDocument.load(await saved.save({ useObjectStreams: false }));
    expect(again.getPageCount()).toBe(2);
    const ref = contents as any;
    expect(again.context.lookup(ref.asArray ? ref.get(0) : ref)).toBeUndefined();
  });
});

describe('qpdf helpers', () => {
  it('maps permissions and builds encryption arguments', () => {
    expect(permsFromFlags(null)).toEqual(ALL_PERMISSIONS);
    const p = permsFromFlags(new Set([0x04, 0x20]));
    expect(p).toMatchObject({ print: 'low', annotate: true, form: true, copy: false, modify: false, assemble: false });
    const args = encryptArgs({ user: 'u', owner: 'o', bits: 256, perms: p });
    expect(args).toEqual(['--encrypt', '--user-password=u', '--owner-password=o', '--bits=256', '--print=low', '--modify-other=n', '--extract=n', '--annotate=y', '--form=y', '--assemble=n', '--']);
    const info = parseShowEncryption(['R = 6', 'P = -2080', 'User password = ', 'Supplied password is owner password', 'extract for any purpose: not allowed', 'print low resolution: allowed', 'print high resolution: not allowed', 'modify document assembly: allowed', 'modify forms: allowed', 'modify annotations: allowed', 'modify other: not allowed', 'file encryption method: AESv3']);
    expect(info).toMatchObject({ encrypted: true, R: 6, method: 'AES-256', ownerMatched: true, userMatched: false, perms: { print: 'low', copy: false, modify: false, assemble: true, form: true, annotate: true } });
    expect(parseShowEncryption(['File is not encrypted']).encrypted).toBe(false);
  });
});
