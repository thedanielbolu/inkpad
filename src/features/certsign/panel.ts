/** The right-hand "Signatures" panel: every digital signature in the opened file and its status. */
import { BadgeCheck, CircleAlert, ShieldX, TriangleAlert } from 'lucide-static';
import type { App } from '../../core/app';
import { h } from '../../core/ui';
import { fmtDate } from './dialogs';
import { identityNote, statusLabel, type SignatureReport, type SigStatus } from './verify';

export interface PanelState {
  phase: 'idle' | 'checking' | 'done';
  reports: SignatureReport[];
  error?: string;
  /** Signed when it was opened, but saved with changes since. No readable signature is left. */
  lost?: boolean;
}

const TILE: Record<SigStatus, { cls: string; icon: string }> = {
  valid: { cls: 'm-tile-green', icon: BadgeCheck },
  appended: { cls: 'm-tile-orange', icon: TriangleAlert },
  unsupported: { cls: 'm-tile-orange', icon: CircleAlert },
  changed: { cls: 'm-tile-red', icon: ShieldX },
  invalid: { cls: 'm-tile-red', icon: ShieldX },
};

/** One-line summary for toasts and the panel header. */
export function overallSummary(reports: SignatureReport[], lost = false) {
  const n = reports.length;
  if (!n) return lost ? 'This document has no digital signatures that still count, because it was changed after it was signed.' : 'This document has no digital signatures.';
  const bad = reports.filter((r) => r.status === 'changed' || r.status === 'invalid').length;
  const warn = reports.filter((r) => r.status === 'appended' || r.status === 'unsupported').length;
  const noun = n === 1 ? 'signature' : 'signatures';
  if (bad) return n === 1 ? 'The signature is not valid.' : `${bad} of ${n} signatures are not valid.`;
  if (warn && reports.length === 1 && reports[0].status === 'appended') return 'The signature is valid for the signed version, but the file was changed afterwards.';
  if (warn) return `${n - warn} of ${n} ${noun} checked as valid; see the details.`;
  return n === 1 ? 'The signature is valid.' : `All ${n} signatures are valid.`;
}

function line(label: string, value: string | undefined) {
  if (!value) return null;
  return h('div', { class: 'certsign-kv' }, h('span', { class: 'certsign-k' }, label), h('span', { class: 'certsign-v' }, value));
}

function card(r: SignatureReport) {
  const t = TILE[r.status];
  const who = r.signer?.name || r.dictName || 'Unknown signer';
  const title = r.isTimestamp ? `Timestamp by ${who}` : who;
  const head = h(
    'div',
    { class: 'm-row certsign-row certsign-sig-head' },
    h('span', { class: `m-tile ${t.cls} certsign-tile certsign-tile-${r.status}`, 'aria-hidden': 'true', html: t.icon }),
    h('div', { class: 'certsign-row-main' }, h('div', { class: 'm-row-title certsign-row-title' }, title), h('p', { class: 'm-detail certsign-detail' }, r.signingTime ? `Signed ${fmtDate(r.signingTime, true)}` : 'Signing time unknown')),
    h('span', { class: `m-row-end certsign-status certsign-status-${r.status}` }, statusLabel(r.status)),
  );
  const details = h(
    'div',
    { class: 'certsign-sig-body' },
    h('p', { class: 'certsign-summary' }, r.summary),
    h('p', { class: 'certsign-identity' }, identityNote(r)),
    ...r.problems.filter((p) => p !== r.summary).map((p) => h('p', { class: 'certsign-problem' }, p)),
    line('Email', r.signer?.email),
    line('Organization', r.signer?.org),
    line('Reason', r.reason),
    line('Location', r.location),
    line('Contact', r.contactInfo),
  );
  const cert = h(
    'details',
    { class: 'certsign-cert' },
    h('summary', null, 'Certificate details'),
    line('Issued to', r.signer?.name),
    line('Issued by', r.signer?.issuer),
    line('Valid from', fmtDate(r.signer?.notBefore)),
    line('Valid until', fmtDate(r.signer?.notAfter)),
    line('Serial number', r.signer?.serial),
    line('SHA-256', r.signer?.fingerprint?.replace(/(..)(?!$)/g, '$1 ')),
    line('Digest', r.digestAlgorithm?.toUpperCase()),
    line('Format', r.subFilter),
    line('Covers', r.coversWholeFile ? 'The whole file' : `${r.byteRange[2] + r.byteRange[3]} bytes of the file`),
  );
  return h('div', { class: 'm-card certsign-card certsign-sig', role: 'listitem', 'aria-label': `${title}: ${statusLabel(r.status)}` }, head, details, cert);
}

/** Build/refresh the panel contents. */
export function renderPanel(el: HTMLElement, app: App, state: PanelState, actions: { sign(): void; validate(): void; manage(): void }) {
  const btn = (label: string, run: () => void, primary = false) => h('button', { class: `ui-btn${primary ? ' ui-btn-primary' : ''}`, type: 'button', onclick: run }, label);
  const footer = h(
    'div',
    { class: 'certsign-actions' },
    btn('Sign with certificate', actions.sign, !state.reports.length),
    state.reports.length ? btn('Validate again', actions.validate) : null,
    btn('Manage IDs', actions.manage),
  );
  let content: HTMLElement;
  if (!app.store.isOpen) {
    content = h('p', { class: 'certsign-empty' }, 'Open a PDF to see its digital signatures.');
    el.replaceChildren(h('div', { class: 'certsign-panel' }, content));
    return;
  }
  if (state.phase === 'checking') {
    content = h('p', { class: 'certsign-empty', role: 'status' }, 'Checking signatures…');
  } else if (state.error) {
    content = h('p', { class: 'certsign-empty ui-error' }, state.error);
  } else if (!state.reports.length) {
    const hint = state.lost ? 'Sign it again when you have finished editing.' : 'Sign it with a certificate to let others check that it was not changed after you signed.';
    content = h('p', { class: 'certsign-empty' }, `${overallSummary([], state.lost)} ${hint}`);
  } else {
    const n = state.reports.length;
    content = h(
      'section',
      { class: 'm-section certsign-section' },
      h('h3', { class: 'm-section-label certsign-section-label' }, n === 1 ? '1 signature' : `${n} signatures`),
      h('p', { class: 'certsign-overall', role: 'status' }, overallSummary(state.reports)),
      h('div', { class: 'certsign-list', role: 'list' }, state.reports.map(card)),
      h('p', { class: 'ui-help certsign-note' }, 'InkPad has no list of trusted authorities, so identities are shown as not verified. Saving an unchanged document keeps its signatures. Saving it after a change rewrites the file, and they no longer validate.'),
    );
  }
  el.replaceChildren(h('div', { class: 'certsign-panel' }, content, footer));
}
