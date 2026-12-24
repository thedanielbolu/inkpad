/**
 * Dialogs: the digital ID manager (create, import, export, delete) and the signing options dialog.
 * Dialogs never nest: a row action closes the manager, runs, and the manager opens again.
 */
import { Download, IdCard, Trash2 } from 'lucide-static';
import type { App } from '../../core/app';
import { h, svgEl } from '../../core/ui';
import {
  WrongPasswordError,
  addId,
  createDigitalId,
  exportDigitalId,
  idExpired,
  importDigitalId,
  listIds,
  removeId,
  unlockDigitalId,
  type DigitalId,
} from './ids';
import forge from 'node-forge';

const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms));

export const fmtDate = (iso: string | undefined, time = false) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return time ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
};

export function idSummary(id: DigitalId) {
  const parts = [id.email, id.org].filter(Boolean);
  parts.push(id.selfSigned ? 'Self-signed' : `Issued by ${id.issuer}`);
  parts.push(idExpired(id) ? `Expired ${fmtDate(id.notAfter)}` : `Expires ${fmtDate(id.notAfter)}`);
  return parts.join(' · ');
}

// ------------------------------------------------------------------ create / import / export

/** Ask for details and create a self-signed ID. Resolves the stored ID or null. */
export async function createIdFlow(app: App): Promise<DigitalId | null> {
  const author = app.settings.get('author', '');
  const v = await app.ui.formDialog({
    title: 'Create a digital ID',
    intro: 'A self-signed digital ID lets you sign PDFs with a certificate. Others can see the document was not changed after you signed, but your identity is not confirmed by an authority.',
    ok: 'Create ID',
    width: 480,
    fields: [
      { key: 'name', label: 'Name', kind: 'text', value: author, required: true, placeholder: 'Full name' },
      { key: 'email', label: 'Email', kind: 'text', placeholder: 'name@example.com' },
      { key: 'org', label: 'Organization', kind: 'text', placeholder: 'Optional' },
      { key: 'country', label: 'Country or region', kind: 'text', placeholder: 'Two-letter code, for example US', help: 'RSA 2048-bit key, SHA-256, valid for 5 years.' },
      { key: 'password', label: 'Password', kind: 'password', help: 'At least 6 characters. You need it every time you sign. InkPad never stores it.' },
      { key: 'confirm', label: 'Confirm password', kind: 'password' },
    ],
    validate: (x) => {
      if (!String(x.name || '').trim()) return 'Enter a name.';
      if (x.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(x.email).trim())) return 'Enter a valid email address, or leave it empty.';
      if (x.country && !/^[A-Za-z]{2}$/.test(String(x.country).trim())) return 'Use a two-letter country code, for example US or GB.';
      if (String(x.password || '').length < 6) return 'Use a password of at least 6 characters.';
      if (x.password !== x.confirm) return 'The passwords don’t match.';
    },
  });
  if (!v) return null;
  const prog = app.ui.progress('Creating digital ID');
  prog.set(null, 'Generating a 2048-bit key…');
  try {
    await pause();
    const id = await createDigitalId({ name: v.name, email: v.email, org: v.org, country: v.country, password: v.password });
    const stored = addId(app.settings, id);
    app.ui.toast(`Created a digital ID for ${stored.name}`, { kind: 'success' });
    return stored;
  } catch (err) {
    app.reportError('Could not create the digital ID', err);
    return null;
  } finally {
    prog.close();
  }
}

