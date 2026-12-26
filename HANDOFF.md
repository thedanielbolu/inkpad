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
- `feature/ipad-touch` adds touch and stylus support for iPad, for both looks. It is the first step towards an
  iPad app. [PR #5](https://github.com/thedanielbolu/inkpad/pull/5) is open and ready to merge when the owner
  decides. It was tried in Safari on Apple's iPad simulator, and everything found there is fixed and checked again.
  Typecheck, all 491 tests and the build pass.
- The [web editor](https://thedanielbolu.github.io/inkpad/) is public on GitHub Pages. It was deployed
  before the touch work, so it doesn't have it yet. Both Mac downloads are linked from the start screen and the README.
- [Mac 0.4.0](https://github.com/thedanielbolu/inkpad/releases/tag/mac-0.4.0) is the latest
  GitHub release. Its two DMGs match the [native tests](https://github.com/thedanielbolu/inkpad/actions/runs/50691222132)
  at `500baf9`. The ZIPs remain local in `release/`. Neither build has a Developer ID signature
  or Apple notarization. Both failed Gatekeeper checks under quarantine.
- The owner's Mac runs a local build of PR #5 and [PR #6](https://github.com/thedanielbolu/inkpad/pull/6) together, made before either was merged.
  It says 0.4.0, build 0.4.0.1226, and isn't published.

## Working on now

Add a row before you start. Remove it when you stop. Don't edit files another agent has claimed.

| Agent | Branch | Files or area | Since |
| --- | --- | --- | --- |

## Next up

1. [PR #5](https://github.com/thedanielbolu/inkpad/pull/5) and [PR #6](https://github.com/thedanielbolu/inkpad/pull/6) wait for the
   owner's decision. Only this file conflicts between them. After a merge, ask the owner before running `pages.yml`
   from `main` to update the public site.
2. Try it on a real iPad in Safari, with a finger, an Apple Pencil and a resting hand. Once the public site is updated,
   that takes nothing but its address.
3. Keep pages editable when hidden information is removed. See Known problems. Claude has started on it in
   `fix/hidden-info-keeps-text`.
4. Wrap the web build in an iPad app with Capacitor. Xcode 27.3 and the iOS 27.3 simulator are installed. It still
   needs an Apple Developer membership before it can go on the App Store. Opening and saving in the Files app, sharing
   and printing need native code, behind `src/core/platform.ts`.
5. Set up a Developer ID Application certificate with its private key and a `notarytool`
   Keychain profile on the signing Mac. Keep credentials out of Git.
6. Enable Hardened Runtime and timestamped signing for both architectures. Notarize and
   staple the apps and DMGs, rebuild the ZIPs with the stapled apps and refresh checksums.
   Test fresh quarantined downloads on clean Macs before publishing a new signed release.
7. Update the Mac version and links in `src/ui/shell.ts` and the README for the next release.

## Not tested

- Touch on a real iPad or iPhone, including Apple Pencil, resting a palm and Scribble. OCR in WebKit.
- The iPad fixes on a real device. They were checked in the simulator (iPad Air 11-inch, iOS 27.3), which has no
  Apple Pencil, printer or AirDrop. How a Pencil's pressure looks was only calculated.
- A fast mouse on Windows. The jagged pen lines and their fix are calculated from how Windows reports positions.
- A signed and notarized build, opening a fresh browser download in Finder on a clean Mac,
  physical phone testing, a real printer, Windows and Linux.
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
- **Find and copy** still see text under an applied redaction until the file is saved. Exports don't.
- **Digital signatures:** RSA IDs only, no trusted-authority check, and signing rewrites the file, which
  breaks any signature already in it. On this branch and in 0.4.0, saving a signed PDF again without a change does that
  too. [PR #6](https://github.com/thedanielbolu/inkpad/pull/6) fixes it.
- **Remove Hidden Information** saves every page as a picture if the PDF has comments from another app. Text can't be
  selected any more and form fields are gone. 0.4.0 does this too. The check in `src/core/export.ts` takes the removed
  comments for lost content.
- **An iPad page without https**, such as a dev server over Wi-Fi, has no share window. Saving falls back to a download
  there, and InkPad never counts it as saved.
- **Copy in the iPad's share window** counts as saved too, and Print probably does, because Safari doesn't say what
  was chosen. The iPad app can do better.
- **Printing** sends page images, not sharp text.
- **Icons** are Lucide. Mercury asks for SF Symbols, which web content can't draw.
- The Mac build sets `identity: null` and `hardenedRuntime: false`. The release workflow
  disables identity discovery. The current apps fail Gatekeeper distribution checks.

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
- Files stay on the user's device. The one network request is the OCR language download.
- GitHub Pages is public at the owner’s request. Deploy manually with `pages.yml`. Only
  `main` may deploy by default.

## Log

Newest first. Add your entry at the top and leave other agents' entries alone.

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
