import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import { Bookmarks, type BmNode } from '../src/features/navigate/bookmarks';

describe('navigate: bookmark /Outlines writer', () => {
  it('writes edited bookmarks with page destinations and counts', async () => {
    const pages = [
      { id: 'p1', src: 's', index: 0, rotate: 0, w: 600, h: 800, objs: [] },
      { id: 'p2', src: 's', index: 1, rotate: 0, w: 600, h: 800, objs: [] },
    ];
    const outline: BmNode[] = [
      { id: 'a', title: 'Chapter 1', pageId: 'p1', y: 100, children: [{ id: 'a1', title: 'Section 1.1', pageId: 'p2', children: [] }] },
      { id: 'b', title: 'Résumé', pageId: 'p2', y: 0, children: [] },
    ];
    let hook: any;
    const fakeApp: any = {
      store: { on() {}, pages, page: (id: string) => pages.find((p) => p.id === id), state: { extras: { navigate: { outline } } } },
      registerExportHook: (h: any) => (hook = h),
    };
    const bm = new Bookmarks(fakeApp);
    bm.expanded.add('a');
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]);
    pdf.addPage([600, 800]);
    await hook.finalizeDoc(pdf, { purpose: 'save' });
    const root = pdf.context.lookup(pdf.catalog.get(PDFName.of('Outlines')) as PDFRef) as PDFDict;
    expect((root.get(PDFName.of('Count')) as PDFNumber).asNumber()).toBe(3);
    const first = pdf.context.lookup(root.get(PDFName.of('First')) as PDFRef) as PDFDict;
    expect((first.get(PDFName.of('Title')) as PDFHexString).decodeText()).toBe('Chapter 1');
    expect((first.get(PDFName.of('Count')) as PDFNumber).asNumber()).toBe(1);
    const dest = first.get(PDFName.of('Dest')) as PDFArray;
    expect(dest.get(0)).toBe(pdf.getPage(0).ref);
    expect((dest.get(3) as PDFNumber).asNumber()).toBe(700);
    const second = pdf.context.lookup(first.get(PDFName.of('Next')) as PDFRef) as PDFDict;
    expect((second.get(PDFName.of('Title')) as PDFHexString).decodeText()).toBe('Résumé');
    const bytes = await pdf.save();
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2);
  });
});
