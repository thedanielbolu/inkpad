/**
 * Command ids that appear in the desktop app's native menu (electron/main.cjs keeps the same list).
 * On desktop the native menu owns these shortcuts, so the shell does not handle them a second time.
 * Features must register commands with exactly these ids for the menu items to work.
 */
export const NATIVE_MENU_IDS = new Set([
  'open', 'combine', 'create-from-images', 'save', 'save-as', 'export-images', 'export-text', 'export-word', 'print', 'properties',
  'undo', 'redo', 'delete', 'select-all', 'duplicate', 'find', 'preferences',
  'zoom-in', 'zoom-out', 'zoom-actual', 'zoom-fit-width', 'zoom-fit-page', 'toggle-sidebar', 'toggle-properties', 'go-to-page', 'next-page', 'prev-page',
  'mode-view', 'mode-comment', 'mode-fill', 'mode-edit', 'mode-organize', 'mode-protect', 'mode-tools',
  'rotate-cw', 'rotate-ccw', 'insert-pages', 'insert-blank', 'delete-pages', 'extract-pages', 'split', 'crop-pages', 'watermark', 'header-footer', 'bates', 'flatten',
  'ocr', 'compress', 'protect-password', 'remove-password', 'redact-apply', 'redact-search', 'sanitize', 'compare', 'sign-certificate', 'validate-signatures',
  'forms-prepare', 'forms-clear', 'forms-export-data', 'forms-import-data',
  'shortcuts', 'command-palette', 'about',
]);
