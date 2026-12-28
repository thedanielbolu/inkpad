/**
 * Leaves nothing of a page in the file once the page is no longer part of it.
 *
 * The export changes the opened document in place, and pdf-lib writes every object it holds. So a page that was deleted,
 * left out of an extract or replaced by an image of it would stay in the file with everything on it, although no viewer
 * shows it. The rest of the document can lead to such a page too, or repeat what it says: bookmarks, links, buttons, form
 * fields, tags, page labels, the document's lists of files and videos, or a list of images that all pages share.
 *
 * So `removeLeftovers` first takes the missing pages out of all that, in a way that keeps the rest working. Then it
 * deletes what nothing needs any more (garbage.ts).
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFPageLeaf, PDFRef, PDFStream, type PDFContext, type PDFObject } from 'pdf-lib';
import { N, collectGarbage, contentOf, is, isText, latin1, reader, refsIn, type Reader, type Value } from './garbage';

/** The pages in the page tree. (After removePage(), getPages() can still have the removed ones.) */
function pagesOf(pdf: PDFDocument) {
  const pages: { node: PDFPageLeaf; ref: PDFRef }[] = [];
  pdf.catalog.Pages().traverse((node, ref) => void (node instanceof PDFPageLeaf && pages.push({ node, ref })));
  return pages;
}

/**
 * Take everything out of `pdf` that belongs to pages it no longer has, and everything that nothing needs. Flush the
 * document first, and don't change it afterwards. `before` holds the pages it had when it was opened. `now` says for each
 * page it has now which of those it was, and is undefined for a page that came from somewhere else. `leftOut`: pages are
 * missing. If not, there can still be some that another app, or an older InkPad, only took out of the page tree.
 */
export function removeLeftovers(pdf: PDFDocument, before: PDFRef[], now: (number | undefined)[], leftOut = true) {
  new Leftovers(pdf, before, now).remove(leftOut);
}

/** The entries of a name tree or a number tree. */
function entriesOf({ dict, list }: Pick<Reader, 'dict' | 'list'>, tree: Value, kind: 'Names' | 'Nums'): [PDFObject, PDFObject][] {
  const out: [PDFObject, PDFObject][] = [];
  const seen = new Set<PDFDict>();
  const todo = [tree];
  while (todo.length) {
    const node = dict(todo.pop());
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const pairs = list(node.get(N(kind)));
    for (let i = 0; i + 1 < pairs.length; i += 2) out.push([pairs[i], pairs[i + 1]]);
    for (const kid of list(node.get(N('Kids'))).reverse()) todo.push(kid);
  }
  return out;
}

/** The places in a document that links can lead to by a name. */
export function placesIn(pdf: PDFDocument): Map<string, PDFObject> {
  const read = reader(pdf.context);
  const names = read.dict(pdf.catalog.get(N('Names')));
  const old = read.dict(pdf.catalog.get(N('Dests')));
  const places = new Map<string, PDFObject>();
  for (const [k, v] of [...entriesOf(read, names?.get(N('Dests')), 'Names'), ...(old?.entries() ?? [])]) {
    const name = isText(k) || k instanceof PDFName ? latin1(k.asBytes()) : undefined;
    if (name !== undefined && !places.has(name)) places.set(name, v);
  }
  return places;
}

/** What is left of a tag: 'cut' if only a link was in it that was taken off a page that stays. */
type Left = 'all' | 'some' | 'none' | 'unknown' | 'cut';

class Leftovers {
  private ctx: PDFContext;
  private cat: PDFDict;
  private names: PDFDict | undefined;
  private pages: ReturnType<typeof pagesOf>;
  private look: Reader['look'];
  private dict: Reader['dict'];
  private list: Reader['list'];

