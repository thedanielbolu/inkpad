/**
 * Protect: redaction (mark, find & redact, apply), password protection (qpdf), lossless editing of
 * protected files, and Remove Hidden Information.
 *
 *  - redact.ts    object type, Mark for Redaction tool (Shift+R), apply, raster export hooks
 *  - search.ts    Find & Redact dialog (text, regex, presets)
 *  - patterns.ts  search presets and Luhn check (pure)
 *  - geom.ts      overlay geometry shared by editor, raster painter and PDF writer (pure)
 *  - security.ts  passwords: decrypt sources, re-encrypt output, dialogs, lock badge
 *  - qpdf.ts      lazy qpdf-wasm runner
 *  - sanitize.ts  Remove Hidden Information + final clean-up of removed content
 */
import { BrushCleaning, Eraser, Lock, LockOpen, SquareDashed, TextSearch } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature } from '../../core/registry';
import { applyRedactions, installRedaction, markedObjs, MARK_TOOL } from './redact';
import { announceRemovals, finalizeProtect, openSanitize, removedAnnotations } from './sanitize';
import { openRedactSearch } from './search';
import { installSecurity, openProtectDialog, protectedOnSave, removePassword } from './security';
import './style.css';

function needDoc(app: App): boolean {
  if (app.store.isOpen) return true;
  app.ui.toast('Open a PDF first.', { kind: 'info' });
  return false;
}

const feature: Feature = {
  id: 'protect',
  install(app) {
    installRedaction(app, SquareDashed);
    installSecurity(app);
    // Last document hook (after outlines, form and signature placeholders) so its unreachable-object
    // sweep sees the final object graph. Encryption is a postProcess hook and is unaffected.
    app.registerExportHook({
      id: 'protect-clean',
      order: 2000,
      beforeExport: (opts, a) => announceRemovals(opts, a),
      finalizeDoc: (pdf, opts, a) => finalizeProtect(pdf, opts, a),
    });
    // The choice is part of the document, so Undo, a restored draft and another file change it as well.
    for (const event of ['change', 'doc'] as const) app.store.on(event, () => app.setRemovedAnnotations(removedAnnotations(app)));

    // ---------------------------------------------------------------- commands (desktop menu ids)
    app.registerCommand({
      id: 'redact-search',
      label: 'Find & Redact…',
      menu: 'tools',
      icon: TextSearch,
      keywords: 'redact search find regex email phone ssn credit card date url pattern',
      run: () => openRedactSearch(app),
    });
    app.registerCommand({
      id: 'redact-apply',
      label: 'Apply Redactions…',
      menu: 'tools',
      icon: Eraser,
      keywords: 'redact apply remove permanently black out',
      run: () => applyRedactions(app),
    });
    app.registerCommand({
      id: 'protect-password',
      label: 'Protect with Password…',
      menu: 'document',
      icon: Lock,
      keywords: 'encrypt password security permissions aes',
      run: () => openProtectDialog(app),
    });
    app.registerCommand({
      id: 'remove-password',
      label: 'Remove Password',
      menu: 'document',
      icon: LockOpen,
      keywords: 'decrypt unlock security remove protection',
      enabled: (a) => a.store.isOpen && protectedOnSave(a),
      run: () => removePassword(app),
    });
    app.registerCommand({
      id: 'sanitize',
      label: 'Remove Hidden Information…',
      menu: 'document',
      icon: BrushCleaning,
      keywords: 'sanitize metadata attachments javascript comments bookmarks privacy',
      run: () => openSanitize(app),
    });

    // ---------------------------------------------------------------- protect tool strip
    const act = (id: string, label: string, icon: string, order: number, run: (a: App) => unknown, hint?: string) =>
      app.registerTool({ id, mode: 'protect', label, icon, order, hint, action: (a) => (needDoc(a) ? void run(a) : undefined) });
    act('protect-find', 'Find & Redact', TextSearch, 11, (a) => openRedactSearch(a), 'Find text or patterns (emails, phone numbers, card numbers…) and mark them for redaction.');
    act('protect-apply', 'Apply', Eraser, 12, (a) => applyRedactions(a), 'Black out every marked area; the content is removed when you save.');
    act('protect-lock', 'Password', Lock, 20, (a) => openProtectDialog(a), 'Require a password to open the PDF and restrict printing, copying and editing.');
    act('protect-unlock', 'Remove Password', LockOpen, 21, (a) => removePassword(a));
    act('protect-sanitize', 'Hidden Info', BrushCleaning, 30, (a) => openSanitize(a), 'Remove metadata, attachments, scripts, comments and bookmarks.');

    // ---------------------------------------------------------------- "All tools" launcher
    app.registerTool({
      id: 'tools-redact',
      mode: 'tools',
      label: 'Redact',
      icon: SquareDashed,
      order: 60,
      action: (a) => {
        if (!needDoc(a)) return;
        a.setMode('protect');
        a.setTool(MARK_TOOL);
      },
    });
    app.registerTool({ id: 'tools-find-redact', mode: 'tools', label: 'Find & Redact', icon: TextSearch, order: 61, action: (a) => (needDoc(a) ? void openRedactSearch(a) : undefined) });
    app.registerTool({ id: 'tools-protect', mode: 'tools', label: 'Protect PDF', icon: Lock, order: 62, action: (a) => (needDoc(a) ? void openProtectDialog(a) : undefined) });
    app.registerTool({ id: 'tools-sanitize', mode: 'tools', label: 'Remove Hidden Info', icon: BrushCleaning, order: 63, action: (a) => (needDoc(a) ? void openSanitize(a) : undefined) });

    // Right-click on a page with marks: apply them.
    app.registerPageMenu((page, _x, _y, a) =>
      markedObjs(a, [page.id]).length ? [{ label: 'Apply Redactions…', icon: Eraser, run: () => void a.run('redact-apply') }] : [],
    );
  },
};

export default feature;
