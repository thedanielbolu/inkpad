# InkPad architecture

InkPad is one TypeScript web app (Vite) that runs in the browser and inside an Electron shell for
the desktop app. pdf.js renders and extracts text; pdf-lib writes PDFs. Everything runs locally.

```
src/
  main.ts              boot: builtins → features → shell
  core/
    app.ts             App facade (the `app` every feature gets): open/save, registration, tools, modes
    store.ts           Document model, selection, undo/redo
    types.ts           Source, Page, Obj, DocState, TextItem, Rect, OpenedFile
    registry.ts        Extension-point interfaces (Tool, ObjectType, Panel, View, PageLayer, Command, hooks)
    export.ts          PDF writer (pdf-lib) + ExportCtx drawing helpers
    pagetree.ts        Writes onto each page what it inherits from the page tree
    leftovers.ts       Takes everything out of a file that belongs to pages it no longer has
    garbage.ts         Deletes the PDF objects that nothing needs and numbers the others again
    copypages.ts       Copies pages so that the links between them still work
    pdf.ts             pdf.js helpers (load, render, text items)
    platform.ts        Desktop vs web file access (dialogs, save, recent files)
    ui.ts              UI kit: h(), toast, dialog, confirmDialog, promptDialog, formDialog, contextMenu, progress, onTwoFingers
    builtins.ts        Core modes, Select/Hand/Text-select tools, core commands
    menu-ids.ts        Command ids wired to the desktop menu bar
    util.ts            uid, clamp, parsePageRanges, bytes/dataURL helpers...
  ui/
    viewer.ts          Page viewer: rendering, layers, objects, selection, handles, tool dispatch
    touch.ts           Finger and stylus gestures, long press, and the bar beside a selection
    shell.ts           Toolbar, tool strip, sidebars, properties panel, status bar, shortcuts, drag & drop
  features/<id>/       One folder per feature (index.ts default-exports a Feature)
  styles/              app.css (global styles and design tokens), mercury.css (Mac look), touch.css (touch screens)
electron/              main.cjs (menus, dialogs, file associations), preload.cjs (bridge), dev.mjs
```

## The document model

* **Source**: an opened file (immutable bytes + pdf.js document). Several sources can feed one document
  (inserted pages, merged files). `store.primarySourceId` is the file the user opened; on save it is
  modified in place so its forms, bookmarks, links and metadata survive.
* **Page**: `{id, src, index, rotate, w, h, objs, data?}`. `w,h` are the display size at scale 1 with the
  source page's own rotation applied; `rotate` is the user's extra rotation (applied to the whole page,
  objects included, so objects never change when a page rotates).
* **Obj**: anything placed on a page: `{id, type, x, y, w, h, opacity?, locked?, author?, created?, modified?, comment?, replies?, ...typeSpecific}`.
  The array order is the z-order.
* **DocState** `{pages, meta, extras}` is JSON and is what undo/redo snapshots. Put document-level feature
  settings in `extras[featureId]` (via `store.setExtra`). Put per-page feature data in `page.data[featureId]`.
* **Assets** (`store.addAsset`) hold image data URLs outside undo; objects reference them by id (`o.asset`).

### Coordinates (important)

All object geometry is in **page display coordinates at scale 1**: points (1/72 in), origin top-left of the
page as displayed before user rotation, y down. Point-based geometry uses these conventional fields, in the
same absolute page coordinates, so generic move/resize/duplicate work automatically:

* `points: [x, y][]` — lines, arrows, polygons
* `strokes: [x, y, pressure?][][]` — freehand ink
* `rects: Rect[]` — text-markup line boxes (highlight/underline/strikeout/redaction)

Always keep `x, y, w, h` equal to the bounding box of that geometry (plus stroke padding if you like).

`ObjectType.render(o, el, ctx)` draws **inside the element box**: the viewer has already positioned `el` at
`(o.x, o.y)` with size `(o.w, o.h)` multiplied by `ctx.scale` (CSS px per point). So subtract `o.x/o.y` from
absolute geometry and multiply by `ctx.scale`. Use SVG for vector shapes (`viewBox` in points works well).

