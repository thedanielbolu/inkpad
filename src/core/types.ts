/**
 * Core data model. Everything the user edits lives in `DocState` (undoable, JSON-serialisable).
 *
 * COORDINATES: every object position is in "display space" of its page at scale 1:
 * origin at the top-left of the page as pdf.js shows it (the source page's own /Rotate already
 * applied), x to the right, y downward, units = PDF points (1/72 in). The user's extra page
 * rotation (`Page.rotate`) is applied on top of the whole page, objects included, so objects never
 * need to change when a page is rotated.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';

export type Rot = 0 | 90 | 180 | 270;

export interface FieldValue {
  id: string;
  value: string | string[] | boolean;
}

/** An immutable input file. Pages reference sources; sources are never modified. */
export interface Source {
  id: string;
  name: string;
  /** Original bytes as opened (never mutated, never transferred). */
  bytes: Uint8Array;
  /** pdf.js document used for rendering and text extraction. */
  pdf: PDFDocumentProxy;
  /** Number of pages in the source. */
  numPages: number;
  /** True when the file is encrypted (even with an empty user password). */
  encrypted: boolean;
  /** Password that opened it, if one was needed. Kept in memory only. */
  password?: string;
}

/** One page of the working document. */
export interface Page {
  id: string;
  /** Source id. */
  src: string;
  /** 0-based page index inside the source. */
  index: number;
  /** Extra rotation chosen by the user, clockwise, on top of the source page's own rotation. */
  rotate: Rot;
  /** Display size at scale 1 (source rotation applied, user rotation NOT applied). */
  w: number;
  h: number;
  /** Objects drawn on the page, bottom to top. */
  objs: Obj[];
  /** Optional per-page data for features (e.g. crop box, OCR status). Must stay JSON-serialisable. */
  data?: Record<string, any>;
}

/** Common fields of every object placed on a page. Type-specific fields are added by features. */
export interface ObjBase {
  id: string;
  /** Registered object type, e.g. 'text', 'signature', 'ink', 'highlight'. */
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Optional opacity 0..1. */
  opacity?: number;
  locked?: boolean;
  /** Author name for comment-like objects. */
  author?: string;
  /** Epoch ms. */
  created?: number;
  modified?: number;
  /** Comment text attached to the object (shown in the Comments panel). */
  comment?: string;
  /** Replies to the comment. */
  replies?: { id: string; author: string; text: string; created: number }[];
}

export type Obj = ObjBase & Record<string, any>;

export interface DocMeta {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
}

export interface DocState {
  pages: Page[];
  meta: DocMeta;
  /** Document-level feature data (watermark, header/footer settings, ...). JSON-serialisable. */
  extras: Record<string, any>;
}

/** Binary assets (signature images, inserted pictures). Add-only, outside undo history. */
export interface Asset {
  id: string;
  mime: string; // 'image/png' | 'image/jpeg'
  /** data: URL, convenient for <img> and for pdf-lib embedding. */
  url: string;
  /** Natural pixel size. */
  w: number;
  h: number;
}

/** A run of text on a page in display coordinates (scale 1). */
export interface TextItem {
  str: string;
  x: number;
  y: number; // top of the glyph box
  w: number;
  h: number; // font height
  fontSize: number;
  /** CSS-ish family reported by pdf.js ('sans-serif', 'serif', 'monospace' or a name). */
  fontFamily?: string;
  /** Font name reported by pdf.js (may contain Bold / Italic). */
  fontName?: string;
  /** Rotation of the text baseline in radians (0 = left to right). */
  angle: number;
  /** Where this text came from. */
  origin: 'pdf' | 'ocr' | string;
  /** True when a line break follows this item. */
  eol?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What changed, so views can update only what is needed. */
export interface ChangeInfo {
  /** Page ids whose objects or data changed. 'all' = everything. */
  pages?: string[] | 'all';
  /** Pages were added, removed, moved or rotated. */
  structure?: boolean;
  /** Document metadata or extras changed. */
  meta?: boolean;
  /** True while a drag is in progress (no history entry yet). */
  live?: boolean;
}

export interface OpenedFile {
  name: string;
  bytes: Uint8Array;
  /** Absolute path on disk (desktop only). */
  path?: string;
  /** File System Access handle (web only, when available). */
  handle?: any;
  /** MIME type if known. */
  type?: string;
}
