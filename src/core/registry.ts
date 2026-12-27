/**
 * Extension points. Features call `app.registerX(...)` from their `install(app)` function.
 * See ARCHITECTURE.md for the full contract and examples.
 */
import type { PDFDocument } from 'pdf-lib';
import type { App } from './app';
import type { ExportCtx, ExportOptions } from './export';
import type { Obj, OpenedFile, Page, Source } from './types';
import type { PageView } from '../ui/viewer';

// ------------------------------------------------------------------ modes & tools

/** A top-level tab in the toolbar (View, Comment, Fill & Sign, Edit, Organize, Protect, Tools...). */
export interface Mode {
  id: string;
  label: string;
  order: number;
  /** Main view to show while this mode is active (default 'pages'). */
  view?: string;
  /** Tool to activate when entering the mode (default 'select'). */
  defaultTool?: string;
  /** SVG icon (used by the Mac app's floating mode bar). */
  icon?: string;
}

/** Pointer event delivered to the active tool, in page display coordinates (scale 1). */
export interface ToolEvent {
  app: App;
  page: Page;
  pv: PageView;
  x: number;
  y: number;
  ev: PointerEvent;
  /** Object under the pointer, if any. */
  hit: Obj | null;
  /**
   * Track the pointer until release. Coordinates are page coordinates of the same page
   * (may fall outside the page). `onUp` also fires on cancel.
   */
  drag(onMove: (x: number, y: number, ev: PointerEvent) => void, onUp?: (x: number, y: number, ev: PointerEvent) => void): void;
}

export interface Tool {
  id: string;
  /** Mode id the tool belongs to (shown in that mode's tool strip). Use 'all' to show everywhere. */
  mode: string;
  label: string;
  /** SVG markup (24x24, stroke=currentColor), e.g. from lucide-static. */
  icon: string;
  order?: number;
  /** Single-key or modifier shortcut, e.g. 'h', 'Shift+H'. Shown in the tooltip. */
  shortcut?: string;
  /** Tooltip / status hint while active. */
  hint?: string;
  /** Replaces `hint` on touch screens when the gesture is different. */
  touchHint?: string;
  /** CSS cursor over pages while active. */
  cursor?: string;
  /** When true the pdf.js text layer is selectable while this tool is active. */
  textSelect?: boolean;
  /**
   * If set, the button runs this action instead of becoming the active tool (e.g. "Add image").
   */
  action?: (app: App) => void | Promise<void>;
  /** Tool settings shown in the properties panel while the tool is active and nothing is selected. */
  props?: PropSpec[];
  /** Called when the tool becomes active / inactive. */
  activate?(app: App): void;
  deactivate?(app: App): void;
  /**
   * Pointer down on a page. Return true when handled; otherwise the viewer falls back to
   * selection behaviour (select / move the object under the pointer).
   */
  pointerDown?(e: ToolEvent): boolean | void;
  /** Pointer move over a page while no button is pressed (hover feedback). */
  pointerHover?(e: Omit<ToolEvent, 'drag'>): void;
  /** Keyboard while active; return true when handled. */
  keyDown?(ev: KeyboardEvent, app: App): boolean | void;
  /** Stay active after creating something (default false: return to Select). */
  sticky?: boolean;
  /** Freehand strokes: once a stylus is used, fingers scroll instead of drawing. */
  freehand?: boolean;
}

// ------------------------------------------------------------------ objects

