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
 * Copy pages of `from` into `to`, which can be the same document. The caller adds them to the page tree. `there`: pages of
 * `from` that `to` shows without a copy, because they are its own or an image replaces them. Pages go by their index.
 *
 * A page can be copied several times. Its links then lead to the copies that were made in the same round: the second copy
 * of one page goes with the second copy of another. Links to pages that are neither copied nor there are left out.
 * Anything else that leads to such a page leads to an empty one, for `removeLeftovers` to find.
 */
export function copyPages(to: PDFDocument, from: PDFDocument, indices: number[], there = new Map<number, PDFRef>()): PDFPage[] {
  const { look, dict } = reader(from.context);
  const pages = from.getPages();
  const indexOf = new Map<PDFObject, number>(pages.map((p, i) => [p.ref, i]));

  const rounds: Map<number, PDFRef>[] = [];
  const refs = indices.map((i) => {
    let round = rounds.find((r) => !r.has(i));
    if (!round) rounds.push((round = new Map()));
    const ref = to.context.nextRef();
    round.set(i, ref);
    return ref;
  });

  let names: Map<string, PDFObject> | undefined;
  /** A destination that starts with its page, not with a name, a page number or a tag. Undefined if that page isn't shown. */
  const direct = (v: Value): PDFArray | undefined => {
    let o = look(v);
    if (isText(o) || o instanceof PDFName) o = look((names ??= placesIn(from)).get(latin1(o.asBytes())));
    if (o instanceof PDFDict) o = look(o.get(N('D')) ?? o.get(N('SD')));
    if (!(o instanceof PDFArray) || !o.size()) return undefined;
    const [first, ...how] = o.asArray();
    const page = first instanceof PDFNumber ? pages[first.asNumber()]?.ref : (dict(first)?.get(N('Pg')) ?? first);
    const i = page && indexOf.get(page);
    return i !== undefined && (there.has(i) || rounds[0].has(i)) ? (from.context.obj([page, ...how]) as PDFArray) : undefined;
  };
  const target = (jump: PDFDict) => direct(jump.get(N('D')) ?? jump.get(N('SD')));

  /** True for a jump to a page that isn't shown, and for a link that does nothing else. */
  const leadsNowhere = (v: Value): boolean => {
    const d = dict(v);
    if (!d) return false;
    if (is(d, 'S', 'GoTo')) return !target(d);
    if (!is(d, 'Subtype', 'Link') || d.has(N('AP'))) return false;
    return d.has(N('A')) ? leadsNowhere(d.get(N('A'))) : d.has(N('Dest')) && !direct(d.get(N('Dest')));
  };

  let empty: PDFRef | undefined;
  const missing = () => (empty ??= to.context.register(to.context.obj({ Type: 'Page' })));

  for (const round of rounds) {
    const copies = new Map<PDFObject, PDFObject>();
    pages.forEach(({ ref }, i) => copies.set(ref, round.get(i) ?? there.get(i) ?? rounds[0].get(i) ?? missing()));
    const todo: [PDFRef, PDFObject][] = [...round].map(([i, ref]) => [ref, pages[i].node]);

    const copy = (v: PDFObject): PDFObject => {
      if (v instanceof PDFRef) {
        let at = copies.get(v);
        if (!at) {
          const o = from.context.lookup(v);
          // Other pages are not in the page tree of `from`, so they are not shown there either.
          if (!o || o instanceof PDFPageLeaf) at = PDFNull;
          else todo.push([(at = to.context.nextRef()), o]);
          copies.set(v, at);
        }
        return at;
      }
      if (v instanceof PDFArray) return to.context.obj(v.asArray().filter((x) => !leadsNowhere(x)).map(copy));
      const o = v.clone(to.context);
      const [d, was] = o instanceof PDFStream ? [o.dict, (v as PDFStream).dict] : [o, v];
      if (!(d instanceof PDFDict) || !(was instanceof PDFDict)) return o;
      const set = (key: PDFName, x: Value) => (x && x !== PDFNull ? d.set(key, x) : d.delete(key));
      if (was instanceof PDFPageLeaf) {
        for (const key of PDFPageLeaf.InheritableEntries.map(N)) set(key, was.getInheritableAttribute(key));
        d.delete(N('Parent'));
      }
      if (was.has(N('Dest'))) set(N('Dest'), direct(was.get(N('Dest'))));
      if (is(was, 'S', 'GoTo')) {
        set(N('D'), target(was));
        d.delete(N('SD')); // it leads to a tag, and through that to all tags of the document
      }
      for (const [key, x] of d.entries()) set(key, leadsNowhere(x) ? undefined : copy(x));
      return o;
    };
    for (const [ref, o] of todo) to.context.assign(ref, copy(o));
  }
  return refs.map((ref) => PDFPage.of(to.context.lookup(ref) as PDFPageLeaf, ref, to));
}