  private live: Set<PDFObject>;
  /** Pages that were replaced, by an image of them for example. What led to one leads to its replacement. */
  private moved = new Map<PDFObject, PDFRef>();
  /** Comments, links and fields on the pages that stay. */
  private shown = new Set<PDFObject>();
  /** Everything that goes: the missing pages, what was on them, and what says something about them. */
  private gone = new Set<PDFObject>();
  /** Links that go although their page stays, because they lead to a missing one. */
  private cut = new Set<PDFObject>();
  /** Named destinations: true if they are on a missing page. */
  private places = new Map<string, boolean>();
  /** What was taken off something that stays, such as an action that plays a video on a missing page. */
  private dropped: PDFObject[] = [];
  /** What is left of each action. */
  private actions = new Map<PDFDict, PDFObject[]>();

  constructor(
    private pdf: PDFDocument,
    private before: PDFRef[],
    private now: (number | undefined)[],
  ) {
    this.ctx = pdf.context;
    ({ look: this.look, dict: this.dict, list: this.list } = reader(this.ctx));
    this.cat = pdf.catalog;
    this.names = this.dict(this.cat.get(N('Names')));
    this.pages = pagesOf(pdf);
    this.live = new Set(this.pages.map((p) => p.ref));
  }

  remove(leftOut: boolean) {
    this.findGone();
    this.destinations();
    this.links();
    this.form();
    if (leftOut || this.gone.size) {
      this.tags();
      this.bookmarks();
      this.labels();
      this.articles();
      this.appData();
      this.named(); // last, because what has just gone uses nothing any more
    }
    collectGarbage(this.pdf, this.gone);
  }

  private findGone() {
    const { gone, live, moved, pages, shown } = this;
    this.now.forEach((was, i) => {
      const old = was === undefined ? undefined : this.before[was];
      if (old && !live.has(old) && !moved.has(old)) moved.set(old, pages[i].ref);
    });
    for (const p of pages) for (const v of this.list(p.node.get(N('Annots')))) shown.add(v);
    const objects = this.ctx.enumerateIndirectObjects();
    const missing = new Set<PDFObject>(this.before.filter((ref) => !live.has(ref)));
    for (const [ref, o] of objects) if (o instanceof PDFDict && is(o, 'Type', 'Page') && !live.has(ref)) missing.add(ref);
    for (const ref of missing) {
      gone.add(ref);
      for (const v of this.list(this.dict(ref)?.get(N('Annots')))) if (!shown.has(v)) gone.add(v);
    }
    // Other things say themselves which page they are on, such as the parts of an article.
    for (const [ref, o] of objects) {
      const page = o instanceof PDFDict ? o.get(N('P')) : undefined;
      if (page && missing.has(page) && !shown.has(ref)) gone.add(ref);
    }
  }

  // ---------------------------------------------------------------- where things lead

  /**
   * True if a destination is on a missing page. `own`: it was in this document from the start. An inserted page comes
   * without the rest of its document, so the names and page numbers it leads to mean nothing here.
   */
  private leadsAway(v: Value, own = true): boolean {
    const o = this.look(v);
    if (isText(o) || o instanceof PDFName) return !own || !!this.places.get(latin1(o.asBytes()));
    const at = o instanceof PDFDict ? this.look(o.get(N('D'))) : o;
    if (!(at instanceof PDFArray) || !at.size()) return false;
    const first = at.get(0);
    if (first instanceof PDFNumber && !own) return true;
    const page = first instanceof PDFNumber ? this.before[first.asNumber()] : first;
    if (!page) return false;
    const tagged = this.dict(page)?.get(N('Pg')); // it leads to a tag, and so to the page of that
    if (tagged) return this.gone.has(tagged);
    const to = this.moved.get(page) ?? page;
    if (this.gone.has(to)) return true;
    if (to !== first && this.live.has(to)) at.set(0, to);
    return false;
  }

  /**
   * What is left of an action without jumps to missing pages and without what is done to something on them, such as
   * playing a video there. If it goes itself, that is what would follow it.
   */
  private action(v: PDFObject, own = true): PDFObject[] {
    const a = this.dict(v);
    if (!a) return [v];
    const known = this.actions.get(a);
    if (known) return known;
    const goes = is(a, 'S', 'GoTo')
      ? this.leadsAway(a.get(N('D')) ?? a.get(N('SD')), own)
      : ['AN', 'Annotation', 'TA', 'T'].some((key) => this.gone.has(a.get(N(key))!));
    this.actions.set(a, goes ? [] : [v]); // in case it comes after itself
    const all = this.many(a, 'Next');
    const left = all.flatMap((x) => this.action(x, own));
    if (!goes) {
      this.setList(a, 'Next', all, left);
      return [v];
    }
    this.dropped.push(a);
    this.actions.set(a, left);
    return left;
  }

