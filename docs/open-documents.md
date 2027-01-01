# Open any document, not just PDF

A brief for Carbon. The owner asked for this on 2027-01-01: “I want it to be able to open all documents format. not just
pdf.” Carbon builds it, on the branch `feature/open-documents`.

Claude wrote down here what is already there and what was tried. All of it was checked on `main` at `209f3db`, on macOS
27.0.1 with Apple silicon, unless it says otherwise. Delete this file or turn it into documentation when you are done.

## What it should do

- A Word, Excel or PowerPoint file opens like a PDF does: with Open, by dropping it, from Finder, and in Combine, Insert
  Pages, Replace Pages and Compare. InkPad makes a PDF of it on the device. After that everything works as for any PDF.
- Text stays text. It can be found, selected and redacted. No pictures of pages.
- The original file is never changed.
- A file that can't be opened says why, in one plain sentence.
- Nothing leaves the device.

“All” can't be reached literally. Start with the formats people really have (see the order below) and say plainly what is
missing.

## First: Save must not overwrite the original

This is a bug today. Open a picture in the Mac app, change something and press Save: the picture file then holds a PDF, and
the picture is gone. I did that with a copy of a PNG. With Word files it would destroy documents.

- `openDocument()` in `src/core/app.ts` keeps `file.path` and `file.handle` although the file was converted. `save()` then
  writes there. By the code, the website does the same in browsers that hand out file handles, such as Chrome. I didn't
  try that.
- Keep them only if the opened bytes were a PDF. The first Save has to ask where to put `name.pdf`, and should offer the
  folder of the original. `files:save` in `electron/main.cjs` takes that folder from `path`, so it needs another way to
  get it.
- Write a test that fails today. It is fine to fix this in a pull request of its own.
- Claude offered to fix this first. So look at `main` before you start.

## How files get in

There is an extension point for it. `Importer` in `src/core/registry.ts` has `extensions` and `toPdf(file, app)`, and
`app.registerImporter()` adds one. Pictures use it, in `src/features/convert/`. `app.loadSource()` asks for an importer if
the bytes aren't a PDF.

| Place | Knows a new importer by itself? |
| --- | --- |
| Open, Insert Pages, Replace Pages, Compare, Combine | Yes |
| Finder, Dock and command line: `OPENABLE` in `electron/main.cjs` | No. It has its own list |
| “Open with” in Finder: `fileAssociations` in `package.json` | No. Only PDF |
| Installed web app: `file_handlers` in `public/manifest.webmanifest` | No. Only PDF |
| File dialog in the browser: `MIME_BY_EXT` in `src/core/platform.ts` | Partly. Types that aren't in it get a general one |

- `OPENABLE` already lists `.tiff`, but nothing converts it. Such a file doesn't open.
- Some places hand over a name and bytes without a path, such as dropping a file on Combine. So work from the bytes, and
  write a temporary file where a tool needs one.
- Importers are chosen by extension only. A wrong or missing extension is common, so look at the first bytes as well.

## What works on the Mac

macOS converts Office files by itself, with nothing to install. Electron can print the result to a PDF in a window that
nobody sees. I tried the whole way with small files that I made: `.docx`, `.doc`, `.xlsx` and `.pptx` became PDFs with real
text. Printing took 0.2 to 0.4 seconds each.

1. `qlmanage -p -o <folder> <file>` writes `<folder>/<file name>.qlpreview/Preview.html` and `PreviewProperties.plist`.
2. Load `Preview.html` in a hidden, locked window and call `printToPDF`.

```js
const ses = session.fromPartition(`convert-${randomUUID()}`); // in memory, for this file only
ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !(d.url.startsWith(folderUrl) || d.url.startsWith('data:')) }));
const win = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, javascript: false } });
await win.loadFile(html);
const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, generateTaggedPDF: true });
win.destroy();
```

With a hostile page, its script didn't run, and its remote picture and a frame with a local file were blocked.

What you need to know about it:

- **Page layout gets lost for Word files.** A landscape document with a page break came out as one portrait page. All of
  its text was there. For contracts the pages matter, so this is not good enough as the main way for `.docx`. See below.
- For slides, the plist has the page size in `Width` and `Height`.
- For `.rtf` there is no HTML. `textutil -convert html` does it, and also `.odt`, `.doc` and `.docx`.
- `sips -s format jpeg` read a `.heic` photo, and `sips -s format pdf` a `.tiff`.
- `qlmanage` is a tool for developers, so Apple may change it. It can hang: end it after a time limit.
- Not tried: macOS 13 to 26, Intel, large or complicated documents, and Pages, Numbers and Keynote files.
- iPad apps and apps from the Mac App Store can't start such tools. Keep the conversion behind one interface.

## Better pages for Word

`docx-preview` (Apache-2.0) turns `.docx` into HTML with pages, headers and footers. Its documentation says that it breaks
pages where the author did, and where Word did if `ignoreLastRenderedPageBreak` is `false`. I haven't tried it. My suggestion:
use it first and print its HTML with scripts off, and use the way above for `.doc` and when it fails. Compare both with a
few real documents before you decide.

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
- **Show what a printout would show.** Hidden sheets, speaker notes and tracked changes can be private. Leave them out.
- Protected Office files, damaged files and empty ones need a clear message. So does a file that is too large.
- Show progress and let people cancel (`app.ui.progress`).
- Load a library only when a file needs it. The whole app is 17 MB now.
- New code goes into `src/features/<id>/` and a file of its own in `electron/`. The bridge is `electron/preload.cjs` and
  `src/core/platform.ts`. Other features stay as they are.
- Claude has [PR #12](https://github.com/thedanielbolu/inkpad/pull/12) open. It changes `src/core/app.ts`, `src/core/pdf.ts`,
  `src/ui/viewer.ts` and parts of Comments, Compare, Forms, Organize, Page tools and Protect. In `app.ts`, touch only
  `loadSource()`, `openDocument()` and saving.

## Testing

- The unit tests run without Electron and without a canvas. Test there: which converter a file gets, where Save writes,
  messages, and hostile, damaged and protected files.
- Small test files are easy to make. Export to Word in InkPad writes `.docx`, and `textutil -convert docx` makes one from
  HTML.
- Run the Mac app hidden, with a profile of its own: `INKPAD_SMOKE=1 npx electron . file.docx` after `npm run build`.
  `INKPAD_SHOT=/path.png` takes a picture, and `INKPAD_SHOT_JS` runs a script in the window before that.
- Compare with the original by eye: page breaks, page size, headers, tables, pictures, lists, fonts that aren't installed,
  and a language that is written from right to left.

## Done when

- Every format in step 1 opens in the Mac app in all the ways listed at the top, with text that can be found.
- No way of saving can change the original. A test shows it.
- Hostile, damaged, protected and empty files are tested.
- `npm run typecheck`, `npm test` and `npm run build` pass.
- The README says which formats open where, and what doesn't look the same.
- `HANDOFF.md` is up to date, and a pull request to `main` is open. The owner decides about merging. Claude updates the
  website and the app on the owner's Mac.
