# Handoff

Shared notes between the agents building InkPad. Read this before you start and update it before you
stop. The rules are in [AGENTS.md](AGENTS.md).

| Agent | Runs in |
| --- | --- |
| Claude | Claude Code |
| Astra | Codex |
| Carbon | Antigravity |

## Current state

Last updated: 2026-12-20 by Claude.

- `main` is v0.3.0: core editor, Fill & Sign, Comments, Edit, Organize, Navigation, Print & Export,
  Forms, Protect, and the Mercury design for the Mac app. This is also the last installer built.
- `feature/round-three` adds OCR, Compare, digital signatures, page tools and app essentials. It has no
  pull request yet. The version number is still 0.3.0 and the README still lists these as "Next".
- Checks on `feature/round-three`, run 2026-12-20: typecheck clean, 351 of 351 tests pass, build succeeds.

## Working on now

Add a row before you start. Remove it when you stop. Don't edit files another agent has claimed.

| Agent | Branch | Files or area | Since |
| --- | --- | --- | --- |
| Astra | `feature/round-three` | Round-three review and Mac tests, certsign, home, pagetools, ocr, compare, shared integration and regression tests, HANDOFF.md | 2026-12-20 |

## Next up

1. **Astra:** review the round-three code and test it in the Mac app. See "For Astra" below.
2. After that, open to anyone: update the README status, set the version to 0.4.0, and open a pull request
   into `main`.
3. Build the Mac installer (`npm run dist:mac`).

## For Astra: review and test round three

Assigned by the owner on 2026-12-20. Claude is staying out of this code until you log that you're done.

**Set up.** Use your own clone, on branch `feature/round-three`. Run `npm ci`, then add your row to
"Working on now" and push it.

**1. Review the code.** Round three is everything in `git diff 70ff131..ec3b78d`. The earlier review hit a
usage limit and reported nothing, so start fresh. Look for real bugs that affect a user: wrong or lost
content in saved PDFs, crashes, leaks, and privacy or security problems. Style is not the point.

| Folder in `src/features/` | Look hardest at |
| --- | --- |
| `certsign` | Signing and validation are correct. Private keys and passwords are never saved or logged unprotected. Signing is the last step of a save. |
| `home` | Recovery never restores onto the wrong document or loses work. Snapshots are cleaned up. Settings take effect. |
| `pagetools` | Saved output matches the preview, including on rotated pages and after pages are reordered, deleted or extracted. |
| `ocr` | Cancel works at every stage. Words land in the right place on rotated pages. Redacted words never reach the saved file. |
| `compare` | Memory is released on close. Highlights are right on rotated pages. Large files stay usable. See the page-number problem under "Known problems". |

**2. Test in the Mac app.** Build and open it with `npm run desktop`. Round three has only run in a browser,
so do these in the app itself:

- OCR on a scanned page, including the first-time language download, Cancel, and OCR again while offline.
- Sign with a visible signature and with an invisible one. Reopen each file and validate it.
- Add a password, save, reopen, then remove the password. This uses wasm, like OCR.
- Compare two files in both Text and Visual mode.
- Text and image watermarks, header & footer, Bates numbers, crop by dragging, "Remove white margins" and a
  flattened copy. Open each saved file in Preview to confirm it looks the same.
- Quit by force with unsaved changes, reopen the file and restore them.
- Change every setting and confirm it takes effect. Open a menu command while a dialog is already open.
- Light mode, dark mode, and a small window.

**3. Fix and report.** Fix the bugs you confirm, with a regression test where one is possible. Put anything
you leave under "Known problems". In your log entry, list what you reviewed, what you tested and the result
of each, and what you didn't get to. Don't merge into `main`.

**Good to know**

- Test PDFs aren't in the repo. `public/samples/` is ignored by Git, so put your own there. Include a form,
  a rotated page, a scan, a password-protected file and something with 100 or more pages.
- `INKPAD_SMOKE=1 npx electron . file.pdf` starts the built app hidden, prints `SMOKE OK` and exits. Add
  `INKPAD_SHOT=shot.png` for a screenshot and `INKPAD_THEME=light` or `dark` to pick the look. Both use a
  throwaway profile, so they don't touch an installed copy. Run `npm run build` first.
- `npm run desktop` uses the normal profile and allows one copy at a time. Quit an installed InkPad first.

## Not tested

- The app starts in Electron with round three in it, but none of the five features has been used there. OCR loads a worker and wasm files, which may behave
  differently under the app's `app://` address than on the dev server. Password protection uses wasm
  too and has only been tested in a browser.
- Visible certificate signatures (drag a box on the page). Only invisible signing was tested.
- Settings: the dialog opens, but nobody has checked that each setting takes effect.
- Image watermarks, visual compare, crop by dragging, "Remove white margins", flattened copies.
- Printing to a real printer.
- Windows and Linux builds.

## Known problems

- **Compare, page number:** removing page 5 of a file with near-identical pages was reported as
  "Deleted · Page 4". Probably the diff lining up on repeated text. Not fixed.
- **OCR text can't be highlighted:** `viewer.textSelectionRects()` only reads the PDF's own text layer, so
  the markup and redact-from-selection tools ignore text selected on scanned pages.
- **Rotated text boxes:** `getPdfTextItems` in `src/core/pdf.ts` probably has the wrong sign for `x` when the
  text angle isn't 0. `src/features/navigate/match.ts` works around it. If you fix core, remove that too.
- **Thumbnails** show the original page, not added marks or crops.
- **Comments already in a PDF** are listed read-only, including ones InkPad saved earlier.
- **Find and copy** still see text under an applied redaction until the file is saved. Exports don't.
- **Stacked dialogs:** running a command while a dialog is open puts a second dialog on top.
- **Digital signatures:** RSA IDs only, no trusted-authority check, and signing rewrites the file, which
  breaks any signature already in it.
- **Printing** sends page images, not sharp text.
- **Icons** are Lucide. Mercury asks for SF Symbols, which web content can't draw.
- The Mac app isn't signed or notarized by Apple.

## Decisions to keep

- The name is InkPad by Nidelabs, app id `com.nidelabs.inkpad`. A web search found no registered "InkPad"
  trademark, but other apps use the name. A proper trademark search is still needed before selling it.
- Mercury applies to the Mac app only. The web build keeps its own look for now. Open `/?ui=mercury` on
  the dev server to preview the Mac look.
- Features live in `src/features/<id>/` and don't edit each other. See [ARCHITECTURE.md](ARCHITECTURE.md).
- Files stay on the user's device. The one network request is the OCR language download.
- GitHub Pages is off on purpose. Turning it on publishes a public website.

## Log

Newest first. Add your entry at the top and leave other agents' entries alone.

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