  /** Clean the action that something does. False if it had one and nothing is left of it. */
  private does(d: PDFDict, key: PDFName, own = true): boolean {
    const a = d.get(key);
    const [first, ...others] = a ? this.action(a, own) : [];
    if (first === a) return true;
    // It can hold only one. Others can do that one too, so what comes next is added to a copy.
    const heir = others.length ? this.dict(first)?.clone(this.ctx) : undefined;
    heir?.set(N('Next'), this.ctx.obj([...this.many(heir, 'Next'), ...others]));
    if (first) d.set(key, heir ?? first);
    else d.delete(key);
    return !!first;
  }

  /** Clean the actions of a page or an annotation that run on some event. */
  private events(d: PDFDict, own = true) {
    const all = this.dict(d.get(N('AA')));
    for (const key of all?.keys() ?? []) this.does(all!, key, own);
  }

  /** What an entry holds that can be one thing or a list of them. */
  private many(d: PDFDict, key: string): PDFObject[] {
    const v = d.get(N(key));
    return this.look(v) instanceof PDFArray ? this.list(v) : v ? [v] : [];
  }

  private setList(d: PDFDict, key: string, all: PDFObject[], left: PDFObject[]) {
    if (left.length === all.length && left.every((v, i) => v === all[i])) return;
    if (left.length) d.set(N(key), this.ctx.obj(left));
    else d.delete(N(key));
  }

  private entries(tree: Value, kind: 'Names' | 'Nums') {
    return entriesOf({ dict: this.dict, list: this.list }, tree, kind);
  }

  /** Take entries out of a name tree or a number tree. */
  private prune(holder: PDFDict | undefined, key: string, kind: 'Names' | 'Nums', goes: (v: PDFObject) => boolean) {
    const tree = holder?.get(N(key));
    if (!holder || !tree) return;
    const all = this.entries(tree, kind);
    const left = all.filter(([, v]) => !goes(v)).flat();
    if (left.length === 2 * all.length) return;
    if (left.length) holder.set(N(key), this.ctx.register(this.ctx.obj({ [kind]: left })));
    else holder.delete(N(key));
  }

  private destinations() {
    const { cat, names, places } = this;
    const old = this.dict(cat.get(N('Dests')));
    for (const [name, v] of placesIn(this.pdf)) places.set(name, this.leadsAway(v));
    this.prune(names, 'Dests', 'Names', (v) => this.leadsAway(v));
    this.prune(names, 'Pages', 'Names', (v) => this.gone.has(v));
    for (const [k, v] of old?.entries() ?? []) if (this.leadsAway(v)) old!.delete(k);
    if (this.dict(cat.get(N('OpenAction')))) this.does(cat, N('OpenAction'));
    else if (this.leadsAway(cat.get(N('OpenAction')))) cat.delete(N('OpenAction'));
  }

  private links() {
    this.pages.forEach(({ node, ref }, i) => {
      const own = this.now[i] !== undefined;
      this.events(node, own);
      const all = this.list(node.get(N('Annots')));
      const left = all.filter((v) => {
        const d = this.dict(v);
        if (!d) return true;
        const page = d.get(N('P'));
        if (page && !this.live.has(page)) d.set(N('P'), ref); // InkPad 0.4.0 left this on a second copy
        this.events(d, own);
        if (this.leadsAway(d.get(N('Dest')), own)) d.delete(N('Dest'));
        else if (this.does(d, N('A'), own)) return true;
        // It leads nowhere now. One that also draws something stays for that.
        if (!is(d, 'Subtype', 'Link') || d.has(N('AP'))) return true;
        this.cut.add(v);
        this.gone.add(v);
        return false;
      });
      this.setList(node, 'Annots', all, left);
    });
  }

  // ---------------------------------------------------------------- forms

