/**
 * Digital IDs: a private key + X.509 certificate kept as a password-encrypted PKCS#12 (base64).
 *
 *  - Created IDs are self-signed (RSA 2048, SHA-256, 5 years). The key pair comes from WebCrypto when
 *    available (fast, native) and falls back to node-forge; the certificate and PKCS#12 are node-forge.
 *  - Imported .p12/.pfx files are checked with their password and re-wrapped in the same format, so
 *    every stored ID has a shrouded key bag the signer can read.
 *  - Only the encrypted PKCS#12 and public certificate details are stored. Passwords never are.
 *
 * Everything here is pure (no DOM, no app) so it runs in tests.
 */
import forge from 'node-forge';

export const SETTINGS_KEY = 'certsign.ids';

export interface DigitalId {
  id: string;
  /** Subject common name. */
  name: string;
  email: string;
  org: string;
  country: string;
  /** Issuer common name (equals `name` for self-signed IDs). */
  issuer: string;
  serial: string;
  /** ISO dates. */
  notBefore: string;
  notAfter: string;
  selfSigned: boolean;
  /** SHA-256 of the certificate DER, hex. */
  fingerprint: string;
  /** Password-encrypted PKCS#12, base64. */
  p12: string;
  created: string;
  origin: 'created' | 'imported';
}

export interface NewIdInput {
  name: string;
  email?: string;
  org?: string;
  country?: string;
  password: string;
  /** Validity in years (default 5). */
  years?: number;
}

/** Opened ID: what signing needs. Lives in memory only. */
export interface UnlockedId {
  key: forge.pki.rsa.PrivateKey;
  cert: forge.pki.Certificate;
  chain: forge.pki.Certificate[];
}

export class WrongPasswordError extends Error {
  constructor(message = 'The password is not correct.') {
    super(message);
    this.name = 'WrongPasswordError';
  }
}

// ------------------------------------------------------------------ byte helpers

export function bytesToBinary(bytes: Uint8Array): string {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode.apply(null, bytes.subarray(i, i + step) as unknown as number[]);
  return s;
}

export function binaryToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

export const toBase64 = (bytes: Uint8Array) => forge.util.encode64(bytesToBinary(bytes));
export const fromBase64 = (b64: string) => binaryToBytes(forge.util.decode64(b64));

// ------------------------------------------------------------------ certificate details

const attr = (cert: forge.pki.Certificate, which: 'subject' | 'issuer', short: string) => {
  const a = cert[which].getField(short) ?? cert[which].getField({ shortName: short } as any);
  return a ? String(a.value ?? '') : '';
};

function subjectEmail(cert: forge.pki.Certificate) {
  const direct = attr(cert, 'subject', 'E') || (cert.subject.getField({ name: 'emailAddress' } as any)?.value as string) || '';
  if (direct) return direct;
  const san = cert.getExtension('subjectAltName') as any;
  const mail = san?.altNames?.find((n: any) => n.type === 1);
  return mail ? String(mail.value) : '';
}

export function certFingerprint(cert: forge.pki.Certificate) {
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  return forge.md.sha256.create().update(der).digest().toHex();
}

export function isSelfSigned(cert: forge.pki.Certificate) {
  try {
    return cert.isIssuer(cert) && cert.verify(cert);
  } catch {
    return false;
  }
}

/** Public details of a certificate (for lists and the signatures panel). */
export function describeCert(cert: forge.pki.Certificate) {
  return {
    name: attr(cert, 'subject', 'CN') || attr(cert, 'subject', 'O') || 'Unknown',
    email: subjectEmail(cert),
    org: attr(cert, 'subject', 'O'),
    country: attr(cert, 'subject', 'C'),
    issuer: attr(cert, 'issuer', 'CN') || attr(cert, 'issuer', 'O') || 'Unknown',
    serial: cert.serialNumber,
    notBefore: cert.validity.notBefore.toISOString(),
    notAfter: cert.validity.notAfter.toISOString(),
    selfSigned: isSelfSigned(cert),
    fingerprint: certFingerprint(cert),
  };
}

// ------------------------------------------------------------------ key generation

