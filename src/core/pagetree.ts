/**
 * Makes the pages of a PDF independent of where they are in it.
 *
 * Pages are the leaves of a tree. The nodes above a page can hold its fonts and images, its size and its rotation. The
 * export takes the pages out of that tree and puts them right below the root, in another order or in another document.
 * There they would lose what the nodes in between had for them. And a page from elsewhere would get what the root has for
 * its own pages, such as a crop box.
 */
import { PDFDict, PDFNull, PDFPageLeaf, type PDFDocument } from 'pdf-lib';
import { N, reader } from './garbage';

/** Write onto each page what it inherits, and take the size and the rotation off the root. */
export function detachPages(pdf: PDFDocument) {
  const { context: ctx } = pdf;
  const { look, dict } = reader(ctx);
  const root = pdf.catalog.Pages();
  const keys = PDFPageLeaf.InheritableEntries.map(N);

  for (const { node: page } of pdf.getPages()) {
    const nodes = new Set<PDFDict>();
    for (let node: PDFDict | undefined = page; node && !nodes.has(node); node = dict(node.get(N('Parent')))) nodes.add(node);
    nodes.add(root); // that is where the page will be, whatever it says now
    for (const key of keys) {
      const [first, ...others] = [...nodes].filter((node) => (look(node.get(key)) ?? PDFNull) !== PDFNull);
      if (!first) continue;
      if (first !== page) {
        // A list of fonts and images becomes an object of its own, so that it is in the file once and not on every page.
        const v = first.get(key);
        if (v instanceof PDFDict) first.set(key, ctx.register(v));
        page.set(key, first.get(key)!);
      }
      // Several nodes can have such a list. If the nearest lacks a kind, such as fonts, pdf.js takes it from the next.
      const list = key === N('Resources') ? dict(page.get(key)) : undefined;
      const more = list ? others.flatMap((node) => dict(node.get(key))?.entries() ?? []).filter(([kind]) => !list.has(kind)) : [];
      if (!list || !more.length) continue;
      const all = list.clone(ctx);
      for (const [kind, v] of more) if (!all.has(kind)) all.set(kind, v);
      page.set(key, all);
    }
  }
  // Its list stays. Preview looks there for each single name that the list of a page lacks.
  for (const key of keys) if (key !== N('Resources')) root.delete(key);
}