  private form() {
    const { cat, gone, shown } = this;
    const acro = this.dict(cat.get(N('AcroForm')));
    const inForm = new Set<PDFObject>();
    if (acro) {
      const left = this.list(acro.get(N('Fields'))).filter((f) => this.field(f, inForm));
      acro.set(N('Fields'), this.ctx.obj(left));
      const order = this.list(acro.get(N('CO')));
      this.setList(acro, 'CO', order, order.filter((f) => inForm.has(f) && !gone.has(f)));
      if (!left.length) cat.delete(N('AcroForm'));
    }
    // The fields of inserted pages are in no form. Boxes of theirs on pages that weren't inserted came along, though.
    for (const v of shown) {
      const box = this.dict(v);
      if (!box || !is(box, 'Subtype', 'Widget')) continue;
      let top = v;
      const seen = new Set<PDFObject>();
      for (let up = this.dict(top)?.get(N('Parent')); up && !seen.has(up); up = this.dict(top)?.get(N('Parent'))) {
        seen.add(up);
        top = up;
      }
      if (!inForm.has(top)) this.field(top, inForm, undefined, true);
    }
    // A field goes with its last box, also if no form has it any more and only a button still mentions it.
    for (const v of [...gone]) {
      let field = this.dict(v)?.get(N('Parent'));
      while (field && !gone.has(field)) {
        const boxes = this.dict(field)?.get(N('Kids'));
        if (!boxes || this.list(boxes).some((box) => !gone.has(box))) break;
        gone.add(field);
        field = this.dict(field)?.get(N('Parent'));
      }
    }
    // A signature on a missing page is also known to the document, with the certificate of whoever signed.
    for (const v of [...gone]) {
      if (this.look(this.inherited(v, 'FT')) !== N('Sig')) continue;
      const value = this.inherited(v, 'V');
      if (!value) continue;
      gone.add(value);
      cat.delete(N('DSS'));
    }
  }

  private inherited(field: Value, key: string): Value {
    const seen = new Set<PDFDict>();
    for (let d = this.dict(field); d && !seen.has(d); d = this.dict(d.get(N('Parent')))) {
      if (d.has(N(key))) return d.get(N(key));
      seen.add(d);
    }
    return undefined;
  }

  /**
   * Take the boxes on missing pages out of a field. False if there is no other box, so the field goes as well. Fields
   * that never were on any page stay, unless they are `loose`, which means that no form knows them.
   */
  private field(v: PDFObject, inForm: Set<PDFObject>, type?: Value, loose = false): boolean {
    const { gone, shown } = this;
    if (inForm.has(v)) return !gone.has(v);
    inForm.add(v);
    const d = this.dict(v);
    const kids = this.list(d?.get(N('Kids')));
    if (!d || !kids.length) {
      if (loose && !shown.has(v)) gone.add(v);
      return !gone.has(v);
    }
    const kind = d.get(N('FT')) ?? type;
    const left = new Set(kids.filter((k) => this.field(k, inForm, kind, loose)));
    if (!left.size) gone.add(v);
    if (!left.size || left.size === kids.length) return !!left.size;
    d.set(N('Kids'), this.ctx.obj([...left]));
    if (this.look(kind) === N('Btn')) {
      // The options of a group are in the same order as its boxes.
      const options = this.list(d.get(N('Opt')));
      if (options.length === kids.length) d.set(N('Opt'), this.ctx.obj(options.filter((_, i) => left.has(kids[i]))));
      const states = new Set([...left].flatMap((k) => this.dict(this.dict(this.dict(k)?.get(N('AP')))?.get(N('N')))?.keys() ?? []));
      for (const key of ['V', 'DV']) {
        const chosen = this.look(d.get(N(key)));
        if (chosen instanceof PDFName && states.size && !states.has(chosen)) d.delete(N(key)); // that box is gone
      }
    }
    return true;
  }

  // ---------------------------------------------------------------- tags

