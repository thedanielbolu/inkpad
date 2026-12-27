<p align="center"><img src="build/icon.png" width="112" alt="InkPad icon"></p>

<h1 align="center">InkPad</h1>

<p align="center"><strong>by Nidelabs</strong></p>

<p align="center">A PDF editor for Mac and the web. Read, annotate, fill, sign and organize documents on your device.</p>

<p align="center"><a href="https://thedanielbolu.github.io/inkpad/"><strong>Open the web editor</strong></a> · <a href="#install-on-mac">Download for Mac</a></p>

## What's new in 0.4.0

InkPad is in early development. This version adds five groups of tools to the Mac app and the web editor.

| Task | How to do it on Mac |
| --- | --- |
| Make a scan searchable | Choose **Tools → Recognize Text (OCR)**, select pages and languages, then save. You can select, highlight and redact recognized text. |
| Compare two PDFs | Open one PDF and choose **Tools → Compare Files**. Use **Text** for wording changes or **Visual** for page layout. Visual comparison checks the first 100 page positions. |
| Sign with a certificate | Choose **Tools → Sign with Certificate**. Create or import an RSA digital ID, then place a visible signature or choose an invisible one. Use **Tools → Validate Signatures** to check the saved file. |
| Prepare pages for sharing | Use the **Document** menu for text or image watermarks, headers and footers, Bates numbering, cropping and flattened copies. Crop by dragging or remove white margins automatically. |
| Find tools and recover edits | Press **⌘K** for the command palette, **⌘/** for shortcuts or **⌘,** for settings. After an interruption, reopen the same PDF to review any recovery copy. |

## Install on Mac

InkPad 0.4.0 targets macOS 13 or later. Check **Apple menu → About This Mac** to identify your chip or processor.

**These development builds are unsigned and lack Apple notarization.** Gatekeeper rejected the quarantined downloads in testing. You can [use InkPad in your browser](https://thedanielbolu.github.io/inkpad/) without installing anything.

| Mac | Disk image |
| --- | --- |
| Apple silicon (M-series) | [InkPad-0.4.0-arm64.dmg](https://github.com/thedanielbolu/inkpad/releases/download/mac-0.4.0/InkPad-0.4.0-arm64.dmg) |
| Intel | [InkPad-0.4.0.dmg](https://github.com/thedanielbolu/inkpad/releases/download/mac-0.4.0/InkPad-0.4.0.dmg) |

See the [release notes and checksums](https://github.com/thedanielbolu/inkpad/releases/tag/mac-0.4.0). Open the disk image, drag **InkPad** to **Applications** and eject the image.

## Work with a PDF

- **Read and navigate.** Scroll continuously, zoom, jump to a page, search with highlighted results, edit bookmarks and inspect attachments or document properties.
- **Comment.** Highlight, underline or strike through text. Add sticky notes, replies, stamps, drawings and shapes. InkPad saves PDF annotations. Comments from a reopened PDF are read-only in InkPad.
- **Fill and sign.** Fill interactive forms, prepare new fields and import or export form data. For a handwritten signature or initials, draw, type or use an image in **Fill & Sign**.
- **Edit and organize.** Change text, add images and links, then drag pages to reorder them. Insert, rotate, duplicate, replace, extract, split or combine pages.
- **Protect.** Add or remove password protection, remove hidden information, or find and redact text and areas. To remove sensitive content, apply redactions, save a copy and reopen it to check the result. White-out only covers the page visually.
- **Print and export.** Print, compress a PDF, create PDFs from images or export pages to images, text or Word.
- **Work by touch.** On an iPad or another touch screen, drag with one finger to scroll or use a tool, and use two fingers to scroll and zoom. A stylus draws while your fingers scroll. Touch and hold an item for its menu. In Safari on an iPad, **Share → Add to Home Screen** opens InkPad like an app. This has been tested in Apple's iPad simulator, and not yet on a physical iPad.

### Certificates and saving

InkPad checks whether the signed content has changed. It does not verify the signer's identity against a trusted certificate authority. Finish editing before you sign. Saving a signed PDF without a change keeps its signatures, in place or as a copy. Saving it after a change rewrites the file, and they no longer validate. In version 0.4.0 and earlier, every save rewrites the file, so keep a separate copy of the signed original.

### Privacy and recovery

Document processing runs on your device. OCR downloads language data the first time you use each language and caches it for offline use. The download does not send PDF pages.

With recovery enabled, InkPad stores a local draft every 20 seconds while you edit. **Draft edits are unencrypted, even for password-protected PDFs.** Password fields and unsaved password changes are excluded. After restoring, reapply any unsaved protection changes. Turning off **Keep a recovery copy while editing** in Settings clears stored drafts.

## Run from source

Install Node.js 22 and npm, then run `npm ci` from the project root. Choose a command below.

| Command | Result |
| --- | --- |
| `npm run dev` | Start the web editor at the local URL printed by Vite. |
| `npm run dev:desktop` | Start Electron and Vite with live updates. |
| `npm run desktop` | Build and launch the desktop app. |
| `npm run build` | Build the static web app in `dist/`. |
| `npm run dist:mac -- --publish never` | Build both Mac disk images and ZIPs in `release/`. |

The Mac app uses the Mercury interface with light and dark appearances. Add `?ui=mercury` to the development URL to preview it in a browser. Windows and Linux packaging scripts are available. Those builds have not been tested for 0.4.0.

## Contribute

Read [ARCHITECTURE.md](ARCHITECTURE.md) for the core APIs and independent feature modules. Agents should also follow [AGENTS.md](AGENTS.md) and check [HANDOFF.md](HANDOFF.md) for work in progress. Before opening a pull request, run the same checks as CI.

```sh
npm run typecheck
npm test
npm run build
```

## Built with

[pdf.js](https://github.com/mozilla/pdf.js), [pdf-lib](https://github.com/Hopding/pdf-lib), [Tesseract.js](https://github.com/naptha/tesseract.js), [qpdf](https://github.com/qpdf/qpdf) via qpdf-wasm, [node-forge](https://github.com/digitalbazaar/forge), [@signpdf](https://github.com/vbuch/node-signpdf), [Electron](https://www.electronjs.org/), [Vite](https://vite.dev/) and [Lucide](https://lucide.dev/).

## License

[MIT](LICENSE) © Nidelabs
