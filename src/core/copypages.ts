/**
 * Copies pages into a document so that the links between them still work.
 *
 * pdf-lib's own copyPages() copies whatever a page leads to. If that is another page, it is copied for the link alone and
 * never gets into the page tree. So the link leads to a page that no viewer shows, and the file has that page twice. Links
 * can also lead to a name, which only the document they come from knows.
 *
 * Here everything that leads to a page leads to the copy that is shown, and links say themselves which page that is.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFNumber, PDFPage, PDFPageLeaf, PDFRef, PDFStream, type PDFObject } from 'pdf-lib';
import { N, is, isText, latin1, reader, type Value } from './garbage';
import { placesIn } from './leftovers';

/**
 * Copy pages of `from`, given by their index, into `to`. The caller puts them into the page tree. If both are the same
 * document, `own` has the pages that stay in it themselves. `images` has the pages of `to` that show an image instead of a
 * page of `from`, by the index of that page.
 *
 * A page can be copied several times. The links on its second copy lead to the second copy of another page, if there is
 * one. Links to pages that aren't in the file are left out. So is what is on those pages. What still mentions them leads
 * to an empty page that is not in the page tree, where `removeLeftovers` finds it.
 */
export function copyPages(to: PDFDocument, from: PDFDocument, indices: number[], own = new Set<number>(), images = new Map<number, PDFRef>()): PDFPage[] {
  const { look, dict, list } = reader(from.context);
  const pages = from.getPages();
  const indexOf = new Map<PDFObject, number>(pages.map((p, i) => [p.ref, i]));

  // Every round copies a page once.
  const rounds = [new Map<number, PDFRef>()];
  const refs = indices.map((i) => {
    let round = rounds.find((r) => !r.has(i));
    if (!round) rounds.push((round = new Map()));
    const ref = to.context.nextRef();
    round.set(i, ref);
    return ref;
  });
  const stays = (i: number) => own.has(i) || rounds[0].has(i);

  /** What is on the pages that don't stay, and form fields that are only there. */
  const behind = new Set<PDFObject>();
  const on = (i: number) => list(pages[i].node.get(N('Annots')));
  const shown = new Set(pages.flatMap((_, i) => (stays(i) ? on(i) : [])));
  const leaveBehind = (v: PDFObject) => {
    if (shown.has(v) || behind.has(v)) return;
    behind.add(v);
    const parent = dict(v)?.get(N('Parent'));
    if (parent && list(dict(parent)?.get(N('Kids'))).every((kid) => behind.has(kid))) leaveBehind(parent);
  };
  pages.forEach((_, i) => stays(i) || on(i).forEach(leaveBehind));

  let names: Map<string, PDFObject> | undefined;
  /** The page that a destination leads to, and how it shows it. Undefined if that page isn't in the file. */
  const find = (v: Value): { page: number; how: PDFObject[] } | undefined => {
    let o = look(v);
    if (isText(o) || o instanceof PDFName) o = look((names ??= placesIn(from)).get(latin1(o.asBytes())));
    if (o instanceof PDFDict) o = look(o.get(N('D')) ?? o.get(N('SD')));
    if (!(o instanceof PDFArray) || !o.size()) return undefined;
    // It starts with the page, its number, or a tag that is on it.
    const [first, ...how] = o.asArray();
    const page = first instanceof PDFNumber ? first.asNumber() : indexOf.get(dict(first)?.get(N('Pg')) ?? first);
    return page !== undefined && (stays(page) || images.has(page)) ? { page, how } : undefined;
  };
  const jump = (action: PDFDict) => find(action.get(N('D'))) ?? find(action.get(N('SD')));

  /** True for a jump to a page that isn't in the file, and for a link that does nothing else. */
  const leadsNowhere = (v: Value): boolean => {
    const d = dict(v);
    if (!d) return false;
    if (is(d, 'S', 'GoTo')) return !jump(d);
    if (!is(d, 'Subtype', 'Link') || d.has(N('AP'))) return false;
    return d.has(N('A')) ? leadsNowhere(d.get(N('A'))) : d.has(N('Dest')) && !find(d.get(N('Dest')));
  };

  let empty: PDFRef | undefined;
  const missing = () => (empty ??= to.context.register(to.context.obj({ Type: 'Page' })));

  for (const round of rounds) {
    /** Where a page is in the file, seen from the pages of this round. */
    const at = (i: number) => round.get(i) ?? (own.has(i) ? pages[i].ref : rounds[0].get(i));
    const copies = new Map<PDFObject, PDFObject>();
    pages.forEach(({ ref }, i) => copies.set(ref, at(i) ?? missing()));
    for (const v of behind) copies.set(v, missing());
    const todo: [PDFRef, PDFObject][] = [...round].map(([i, ref]) => [ref, pages[i].node]);

    const copy = (v: PDFObject): PDFObject => {
      if (v instanceof PDFRef) {
        let ref = copies.get(v);
        if (!ref) {
          const o = from.context.lookup(v);
          // A page that is not in the page tree of `from` isn't shown there either.
          if (!o || o instanceof PDFPageLeaf) ref = PDFNull;
          else todo.push([(ref = to.context.nextRef()), o]);
          copies.set(v, ref);
        }
        return ref;
      }
      if (v instanceof PDFArray) return to.context.obj(v.asArray().filter((x) => !leadsNowhere(x)).map(copy));
      const o = v.clone(to.context);
      const [d, was] = o instanceof PDFStream ? [o.dict, (v as PDFStream).dict] : [o, v];
      if (!(d instanceof PDFDict && was instanceof PDFDict)) return o;

      if (was instanceof PDFPageLeaf) {
        for (const key of PDFPageLeaf.InheritableEntries.map(N)) {
          const inherited = was.getInheritableAttribute(key);
          if (inherited) d.set(key, inherited);
        }
        d.delete(N('Parent'));
      }
      const isJump = is(was, 'S', 'GoTo');
      const target = isJump ? jump(was) : find(was.get(N('Dest')));
      // Without /SD, which leads to a tag, and through it to all tags of the document.
      for (const key of isJump ? ['D', 'SD'] : ['Dest']) d.delete(N(key));
      for (const [key, x] of d.entries()) {
        const c = leadsNowhere(x) ? PDFNull : copy(x);
        if (c === PDFNull) d.delete(key);
        else d.set(key, c);
      }
      if (target) d.set(N(isJump ? 'D' : 'Dest'), to.context.obj([at(target.page) ?? images.get(target.page), ...target.how.map(copy)]));
      return o;
    };
    for (const [ref, o] of todo) to.context.assign(ref, copy(o));
  }
  return refs.map((ref) => PDFPage.of(to.context.lookup(ref) as PDFPageLeaf, ref, to));
}