/** Pick a .p12/.pfx, check its password and store it. */
export async function importIdFlow(app: App): Promise<DigitalId | null> {
  const [file] = await app.platform.pickFiles({ extensions: ['.p12', '.pfx'], title: 'Import digital ID' });
  if (!file) return null;
  let message = `Enter the password of “${file.name}”.`;
  for (;;) {
    const pw = await app.ui.promptDialog('Import digital ID', { type: 'password', label: 'Password', ok: 'Import', message });
    if (pw === null) return null;
    let localPassword = pw;
    if (!pw) {
      const local = await app.ui.formDialog({
        title: 'Protect this digital ID',
        intro: 'Choose a password for the copy stored on this device. The original file will stay the same.',
        ok: 'Import',
        fields: [
          { key: 'password', label: 'New password', kind: 'password' },
          { key: 'confirm', label: 'Confirm password', kind: 'password' },
        ],
        validate: x => !x.password || x.password.length < 6 ? 'Use at least 6 characters.'
          : x.password !== x.confirm ? 'The passwords don’t match.' : undefined,
      });
      if (!local) return null;
      localPassword = local.password;
    }
    const prog = app.ui.progress('Importing digital ID');
    prog.set(null, 'Checking the password…');
    try {
      await pause();
      const id = importDigitalId(file.bytes, pw, localPassword);
      const stored = addId(app.settings, id);
      app.ui.toast(`Imported the digital ID of ${stored.name}`, { kind: 'success' });
      return stored;
    } catch (err) {
      if (err instanceof WrongPasswordError) {
        message = `That password didn’t work. Try again to open “${file.name}”.`;
        continue;
      }
      app.reportError('Could not import the digital ID', err);
      return null;
    } finally {
      prog.close();
    }
  }
}

async function exportIdFlow(app: App, id: DigitalId) {
  let message = `Enter the password of “${id.name}”. The exported file uses the same password.`;
  for (;;) {
    const pw = await app.ui.promptDialog('Export digital ID', { type: 'password', label: 'Password', ok: 'Export', message });
    if (pw === null) return;
    let bytes: Uint8Array;
    const prog = app.ui.progress('Exporting digital ID');
    try {
      await pause();
      bytes = exportDigitalId(id, pw);
    } catch (err) {
      if (err instanceof WrongPasswordError) {
        message = 'That password didn’t work. Try again.';
        continue;
      }
      app.reportError('Could not export the digital ID', err);
      return;
    } finally {
      prog.close();
    }
    const safe = id.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Digital ID';
    const r = await app.platform.saveFile({ bytes, name: `${safe}.p12`, saveAs: true, mime: 'application/x-pkcs12', title: 'Export digital ID' });
    if (r) app.ui.toast(app.platform.kind === 'web' && !r.handle ? `Downloaded ${r.name}` : `Saved ${r.name}`, { kind: 'success' });
    return;
  }
}

async function deleteIdFlow(app: App, id: DigitalId) {
  const ok = await app.ui.confirmDialog(
    'Delete digital ID?',
    `“${id.name}” will be removed from InkPad. Documents you already signed stay signed, but you can’t sign with this ID again unless you import an exported copy.`,
    { ok: 'Delete', danger: true },
  );
  if (!ok) return;
  removeId(app.settings, id.id);
  app.ui.toast(`Deleted the digital ID of ${id.name}`);
}

// ------------------------------------------------------------------ manager

function idRow(id: DigitalId, onAction: (action: 'export' | 'delete') => void) {
  const expired = idExpired(id);
  return h(
    'div',
    { class: 'm-row certsign-row', role: 'listitem' },
    h('span', { class: `m-tile ${expired ? 'm-tile-orange' : 'm-tile-blue'} certsign-tile`, 'aria-hidden': 'true', html: IdCard }),
    h('div', { class: 'certsign-row-main' }, h('div', { class: 'm-row-title certsign-row-title' }, id.name), h('p', { class: 'm-detail certsign-detail' }, idSummary(id))),
    h(
      'div',
      { class: 'm-row-end certsign-row-actions' },
      h('button', { class: 'ui-btn certsign-icon-btn', type: 'button', title: 'Export as .p12', 'aria-label': `Export ${id.name}`, onclick: () => onAction('export') }, svgEl(Download)),
      h('button', { class: 'ui-btn ui-btn-danger certsign-icon-btn', type: 'button', title: 'Delete', 'aria-label': `Delete ${id.name}`, onclick: () => onAction('delete') }, svgEl(Trash2)),
    ),
  );
}