async function generateKeys(bits = 2048): Promise<{ privateKey: forge.pki.rsa.PrivateKey; publicKey: forge.pki.rsa.PublicKey }> {
  const subtle = (globalThis as any).crypto?.subtle as SubtleCrypto | undefined;
  if (subtle?.generateKey) {
    try {
      const kp = (await subtle.generateKey(
        { name: 'RSASSA-PKCS1-v1_5', modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true,
        ['sign', 'verify'],
      )) as CryptoKeyPair;
      const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', kp.privateKey));
      const privateKey = forge.pki.privateKeyFromAsn1(forge.asn1.fromDer(bytesToBinary(pkcs8))) as forge.pki.rsa.PrivateKey;
      return { privateKey, publicKey: forge.pki.setRsaPublicKey(privateKey.n, privateKey.e) };
    } catch (err) {
      console.warn('[inkpad] WebCrypto key generation failed; using node-forge', err);
    }
  }
  // node-forge steps through prime generation asynchronously, so the UI keeps painting.
  return new Promise((resolve, reject) =>
    forge.pki.rsa.generateKeyPair({ bits, e: 0x10001 }, (err, kp) => (err ? reject(err) : resolve(kp))),
  );
}

function randomSerial() {
  const bytes = forge.random.getBytesSync(16);
  // Positive INTEGER: clear the top bit.
  const hex = forge.util.bytesToHex(bytes);
  return (parseInt(hex[0], 16) & 0x7).toString(16) + hex.slice(1);
}

/** Build a self-signed certificate + key. */
export async function createSelfSigned(input: Omit<NewIdInput, 'password'>, now = new Date()) {
  const name = input.name.trim();
  if (!name) throw new Error('Enter a name for the digital ID.');
  const country = (input.country || '').trim().toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) throw new Error('Use a two-letter country code, for example US or GB.');
  const { privateKey, publicKey } = await generateKeys(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = publicKey;
  cert.serialNumber = randomSerial();
  cert.validity.notBefore = new Date(now.getTime() - 60_000);
  const end = new Date(now);
  end.setFullYear(end.getFullYear() + (input.years ?? 5));
  cert.validity.notAfter = end;
  const attrs: forge.pki.CertificateField[] = [{ name: 'commonName', value: name, valueTagClass: forge.asn1.Type.UTF8 as any }];
  if (input.org?.trim()) attrs.push({ name: 'organizationName', value: input.org.trim(), valueTagClass: forge.asn1.Type.UTF8 as any });
  if (country) attrs.push({ name: 'countryName', value: country });
  if (input.email?.trim()) attrs.push({ name: 'emailAddress', value: input.email.trim() });
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  const exts: any[] = [
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true },
    // emailProtection + Adobe Authentic Documents Trust: accepted for document signing by Acrobat.
    { name: 'extKeyUsage', emailProtection: true, '1.2.840.113583.1.1.5': true },
    { name: 'subjectKeyIdentifier' },
  ];
  if (input.email?.trim()) exts.push({ name: 'subjectAltName', altNames: [{ type: 1, value: input.email.trim() }] });
  cert.setExtensions(exts);
  cert.sign(privateKey, forge.md.sha256.create());
  return { key: privateKey, cert };
}

/** Encrypt key + certificates as PKCS#12 bytes. 'aes256' for storage, '3des' for wide compatibility. */
export function wrapP12(key: forge.pki.rsa.PrivateKey, certs: forge.pki.Certificate[], password: string, friendlyName: string, algorithm: 'aes256' | '3des' = 'aes256') {
  const asn = forge.pkcs12.toPkcs12Asn1(key, certs, password, {
    algorithm,
    count: algorithm === 'aes256' ? 10000 : 2048,
    friendlyName,
    generateLocalKeyId: true,
    ...(algorithm === 'aes256' ? { prfAlgorithm: 'sha256' } : {}),
  } as any);
  return binaryToBytes(forge.asn1.toDer(asn).getBytes());
}