  /**
   * Keep the tags of the pages that stay. A tag can span several pages, like a table or a chapter. It then keeps its
   * place, but not its words (/Alt, /ActualText, /T and so on), because they are about all of it.
   */
  private tags() {
    const { cat, gone } = this;
    if (!cat.has(N('StructTreeRoot'))) return;
    const root = this.dict(cat.get(N('StructTreeRoot')));
    const tags = new Map<PDFDict, PDFObject>();
    const kidsOf = (tag: PDFDict) => this.many(tag, 'K');
    const onPage = (page: Value): Left => (page && this.live.has(page) ? 'all' : page && gone.has(page) ? 'none' : 'unknown');

    const visit = (v: PDFObject, page: Value, depth = 0): Left => {
      const o = this.look(v);
      if (o instanceof PDFNumber) return onPage(page);
      if (!(o instanceof PDFDict) || tags.has(o) || depth > 1000) return 'none'; // can't be read, or is a loop
      const own = o.get(N('Pg'));
      const thing = o.get(N('Obj'));
      if (thing) return this.cut.has(thing) ? 'cut' : this.shown.has(thing) ? 'all' : gone.has(thing) ? 'none' : onPage(own ?? page);
      if (o.has(N('MCID')) && !o.has(N('S'))) return onPage(own ?? page);
      tags.set(o, v);
      const kids = kidsOf(o);
      const found = kids.map((k) => visit(k, own ?? page, depth + 1));
      const has = (...what: Left[]) => found.some((f) => what.includes(f));
      const left = kids.filter((_, i) => found[i] !== 'none' && found[i] !== 'cut');
      let result: Left;
      if (has('none', 'some')) result = has('all', 'some') ? 'some' : 'none';
      else if (has('all')) result = 'all';
      else result = has('cut') && !has('unknown') ? 'cut' : onPage(own);
      if (left.length < kids.length) o.set(N('K'), this.ctx.obj(left));
      if (result === 'some') kids.forEach((k, i) => found[i] === 'unknown' && this.silence(k, kidsOf));
      const lostLink = kids.some((k, i) => found[i] === 'cut' && this.dict(k)?.has(N('Obj')));
      if (o !== root && (result === 'some' || lostLink)) this.silence(o);
      return result;
    };
    const left = root && visit(root, undefined);
    const todo: PDFObject[] = root && (left === 'all' || left === 'some') ? [root] : [];
    if (!todo.length) {
      cat.delete(N('StructTreeRoot'));
      cat.delete(N('MarkInfo'));
    }
    const kept = new Set<PDFDict>();
    while (todo.length) {
      const tag = this.dict(todo.pop());
      if (!tag || kept.has(tag) || !tags.has(tag)) continue;
      kept.add(tag);
      for (const k of kidsOf(tag)) todo.push(k);
    }
    for (const [tag, v] of tags) if (!kept.has(tag)) gone.add(v);
    const goes = (v: PDFObject) => !kept.has(this.dict(v)!);
    this.prune(root, 'IDTree', 'Names', goes);
    this.prune(root, 'ParentTree', 'Nums', (v) => goes(v) && this.list(v).every(goes));
  }

  /** Take the words out of a tag, and out of all tags in it if `kidsOf` is given. */
  private silence(v: PDFObject, kidsOf?: (tag: PDFDict) => PDFObject[]) {
    const tag = this.dict(v);
    if (!tag?.has(N('S'))) return;
    const files = tag.get(N('AF'));
    if (files) this.dropped.push(files);
    const place = new Set(['Type', 'S', 'P', 'K', 'Pg', 'ID', 'Lang', 'NS', 'R', 'C', 'A', 'Ref'].map(N));
    for (const key of tag.keys()) if (!place.has(key)) tag.delete(key);
    const plain = (a: PDFObject): PDFObject => {
      const o = this.look(a);
      if (o instanceof PDFArray) return this.ctx.obj(o.asArray().map(plain));
      if (o instanceof PDFStream) return this.ctx.obj({});
      const words = o instanceof PDFDict ? o.keys().filter((k) => k === N('P') || isText(o.lookup(k))) : [];
      if (!words.length) return a;
      const copy = (o as PDFDict).clone(this.ctx);
      for (const k of words) copy.delete(k);
      return copy;
    };
    const look = tag.get(N('A'));
    if (look) tag.set(N('A'), plain(look));
    if (kidsOf) for (const k of kidsOf(tag)) this.silence(k, kidsOf);
  }

