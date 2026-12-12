/**
 * Combine files: a dialog listing the chosen files (reorder, remove, add, drop more files).
 * With no document open the files become a new document; with one open the user picks
 * "Add to this document" (one undo step) or "New document".
 */
import { ArrowDown, ArrowUp, FileText, Plus, X } from 'lucide-static';
import type { App } from '../../core/app';
import type { OpenedFile } from '../../core/types';
import { fmtBytes } from '../../core/util';
import type { Organizer } from './actions';
import { mergeFiles } from './pdfgen';

export async function combineFiles(app: App, org: Organizer, initial: OpenedFile[] = []) {
  const { h, svgEl } = app.ui;
  const files: OpenedFile[] = [...initial];
  const open = app.store.isOpen;
  let target: 'append' | 'new' = app.settings.get('organize.combineTarget', 'append');

  const list = h('ol', { class: 'organize-combine-list', 'aria-label': 'Files to combine' });
  const empty = h('div', { class: 'organize-combine-empty' }, 'Add PDFs or images. You can also drop files here.');
  const count = h('span', { class: 'organize-combine-count' });
  let okBtn: HTMLButtonElement | null = null;
  let dragFrom = -1;

  const move = (from: number, to: number) => {
    if (to < 0 || to >= files.length || from === to) return;
    const [f] = files.splice(from, 1);
    files.splice(to, 0, f);
    render(to);
  };

  function render(focusIndex?: number) {
    list.replaceChildren(
      ...files.map((f, i) => {
        const up = h('button', { class: 'organize-icon-btn', type: 'button', title: 'Move up', 'aria-label': `Move ${f.name} up`, disabled: i === 0, onclick: () => move(i, i - 1) }, svgEl(ArrowUp));
        const down = h('button', { class: 'organize-icon-btn', type: 'button', title: 'Move down', 'aria-label': `Move ${f.name} down`, disabled: i === files.length - 1, onclick: () => move(i, i + 1) }, svgEl(ArrowDown));
        const rm = h('button', { class: 'organize-icon-btn', type: 'button', title: 'Remove', 'aria-label': `Remove ${f.name}`, onclick: () => { files.splice(i, 1); render(Math.min(i, files.length - 1)); } }, svgEl(X));
        const li = h('li', { class: 'organize-combine-item', draggable: 'true', tabindex: '0', dataset: { i: String(i) } },
          svgEl(FileText, 'ui-icon organize-combine-icon'),
          h('span', { class: 'organize-combine-name', title: f.name }, f.name),
          h('span', { class: 'organize-combine-size' }, fmtBytes(f.bytes.length)),
          up, down, rm,
        );
        li.addEventListener('keydown', (e) => {
          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            e.stopPropagation();
            move(i, e.key === 'ArrowUp' ? i - 1 : i + 1);
          } else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            e.stopPropagation();
            files.splice(i, 1);
            render(Math.min(i, files.length - 1));
          }
        });
        li.addEventListener('dragstart', (e) => {
          dragFrom = i;
          e.dataTransfer?.setData('text/x-inkpad-combine', String(i));
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
          li.classList.add('dragging');
        });
        li.addEventListener('dragend', () => {
          dragFrom = -1;
          li.classList.remove('dragging');
          list.querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
        });
        li.addEventListener('dragover', (e) => {
          if (dragFrom < 0) return;
          e.preventDefault();
          const r = li.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          list.querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
          li.classList.add(after ? 'drop-after' : 'drop-before');
        });
        li.addEventListener('drop', (e) => {
          if (dragFrom < 0) return;
          e.preventDefault();
          e.stopPropagation();
          const r = li.getBoundingClientRect();
          let to = e.clientY > r.top + r.height / 2 ? i + 1 : i;
          if (dragFrom < to) to--;
          move(dragFrom, to);
        });
        return li;
      }),
    );
    empty.hidden = files.length > 0;
    list.hidden = files.length === 0;
    count.textContent = files.length ? `${files.length} file${files.length === 1 ? '' : 's'}` : '';
    if (okBtn) okBtn.disabled = files.length === 0 || (!open && files.length === 0);
    if (focusIndex !== undefined && focusIndex >= 0) (list.children[focusIndex] as HTMLElement | undefined)?.focus();
  }

  const add = async () => {
    const picked = await app.platform.pickFiles({ multiple: true, extensions: org.fileExtensions(), title: 'Add files' });
    files.push(...picked);
    render();
  };

  const drop = h('div', { class: 'organize-combine-drop' }, empty, list);
  drop.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', (e) => {
    if (!drop.contains(e.relatedTarget as Node)) drop.classList.remove('over');
  });
  drop.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    (e as any).inkpadHandled = true;
    drop.classList.remove('over');
    const dropped = await Promise.all(Array.from(e.dataTransfer.files).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), type: f.type, path: (window as any).inkpadDesktop?.pathForFile?.(f) || undefined })));
    files.push(...dropped);
    render();
  });

  const targetRow = open
    ? h('div', { class: 'ui-radios organize-combine-target', role: 'radiogroup', 'aria-label': 'Combine into' },
        ...(['append', 'new'] as const).map((v) => {
          const input = h('input', { type: 'radio', name: 'organize-combine-target', value: v, checked: target === v });
          input.addEventListener('change', () => (target = v));
          return h('label', null, input, ' ', v === 'append' ? `Add to the end of “${app.store.fileName || 'this document'}”` : 'Create a new document');
        }))
    : null;

  const body = h('div', { class: 'ui-form organize-combine' },
    h('div', { class: 'organize-combine-head' }, h('button', { class: 'ui-btn', type: 'button', onclick: add }, svgEl(Plus), 'Add files…'), count),
    drop,
    targetRow,
    h('small', { class: 'ui-help' }, 'Drag files or use the arrows (Alt+↑/↓) to change the order.'),
  );

  const d = app.ui.dialog({
    title: 'Combine files',
    body,
    width: 560,
    actions: [{ label: 'Cancel', value: '' }, { label: 'Combine', primary: true, value: 'ok', run: () => (files.length ? undefined : false) }],
  });
  okBtn = d.el.querySelector('.ui-btn-primary');
  render();
  if (!files.length) void add();
  const r = await d.result;
  if (r !== 'ok' || !files.length) return;
  if (open) app.settings.set('organize.combineTarget', target);

  if (!open) {
    await app.openFiles(files);
    if (app.store.isOpen && files.length > 1) {
      app.store.fileName = 'Combined.pdf';
      app.store.filePath = null;
      app.store.fileHandle = null;
      app.store.markDirty();
      app.store.emit('change', { meta: true });
    }
    return;
  }
  if (target === 'append') {
    await org.insertFiles(files, app.store.pages.length, files.length === 1 ? `Add ${files[0].name}` : 'Combine files');
    return;
  }
  const prog = app.ui.progress('Combining files');
  let bytes: Uint8Array;
  try {
    bytes = await mergeFiles(app, files, (f, t) => prog.set(f, t));
  } catch (err) {
    prog.close();
    app.reportError('Could not combine the files', err);
    return;
  }
  prog.close();
  await app.openBytes(bytes, 'Combined.pdf');
}
