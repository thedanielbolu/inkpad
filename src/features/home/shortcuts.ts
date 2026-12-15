/**
 * Keyboard shortcuts (command id 'shortcuts', Mod+/): generated from the registry (tools with
 * shortcuts grouped by tool set, commands with shortcuts grouped by menu) plus the viewer's own keys.
 * Rendered as cards of rows, with a filter field.
 */
import type { App } from '../../core/app';
import type { Command } from '../../core/registry';
import { h, isMac } from '../../core/ui';
import { kbd, row, section } from './kit';

const MENUS: { id: NonNullable<Command['menu']>; label: string }[] = [
  { id: 'file', label: 'File' },
  { id: 'edit', label: 'Edit' },
  { id: 'view', label: 'View' },
  { id: 'document', label: 'Document' },
  { id: 'tools', label: 'Tools' },
  { id: 'help', label: 'Help' },
];

/** Keys the viewer handles itself (not in the registry). */
export const VIEWER_KEYS: { keys: string[]; label: string }[] = [
  { keys: ['Space'], label: 'Hold to pan with the hand' },
  { keys: ['←↑↓→'], label: 'Nudge the selection by 1 pt' },
  { keys: ['Shift+←↑↓→'], label: 'Nudge the selection by 10 pt' },
  { keys: ['Delete'], label: 'Delete the selection' },
  { keys: ['Esc'], label: 'Clear the selection, then return to Select' },
  { keys: ['Mod+C', 'Mod+V'], label: 'Copy and paste items' },
  { keys: ['Mod+X'], label: 'Cut items' },
  { keys: ['Page Up', 'Page Down'], label: 'Previous or next page' },
  { keys: [isMac ? 'Mod+Scroll' : 'Ctrl+Scroll'], label: isMac ? 'Zoom (or pinch on the trackpad)' : 'Zoom' },
];

export interface ShortcutGroup {
  title: string;
  rows: { label: string; keys: string[] }[];
}

/** Build the groups from the registry (pure apart from reading `app.registry`). */
export function shortcutGroups(app: App): ShortcutGroup[] {
  const groups: ShortcutGroup[] = [];
  const tools = app.registry.tools.filter((t) => t.shortcut && !t.action);
  const modes = [{ id: 'all', label: 'Every tool set' }, ...app.registry.modes];
  for (const m of modes) {
    const list = tools.filter((t) => t.mode === m.id);
    if (list.length) groups.push({ title: m.id === 'all' ? m.label : `${m.label} tools`.replace(/^Tools tools$/, 'All tools'), rows: list.map((t) => ({ label: t.label, keys: [t.shortcut!] })) });
  }
  const cmds = [...app.registry.commands.values()].filter((c) => c.shortcut);
  for (const g of MENUS) {
    const list = cmds.filter((c) => c.menu === g.id);
    if (list.length) groups.push({ title: `${g.label} menu`, rows: list.map((c) => ({ label: c.label.replace(/…$/, ''), keys: [c.shortcut!] })) });
  }
  const other = cmds.filter((c) => !c.menu);
  if (other.length) groups.push({ title: 'Other commands', rows: other.map((c) => ({ label: c.label.replace(/…$/, ''), keys: [c.shortcut!] })) });
  groups.push({ title: 'Pages and selection', rows: VIEWER_KEYS.map((v) => ({ label: v.label, keys: v.keys })) });
  return groups;
}

export function openShortcuts(app: App) {
  const groups = shortcutGroups(app);
  const filter = h('input', { class: 'ui-input home-keys-filter', type: 'search', placeholder: 'Filter shortcuts', 'aria-label': 'Filter shortcuts', autocomplete: 'off' });
  const none = h('p', { class: 'm-detail home-keys-none', hidden: true }, 'No shortcuts match.');
  const sections = groups.map((g) => {
    const rows = g.rows.map((r) => {
      const el = row(r.label, r.keys.map((k) => kbd(k)), { cls: 'home-keys-row' });
      el.dataset.search = `${r.label} ${g.title} ${r.keys.join(' ')}`.toLowerCase();
      return el;
    });
    return { el: section(g.title, rows), rows };
  });
  const body = h('div', { class: 'home-stack home-keys' }, filter, ...sections.map((s) => s.el), none);
  filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    let any = false;
    for (const s of sections) {
      let n = 0;
      for (const r of s.rows) {
        const show = !q || q.split(/\s+/).every((w) => r.dataset.search!.includes(w));
        r.hidden = !show;
        if (show) n++;
      }
      s.el.hidden = !n;
      any ||= n > 0;
    }
    none.hidden = any;
  });
  return app.ui.dialog({ title: 'Keyboard shortcuts', body, width: 560, className: 'home-dlg home-keys-dlg', actions: [{ label: 'Done', primary: true }], focus: filter });
}