## Writing a feature

```ts
// src/features/example/index.ts
import { Highlighter } from 'lucide-static';
import type { Feature } from '../../core/registry';
import './style.css';

const feature: Feature = {
  id: 'example',
  install(app) {
    app.registerTool({ id: 'example-tool', mode: 'comment', label: 'Example', icon: Highlighter, shortcut: 'e',
      pointerDown(e) { /* e.x, e.y in page coords; e.drag(onMove, onUp) */ return true; } });
    app.registerObjectType({ type: 'example', label: 'Example', render(o, el, ctx) {}, export(o, ctx) {} });
    app.registerCommand({ id: 'example-cmd', label: 'Do it…', menu: 'tools', run: async () => {} });
  },
};
export default feature;
```

Rules:

1. A feature edits **only its own folder** (`src/features/<id>/`) plus optional tests in `tests/<id>*.test.ts`.
   Need something from core? Work around it inside your feature and report the request.
2. CSS goes in `src/features/<id>/style.css` (imported from index.ts). Prefix every class with the feature id
   (e.g. `.fillsign-pad`). Use the design tokens from `src/styles/app.css` (`--panel`, `--line`, `--ink`, `--mut`,
   `--acc`, `--acc-soft`, `--hover`, `--danger`, `--radius`, `--shadow`) and the shared `ui-*` classes
   (`ui-btn`, `ui-btn-primary`, `ui-input`, `ui-field`, ...). Support light and dark (tokens already do).
3. Never use `alert/confirm/prompt`; use `app.ui.dialog`, `confirmDialog`, `promptDialog`, `formDialog`, `toast`,
   `progress`. Never put untrusted strings (file names, PDF text, user input) into `innerHTML` unescaped: use `h()`
   children / `textContent`, or `esc()`.
4. No network, except the OCR feature downloading language data. Everything else stays on the device.
5. File access only through `app.platform` (`pickFiles`, `saveFile`, `saveFiles`) or `app.saveCopy(bytes, name)`.
   Never start a download any other way: Safari on iPad needs special care, explained in `platform.ts`. Both return
   nothing saved (`null` or 0) unless they know better, so don't drop anything before that. Report a saved file with
   `app.announceSaved(result)`.
6. Mutations go through the store so undo works: `store.addObj / updateObj / updateObjs / removeObjs / transact`.
   For drags: `const before = store.checkpoint()`, mutate the objects, `store.touch({pages:[id], live:true})`
   while moving, then `store.commit(before, 'Label', {pages:[id]})`.
7. Long work (> ~300 ms) shows `app.ui.progress(...)` and yields (`await nextFrame()`) so the UI stays responsive.
8. Use icons from `lucide-static` (SVG strings), e.g. `import { Stamp } from 'lucide-static'`.

## Touch and stylus

`src/ui/touch.ts` works out what a finger means before the viewer sees it. One finger scrolls or uses the active
tool, two fingers scroll and zoom, and a stylus draws at once while fingers scroll. Mouse input skips it.

* A tool's `pointerDown` can run a moment after the finger lands, or only as it lifts. `e.drag` and listeners for the
  next `pointerup` still work.
* A long press arrives as `contextmenu`. Don't hide an action behind hover, a key or a right-click alone.
* Safari on iPad packs many finger positions into one move. A tool that needs them all, such as the pen, gets them from
  `app.viewer.trail(e.pv, ev)`.
* Focus a text field during the tap, and only once. An iPad then shows its keyboard, and a second `focus()` would stop
  it. `touch.ts` keeps the field above the keyboard.
* Close a layer that covers the page with `onPressOutside()` from `core/ui`, or the end of the tap presses what is
  underneath.
* A view that scrolls by itself, such as Compare, gets two-finger scrolling and zooming from `onTwoFingers()` in `core/ui`.
* `html[data-touch]` is set on touch screens. Use it to make targets about 44 px.
* `Tool.hint` is reworded for touch by itself, and `touchHint` replaces it. Wrap a toast that says "click" or names a
  key in `touchText()` from `core/ui`. Set `freehand` on tools that draw strokes.

