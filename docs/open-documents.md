# Open any document, not just PDF

A brief for Carbon. The owner asked for this on 2027-01-01: “I want it to be able to open all documents format. not just
pdf.” Carbon builds it, on the branch `feature/open-documents`.

Claude wrote down here what is already there and what was tried. It was checked on `main` at `209f3db`, on macOS 27.0.1 with
Apple silicon and Electron 45.6.2, unless it says otherwise. Delete this file or turn it into documentation when you are
done.

## What it should do

- A Word, Excel or PowerPoint file opens like a PDF does: with Open, by dropping it, from Finder, and in Combine, Insert
  Pages, Replace Pages and Compare. InkPad makes a PDF of it on the device. After that everything works as for any PDF.
- Text stays text. It can be found, selected and redacted. No pictures of pages.
- Everything that a printout would show is there: all sheets, rows, columns, slides and pages.
- The original file is never changed.
- A file that can't be opened says why, in one plain sentence.
- Nothing leaves the device.

“All” can't be reached literally. Start with the formats people really have (see Order) and say plainly what is missing.

## First: nothing may overwrite the original

This is a bug today. Open a picture in the Mac app, change something and press Save: the picture file then holds a PDF, and
the picture is gone. I did that with a copy of a PNG. With Word files it would destroy documents.

- **One file.** `openDocument()` in `src/core/app.ts` keeps `file.path` and `file.handle` although the file was converted,
  and `save()` writes there. Keep them only if the opened bytes were a PDF. By the code, the website does the same in
  browsers that hand out file handles, such as Chrome.
- **Several files at once** become one document that keeps the path of the first and doesn't count as changed. If the first
  is a PDF, Save writes all pages into it without asking. So `openFiles()` has to drop path and handle then, as
  `combineFiles()` in `src/features/organize/combine.ts` does.
- **Export to Word and Export as Text** suggest `report.docx` and `report.txt`, which can be the name of the original. Add
  something to the name in `src/features/convert/exporttext.ts`.
- The first Save has to ask where to put `name.pdf`, and should offer the folder of the original. `files:save` in
  `electron/main.cjs` takes that folder from `path`, so it needs another way to get it.
- Write tests that fail today. It is fine to do this in a pull request of its own. Claude offered to do it first, so look at
  `main` before you start.

## How files get in

`Importer` in `src/core/registry.ts` has `extensions` and `toPdf(file, app)`, and `app.registerImporter()` adds one. Pictures
use it, in `src/features/convert/`.

| Place | Knows a new importer by itself? |
| --- | --- |
| Open, Insert Pages, Replace Pages, Compare, Combine | Yes |
| Finder, Dock and command line: `OPENABLE` in `electron/main.cjs` | No. It has its own list |
| “Open with” in Finder: `fileAssociations` in `package.json` | No. Only PDF |
| Installed web app: `file_handlers` in `public/manifest.webmanifest` | No. Only PDF |
| File dialog in the browser: `MIME_BY_EXT` in `src/core/platform.ts` | Partly. Types that aren't in it get a general one |

- **Two places pick the importer**, both by extension only: `loadSource()` in `src/core/app.ts`, and `pdfBytesFor()` in
  `src/features/organize/pdfgen.ts`, which Combine uses for a new document. Put that into one function in
  `src/core/registry.ts`, and look at the first bytes too. Wrong and missing extensions are common.
- **Put the new types into `build.mac.fileAssociations`**, with `"role": "Viewer"` and `"rank": "Alternate"`. The list that is
  there now also goes into the Windows installer, which would make InkPad the program for Word files there.
- **Work from the bytes.** The website never has a path. Write a temporary file where a tool needs one.
- `loadSource()` renames `contract.docx` to `contract.pdf`. Next to its own PDF, both sides of Compare then have the same
  name. Keep the original name there.
- `OPENABLE` already lists `.tiff`, but nothing converts it. Such a file doesn't open.

## What works on the Mac

macOS converts Office files by itself, with nothing to install. Electron can print the result to a PDF in a window that
nobody sees. I tried it with small files that I made. `.docx`, `.doc`, `.pptx` and an `.xlsx` with one sheet became PDFs with
real text. Printing took 0.2 to 0.6 seconds each.

