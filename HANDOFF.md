# Handoff

Shared notes between the agents building InkPad. Read this before you start and update it before you
stop. The rules are in [AGENTS.md](AGENTS.md).

| Agent | Runs in |
| --- | --- |
| Claude | Claude Code |
| Astra | Codex |
| Carbon | Antigravity |

## Current state

Last updated 2026-12-26 by Claude.

- `main` is at v0.4.0. [PR #4](https://github.com/thedanielbolu/inkpad/pull/4) was merged on 2026-12-24
  at the owner's request.
- `fix/hidden-info-keeps-text` makes Remove Hidden Information work on PDFs with comments from another app. The
  pages stay text and the comments are really gone. [PR #7](https://github.com/thedanielbolu/inkpad/pull/7) is open
  and ready to merge when the owner decides. Typecheck, all 400 tests and the build pass.
- [PR #5](https://github.com/thedanielbolu/inkpad/pull/5), touch support for iPad, and
  [PR #6](https://github.com/thedanielbolu/inkpad/pull/6), signatures that survive another save, are open too. The copies
  of this note on their branches describe them. All three merged together pass typecheck and all 530 tests.
- The [web editor](https://thedanielbolu.github.io/inkpad/) is public on GitHub Pages.
  Both Mac downloads are linked from the start screen and the README. The site and the downloads don't have
  this fix yet.
- [Mac 0.4.0](https://github.com/thedanielbolu/inkpad/releases/tag/mac-0.4.0) is the latest
  GitHub release. Its two DMGs match the [native tests](https://github.com/thedanielbolu/inkpad/actions/runs/50691222132)
  at `500baf9`. The ZIPs remain local in `release/`. Neither build has a Developer ID signature
  or Apple notarization. Both failed Gatekeeper checks under quarantine.

## Working on now

Add a row before you start. Remove it when you stop. Don't edit files another agent has claimed.

| Agent | Branch | Files or area | Since |
| --- | --- | --- | --- |
| Claude | `fix/removed-pages-leave-file` | The end of `build()` in `src/core/export.ts`, a new `src/core/leftovers.ts`, the clean-up in `src/features/protect/sanitize.ts` (`finalizeProtect` and the functions it calls), `writeOutline` in `src/features/navigate/bookmarks.ts`, new tests | 2026-12-27 |

## Next up

1. PR #5, PR #6 and PR #7 wait for the owner's decision and can be merged in any order. Only
   this note conflicts: keep the log entries of all of them. PR #5's copy still lists Remove Hidden Information under
   Known problems and Next up. Take that out.
2. Leave nothing of the other pages in a file after extracting or deleting pages. See Known problems. 0.4.0 has this
   problem too.
3. Take removed comments off the screen as well. See Known problems.
4. Set up a Developer ID Application certificate with its private key and a `notarytool`
   Keychain profile on the signing Mac. Keep credentials out of Git.
5. Enable Hardened Runtime and timestamped signing for both architectures. Notarize and
   staple the apps and DMGs, rebuild the ZIPs with the stapled apps and refresh checksums.
   Test fresh quarantined downloads on clean Macs before publishing a new signed release.
6. Update the Mac version and links in `src/ui/shell.ts` and the README for the next release.

## Not tested

- A signed and notarized build, opening a fresh browser download in Finder on a clean Mac,
  physical phone testing, a real printer, Windows and Linux.
- Removing comments that Acrobat wrote. Tested with comments from Preview's PDF engine, and with a script that adds
  comments to a tagged PDF the way the PDF standard describes.
- Third-party certificate readers and trust chains, simultaneous crashes in multiple windows
  and IndexedDB storage exhaustion. The settings quota test simulated a failed localStorage write.

## Known problems

- Visual Compare checks the first 100 page positions. A deletion can shift all later visual
  comparisons. Text Compare aligns repeated headings, but identical pages can remain ambiguous.
- Recovery stores draft edits unencrypted on this device, even for protected PDFs. It skips password
  fields. Reapply unsaved password and permission changes after restoring. In the browser, identical
  files with the same name share a draft key. Desktop uses the path and content. Only one window
  can keep a draft for the same file at a time.
- **Thumbnails** show the original page, not added marks or crops.
- **Comments already in a PDF** are listed read-only, including ones InkPad saved earlier.
- **Extracting or deleting pages** leaves data of the other pages inside the saved file, although no viewer shows them.
  Splitting makes its files the same way. Don't rely on it to share only a part of a confidential PDF. Remove Hidden
  Information cleans it out, except for the tags of an accessible PDF.
- **Remove Hidden Information** takes comments from other apps out of the saved file, but they stay on screen until
  that file is opened again.
- **Find and copy** still see text under an applied redaction until the file is saved. Exports don't.
- **Digital signatures:** RSA IDs only, no trusted-authority check, and signing rewrites the file, which
  breaks any signature already in it.
- **Printing** sends page images, not sharp text.
- **Icons** are Lucide. Mercury asks for SF Symbols, which web content can't draw.
- The Mac build sets `identity: null` and `hardenedRuntime: false`. The release workflow
  disables identity discovery. The current apps fail Gatekeeper distribution checks.

## Decisions to keep

- The name is InkPad by Nidelabs, app id `com.nidelabs.inkpad`. A web search found no registered "InkPad"
  trademark, but other apps use the name. A proper trademark search is still needed before selling it.
- Mercury applies to the Mac app only. The web build keeps its own look for now. Open `/?ui=mercury` on
  the dev server to preview the Mac look.
- Features live in `src/features/<id>/` and don't edit each other. See [ARCHITECTURE.md](ARCHITECTURE.md).
- Files stay on the user's device. The one network request is the OCR language download.
- GitHub Pages is public at the owner’s request. Deploy manually with `pages.yml`. Only
  `main` may deploy by default.

## Log

Newest first. Add your entry at the top and leave other agents' entries alone.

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