/** The "Digital IDs" dialog. Resolves when closed. */
export async function openIdManager(app: App): Promise<void> {
  for (;;) {
    const ids = listIds(app.settings);
    let next: { action: 'export' | 'delete'; id: DigitalId } | null = null;
    const body = h(
      'div',
      { class: 'certsign-ids' },
      ids.length
        ? h(
            'section',
            { class: 'm-section certsign-section' },
            h('h3', { class: 'm-section-label certsign-section-label' }, ids.length === 1 ? '1 digital ID' : `${ids.length} digital IDs`),
            h('div', { class: 'm-card certsign-card', role: 'list' }, ids.map((id) => idRow(id, (action) => ((next = { action, id }), d.close('row'))))),
          )
        : h('p', { class: 'certsign-empty' }, 'You have no digital IDs yet. Create one to sign PDFs with a certificate, or import a .p12 or .pfx file from another app.'),
      h('p', { class: 'ui-help certsign-note' }, 'IDs are stored on this device, encrypted with their password. InkPad never stores passwords.'),
    );
    const d = app.ui.dialog({
      title: 'Digital IDs',
      body,
      width: 520,
      className: 'certsign-dialog',
      actions: [
        { label: 'Import ID…', value: 'import' },
        { label: 'Create ID…', value: 'create' },
        { label: 'Done', value: 'done', primary: true },
      ],
    });
    const r = await d.result;
    if (r === 'import') await importIdFlow(app);
    else if (r === 'create') await createIdFlow(app);
    else if (r === 'row' && next) {
      const n = next as { action: 'export' | 'delete'; id: DigitalId };
      if (n.action === 'export') await exportIdFlow(app, n.id);
      else await deleteIdFlow(app, n.id);
    } else return;
  }
}

/** No IDs yet: offer to create or import one. */
export async function ensureId(app: App): Promise<boolean> {
  if (listIds(app.settings).length) return true;
  const d = app.ui.dialog({
    title: 'Sign with a certificate',
    body: h('p', null, 'To sign with a certificate you need a digital ID. Create a self-signed ID now, or import one (.p12 or .pfx) from your organization or another app.'),
    actions: [
      { label: 'Cancel', value: '' },
      { label: 'Import ID…', value: 'import' },
      { label: 'Create ID…', value: 'create', primary: true },
    ],
  });
  const r = await d.result;
  if (r === 'create') return !!(await createIdFlow(app));
  if (r === 'import') return !!(await importIdFlow(app));
  return false;
}

// ------------------------------------------------------------------ sign options

export interface SignChoice {
  id: DigitalId;
  password: string;
  reason: string;
  location: string;
  contactInfo: string;
  visible: boolean;
  /** Bytes to reserve for the PKCS#7. */
  signatureLength: number;
}

const REASONS = [
  'I am the author of this document',
  'I approve this document',
  'I have reviewed this document',
  'I agree to the terms of this document',
];

interface LastChoice {
  idId?: string;
  reason?: string;
  location?: string;
  visible?: boolean;
}

let seq = 0;

/**
 * Choose the ID, enter its password and the signature details. The password is checked here
 * (the dialog stays open on a wrong password). Resolves null when cancelled, 'manage' to open the
 * ID manager first.
 */
