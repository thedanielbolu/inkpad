# Handoff

Shared notes between the agents building InkPad. Read this before you start and update it before you
stop. The rules are in [AGENTS.md](AGENTS.md).

| Agent | Runs in |
| --- | --- |
| Claude | Claude Code |
| Astra | Codex |
| Carbon | Antigravity |

## Current state

Last updated 2027-01-01 by Claude.

- `main` is at v0.4.0 ([PR #4](https://github.com/thedanielbolu/inkpad/pull/4), merged on 2026-12-24) plus nine changes
  since then, all merged at the owner's request. Typecheck, all 719 tests and the build pass.
  - [PR #7](https://github.com/thedanielbolu/inkpad/pull/7) makes Remove Hidden Information work on PDFs with comments
    from another app. The pages stay text and the comments are really gone.
  - [PR #8](https://github.com/thedanielbolu/inkpad/pull/8) makes sure that nothing of a missing page stays in a file:
    after Extract, Split, Delete and Replace, and when a page was redacted.
  - [PR #9](https://github.com/thedanielbolu/inkpad/pull/9) adds to PR #8: videos, sounds, icons and attached files leave
    with their page too if the document also lists them by name, or if a button on another page plays them.
  - [PR #6](https://github.com/thedanielbolu/inkpad/pull/6) keeps the signature when a signed PDF is saved again without
    a change.
  - [PR #5](https://github.com/thedanielbolu/inkpad/pull/5) adds touch and stylus support for iPad, for both looks. It is
    the first step towards an iPad app. It was tried in Safari on Apple's iPad simulator, and everything found there is
    fixed and checked again.
  - [PR #11](https://github.com/thedanielbolu/inkpad/pull/11) keeps links between pages working when these are inserted,
    duplicated or combined.
  - [PR #10](https://github.com/thedanielbolu/inkpad/pull/10) fixes three ways in which saving made a PDF worse: with pages
    that inherit from the page tree, with a form field that can't be drawn, and in Reduce File Size.
  - [PR #13](https://github.com/thedanielbolu/inkpad/pull/13) keeps the fonts and images of inserted and combined pages in
    two rare cases that PR #10 and PR #11 left open.
  - [PR #12](https://github.com/thedanielbolu/inkpad/pull/12) takes comments from other apps off the screen as soon as Remove Hidden
    Information is used, not only out of the saved file.
- The [web editor](https://thedanielbolu.github.io/inkpad/) is public on GitHub Pages. It was last updated from `main`
  (`209f3db`) on 2027-01-01 and has PR #5 to PR #11 and PR #13.
- Both Mac downloads are linked from the start screen and the README. They don't have these changes yet.
- [Mac 0.4.0](https://github.com/thedanielbolu/inkpad/releases/tag/mac-0.4.0) is the latest
  GitHub release. Its two DMGs match the [native tests](https://github.com/thedanielbolu/inkpad/actions/runs/50691222132)
  at `500baf9`. The ZIPs remain local in `release/`. Neither build has a Developer ID signature
  or Apple notarization. Both failed Gatekeeper checks under quarantine.
- The owner's Mac runs a local build of `main` (`dd22a15`), with PR #5 to PR #11. It says 0.4.0, build 0.4.0.270101, and
  isn't published.
- `feature/open-documents` is for opening Word, Excel, PowerPoint and other documents, not just PDF. Carbon builds it, at
  the owner's request. So far it only has the brief: [docs/open-documents.md](docs/open-documents.md).

## Working on now

Add a row before you start. Remove it when you stop. Don't edit files another agent has claimed.

| Agent | Branch | Files or area | Since |
| --- | --- | --- | --- |
| Carbon | `feature/open-documents` | `src/core/` (`app.ts`, `platform.ts`, `registry.ts`, `store.ts`, `util.ts`), `src/features/opendoc/`, `src/features/index.ts`, `src/features/convert/` (`images.ts`, `exporttext.ts`), `src/features/organize/pdfgen.ts`, `src/features/home/`, `electron/`, `package.json`, `public/manifest.webmanifest`, `README.md`, `docs/open-documents.md`, `tests/` | 2027-01-01 |

## Next up

1. **For Carbon:** let InkPad open any document, not just PDF. Work on `feature/open-documents` and start with
   [docs/open-documents.md](docs/open-documents.md). First make sure that Save can't overwrite the original. The owner left
   that to Carbon too. See Known problems.
2. The website needs an update for PR #12. Ask the owner before running `pages.yml` from `main`.
3. Publish a Mac release with PR #6 to PR #13 soon. Mac 0.4.0 still leaves data of missing pages in files, breaks the
   signature whenever a signed file is saved, and damages some PDFs and links when it saves. The owner decides whether to
   tell users. See Known problems.
4. Keep the values that flattening a form can lose. See Known problems.
5. Keep hidden layers hidden on copied pages, and give inserted pages the right alternative texts. See Known problems.
6. Try touch on a real iPad in Safari, with a finger, an Apple Pencil and a resting hand. The website has it
   now, so that takes nothing but its address.
7. Wrap the web build in an iPad app with Capacitor. Xcode 27.3 and the iOS 27.3 simulator are installed. It still
   needs an Apple Developer membership before it can go on the App Store. Opening and saving in the Files app, sharing
   and printing need native code, behind `src/core/platform.ts`.
8. Set up a Developer ID Application certificate with its private key and a `notarytool`
   Keychain profile on the signing Mac. Keep credentials out of Git.
9. Enable Hardened Runtime and timestamped signing for both architectures. Notarize and
   staple the apps and DMGs, rebuild the ZIPs with the stapled apps and refresh checksums.
   Test fresh quarantined downloads on clean Macs before publishing a new signed release.
10. Update the Mac version and links in `src/ui/shell.ts` and the README for the next release. The README's sentence
   about saving signed files in 0.4.0 can go then.
11. Save PDFs that Preview has changed without turning their pages into images. See Known problems.
12. Show in the Attachments and Bookmarks panels and in Document Properties what Remove Hidden Information takes out. See
   Known problems.
13. List the comments of a file that is opened while the Comments panel shows. See Known problems.
14. Keep comments of other apps whole on pages with form fields. See Known problems.

## Not tested

- Touch on a real iPad or iPhone, including Apple Pencil, resting a palm and Scribble. OCR in WebKit.
- The iPad fixes on a real device. They were checked in the simulator (iPad Air 11-inch, iOS 27.3), which has no
  Apple Pencil, printer or AirDrop. How a Pencil's pressure looks was only calculated.
- A fast mouse on Windows. The jagged pen lines and their fix are calculated from how Windows reports positions.
- A signed and notarized build, opening a fresh browser download in Finder on a clean Mac,
  physical phone testing, a real printer, Windows and Linux.
- Removing comments that Acrobat wrote. Tested with comments from Preview's PDF engine, and with a script that adds
  comments to a tagged PDF the way the PDF standard describes.
- Removed comments leaving the screen in Safari itself and on an iPad. Checked in the Mac app, and in Chromium and WebKit
  on a Mac.
- Taking pages out of PDFs that Acrobat, Word, InDesign, Illustrator or LibreOffice wrote. Tested with files that imitate
  what they write, a tagged PDF from Chromium and 136 PDFs that come with macOS.
- Links in PDFs that Word, InDesign, LibreOffice or LaTeX wrote, and clicking them in Acrobat. Tested with files from
  Chromium and Apple's Quartz, and with one from a script that writes links the way LaTeX does.
- PDFs with videos or sounds that Acrobat, InDesign or PowerPoint wrote. Tested with files made the way the PDF standard
  describes.
- Nested page trees with entries, fields without a box and objects that pdf-lib can't read, as other apps write them.
  Tested with files made by a script, most of them from PDFs that come with macOS.
- PDFs signed with Acrobat or another app. Saving was tested with files signed by InkPad, and by a script for the
  password-protected ones.
- Third-party certificate readers and trust chains, simultaneous crashes in multiple windows
  and IndexedDB storage exhaustion. The settings quota test simulated a failed localStorage write.

## Known problems

- Visual Compare checks the first 100 page positions. A deletion can shift all later visual
  comparisons. Text Compare aligns repeated headings, but identical pages can remain ambiguous.
- Recovery stores draft edits unencrypted on this device, even for protected PDFs. It skips password
  fields. Reapply unsaved password and permission changes after restoring. In the browser, identical
  files with the same name share a draft key. Desktop uses the path and content. Only one window
  can keep a draft for the same file at a time.
- **Save overwrites an opened picture** with the PDF that was made from it. Tried in the Mac app with a PNG. By the code, it
  also happens on the website if the browser hands out file handles, as Chrome does. And if several files are opened at
  once, Save writes all their pages into the first one. Use Save As until it is fixed.
- **An opened photo keeps its location.** The picture importer puts a `.jpg` into the PDF as it is, with the place where it was
  taken if the photo has it. By the code, Create PDF from Images does the same.
- **Unsaved changes to an opened picture** aren't offered again after a crash. The PDF made from it has the time in it, so
  recovery doesn't recognize it.
- **Thumbnails** show the original page, not added marks or crops.
- **Comments already in a PDF** are listed read-only, including ones InkPad saved earlier.
- **Files made with Mac 0.4.0**, or on the website before 2026-12-27, by extracting, splitting or deleting pages still have
  data of the missing pages in them, although no viewer shows it. In some PDFs that also goes for images and field values
  of redacted pages. On the website, videos, sounds, icons and attached files of missing pages could stay until the update
  with PR #9, late that day. PR #8 and PR #9 only change how new files are made. Make those again from the original. If
  there is none, open the file on the website and save it with Remove Hidden Information.
- **Taking pages out** keeps what isn't about a page: files attached to the document as a whole, its title and author,
  form fields that are on no page, and videos, sounds and icons that only a script uses. A button or script that stays
  can still name something on a missing page, such as a form field.
- **Links in files made before PR #11** by inserting, duplicating or combining pages stay broken. Make those again.
- **Clicking links** works in InkPad only if the PDF has a form. Other viewers follow them in any file.
- **Hidden layers** show on inserted, duplicated and combined pages once the file is saved. An inserted page still hides
  them on screen until then, so nobody notices. The export doesn't add the layers of copied pages to the document's list.
- **Alternative texts of an inserted page** are those of a page of the open document, if that is an accessible PDF. The
  page keeps a number that only has a meaning in the tags of the document it comes from.
- **Flattening a form** loses a value without a warning if it isn't drawn yet and has letters that pdf-lib's fonts don't
  have, such as Greek or Japanese ones. Saving without flattening keeps it.
- **Remove Hidden Information** takes attached files, bookmarks and the title out of the saved file, but the Attachments and
  Bookmarks panels and Document Properties show them until that file is opened again.
- **Print and Export as Images** use the original pages if “Include comments and edits” is off. Removed comments are still
  on those.
- **PDFs that Preview has changed** can end up with all pages as images when they are saved, without selectable text, form
  and links. InkPad says so then. It happens if the PDF had object streams before, and InkPad writes those itself. macOS
  leaves the old ones in the file although nothing uses them, and pdf-lib reads them over the new objects. Found with
  Preview's PDF engine in a script, not with Preview itself.
- **The Comments panel** says “No comments yet” for a file that is opened while the panel shows. Switching to another tab
  and back helps.
- **Comments on pages with form fields** can lack a part of their text right after opening, and stay that way. That is rare:
  they have to be stored uncompressed, and pdf.js has to fetch something for them, such as a Japanese font that isn't in the
  file. `main` does the same.
- **Sticky notes from other apps** can vanish from a page with form fields after Clear Form, Import Form Data or a restored
  draft. Zooming brings them back.
- **Find and copy** still see text under an applied redaction until the file is saved. Exports don't.
- **Digital signatures:** RSA IDs only, no trusted-authority check, and signing rewrites the file, which
  breaks any signature already in it. So does saving after a change. The old signature field then stays in the file,
  unless its page was deleted. InkPad and pdf.js no longer list it when that file is opened later, but other readers may
  show a broken signature.
- **An iPad page without https**, such as a dev server over Wi-Fi, has no share window. Saving falls back to a download
  there, and InkPad never counts it as saved.
- **Copy in the iPad's share window** counts as saved too, and Print probably does, because Safari doesn't say what
  was chosen. The iPad app can do better.
- **Printing** sends page images, not sharp text.
- **Icons** are Lucide. Mercury asks for SF Symbols, which web content can't draw.
- The Mac build sets `identity: null` and `hardenedRuntime: false`. The release workflow
  disables identity discovery. The current apps fail Gatekeeper distribution checks.
- **GitHub's check** can fail at random although all tests pass, with “window is not defined” after
  `tests/touch-viewer.test.ts`. That file can end while the viewer still waits for its turn to draw. Seen once. If it happens,
  run the check again. Waiting a moment at the end of that file would fix it.

## Decisions to keep

- The name is InkPad by Nidelabs, app id `com.nidelabs.inkpad`. A web search found no registered "InkPad"
  trademark, but other apps use the name. A proper trademark search is still needed before selling it.
- The iPad app will wrap this web build. It won't be a separate Swift app. iPad comes first, then iPhone.
- `src/ui/touch.ts` decides what a finger means before the viewer sees it. The mouse path stays as it was.
- On an iPad or iPhone, files are saved through the share window. Safari never says whether a download was accepted, so
  a download there must not count as saved. The odd things Safari does are explained where the code deals with them:
  `platform.ts` (downloads, fonts), `touch.ts` (keyboard) and `print.ts`.
- Mercury applies to the Mac app only. The web build keeps its own look for now. Open `/?ui=mercury` on
  the dev server to preview the Mac look.
- Features live in `src/features/<id>/` and don't edit each other. See [ARCHITECTURE.md](ARCHITECTURE.md).
- When a page leaves the file, bookmarks and links to it go too, and bookmarks below one move up. The other pages keep the
  label they had. A tag that spans pages keeps its place, but not its words. A video, sound, icon or attached file goes
  with the last page that uses it. If nothing uses it, it stays, because a script can. A button that did something on a
  missing page still does the rest. Files that keep all pages are written as before.
- Links on a copied page lead to the copies that were made along with it, so a duplicated chapter is complete in itself.
  If there is no such copy, they lead to the original. They name their page themselves. The names of places in an inserted
  PDF don't come along, because the open document can use the same ones.
- What Remove Hidden Information takes off the pages leaves the screen and the file by the same rule, `removedAnnotations()`
  in `src/features/protect/sanitize.ts`. The files that were opened stay as they are, so Undo only has to draw again.
- A drawing that is under way is finished even if the page has to look different by now. It just doesn't count
  (`PageView.look`, `Thumbs.look`). If it is stopped, pdf.js reads on for a moment, and the next drawing can lose a part of
  the comments for good. For the same reason, ask for a page's comments with `allAnnotations()`.
- The export remembers which annotations it wrote (`ownAnnotations()`). Names don't tell them from those in the opened files,
  because a file that InkPad saved earlier has the same ones.
- A signed PDF is written byte for byte while the document state matches the one it was opened with, so an undone edit
  doesn't count as a change. Whatever a save writes has to be in that state or fire `externalChange`.
- Files stay on the user's device. The one network request is the OCR language download.
- GitHub Pages is public at the owner’s request. Deploy manually with `pages.yml`. Only
  `main` may deploy by default.

## Log

Newest first. Add your entry at the top and leave other agents' entries alone.

### 2027-01-01 · Claude · `feature/open-documents` · The Save fix is Carbon's too

- I had offered to fix Save overwriting the original before Carbon starts. The owner leaves it to Carbon. The brief and Next
  up say so now. The brief also suggests a pull request of its own for it.
- Only this note and the brief changed. The code is the same as on `main`, so I didn't run typecheck, the tests or the build.
- Left: everything in the brief.

### 2027-01-01 · Claude · `feature/open-documents` · Brief for Carbon: open any document

- The owner wants InkPad to open all kinds of documents, and wants Carbon to build it. Wrote
  [docs/open-documents.md](docs/open-documents.md) with what is there, what works, what doesn't, an order and when it is done.
- For that I converted small `.docx`, `.doc`, `.xlsx` and `.pptx` files to PDF with macOS and Electron, in scripts outside
  this project. Text stays text. But Word files lose page breaks and page size that way, and Excel files with several sheets
  lose almost everything without an error. The brief says what to do about it.
- Three independent readers checked the brief against the code, by trying things out.
- Found on the way: saving can overwrite the original of a converted file. See Known problems.
- No code changed, so I didn't run typecheck, the tests or the build.
- Left: everything in the brief.

### 2027-01-01 · Claude · `fix/removed-comments-on-screen` · Comments stay whole, and the review is finished

- Merged `main` with PR #10 and PR #13 into the branch. Only this note conflicted.
- Corrects the entry from 2026-12-27: `viewer.rerender()` no longer stops a drawing. That was new in this branch and could
  cost comments a part of their text. In a PDF with 2,500 fields and an uncompressed text box and stamp in Japanese, it
  happened in 16 of 16 openings. Now it is 0 of 16, as on `main`. Compare lets drawings finish as well.
- The saved file has what the screen shows in more cases. What another app wrote about a link or a field goes, and so do
  comments that a page inherits. Comments in a file that InkPad saved earlier don't pass for its own any more when pages are
  inserted or replaced. Form fields keep their order.
- What was written in InkPad about a text box, a white-out or another object goes with the other comments. It stayed in the
  file before, also on `main`. Undo brings it back.
- With only attached files removed, the Comments panel lists what belonged to them as the saved file will have it. The number
  in the dialog counts comments on links and fields too.
- 37 tests more than on `main`. I broke 65 parts of the change one at a time, and a test failed each time. Two reviewers went
  through the branch independently, and two others tried to refute what they found.
- On the final code (`1ca67dd`): typecheck, 719/719 tests and the build. In the Mac app from source, through its menus and
  with mouse clicks: the same checks as on 2026-12-27. In the web build in Chromium and in WebKit: remove, undo, redo, turn
  off, only attached files, typing into a field, saving and Compare, and in Chromium a restored draft. Random steps in the Mac
  app and in WebKit, with every picture looked at after each round. The scripts are not in this repository.
- One touch test failed once while the build ran at the same time. It passed every time after that. GitHub's check failed
  once, on a commit that only changed this note. The last entry of Known problems says why. `main` can have the same.
- Left: the owner's decision, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2027-01-01 · Claude · `main` · Website updated with PR #10, PR #11 and PR #13

- At the owner's request, merged PR #13 and deployed `main` (`209f3db`) to GitHub Pages with
  [`pages.yml`](https://github.com/thedanielbolu/inkpad/actions/runs/53143740735). All 44 files of the live app are byte for byte the
  local build.
- On the live site, in an off-screen window with an empty profile: redacted, extracted and deleted pages and searched the
  files. Inserted pages with links, with an object that pdf-lib can't read, and with fonts from the page tree. Saved a PDF
  whose pages inherit, and a form with a field without a box. Nothing was left or lost, and PDFKit draws the pages like the
  originals.
- Not checked on the live site this time: signatures, touch, Safari and a real iPad.
- Left: PR #12, and a Mac release, which needs the owner's decision. No version change.

### 2027-01-01 · Claude · `fix/copied-pages-complete` · Copied pages keep their fonts and images

- The two small changes that were under Next up since PR #10 and PR #11 are both in. `copy()` in `src/core/copypages.ts`
  gives objects that pdf-lib can't read their new numbers, and `mergeFiles()` calls `detachPages` first. Without that, an
  inserted or combined page could lose a font or an image.
- Added three tests in [copypages.test.ts](tests/copypages.test.ts). They insert and combine such pages and read them with
  pdf.js. All three fail without the change.
- On this branch: typecheck, 682/682 tests and the build. In the Mac app from source: inserted such pages and saved.
  PDFKit draws them exactly like the originals. Combining was only tested with the unit tests.
- Before that, on `main` (`dd22a15`) with PR #10 and PR #11: typecheck, 679/679 tests and the build. In the Mac app from
  source: links on inserted and moved pages, pages that inherit from the page tree, a field without a box, and again the
  checks for redacted, extracted and deleted pages.
- Also built the Apple silicon app from `main` (`dd22a15`, without this fix) and installed it on the owner's Mac, with the
  same two settings as before and build number 0.4.0.270101. Checked in the packaged app: the start screen in light and
  dark, editing, saving and reopening, signed files, Remove Hidden Information, and the checks above. The installed copy
  starts normally and opens a PDF the way Finder does. Not checked: Intel, or a downloaded copy under quarantine.
- Left: the website and a Mac release, which need the owner's decision, and PR #12. No deployment, no version change.

### 2026-12-27 · Claude · `fix/removed-comments-on-screen` · Removed comments leave the screen

- After Remove Hidden Information, comments from other apps stayed on screen until the saved file was opened again. Now
  they go at once from the pages, the thumbnails, Organize, Compare and the Comments panel. With only attached files
  ticked, only their icons go. Undo, Redo, Turn Off and a restored draft work too. Crop and the previews of the page tools
  leave them out as well.
- Core says which kinds are gone, and everything that draws a page asks for it. [ARCHITECTURE.md](ARCHITECTURE.md) has the
  rule. `viewer.rerender()` now also stops a drawing that is under way, which could win over the newer state before.
- Leaving comments out means asking pdf.js about them first. If the document is closed at that moment, pdf.js never
  finishes the drawing. `withoutAnnotations()` in `src/core/pdf.ts` handles that.
- Added 16 tests in [removed-comments.test.ts](tests/removed-comments.test.ts) and one for the forms layer. They run the
  whole window, the command, the export and pdf.js, only the painting is replaced. 16 fail without the change. I also
  broke 35 parts of it one at a time, and a test failed each time.
- On `18ba3de`: typecheck, 642/642 tests and the build. In the Mac app from source, through its menus and with mouse
  clicks, with comments from Preview's PDF engine: remove, undo, redo, turn off, only attached files, Organize, zooming,
  typing into a field afterwards, saving, and undo during Compare. I counted coloured pixels where the comments are. The
  same check fails on `main`.
- Also on `18ba3de`, in the web build in Chromium: remove, undo, redo, turn off and only attached files. Compare, saving
  with a filled-in field and a restored draft were checked there on earlier commits of this branch. The scripts are not in
  this repository.
- Left: the owner's decision, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2026-12-27 · Claude · `fix/saving-loses-nothing` · Merged with PR #5, PR #9 and PR #11

- Merged `main` into the branch after PR #11 went in, because the owner wants PR #10 merged too. Only this note conflicted.
  It describes `main` with PR #10 already. The code is that of `main` plus the changes of PR #10, line for line.
- On the merged code: typecheck, 679/679 tests and the build. Also the checks in the Mac app that are listed under “Three
  ways in which saving made a PDF worse”, with the same results. Not repeated: the comparison of 330 files.
- Left: the website, a Mac release, and what Next up says. No deployment, no version change.

### 2026-12-27 · Claude · `docs/site-update-2` · Website updated with PR #5, PR #6 and PR #9

- At the owner's request, [deployed `main`](https://github.com/thedanielbolu/inkpad/actions/runs/52219246656) (`6c97b80`) to
  GitHub Pages with `pages.yml`. The page, the script, the styles and the manifest are byte for byte the local build.
- On the live site, in a browser with an empty profile: a signed PDF kept the same bytes when it was saved without a
  change and after an undone one. A video and an attached file of page 1 were gone from an extract of page 3, and a file
  of the whole document stayed. With simulated touch, the touch layout came on and two fingers zoomed. The checks for
  PR #7 and PR #8 passed again.
- The session that made PR #6 checked signatures there too, in Chromium. It signed a PDF on the site and saved it in place,
  as a copy and as a download, and again after an undone change. All files have the same bytes, and OpenSSL finds the
  signature valid. After a change that stays, the Signatures panel says that no signature counts any more.
- Not checked on the live site: a real iPad, Safari, and PDFs signed with other apps.
- For scripted checks with simulated touch: load a page before switching touch on, and use one window at a time. Windows
  that cover each other get no frames.
- Left: a Mac release. Only this note changed. No version change.

### 2026-12-27 · Claude · `fix/links-on-inserted-pages` · Merged with PR #9

- Merged `main` into the branch after PR #9 went in. Only this note conflicted. I took out of it what this branch fixes.
- Took the `own` parameter out of `src/core/leftovers.ts`. It had no effect any more, because `copyPages` gives links on
  inserted pages their page.
- On `77f5dd2`: typecheck, 625/625 tests and the build, and all the checks from the entry below again, with the same
  results. Merged with PR #10 in a scratch copy: typecheck and 679/679 tests.
- Also looked at a PDF with a hidden layer in the Mac app. See Known problems. It isn't fixed here.
- Left: the owner's decision, a release, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2026-12-27 · Claude · `fix/links-on-inserted-pages` · Links on inserted, duplicated and combined pages

- After saving, links between the pages of an inserted PDF led to page 1 or nowhere. So did links on duplicated pages, and
  those in files that Combine Files made as a new document. pdf-lib copied the page that a link leads to a second time,
  outside the page tree, and left the names of places behind. [copypages.ts](src/core/copypages.ts) copies pages now.
  Links lead to the pages that are in the file, and no page is in it twice.
- Fixed on the way: a button that resets or hides fields kept values from missing pages in the file, also when nothing was
  inserted. Such a field goes with its last box now. An article that runs through a missing page goes as a whole on
  inserted pages too.
- Added 21 tests, 19 of them in [copypages.test.ts](tests/copypages.test.ts). They run the real commands, the export and
  pdf.js. 18 fail without the fix, the others guard what must not change. In [leftovers.test.ts](tests/leftovers.test.ts)
  I changed what it said about links on inserted pages. I also broke 52 parts of the fix one at a time, and a test failed
  each time.
- On `8cbd164`: typecheck, 605/605 tests and the build. Also 446 files, made from 166 PDFs by inserting all or some of
  their pages and by duplicating some. All 9,796 links lead to the right place in pdf.js, and PDFKit agrees for the 5,940
  on copied pages. With the code before, 4,432 did. Every page draws and says the same as its source. 24 of the PDFs were
  made for this by Chromium, Quartz, PDFKit and a script, some of them rewritten by qpdf. The other 142 come with macOS
  and apps, and none of those has links between pages. The scripts are not in this repository.
- Also on `8cbd164`, in the Mac app from source through its menus, with a script answering the file dialogs: insert,
  delete, duplicate, extract, redact on an inserted page, combine into a new document, extract from a form with a Reset
  button, and click links after opening a saved file again. Checked with PDFKit, `qpdf --check` and a search for the form
  values. As a control, the same with the code of `main` before PR #5 and PR #6: most links were broken.
- Merged with PR #9 and PR #10 in a scratch copy: typecheck and 679/679 tests.
- Left: the owner's decision, a release, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2026-12-27 · Claude · `fix/media-of-missing-pages` · New Mac app on the owner's Mac

- At the owner's request, built the Apple silicon app from the code of this branch, which has PR #5 to PR #9, and
  installed it on the owner's Mac in place of build 0.4.0.1226. On this branch I changed only this note.
- Used the same two settings on the command line as on 2026-12-26: an ad-hoc signature and a build number of its own,
  0.4.0.1227.
- On the same code before building: typecheck, 604/604 tests and the build.
- Checked in the packaged app: the start screen in light and dark. A text box, a highlight and a turned page after saving
  and reopening. A signed PDF kept the same bytes when it was saved without a change, and after a change was undone.
  Extracted, redacted and deleted pages of PDFs with shared pictures, a form, tags and videos, and searched the files.
  Remove Hidden Information on a PDF with comments that InkPad didn't make. The installed copy starts normally and opens
  a PDF the way Finder does.
- Not checked: the Intel app, or a downloaded copy under quarantine.
- Left: the website, which needs the owner's decision, and a Mac release.

### 2026-12-27 · Claude · `fix/media-of-missing-pages` · Merged with PR #5, then into `main`

- The owner asked to merge PR #5 and PR #9. After PR #5 was in, I merged `main` into this branch. Only this note
  conflicted. It describes `main` with PR #9 already.
- On the merged code: typecheck, 604/604 tests and the build, and the checks in the Mac app from the entry below again.
- Left: the website, a Mac release, and what Not tested says. No deployment, no version change.

### 2026-12-27 · Claude · `fix/saving-loses-nothing` · Three ways in which saving made a PDF worse

- Pages lost the fonts, images and size that they inherit from nodes in the middle of the page tree, mostly without a
  warning. Now each page gets its own when a file is loaded ([pagetree.ts](src/core/pagetree.ts)). That also stops a crop
  box on the root from cropping pages of another PDF.
- One field without a box or a type, or one that is listed but isn't there, turned all pages into images and removed the
  whole form. The export doesn't let pdf-lib draw fields any more. The forms feature has done it by then, and leaves
  alone what can't be drawn. Flattening works with such forms too.
- Reduce File Size uses the clean-up of the export now. It keeps what unreadable objects lead to, and drops what pages
  list but never draw. The clean-up also puts new numbers into unreadable objects. Otherwise qpdf refuses to set a
  password on a small file.
- Files keep their size: 5 bytes more at most for the ordinary ones below, and reduced ones are a little smaller.
- Added 54 tests in [saving.test.ts](tests/saving.test.ts) and [convert-reduce.test.ts](tests/convert-reduce.test.ts).
  They run the real export, the command, pdf.js and qpdf. 47 fail without the fixes, the others guard what must not
  change. I also broke 45 parts of it one at a time, and a test failed each time.
- On `8cc21e9`: typecheck, 523/523 tests and the build. 330 files, old code against new: 110 PDFs that come with macOS,
  the same with their page entries moved to nested nodes, and the same with one object made unreadable. Saved, reduced,
  and saved with an inserted page. In pdf.js every page is like its source. In PDFKit the saved and the reduced ones have
  the same pixels. The old code lost something in all 110 nested ones and in 15 with an unreadable object. The scripts are
  not in this repository.
- Also on `8cc21e9`, in the Mac app from source through its menus, with a script answering the file dialogs: a nested PDF
  and one with a crop box on the root, each saved with an inserted page. A form with a hidden field, filled in, saved and
  flattened. Reduce File Size at both levels with a password. Checked with PDFKit, pdf.js and `qpdf --check`. The old
  code failed in each of these.
- Merged with all other open branches in a scratch copy: typecheck and 672/672 tests.
- Left: the owner's decision, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2026-12-27 · Claude · `fix/media-of-missing-pages` · Videos, sounds and files leave with their page

- PR #8 still left videos, sounds, icons and attached files of a missing page in the file in some cases: if the document
  also lists them by name, or if a button, link or bookmark that stays plays them. Now they go from those lists, unless a
  page that stays uses them too. An action goes if it plays or hides something on a missing page, or jumps there. What
  comes after it still happens. Before, that was lost after a jump.
- Remove Hidden Information takes those lists out together with the scripts, because only scripts can use them. Before, a
  video stayed in the file although its place on the page was removed.
- Old PDFs can have all their pages a second time as a slideshow. It goes when a page is missing.
- The change is in `src/core/leftovers.ts`, and one line of `sanitize.ts`. Added 20 tests in
  [leftovers-media.test.ts](tests/leftovers-media.test.ts). They run the real export and pdf.js, and 19 fail on `main`. I
  also broke 46 parts of it one at a time, and a test failed each time.
- On `cf06fd3`: typecheck, 489/489 tests and the build. 544 exports from 136 PDFs that come with macOS are byte for byte
  the same as with `main`. None of those PDFs has a video, a sound or an attached file. The scripts are not in this
  repository.
- Also on `cf06fd3`, in the Mac app from source through its menus, with a PDF that has all of the above: extract, split,
  delete and save, a redacted page, and Remove Hidden Information. Checked the files with a search through all their
  content, `qpdf --check` and PDFKit.
- Merged with PR #5, `fix/links-on-inserted-pages` and `fix/saving-loses-nothing` in a scratch copy: typecheck and
  675/675 tests. The links branch changes other places of `leftovers.ts`, so that file merges without a conflict.
- Left: the owner's decision, a release, and what Not tested says. No merge, no deployment, no version change.

### 2026-12-27 · Claude · `feature/ipad-touch` · Merged `main` with PR #6, PR #7 and PR #8

- Merged `main` into the branch twice, after PR #7 and PR #8 and again after PR #6. Only this note conflicted. Took out of
  it what those three fixed, and copied the entry about the website from `docs/site-update`, which wasn't in `main` yet.
- On the final code: typecheck, 584/584 tests and the build. Also the touch checks in Chromium at two sizes, 48 in the web
  look at 820 × 1180 and 48 in the Mac look at 1180 × 820, and the 21 mouse checks in each look.
- The Mac was busy with other test runs, so a few touch checks failed at first, on time limits and missed gestures. The
  same happened to four tests on the first of the two merges. All of them passed when I repeated them.
- Before that, in the Mac app from source with the same source code as now, and on the live site: extracted, redacted and
  deleted pages and searched the files. Nothing was left except the videos described under Known problems.
- Not repeated: the four other screen sizes, and Safari in the iPad simulator.
- Left: the owner's decision about PR #5. No deployment, no version change.

### 2026-12-27 · Claude · `fix/keep-signature-on-save` · Merged with PR #7 and PR #8, then into `main`

- Merged `main` into the branch after PR #7 and PR #8 went in. Only this note conflicted. It still called both of them
  open, so I corrected that.
- A signed file is handed out before the export gets to clean anything up. So I checked that this never happens when
  something has to leave the file: a page, hidden information, or the other pages in an extract. Added four tests for it
  to [certsign-resave.test.ts](tests/certsign-resave.test.ts). I also took out four safeguards one at a time, and a test
  failed each time.
- On the merged code: typecheck, 469/469 tests and the build. In the Mac app from source, through its menus: the steps
  from 2026-12-26 again, and signing after deleting a page. On a signed file: extract a page, remove hidden information,
  undo, delete the page with the signature, undo. Checked every file with OpenSSL and a search through all its content.
  Not repeated in a browser.
- After that, the owner asked to merge PR #6 into `main`. This note already describes `main` with it.
- Left: the website and a Mac release. No deployment, no version change.

### 2026-12-27 · Claude · `docs/site-update` · PR #7 and PR #8 merged, website updated

- At the owner's request, merged PR #7, pointed PR #8 to `main` and merged it too. `main` has the same content as
  `2350d1f`. On that I had run typecheck and 450/450 tests, and tried extracting, deleting and redacting in the Mac app
  from source.
- At the owner's request, [deployed `main`](https://github.com/thedanielbolu/inkpad/actions/runs/52126744092) to GitHub Pages
  with `pages.yml`. The live app is byte for byte the local build of `c47cf4c`.
- On the live site, 15 runs with an empty browser profile: extracting a page, redacting a picture and removing a comment of
  another app left nothing behind in the files.
- For scripted checks: a window without animation frames, such as a hidden one, doesn't draw pages. Saving a redacted page
  then waits until the window is visible again. It was like that before. Off-screen rendering avoids it. The scripts are
  not in this repository.
- Left: the conflicts in PR #5 and PR #6, and a Mac release. Only this note changed. No version change.

### 2026-12-27 · Claude · `fix/removed-pages-leave-file` · Missing pages leave the file

- When a page was deleted, replaced, redacted or left out of an extract, its data could stay in the saved file. Now the
  export takes such a page out of everything that leads to it and deletes what is left. Two new files in `src/core/`:
  `leftovers.ts` and `garbage.ts`. They replace three functions in `sanitize.ts`. Edited bookmarks leave missing pages out
  as well.
- It goes by what pages draw, not only by references, because many apps write one list of images for all pages. Objects
  that pdf-lib can't read keep what they lead to.
- The objects get new numbers after that. Otherwise qpdf rejects small extracts, and setting a password on one fails.
- Added 49 tests in [leftovers.test.ts](tests/leftovers.test.ts) and one with qpdf. They run the real commands, export and
  pdf.js. 41 fail without the fix, the others guard what must not change. I also broke 114 parts of it one at a time, and
  a test failed each time.
- On `03e3639`: typecheck, 450/450 tests and the build. 473 exports from 112 PDFs that come with macOS, old against new:
  same operations, text, links, fields and bookmarks, and 313 pages with the same pixels. The same for Remove Hidden
  Information with 432 PDFs. The scripts are not in this repository.
- Also on `03e3639`, in the Mac app from source through its menus, with a script answering the file dialogs: extract,
  split, delete and save, a password on an extract, a redacted page, pages from an inserted PDF, and cleaning files that
  the code before this made. Checked the files with PDFKit, `qpdf --check` and a search through all their content. One was
  a tagged PDF.
- Merged with PR #5, PR #6 and PR #7 in a scratch copy: typecheck and 580/580 tests.
- Left: the owner's decision, a release, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2026-12-26 · Claude · `fix/hidden-info-keeps-text` · Hidden information goes, text stays

- If a PDF had comments from another app, Remove Hidden Information saved every page as an image, and the comments could
  still be read in it. The self-check took them for lost content. It now leaves out the kinds of annotations that are
  removed on purpose and still counts everything else, form fields included.
- Because the comments really go now, I also fixed where they stayed behind: on pages that are saved as images anyway,
  such as redacted ones, and in the file through the tags of an accessible PDF, through an action or in an extract
  without their page. The dialog said “none found” for them and now counts them.
- Added 24 tests in [protect-sanitize.test.ts](tests/protect-sanitize.test.ts). They run the real command, export and
  pdf.js. 22 fail on `main`. I also took out 23 parts of the fix one at a time, and a test failed each time.
- On `6d2d2ad`: typecheck, 400/400 tests and the build. In the Mac app from source, through its menus: save over the
  original, extract, flatten, compress, a redacted page, a tagged PDF, only attached files, and a page that loses its
  text on purpose. Checked every file with PDFKit, `qpdf --check` and a scan of all strings and streams. On `main`,
  saving the first of these files gave images with the comments in them.
- Also on `6d2d2ad`: added comments to 396 PDFs that come with macOS and removed them again. All keep their text, and no
  comment is left. The scripts are not in this repository.
- Merged with both open pull requests in a scratch copy: typecheck and 530/530 tests.
- Left: the owner's decision, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2026-12-26 · Claude · `feature/ipad-touch` · Mac app built from both open pull requests

- Built the Apple silicon app from this branch and `fix/keep-signature-on-save` ([PR #6](https://github.com/thedanielbolu/inkpad/pull/6))
  together, in a copy outside the project, and installed it on the owner's Mac at their request. Nothing was merged and
  no code changed.
- Two settings were given on the command line only: an ad-hoc signature (`-c.mac.identity=-`) and a build number of its
  own (`-c.buildVersion=0.4.0.1226`), so it can be told apart from the published 0.4.0.
- Checked in the packaged app: the start screen in light and dark. A text box, a highlight and a turned page were there
  after saving and reopening. A signed PDF kept the same bytes when it was saved without a change, and after a change
  was undone. The installed copy starts normally and opens a PDF the way Finder does.
- On this branch I also ran typecheck, all 491 tests and the build again. They pass.
- Not checked: the Intel app, or a downloaded copy under quarantine.
- Left: a new version number and a signed release once both pull requests are merged.

### 2026-12-26 · Claude · `fix/keep-signature-on-save` · Signed PDFs keep their signature

- Every save built the file anew, which broke its signatures. A signed PDF, signed here or only opened, is now saved
  byte for byte while nothing in it changed, in place and as a copy. The new export hook `asIs` does this before
  anything is built. After an edit, form entry, page change or password change, saving works as before.
- Also fixed: if the signed file couldn't be reopened after signing, the next save replaced it with an unsigned one.
  After an edit, the Signatures panel said there were no signatures. It now says that none counts any more, and why.
- Added 15 tests in [certsign-resave.test.ts](tests/certsign-resave.test.ts). They run the real dialogs, export, pdf.js
  and qpdf. 14 fail on `main`. The other one checks that adding a password works as before. I also took out seven
  parts of the fix one at a time, and a test failed each time.
- On `e4f8afc`: typecheck, 391/391 tests and the build. In the Mac app from source, through its menus: sign, Save,
  Save As, turn a page, undo, fill in a field, add a password, and save a signed file that was only opened. Checked
  every file on disk with OpenSSL. The same run on `main` lost the signature at the first save.
- Also on `e4f8afc`, in a browser: saving to a file handle, as a copy and as a download. After typing in a field and
  turning a page, I reloaded without saving, restored the draft and undid it. The typed text was still saved. The
  scripts are not in this repository.
- Merged with `feature/ipad-touch` in a scratch copy: typecheck and 506/506 tests.
- Left: the owner's decision, and what Next up and Not tested say. No merge, no deployment, no version change.

### 2026-12-26 · Claude · `feature/ipad-touch` · iPad problems fixed and checked in the simulator

- Fixed everything the entry below found, and what turned up on the way: after a download Safari loaded no more fonts,
  so PDFs opened later stayed blank and printing hung. Print options cleared the pages. A tap beside a dialog pressed
  what was underneath. Text typed past the edge of a page moved its contents, in 0.4.0 and on the Mac as well.
- Saving on an iPad now uses the share window (Save to Files), which can also replace the file that was opened. A
  download that was turned down still counted as saved.
- Two rounds of independent review found eight more problems, all confirmed by running code and fixed.
- Checked in Safari in the simulator, by touch: saving, splitting, printing, the keyboard with the iPad upright and
  turned, switching apps and tabs, the pen, signing by hand and with a certificate, Organize, Compare, dark mode, the
  Mercury look, and InkPad opened from the Home Screen. What the review fixes touched was checked there again.
- Also ran on the final code: typecheck, all 491 tests, the build, the touch checks in Chromium at six sizes, the
  mouse checks in both looks, pictures compared with 0.4.0, the WebKit checks (in the simulator, since WebKit draws
  nothing while the Mac is locked), the Mac app from source, and 27,000 random steps.
- Left: see Next up and Not tested.

### 2026-12-25 · Claude · `feature/ipad-touch` · Tested in the iPad simulator, fixes still to do

- Ran the build of this branch in Safari on the iPad simulator, in portrait and the web look. No code changed, so I
  didn't run typecheck, the tests or the build again.
- Worked: opening from Files, scrolling, pinching, highlighting, touch and hold on text and on items, typing in a form
  field, Add text with Bold, drawing, placing, moving and resizing a signature, moving pages in Organize, and
  two-finger scrolling with the pen.
- Didn't work: saving, pen curves and the keyboard in some cases. Details and what I tried are in Known problems.
- Left: the fixes, their tests, and the simulator checks listed under Not tested. Stopped at a usage limit.

### 2026-12-24 · Claude · `feature/ipad-touch` · Touch support ready for review

- Opened [PR #5](https://github.com/thedanielbolu/inkpad/pull/5). This entry replaces what the one below says is left.
- The touch half of the second review had finished after all. Fixed its six problems: two-finger scrolling and zooming
  in Compare, selected highlights that blocked scrolling, short texts under a handle, and pages in Organize
  that stayed selected although nobody chose them.
- A third review covered only what was written after that. Fixed the five problems it confirmed, among them Fit Page
  flickering between two zooms where scroll bars take up room, which was never released. Two more were
  ruled out by measuring in both browser engines. The six flagged random cases were wrong expectations in the test.
- In the web look, Compare hides the list of all tools on touch screens, where it left too little room. That list
  now shows names in narrow windows and scrolls.
- On `6dac5d5`: typecheck, 457/457 tests and the build. 45 checks with real touch and stylus events in Chromium at
  1180×820, 744×1133 and 375×820 in the Mac look, and 820×1180, 590×820 and 375×820 in the web look. 19 mouse
  checks in both looks, screenshots against 0.4.0, Safari's engine on a Mac, and the Mac app from source: turning
  pages at 46 scroll positions, saving and reopening. The page tracking had 51,000 random steps on `55d221f`,
  and that code hasn't changed since.
- Left: the owner's decision on PR #5, and everything under "Not tested". No merge and no deployment.

### 2026-12-24 · Claude · `feature/ipad-touch` · Touch support for iPad, paused

- Merged PR #4 at the owner's request. Paused this branch at `e8b355f` so the owner can make room for Xcode.
- One finger scrolls or uses the tool, two fingers scroll and zoom, and a stylus draws. Touch and hold opens
  menus, and a bar beside the selection has the common actions. Layouts go down to phone width. The touch
  model is in [ARCHITECTURE.md](ARCHITECTURE.md).
- Fixed on every platform: after pages were moved, 0.4.0 showed the wrong page number and lost the reader's place.
- A review of the first version found 13 problems, all fixed. A second one, of `b40f375`, was stopped. Its half on
  page position reported four problems, fixed but not checked by anyone else. Its half on touch is missing.
- On `e8b355f`: `npm run typecheck`, `npm test` (434/434) and `vite build`. Also 68,000 random steps through the
  page tracking. No wrong page was turned and no current page was out of sight. Six flagged cases are still to be
  looked at: five where the view left the top after a resize, one with no current page after several undos.
- On earlier commits of this branch, `b40f375` to `73cb5cf`: 42 checks with real touch and stylus events in
  Chromium at six sizes, 19 with a mouse, screenshots against 0.4.0, Safari's engine on a Mac, and the Mac app
  run from source. Failures were fixed, or were the test's own, and passed when run again. The scripts are not
  in this repository.
- Left: the six flagged cases, a review of the touch code, all of those checks again on the final code, and the
  pull request.

### 2026-12-21 · Astra · `feature/round-three` · Public site and Mac downloads

- Published the two tested `500baf9` DMGs and `SHA256SUMS`. The `mac-0.4.0` tag avoids the
  `v*` workflow that builds other platforms. No installer rebuild, signing or notarization.
- Linked both chips in the README and start screen. Fixed hidden controls and sidebars covering
  the page on phones. Ran `npm ci` offline, `npm run typecheck`, `npm test` (376/376),
  `npm run build` and `git diff --check`. Added [two tests](tests/web-downloads.test.ts).
- [Deployed Pages](https://github.com/thedanielbolu/inkpad/actions/runs/50856519728) from
  `feature/round-three`, set the repository homepage and restored the main-only deployment rule.
  Checked four viewport widths in Chrome and read a test PDF on desktop and phone layouts.
- Signed-out Chrome started both downloads with the right filenames. Stopped local transfers.
  A [separate check](https://github.com/thedanielbolu/inkpad/actions/runs/50857289980) fetched
  both complete public DMGs with `curl` and verified all SHA-256 hashes. Removed the temporary
  workflow. Signing and clean-Mac launch tests remain. No merge.

### 2026-12-21 · Astra · `feature/round-three` · Signing and quarantine checks

- `security find-identity` found no Developer ID Application identity. No signing credentials
  were configured in InkPad’s GitHub Actions settings. `notarytool` and `stapler` are installed.
- Downloaded the `500baf9` artifacts from Actions and verified all four SHA-256 hashes. On
  macOS 27.0.1, applied web quarantine to temporary copies and their apps. Mounted both DMGs
  read-only, copied the apps with `ditto`, ejected the images and extracted both ZIPs.
- `spctl` rejected both DMGs. `codesign` found only an ad hoc signature on Apple silicon and
  no signature on Intel. All four app copies failed `syspolicy_check distribution`. No stapled
  ticket validated. No launch override, signing or Apple submission.
- After a disk-space retry, `npm ci`, `npm run typecheck`, `npm test` (374/374), `npm run build`
  and `git diff --check` passed. Only this note changed. Signing and a clean-Mac test remain.

### 2026-12-20 · Astra · `feature/round-three` · Mac installers from `500baf9`

- Ran `npm ci` and `npm run dist:mac -- --publish never` at the pinned commit in GitHub Actions.
  Verified the packaged files against the build. Removed the temporary workflow after the run.
- On native arm64 and x86_64 Macs running macOS 15.8.3, verified and mounted each DMG, copied
  the app with `ditto`, ejected the image and launched the copy. Checked the ZIPs and launched
  each extracted app with the saved PDF in dark mode.
- Each installed app passed 10 rapid reopens and five rotate/save/reopen cycles. Checked pixels,
  synthetic multilingual OCR text and Bates numbers on pages 2–3. Repeated on local Apple
  silicon from the mounted DMG and checked the saved PDF with pypdf.
- Verified both downloaded DMGs, ZIPs, hashes and block maps. Kept the previous build in
  `release/previous-86176bd/`. Local `npm run typecheck`, `npm test` (374/374), `npm run build`
  and `git diff --check` passed. Signing, notarization and a quarantined download remain open.

### 2026-12-20 · Astra · `feature/round-three` · Final review of PR #4

- Fixed spaced and empty page ranges, Compare's message for scans, stale author settings,
  lost preferences after a failed write, and a second window overwriting an unseen draft.
- Preserved multilingual OCR in saved PDFs. Tested synthetic word boxes on rotated pages,
  including Arabic and 300 distinct Chinese characters. InkPad, PDFKit and pypdf read the text.
- Ran `npm ci`, `npm run typecheck`, `npm test` (374/374), `npm run build` and `git diff --check`.
  In the built Electron app on Apple silicon, checked two-window recovery with and without a
  prior draft, restore, save and discard. Four reopens kept the same first-page pixels and
  Bates numbers on pages 2–3 only. No installer rebuild in this review. No merge.

### 2026-12-20 · Astra · `feature/round-three` · Blank page after save

- Reproduced on reopen 3 in the previous Mac build. A cancelled page asked a closed PDF worker
  for text and blocked the queue. Aborting now releases the queue and discards late results.
- All three cases in [viewer-reopen.test.ts](tests/viewer-reopen.test.ts) failed on `554f590`
  and pass with the fix. Ran `npm run typecheck`, `npm test` (366/366) and `npm run build`.
- Ran `npm run dist:mac -- --publish never`, verified and mounted both DMGs with `hdiutil`,
  copied the apps with `ditto` and ejected the images. Checked ZIPs, hashes and packaged code.
- On Apple silicon, checked page pixels and text over 30 rapid reopens and 20 edit/save/reopen
  cycles. Verified watermarks and numbering with pypdf. `INKPAD_SMOKE=1` now waits for the first
  page and failed as expected for missing and malformed PDFs and a throwing script.
  Intel launch still needs a compatible Mac. PR #4 stays in draft.

### 2026-12-20 · Astra · `feature/round-three` · 0.4.0 Mac build

- Updated the README and both package files for 0.4.0. Ran `npm ci`, `npm run typecheck`,
  `npm test` (363/363), `npm run build` and `npm run dist:mac -- --publish never`. All passed.
- Verified both DMGs with `hdiutil`, mounted them read-only, checked the Applications shortcuts,
  copied the apps into separate test folders with `ditto` and ejected the images. Checked bundle
  versions, CPU types, PDF associations, ZIP integrity, archive hashes and packaged assets.
- On Apple silicon, ran the packaged app with `INKPAD_SMOKE=1` and scripted edits. Verified
  rotation, watermark, Bates numbers, OCR on two scanned pages, password add/remove and reopening.
  Checked saved output with pypdf. See the intermittent render issue above.
- Intel launch returned “bad CPU type” on this host. Test on a compatible Mac. PR #4 stays in
  draft. No merge or publication.

### 2026-12-20 · Astra · `feature/round-three`

- Reviewed `70ff131..ec3b78d` across all five features and their shared save, viewer and desktop code.
  Fixed stale signature reports, passwordless ID storage, draft identity and cleanup, missing form
  edits, page ranges and crops, OCR selection and cancellation, rotated text, Compare alignment
  and canvas cleanup, theme switching, units, recents and menu commands over dialogs.
- Ran `npm ci`, `npm run desktop` and scripted checks in the built Mac Electron app with isolated
  profiles and synthetic files. Visible and invisible signatures validated after reopening and with
  OpenSSL. Password add, reopen, remove and reopen passed, including a restored four-page file.
- OCR download, cancel during download and recognition, blocked-network rerun, rotations, highlight
  and redaction passed. Reopened text and rendered output omitted the redacted word. Compare found
  page 5 deleted and the price change on 7 → 6 in 105 vs 104 pages. Checked rotated highlights,
  Visual mode and released canvases on close.
- Checked text and image watermarks, header/footer, Bates, drag and automatic crops, extraction and
  flattening in Preview. Also checked saved page boxes, numbering, fields and text after page edits.
- Force-quit recovery restored edits to the right file, skipped its twin and cleaned up on save or
  discard. Tested every setting, a menu command during Settings, both themes and an 820 × 500 window.
- `npm run typecheck`, `npm test` (363/363), `npm run build` and light/dark Electron smoke checks
  passed. Release work and remaining checks are listed above. No merge.

### 2026-12-20 · Claude · `feature/round-three` (handover)

- Did: handed the round-three review and the Mac app test to Astra, at the owner's request.
- Checked: a fresh clone of `feb0b15` installs with `npm ci`, passes typecheck and all 351 tests, builds, and
  starts in Electron (hidden, no document open) with no errors.
- Left: the whole assignment. Nothing in it has been started.

### 2026-12-20 · Claude · `feature/round-three`

- Did: added this file, `AGENTS.md` and `CLAUDE.md`. Pushed round three so other agents can see it.
- Checked: typecheck, 351 tests and build on the code in `ec3b78d`. No app code changed today.
- Left: everything under "Next up".

### 2026-12-15 · Claude · `feature/round-three` (`ec3b78d`)

- Did: built five features.
  - `ocr`: recognizes text on scanned pages. Find, export and saved files include it.
  - `compare`: two PDFs side by side, by text or visually.
  - `certsign`: create or import a digital ID, sign, and validate signatures.
  - `pagetools`: watermark, header & footer, Bates numbers, crop, flattened copy.
  - `home`: command palette, shortcuts list, settings, About, autosave and recovery.
- Also: views can set `wide: true` to hide the sidebars (Compare uses it), and the command palette no
  longer matches scattered letters.
- Checked in a browser: OCR on a generated invoice image, a text compare, signing and tamper detection,
  text watermark, crop box, footers, Bates numbers, restoring unsaved changes.
- Left: the review failed on a usage limit before reporting anything.

### 2026-12-14 · Claude · PR #3, merged (`171f0f1`)

- Did: renamed the app to InkPad by Nidelabs and applied the Mercury design to the Mac app
  (`src/styles/mercury.css`, `src/ui/shell.ts`). Version 0.3.0.
- Also: test runs with `INKPAD_SMOKE=1` use their own profile, so they don't disturb an open copy.

### 2026-12-13 · Claude · PR #2, merged (`aa64ad5`)

- Did: Print & Export (`convert`), Forms (`forms`), Protect (`protect`). Fixed 23 bugs found in review.
- Also: libraries are bundled by Vite, so they sit in `devDependencies` and don't ship inside the app.

### 2026-12-12 · Claude · PR #1, merged (`062af98`, `9af94b1`)

- Did: the core (document model, viewer, export, Electron shell), then Fill & Sign (`fillsign`), Comments
  (`comments`, `markup`, `draw`), Edit (`edit`), Organize (`organize`) and Navigation (`navigate`).