## Key APIs (read the source for details; it is documented)

**app** (`src/core/app.ts`): `store`, `viewer`, `shell`, `registry`, `platform`, `settings`, `ui`;
`registerMode/Tool/ObjectType/Panel/View/PageLayer/Command/Importer/ExportHook/TextProvider/RenderParams/ObjectMenu/PageMenu/PasteHandler`;
`setTool(id)`, `setMode(id)`, `showView(id)`, `run(commandId)`, `toolProp(toolId,key)`, `setToolProp`;
`openDialog()`, `openFiles(files)`, `loadSource(file)`, `pagesFromSource(src, indices?)`, `appendFile(file, at)`,
`openBytes(bytes, name)`, `getTextItems(pageId)` (pdf text + OCR), `exportPdf(opts)` → `{bytes, warnings}`,
`save()`, `saveAs()`, `saveCopy(bytes, name)`, `outputName(suffix)`, `author()`, `reportError(msg, err)`.

Remove Hidden Information takes comments and attached files off the pages that are already in the opened files.
`app.removedAnnotations` says which kinds are gone, and the event `annotations` that this changed. Everything that shows
a page or lists its comments has to go by it. Pass it to `renderToCanvas` as `leaveOut`, or use `withoutAnnotations`
(`src/core/pdf.ts`) where you call pdf.js yourself. Files that aren't part of the document, such as the other one in
Compare, keep their comments.

**store** (`src/core/store.ts`): `pages`, `page(id)`, `pageIndex(id)`, `find(objId)`, `obj(id)`, `allObjs()`,
`selection`, `select(ids)`, `selectedObjs()`, `addObj(pageId, obj)`, `updateObj`, `updateObjs`, `removeObjs`,
`duplicateObjs`, `moveObjs`, `reorderObj`, `insertPages(at, pages)`, `removePages(ids)`, `movePages(ids, to)`,
`rotatePages(ids, delta)`, `duplicatePages(ids)`, `setMeta`, `setExtra(key, v)`, `addSource`, `source(id)`,
`addAsset`, `asset(id)`, `checkpoint/commit/touch/transact`, `markDirty()`. Events: `change`, `selection`, `doc`, `dirty`, `history`.

**viewer** (`src/ui/viewer.ts`): `scale`, `currentPageId`, `currentPageIndex()`, `goToPage(idOrIndex, {y})`,
`revealRect(pageId, rect)`, `flash`, `setZoom`, `zoomBy`, `pageView(id)`, `clientToPage`, `pageToClient`, `pageAt`,
`refreshObjects(pageId)`, `refreshObject(id)`, `refreshLayers(pageId?)`, `rerender(pageIds?)`, `textSelectionRects()`,
`setEditor({commit})` / `commitEdits()`, `trackDrag`, `zoomAt(scale, x, y)`. Events: `page`, `scale`, `rendered`,
`layout`, `gesture` (true while a drag or pinch is in progress).
`currentPageId` is the page in view, or the one that a jump or an edit chose until the person scrolls. Zooming, resizing
and changes to pages keep the reader's place by themselves, so don't set `el.scrollTop` after them.
A `PageView` has `el`, `inner`, `canvas`, `textLayer`, `objLayer`, `layers` (Map of feature layer elements), `page`, `scale`.

**shell** (`src/ui/shell.ts`): `showLeft(panelId)`, `showRight(tabId)`, `setHome(el)`, `setPageSelectionProvider(fn)`,
`selectedPageIds()`, `propFields(specs, get, set)` (reusable property editor), `renderProps()`.