  // ---------------------------------------------------------------- bookmarks and labels

  /** A bookmark that led to a missing page goes, and the ones below it move up. So does a heading with nothing left. */
  private bookmarks() {
    interface Item { ref: PDFRef; d: PDFDict; open: boolean; below: Item[] }
    const { cat } = this;
    const root = this.dict(cat.get(N('Outlines')));
    if (!root) return void cat.delete(N('Outlines'));
    let changed = false;
    const seen = new Set<PDFObject>();
    const read = (parent: PDFDict): Item[] => {
      const out: Item[] = [];
      let ref = parent.get(N('First'));
      while (ref instanceof PDFRef && !seen.has(ref)) {
        seen.add(ref);
        const d = this.dict(ref);
        const below = d ? read(d) : [];
        const target = d?.get(N('Dest')) ?? d?.get(N('A'));
        const lost = !d || (d.has(N('Dest')) ? this.leadsAway(target) : target ? this.action(target)[0] !== target : d.has(N('First')) && !below.length);
        if (lost) {
          changed = true;
          for (const it of below) out.push(it);
        } else {
          const count = d!.lookup(N('Count'));
          out.push({ ref, d: d!, open: count instanceof PDFNumber && count.asNumber() > 0, below });
        }
        ref = d ? d.get(N('Next')) : refsIn(this.look(ref), 'Next')[0];
      }
      return out;
    };
    const items = read(root);
    if (!changed) return;
    if (!items.length) {
      cat.delete(N('Outlines'));
      if (is(cat, 'PageMode', 'UseOutlines')) cat.set(N('PageMode'), N('UseNone'));
      return;
    }
    const set = (d: PDFDict, key: string, v: Value) => (v ? d.set(N(key), v) : d.delete(N(key)));
    /** Connect the bookmarks below `parent`. Returns how many show when it is open. */
    const connect = (parent: PDFDict, ref: PDFRef, below: Item[]): number => {
      let shown = 0;
      below.forEach((it, i) => {
        set(it.d, 'Parent', ref);
        set(it.d, 'Prev', below[i - 1]?.ref);
        set(it.d, 'Next', below[i + 1]?.ref);
        const inside = connect(it.d, it.ref, it.below);
        set(it.d, 'Count', inside ? PDFNumber.of(it.open ? inside : -inside) : undefined);
        shown += 1 + (it.open ? inside : 0);
      });
      set(parent, 'First', below[0]?.ref);
      set(parent, 'Last', below.at(-1)?.ref);
      return shown;
    };
    const at = cat.get(N('Outlines'));
    const ref = at instanceof PDFRef ? at : this.ctx.register(root);
    cat.set(N('Outlines'), ref);
    root.set(N('Count'), PDFNumber.of(connect(root, ref, items)));
  }

  /** Each page keeps the label it had. */
  private labels() {
    const { cat, ctx, now } = this;
    if (!cat.has(N('PageLabels'))) return;
    const num = (v: Value) => {
      const o = this.look(v);
      return o instanceof PDFNumber ? o.asNumber() : undefined;
    };
    const ranges = this.entries(cat.get(N('PageLabels')), 'Nums').map(([k, v]) => ({ from: num(k) ?? Infinity, d: this.dict(v) }));
    ranges.sort((a, b) => a.from - b.from);
    const nums: PDFObject[] = [];
    let last = '';
    now.forEach((was, i) => {
      const range = was === undefined ? undefined : ranges.findLast((r) => r.from <= was);
      const style = range ? this.look(range.d?.get(N('S'))) : N('D');
      const prefix = this.look(range?.d?.get(N('P')));
      const count = range ? (num(range.d?.get(N('St'))) ?? 1) + was! - range.from : i + 1;
      // Pages that go on counting need no entry of their own.
      const key = [style, prefix, style ? count - i : ''].join(' ');
      if (key !== last) nums.push(PDFNumber.of(i), ctx.obj({ S: style, P: prefix, St: style && count !== 1 ? count : undefined } as Record<string, any>));
      last = key;
    });
    cat.set(N('PageLabels'), ctx.obj({ Nums: nums }));
  }