1. `qlmanage -p -o <folder> <file>` writes `<folder>/<file name>.qlpreview/Preview.html` and `PreviewProperties.plist`.
2. Load the HTML in a hidden, locked window and call `printToPDF`.

```js
const ses = session.fromPartition(`convert-${randomUUID()}`); // in memory, for this file only
ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !(d.url.startsWith(folderUrl) || d.url.startsWith('data:')) }));
const win = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, javascript: false } });
await win.loadFile(html);
const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, generateTaggedPDF: true });
win.destroy();
```

With a hostile page, its script didn't run, and its remote picture and a frame with a local file were blocked. `folderUrl`
has to end with a slash.

**This loses content without an error if you print only `Preview.html`:**

- **Excel with several sheets.** `Preview.html` then is only a frame with tabs. Of two sheets with 200 rows each, almost
  nothing was in the PDF. Each sheet is a file of its own. The plist lists them under `Attachments` as `…/Sheet0.html`,
  `…/Sheet1.html`, and `DumpedAttachmentFileName` is the name on disk, which changes each time. Print each one and join the
  PDFs. Hidden sheets aren't in there, which is right.
- **Excel with wide tables.** Columns that don't fit are cut off. Make the page as wide as the table. Its width in pixels is
  in the `viewport` line of each sheet, 96 to an inch.
- **Word.** All the text is there, but a landscape document with a page break came out as one portrait page. For contracts
  the pages matter, so don't use this as the main way for `.docx`. See below.
- **TIFF with several pages.** `sips -s format pdf` only takes the first page. `tiffutil -extract 0`, `1` and so on gives the
  single pages.

Other things to know:

- For slides, the plist has the page size in `Width` and `Height`. Hidden slides and speaker notes are left out.
- `qlmanage` gives no HTML for `.rtf`, `.txt` and `.html`, and crashes on `.md`. `textutil -convert html` does `.rtf`, `.txt`
  and `.odt`. Print `.html` as it is in the locked window. Use a library for `.md`.
- `sips -s format jpeg` reads a `.heic` photo.
- **The PDF gets a wrong title**, such as `Preview.html` or the full path of the temporary file, and InkPad keeps it when it
  saves. Set it to the name of the original, as `imagesToPdf()` does.
- **The same file has to give the same PDF every time.** Recovery finds unsaved changes by a hash of the PDF
  (`src/features/home/recovery.ts`), but Chromium and pdf-lib write the time into it. Take out `CreationDate` and `ModDate`.
  Pictures have this problem today.
- `qlmanage` is a tool for developers, so Apple may change it. It can hang: end it after a time limit.
- Not tried: `.ppt`, `.xls`, Pages, Numbers and Keynote files, large or complicated documents, macOS 13 to 26, and Intel.
- iPad apps and apps from the Mac App Store can't start such tools. Keep the conversion behind one interface.

## Better pages for Word

`docx-preview` (Apache-2.0) turns `.docx` into HTML with pages, headers and footers. I read its documentation and source, but
haven't tried it. My suggestion: use it first, and the way above for `.doc` and when it fails. Compare both with a few real
documents before you decide.

- `ignoreLastRenderedPageBreak: false`, or only the breaks that the author put in by hand count.
- `useBase64URL: true`, or pictures and fonts are `blob:` addresses that the locked window can't load.
- `inWrapper: false`, or there is a grey frame.
- Give each section an `@page` rule with its size, or everything is printed on portrait Letter paper.
- It needs a page with scripts. InkPad's own window will do, because its content policy stops scripts and remote pictures of
  the document. Then print the finished HTML in the locked window.

## Website, Windows and Linux

Those tools are only on a Mac. The website needs libraries, and a browser can't make a PDF from HTML by itself. Do the Mac
app first. Then bring to the website what works well there, and let the rest say that the Mac app can open it.

What npm said on 2027-01-01:

| Package | Version | Licence | Remark |
| --- | --- | --- | --- |
| `docx-preview` | 0.4.1 | Apache-2.0 | `.docx` with pages |
| `mammoth` | 1.13.1 | BSD-2-Clause | `.docx` as plain HTML, no layout. Doesn't clean hostile files |
| `pptx-preview` | 1.0.7 | ISC | `.pptx` |
| `xlsx` | 0.18.5 | Apache-2.0 | Two known security problems (high) without a fix on npm: GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9. Don't use this version |
| `exceljs` | 4.4.0 | MIT | `.xlsx`, 22 MB unpacked |
| `marked`, `dompurify` | 18.4.5, 3.5.3 | MIT, MPL-2.0 or Apache-2.0 | Markdown, and cleaning HTML |
| `utif2` | 4.1.0 | MIT | `.tiff` |
| `libheif-js` | 1.23.7 | LGPL-3.0 | `.heic`. Keep it as a file of its own, and name the licence |
| `@matbee/libreoffice-converter` | 2.7.2 | MPL-2.0 | LibreOffice, 254 MB unpacked. Too large for the website |

`.docx`, `.xlsx` and `.pptx` are zip files with XML, and `fflate` is already in the project.

## Order

1. Mac: `.docx`, `.doc`, `.pptx`, `.ppt`, `.xlsx`, `.xls`, `.rtf`, `.odt`, `.txt`, `.md`, `.csv`, `.html`, `.heic`, `.tiff`
2. Mac: `.pages`, `.numbers`, `.key`, `.ods`, `.odp`, `.epub`
3. Website: what works well without the Mac tools

## Keep in mind

- **Treat every document as hostile.** No macros, no scripts, no network, no other local files. Never pass a name through a
  shell: use `execFile` with a list of arguments, and a file name that you chose. Use a folder of its own for each file and
  delete it afterwards, also after an error.
- **Private things stay out**, such as hidden sheets, speaker notes, comments and tracked changes.
- **Let people cancel.** `app.ui.progress(title, { cancellable: true })` only sets `cancelled`, so check it while you wait, as
  `src/features/convert/print.ts` does, and stop the main process through a second bridge method. Today `toPdf()` can't say
  that it was cancelled, because whatever it throws is shown as an error. Let it return `null` for that.
- **Messages.** Hand the reason back from the main process as a value and throw it in `src/core/platform.ts`. If the main
  process throws, Electron puts “Error invoking remote method” in front of it. `reportError()` drops reasons of 160
  characters and more. Protected, damaged, empty and very large files each need one.
- Load a library only when a file needs it. The website is 17 MB now.
- New code goes into `src/features/<id>/` and a file of its own in `electron/`. The bridge is `electron/preload.cjs` and
  `src/core/platform.ts`. Other features stay as they are, except for the places named above.
- Claude's [PR #12](https://github.com/thedanielbolu/inkpad/pull/12) may still be open. It changes `ARCHITECTURE.md`,
  `src/core/app.ts`, `src/core/export.ts`, `src/core/pdf.ts`, `src/ui/viewer.ts` and parts of Comments, Compare, Forms,
  Navigate, Organize, Page tools and Protect. In `app.ts`, touch only `loadSource()`, `openFiles()`, `openDocument()` and
  saving until it is merged.

## Testing

- Unit tests run without Electron and without a canvas, and GitHub runs them on Linux, without `qlmanage`, `textutil` and
  `sips`. Put small test files into `tests/` instead of making them during a test. Test there which converter a file gets,
  where Save writes, and the messages.
- The locked window only exists in Electron. Test hostile files there, and write in `HANDOFF.md` what you ran.
- Run the Mac app hidden, with a profile of its own: `INKPAD_SMOKE=1 npx electron . file.docx` after `npm run build`. It
  prints `SMOKE OK` even if it skipped the file, because `OPENABLE` didn't know the ending. So check that `pages` in that
  line isn't 0. `INKPAD_SHOT=/path.png` takes a picture, and `INKPAD_SHOT_JS` runs a script in the window before that.
- Small `.docx` files are easy to make: Export to Word in InkPad writes them, and so does `textutil -convert docx`.
- Count what arrives: rows, sheets, slides and pages of the original against those in the PDF.
- Compare with the original by eye: page breaks, page size, headers, tables, pictures, lists, fonts that aren't installed,
  and a language that is written from right to left.

## Done when

- Every format in step 1 opens in the Mac app in all the ways listed at the top, with text that can be found and nothing
  missing.
- No way of saving can change the original. Tests show it.
- Hostile, damaged, protected and empty files are tested.
- `npm run typecheck`, `npm test` and `npm run build` pass.
- The README says which formats open where, and what doesn't look the same.
- `HANDOFF.md` is up to date, and a pull request to `main` is open. The owner decides about merging. Claude updates the
  website and the app on the owner's Mac.
