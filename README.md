<p align="center"><img src="build/icon.png" width="112" alt="InkPad icon"></p>

<h1 align="center">InkPad</h1>

<p align="center"><strong>by Nidelabs</strong></p>

<p align="center">A fast, private PDF editor for Mac (and Windows, Linux and the web).<br>
Read, comment, fill, sign, edit, organize, protect and convert PDFs. Your files never leave your device.</p>

## Status

Early development (v0.3). The Mac app uses Nidelabs' Mercury design: content on plain cards, floating glass controls (tool palette, mode bar with a sliding bubble), one accent colour, light and dark. Working today:

- **Core editor**: continuous viewer with zoom, undo/redo, saving that keeps forms, bookmarks and metadata, protected-PDF fallback; desktop app with native menus, Finder "Open with", recent files and safe saving.
- **Fill & Sign**: drawn / typed / image signatures and initials with a saved library, fill text, checkmarks and other marks, dates.
- **Comments**: highlight, underline, strike-out, squiggly; sticky notes with replies; stamps; pen, rectangle, ellipse, line, arrow, eraser; Comments panel. Saved as real PDF annotations.
- **Edit**: text boxes, edit existing text, images (and paste), white-out, links.
- **Organize**: page grid with drag-and-drop, insert, blank pages, rotate, delete, duplicate, extract, split, replace, reverse, combine files.
- **Navigation**: thumbnails, bookmarks (with editing), find with highlights and a results panel, go to page, document properties, attachments.
- **Forms**: fill interactive PDF forms (values saved as real fields, also in password-protected files), clear / import / export form data, prepare new fields (text, checkbox, radio, dropdown, list, date, signature).
- **Protect**: true redaction (mark text or areas, Find & Redact with presets for emails, phone, SSN, card numbers…), password protection and removal (AES-256 via qpdf), protected PDFs save losslessly with their security kept, remove hidden information.
- **Print & Export**: print, export pages as images, text or Word, reduce file size, create PDFs from images (or just open an image).

Next: OCR, compare, certificate signatures, watermark / header & footer / crop, start screen and command palette.

## Features (roadmap)

| | |
| --- | --- |
| **View** | Smooth continuous scrolling, zoom (pinch, ⌘-scroll, fit width/page), page thumbnails, bookmarks, attachments, layers, find with match highlighting, document properties. |
| **Comment** | Highlight, underline, strike-out and squiggly text; sticky notes with replies and resolve; stamps; pen, shapes, lines, arrows, polygons; a Comments panel with search and filters. Comments are saved as real PDF annotations that other apps can edit. |
| **Fill & Sign** | Fill interactive forms, type anywhere, checkmarks, dates, and reusable drawn / typed / image signatures and initials. |
| **Edit** | Text boxes with fonts and alignment, edit existing text, images, white-out, links. |
| **Organize** | Drag-and-drop page grid: reorder, rotate, delete, duplicate, insert (blank, from file, from images), extract, split, replace, combine files. |
| **Protect** | True redaction (search & redact, patterns for emails, phone numbers, card numbers…), password protection and removal (AES-256), remove hidden information. |
| **Digital signatures** | Create or import a digital ID (.p12), sign with a visible certificate signature, validate signatures. |
| **Tools** | OCR (make scans searchable), compress, compare two PDFs (text and visual), watermark, header & footer, Bates numbering, crop, flatten, export to images / text / Word, print, create PDFs from images, prepare forms. |

Everything runs locally. The only network request is the optional one-time download of OCR language data.

## Install

### Mac app

Download the latest `.dmg` from [Releases](https://github.com/thedanielbolu/inkpad/releases), open it and drag **InkPad** to Applications.
The app is not notarized yet, so the first time: right-click InkPad in Applications → **Open** → **Open**.

Or build it yourself:

```bash
npm install
npm run dist:mac        # creates release/InkPad-<version>-arm64.dmg (and x64)
```

### Web app

```bash
npm install
npm run dev             # http://localhost:5173
```

The web build (`npm run build`) is a static site in `dist/`. The "Deploy web app" workflow publishes it to GitHub Pages once Pages is enabled for the repo.

## Develop

```bash
npm run dev:desktop     # Electron + Vite with hot reload
npm run typecheck
npm test
```

The code is organised as a small core (document model, viewer, export engine, desktop/web platform layer) plus independent feature modules in `src/features/`. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Built with

[pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0), [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT), [tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0), [qpdf](https://github.com/qpdf/qpdf) via qpdf-wasm (Apache-2.0), [node-forge](https://github.com/digitalbazaar/forge) and [@signpdf](https://github.com/vbuch/node-signpdf), [Electron](https://www.electronjs.org/), [Vite](https://vite.dev/), [Lucide](https://lucide.dev/) icons.

## License

MIT © Nidelabs