  // ---------------------------------------------------------------- the rest

  /** Articles that run through a missing page. The catalog only lists those that were in this document from the start. */
  private articles() {
    const { cat, gone } = this;
    const seen = new Set<PDFObject>();
    for (const lost of [...gone]) {
      // Every part of an article leads to the next one, and the last one to the first.
      let part: Value = lost;
      while (part && !seen.has(part) && this.dict(part)?.has(N('N'))) {
        seen.add(part);
        gone.add(part);
        const thread = this.dict(part)!.get(N('T'));
        if (thread) gone.add(thread);
        part = this.dict(part)!.get(N('N'));
      }
    }
    const all = this.list(cat.get(N('Threads')));
    this.setList(cat, 'Threads', all, all.filter((t) => !gone.has(t) && !gone.has(this.dict(t)?.get(N('F')) as PDFObject)));
    for (const { node } of this.pages) {
      const on = this.list(node.get(N('B')));
      this.setList(node, 'B', on, on.filter((b) => !gone.has(b)));
    }
  }

  /**
   * The document can list files, videos, sounds and icons by name, for scripts or for the user to open. What only something
   * that goes leads to is taken off these lists. What nothing leads to stays, because it is there for its own sake.
   */
  private named() {
    const { ctx, dict, dropped, gone, names } = this;
    const lists = ['AP', 'Renditions', 'EmbeddedFiles'].filter((key) => names?.has(N(key)));
    if (!lists.length) return;
    const trees = new Set<Value>(lists.map((key) => names!.get(N(key)))); // to be listed is not to be used
    /** Everything that some things lead to, except through where it has to stop. */
    const reach = (from: Value[], stop: (v: PDFObject) => boolean) => {
      const found = new Set<PDFObject>();
      const todo = [...from];
      while (todo.length) {
        const v = todo.pop();
        if (!v || v instanceof PDFNumber || v instanceof PDFName || found.has(v) || stop(v)) continue;
        found.add(v);
        const o = this.look(v);
        const inside = o !== v ? [o] : o instanceof PDFArray ? o.asArray() : o instanceof PDFDict ? o.values() : o instanceof PDFStream ? o.dict.values() : refsIn(o);
        for (const x of inside) todo.push(x);
      }
      return found;
    };
    const kept = reach(Object.values(ctx.trailerInfo), (v) => gone.has(v) || trees.has(v));
    const lost = reach([...gone, ...dropped], (v) => kept.has(v));
    for (const key of lists) {
      this.prune(names, key, 'Names', (v) => {
        // The list can describe the same video or file anew.
        const file = dict(dict(v)?.get(N('C')))?.get(N('D')) ?? v;
        return [v, file, ...(dict(dict(file)?.get(N('EF')))?.values() ?? [])].some((x) => lost.has(x));
      });
    }
  }

  /**
   * What other apps keep in the file for themselves: a copy of the whole document (/PieceInfo), who gets which page of a
   * mass mailing (/DPart), the addresses of web pages that became pages, or a picture of a page. Old files can also have
   * the pages as a slideshow (/AlternatePresentations).
   */
  private appData() {
    const { cat, ctx } = this;
    for (const d of [cat, ...this.pages.map((p) => p.node)]) for (const key of ['PieceInfo', 'DPartRoot', 'DPart', 'SpiderInfo']) d.delete(N(key));
    for (const key of ['IDS', 'URLS', 'AlternatePresentations']) this.names?.delete(N(key));
    const at = cat.get(N('Metadata'));
    const bytes = contentOf(this.look(at));
    if (!bytes) return;
    const xmp = latin1(bytes);
    const less = xmp.replace(/<([\w-]+:)?Thumbnails\b[^]*?<\/\1Thumbnails\s*>/g, '');
    if (less !== xmp) cat.set(N('Metadata'), ctx.register(ctx.stream(Uint8Array.from(less, (c) => c.charCodeAt(0)), { Type: 'Metadata', Subtype: 'XML' })));
  }
}