export async function signOptionsDialog(app: App): Promise<SignChoice | 'manage' | null> {
  const ids = listIds(app.settings);
  const last = app.settings.get<LastChoice>('certsign.last', {});
  const uid = `certsign-${++seq}`;
  const select = h('select', { class: 'ui-input', id: `${uid}-id` }, ids.map((x) => h('option', { value: x.id }, x.email ? `${x.name} <${x.email}>` : x.name)));
  if (last.idId && ids.some((x) => x.id === last.idId)) select.value = last.idId;
  const meta = h('small', { class: 'ui-help certsign-idmeta' });
  const pw = h('input', { class: 'ui-input', type: 'password', autocomplete: 'current-password', id: `${uid}-pw` });
  const reason = h('input', { class: 'ui-input', type: 'text', list: `${uid}-reasons`, value: last.reason ?? REASONS[1], placeholder: 'Optional' });
  const reasons = h('datalist', { id: `${uid}-reasons` }, REASONS.map((r) => h('option', { value: r })));
  const location = h('input', { class: 'ui-input', type: 'text', value: last.location ?? '', placeholder: 'Optional, for example London, UK' });
  const contact = h('input', { class: 'ui-input', type: 'text', placeholder: 'Optional' });
  const radioName = `${uid}-look`;
  const visibleRadio = h('input', { type: 'radio', name: radioName, value: 'visible', checked: last.visible !== false });
  const invisibleRadio = h('input', { type: 'radio', name: radioName, value: 'invisible', checked: last.visible === false });
  const err = h('p', { class: 'ui-error', role: 'alert', hidden: true });
  const current = () => ids.find((x) => x.id === select.value) || ids[0];
  const syncMeta = () => {
    const id = current();
    meta.textContent = id ? idSummary(id) : '';
    contact.value = id?.email || '';
  };
  syncMeta();
  select.addEventListener('change', syncMeta);

  const body = h(
    'div',
    { class: 'ui-form certsign-form' },
    h('label', { class: 'ui-field' }, h('span', null, 'Digital ID'), select, meta),
    h('label', { class: 'ui-field' }, h('span', null, 'Password'), pw),
    h('label', { class: 'ui-field' }, h('span', null, 'Reason'), reason, reasons),
    h('label', { class: 'ui-field' }, h('span', null, 'Location'), location),
    h('label', { class: 'ui-field' }, h('span', null, 'Contact info'), contact),
    h(
      'div',
      { class: 'ui-field', role: 'radiogroup', 'aria-label': 'Appearance' },
      h('span', null, 'Appearance'),
      h('div', { class: 'ui-radios' }, h('label', null, visibleRadio, ' Visible: drag a box on the page'), h('label', null, invisibleRadio, ' Invisible: no mark on the page')),
    ),
    h('p', { class: 'ui-help' }, 'The signature is added when you save. Any change made to the file after signing invalidates it.'),
    err,
  );

  let choice: SignChoice | null = null;
  const d = app.ui.dialog({
    title: 'Sign with a certificate',
    body,
    width: 480,
    focus: pw,
    className: 'certsign-dialog',
    actions: [
      { label: 'Manage IDs…', value: 'manage' },
      { label: 'Cancel', value: '' },
      {
        label: 'Place signature',
        primary: true,
        value: 'ok',
        run: async () => {
          const id = current();
          if (!id) return false;
          if (idExpired(id)) {
            err.textContent = `This digital ID expired on ${fmtDate(id.notAfter)}. Create or import a current ID.`;
            err.hidden = false;
            return false;
          }
          err.textContent = 'Checking the password…';
          err.hidden = false;
          err.classList.add('certsign-pending-msg');
          await pause();
          try {
            const unlocked = unlockDigitalId(id, pw.value);
            const certBytes = [unlocked.cert, ...unlocked.chain].reduce((n, c) => n + forge.asn1.toDer(forge.pki.certificateToAsn1(c)).length(), 0);
            choice = {
              id,
              password: pw.value,
              reason: reason.value.trim(),
              location: location.value.trim(),
              contactInfo: contact.value.trim(),
              visible: visibleRadio.checked,
              signatureLength: Math.max(8192, Math.ceil((certBytes + 4096) / 1024) * 1024),
            };
          } catch (e) {
            err.classList.remove('certsign-pending-msg');
            err.textContent = e instanceof WrongPasswordError ? 'That password didn’t work. Try again.' : `This digital ID can’t be used: ${e instanceof Error ? e.message : String(e)}`;
            pw.select();
            return false;
          }
        },
      },
    ],
  });
  const primary = d.el.querySelector('.ui-btn-primary') as HTMLButtonElement | null;
  const syncLabel = () => primary && (primary.textContent = visibleRadio.checked ? 'Place signature' : 'Sign and save…');
  visibleRadio.addEventListener('change', syncLabel);
  invisibleRadio.addEventListener('change', syncLabel);
  syncLabel();
  const r = await d.result;
  pw.value = '';
  if (r === 'manage') return 'manage';
  if (r !== 'ok' || !choice) return null;
  const c = choice as SignChoice;
  app.settings.set('certsign.last', { idId: c.id.id, reason: c.reason, location: c.location, visible: c.visible } satisfies LastChoice);
  return c;
}