/** Open a PKCS#12 with its password. Throws WrongPasswordError for a bad password. */
export function unwrapP12(bytes: Uint8Array, password: string): UnlockedId {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const asn = forge.asn1.fromDer(bytesToBinary(bytes), { strict: false } as any);
    p12 = forge.pkcs12.pkcs12FromAsn1(asn, false, password);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/password|mac|decrypt|invalid|pad/i.test(msg)) throw new WrongPasswordError();
    throw new Error(`This file is not a readable digital ID (${msg}).`);
  }
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ];
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  const key = keyBags.find((b) => b.key)?.key;
  const certs = certBags.map((b) => b.cert).filter((c): c is forge.pki.Certificate => !!c);
  if (!key) {
    // A wrong password on a file without a MAC decrypts to garbage: no key comes out.
    if (keyBags.length) throw new WrongPasswordError();
    throw new Error('This digital ID has no private key (or uses a key type InkPad cannot read; only RSA keys are supported).');
  }
  const cert = certs.find((c) => {
    const pub = c.publicKey as forge.pki.rsa.PublicKey;
    return !!pub?.n && pub.n.compareTo(key.n) === 0 && pub.e.compareTo(key.e) === 0;
  });
  if (!cert) throw new Error('This digital ID has no certificate that matches its private key.');
  return { key, cert, chain: certs.filter((c) => c !== cert) };
}

let seq = 0;
const newId = () => `cid-${Date.now().toString(36)}-${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function record(u: UnlockedId, p12: Uint8Array, origin: DigitalId['origin']): DigitalId {
  return { id: newId(), ...describeCert(u.cert), p12: toBase64(p12), created: new Date().toISOString(), origin };
}

/** Create a self-signed digital ID protected by `password`. */
export async function createDigitalId(input: NewIdInput): Promise<DigitalId> {
  if ((input.password || '').length < 6) throw new Error('Use a password of at least 6 characters.');
  const { key, cert } = await createSelfSigned(input);
  const p12 = wrapP12(key, [cert], input.password, input.name.trim());
  return record({ key, cert, chain: [] }, p12, 'created');
}

/** Import .p12/.pfx bytes (password-checked) and re-wrap them for storage. */
export function importDigitalId(bytes: Uint8Array, password: string, localPassword = password): DigitalId {
  if (!localPassword || (localPassword !== password && localPassword.length < 6)) {
    throw new Error('Choose a password of at least 6 characters to protect this digital ID.');
  }
  const u = unwrapP12(bytes, password);
  const name = describeCert(u.cert).name;
  const p12 = wrapP12(u.key, [u.cert, ...u.chain], localPassword, name);
  return record(u, p12, 'imported');
}

/** Open a stored ID with its password. */
export function unlockDigitalId(id: DigitalId, password: string): UnlockedId {
  return unwrapP12(fromBase64(id.p12), password);
}

/** A portable .p12 (3DES, readable by Keychain Access, Windows and Acrobat). Needs the password. */
export function exportDigitalId(id: DigitalId, password: string): Uint8Array {
  const u = unlockDigitalId(id, password);
  return wrapP12(u.key, [u.cert, ...u.chain], password, id.name, '3des');
}

// ------------------------------------------------------------------ storage

interface SettingsLike {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: any): void;
}

export function listIds(settings: SettingsLike): DigitalId[] {
  const v = settings.get<DigitalId[]>(SETTINGS_KEY, []);
  return Array.isArray(v) ? v.filter((x) => x && typeof x.p12 === 'string' && typeof x.id === 'string') : [];
}

export function saveIds(settings: SettingsLike, ids: DigitalId[]) {
  settings.set(SETTINGS_KEY, ids.length ? ids : undefined);
}

/** Add (or replace an ID with the same certificate). Returns the stored entry. */
export function addId(settings: SettingsLike, id: DigitalId): DigitalId {
  const list = listIds(settings);
  const same = list.findIndex((x) => x.fingerprint === id.fingerprint);
  if (same >= 0) {
    const merged = { ...id, id: list[same].id };
    list[same] = merged;
    saveIds(settings, list);
    return merged;
  }
  saveIds(settings, [...list, id]);
  return id;
}

export function removeId(settings: SettingsLike, id: string) {
  saveIds(settings, listIds(settings).filter((x) => x.id !== id));
}

export function idExpired(id: Pick<DigitalId, 'notAfter' | 'notBefore'>, now = new Date()) {
  return new Date(id.notAfter) < now || new Date(id.notBefore) > now;
}