**Export** (`src/core/export.ts`): each object's `export(o, ctx)` draws with `ctx.drawText / drawRect / drawEllipse /
drawPath / drawPolyline / drawImage(await ctx.image(assetIdOrDataUrl))` using display coordinates, or emits real PDF
annotations with `ctx.addAnnotation({...})` + `ctx.rectToPdf / pointsToPdf`. `ctx.flatten` is true when comments must
be burned into the page (raster pages, or the user chose to flatten). Text rendered in the DOM should use
`FONT_CSS[family]` with the same `lineHeight` and `padding` you pass to `ctx.drawText`, so saved text lands exactly
where it was shown. Hooks (`app.registerExportHook`): `beforeExport`, `prepareSource` (decrypt, apply form values),
`pageMode` ('raster' forces rasterising, e.g. redaction), `rasterPaint`, `decoratePage` (watermarks, headers, OCR
text), `finalizeDoc`, `postProcess` (encryption ~800, digital signature 1000 = last). Before all of them, `asIs` can hand
out finished bytes, and nothing is built: a signed file is saved unchanged until the state differs from the one it was
opened with. So keep what a save writes in the state, or emit `externalChange` when it changes.

A page can inherit its fonts and images, its size and its rotation from the nodes above it in the page tree.
`detachPages` writes all that onto the pages as soon as a file is loaded, so they can go anywhere after that.

pdf-lib is told not to draw form fields when it saves, because one field that it can't draw makes the whole save fail.
The forms feature draws them in `finalizeDoc`, before all other hooks. A hook that changes a field has to draw it itself.

Once a file is built, it is opened again and compared with its source. If a page draws less than before, all pages are
saved as images. So a hook that takes annotations out on purpose has to name them in `opts.removedAnnotations`, from
`beforeExport`. They are then left out of that comparison and of page images. Don't skip the check instead. The screen has
to leave out the same ones. `app.setRemovedAnnotations` holds one rule, and Protect sets it again after every change, so a
second feature would have to combine its rule with that one.

Remove Hidden Information keeps the comments that people make in InkPad afterwards. The export tells those from the ones in
the opened files because they were added with `ctx.addAnnotation` (`ownAnnotations(pdf)`), so always use that. Names (`/NM`)
don't say it: a file that InkPad saved earlier has the same ones.

Copy pages with `copyPages` from `src/core/copypages.ts`, not with the function of pdf-lib. That one copies the page a
link leads to a second time, where no viewer finds it, and leaves the names of places behind. With `copyPages`, links
lead to the pages that are in the file, and what is on a page that isn't in the file stays behind. If you load a
file yourself, call `detachPages` on it first.

pdf-lib writes every object it holds, so taking a page out of the document doesn't take it out of the file. When a page
is missing, or was replaced by an image of it, `removeLeftovers` runs after the last `finalizeDoc` hook. It takes the
page out of bookmarks, links, buttons, form fields, tags, page labels, layers, the document's lists of files and videos,
and lists of fonts and images that pages share, and deletes what is left of it. A hook that takes something else out of
the document has to set `opts.cleanUp`. Otherwise that stays in the file as well. Files that keep all their pages are
written as they are.

## Modes and command ids

Modes: `view`, `comment`, `fill`, `edit`, `organize` (shows view `organize`), `protect`, `tools`.
The `tools` mode is an "All tools" launcher: features add **action tools** there (`action: (app) => ...`) for their
main commands, with good icons and short labels.

Command ids wired to the desktop menu (register exactly these where you own them):

| Owner | Command ids |
| --- | --- |
| core | open, save, save-as, close-document, undo, redo, delete, select-all, duplicate, zoom-*, toggle-sidebar, toggle-properties, next-page, prev-page, first-page, last-page, rotate-cw, rotate-ccw, mode-* |
| organize | combine, insert-pages, insert-blank, delete-pages, extract-pages, split |
| convert | create-from-images, export-images, export-text, export-word, print, compress |
| navigate | find, go-to-page, properties |
| pagetools | crop-pages, watermark, header-footer, bates, flatten |
| ocr | ocr |
| protect | redact-search, redact-apply, protect-password, remove-password, sanitize |
| compare | compare |
| certsign | sign-certificate, validate-signatures |
| forms | forms-prepare, forms-clear, forms-export-data, forms-import-data |
| home | preferences, shortcuts, command-palette, about |

## Checking your work

* `npx tsc --noEmit` must report no errors in your files.
* `npx vitest run tests/<id>` for unit tests (jsdom; pdf-lib works in tests, pdf.js rendering does not).
* `npx vite build` must succeed.