export interface PropSpec {
  key: string;
  label: string;
  kind: 'color' | 'number' | 'range' | 'select' | 'text' | 'textarea' | 'toggle' | 'font';
  options?: { value: string | number; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  /** Default used for tool props. */
  default?: any;
  /** Hide unless this returns true. */
  when?: (o: any) => boolean;
}

export interface RenderCtx {
  app: App;
  page: Page;
  pv: PageView;
  /** CSS px per PDF point. */
  scale: number;
  selected: boolean;
}

export interface Handle {
  id: string;
  x: number;
  y: number;
  cursor?: string;
}

/** A kind of object that can be placed on pages. */
export interface ObjectType<T extends Obj = Obj> {
  type: string;
  label: string;
  /** Build the visual inside `el` (already positioned/sized by the viewer at x,y,w,h * scale). */
  render(o: T, el: HTMLElement, ctx: RenderCtx): void;
  /** Draw/emit the object into the output PDF. */
  export(o: T, ctx: ExportCtx): void | Promise<void>;
  /** Editable properties (properties panel). */
  props?: PropSpec[];
  /** Default true. 'aspect' keeps proportions. */
  resizable?: boolean | 'aspect';
  /** Default true. */
  movable?: boolean;
  /** Custom handles (e.g. line endpoints) instead of the 8 box handles. */
  handles?(o: T): Handle[];
  onHandleDrag?(o: T, handleId: string, x: number, y: number, ev: PointerEvent): void;
  /** After render, measure the element and update o.w/o.h (no history). For auto-sized text. */
  autoSize?: boolean;
  /** Double click (e.g. start editing text). */
  onDoubleClick?(o: T, el: HTMLElement, ctx: RenderCtx): void;
  /** Extra context-menu items. */
  contextItems?(o: T, app: App): MenuItem[];
  /** Listed in the Comments panel. */
  isComment?: boolean;
  /** Short description for lists, e.g. 'Highlight: "quarterly revenue"'. */
  describe?(o: T): string;
  /** Precise hit test in page coords (default: bounding box). */
  hitTest?(o: T, x: number, y: number): boolean;
}

export type MenuItem =
  | { label: string; run: () => void; shortcut?: string; icon?: string; danger?: boolean; disabled?: boolean; checked?: boolean }
  | '-';

// ------------------------------------------------------------------ panels, views, layers

/** A sidebar panel. Left panels get a tab in the left rail; right panels stack in the right sidebar. */
export interface Panel {
  id: string;
  side: 'left' | 'right';
  title: string;
  icon: string;
  order?: number;
  /** Build the panel UI once. Return an optional cleanup. */
  mount(el: HTMLElement, app: App): void | (() => void);
  /** Called when the panel becomes visible. */
  onShow?(): void;
}

/** A main-area view (the page viewer is 'pages'; Organize and Compare add their own). */
export interface View {
  id: string;
  /** Hide both sidebars while this view is shown (e.g. side-by-side Compare). */
  wide?: boolean;
  mount(el: HTMLElement, app: App): void;
  show?(): void;
  hide?(): void;
}

/** Extra DOM layer on every page view (form fields, search hits, OCR text, watermark preview...). */
export interface PageLayer {
  id: string;
  /** Stacking: canvas=0, text layer=20, objects=40. Pick between. */
  z: number;
  /** When false the layer element ignores the pointer (default false). */
  interactive?: boolean;
  /** Include this layer's text in the selection used by markup and redaction tools. */
  selectableText?: boolean;
  /** Called when the page view becomes visible or the scale changes. Fill/refresh `el`. */
  render(el: HTMLElement, pv: PageView, app: App): void | Promise<void>;
  /** Called when the page view is torn down. */
  destroy?(el: HTMLElement, pv: PageView): void;
}

// ------------------------------------------------------------------ commands

export type MenuName = 'file' | 'edit' | 'view' | 'document' | 'tools' | 'help';

export interface Command {
  id: string;
  label: string;
  run(app: App): unknown;
  /** e.g. 'Mod+Shift+S' (Mod = Cmd on Mac, Ctrl elsewhere). Handled by the shell on the web; by the native menu on desktop. */
  shortcut?: string;
  /** Web menu / command palette grouping. */
  menu?: MenuName;
  icon?: string;
  /** Disabled unless true. Default: requires an open document. */
  enabled?(app: App): boolean;
  /** Keywords for the command palette. */
  keywords?: string;
}

// ------------------------------------------------------------------ import / export hooks

export interface Importer {
  id: string;
  /** Lowercase extensions with dot, e.g. ['.png', '.jpg']. */
  extensions: string[];
  label: string;
  /** Convert to PDF bytes. */
  toPdf(file: OpenedFile, app: App): Promise<Uint8Array>;
}

export interface ExportHooks {
  /**
   * Asked first. Return finished bytes to write them exactly as they are and skip everything below, such as a signed
   * file without edits: building it anew would break the signature. Return undefined to build the file.
   */
  asIs?(opts: ExportOptions, app: App): Uint8Array | void;
  /** Before anything is built (finish in-progress edits). */
  beforeExport?(opts: ExportOptions, app: App): void | Promise<void>;
  /** Transform a source's bytes before pdf-lib loads them (decrypt, fill form values...). Return undefined to keep. */
  prepareSource?(src: Source, bytes: Uint8Array, opts: ExportOptions, app: App): Promise<Uint8Array | void> | Uint8Array | void;
  /** Force a page to be rasterised (e.g. redaction). */
  pageMode?(page: Page, opts: ExportOptions, app: App): 'raster' | 'vector' | void;
  /** Paint onto the rendered canvas of a rasterised page before it is embedded (scale = px per point). */
  rasterPaint?(page: Page, ctx: CanvasRenderingContext2D, scale: number, opts: ExportOptions, app: App): void | Promise<void>;
  /** Draw page decorations after the page's objects (watermark, header/footer, Bates, OCR text...). */
  decoratePage?(ctx: ExportCtx): void | Promise<void>;
  /** Document-level changes after all pages (metadata, outline, form flattening...). */
  finalizeDoc?(pdf: PDFDocument, opts: ExportOptions, app: App): void | Promise<void>;
  /** Transform the final bytes (encryption, digital signature, compression). Runs in `order`. */
  postProcess?(bytes: Uint8Array, opts: ExportOptions, app: App): Promise<Uint8Array> | Uint8Array;
}

export interface ExportHookEntry extends ExportHooks {
  id: string;
  /** Lower runs first. Encryption ~ 800, digital signatures 1000 (must be last). Default 100. */
  order?: number;
}

/** Supplies extra text for a page (e.g. OCR results) to search, selection and redaction. */
export type TextProvider = (page: Page, app: App) => Promise<import('./types').TextItem[]> | import('./types').TextItem[];

export class Registry {
  modes: Mode[] = [];
  tools: Tool[] = [];
  objectTypes = new Map<string, ObjectType<any>>();
  panels: Panel[] = [];
  views: View[] = [];
  pageLayers: PageLayer[] = [];
  commands = new Map<string, Command>();
  importers: Importer[] = [];
  exportHooks: ExportHookEntry[] = [];
  textProviders: { id: string; fn: TextProvider }[] = [];
  /** Extra render params per page view merged into pdf.js render() (e.g. annotationMode for forms). */
  renderParams: ((pv: PageView) => Record<string, any> | void)[] = [];
  /** Clipboard paste handlers (images, text...). Return true when handled. */
  pasteHandlers: ((e: ClipboardEvent, app: App) => boolean)[] = [];
  /** Extra context-menu items for selected objects. */
  objectMenu: ((objs: Obj[], app: App) => MenuItem[])[] = [];
  /** Extra context-menu items for a page (x,y in page coordinates). */
  pageMenu: ((page: Page, x: number, y: number, app: App) => MenuItem[])[] = [];

  sortedHooks() {
    return [...this.exportHooks].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }
}

/** A feature module: `src/features/<id>/index.ts` default-exports one of these. */
export interface Feature {
  id: string;
  install(app: App): void;
}
