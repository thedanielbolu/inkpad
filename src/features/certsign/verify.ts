/**
 * Signature validation (pure: no DOM, no app).
 *
 * Signature dictionaries are found by their /ByteRange in the raw file (they can never live in an
 * object stream, because /Contents is patched in place). For each one:
 *  - the PKCS#7 / CMS SignedData in /Contents is parsed with node-forge's ASN.1 reader;
 *  - the messageDigest attribute is compared with the hash of the ByteRange data (or, for
 *    adbe.pkcs7.sha1 and RFC 3161 document timestamps, with the hash of the embedded content);
 *  - the signature over the signed attributes is checked with the signer certificate (RSA PKCS#1 v1.5
 *    with node-forge; RSA-PSS and ECDSA with WebCrypto when available);
 *  - a ByteRange that stops before the end of the file means changes were added after signing.
 * There is no trust store: identities are reported as self-signed or not from a trusted authority.
 */
import forge from 'node-forge';
import { binaryToBytes, bytesToBinary } from './ids';

export type SigStatus = 'valid' | 'changed' | 'appended' | 'invalid' | 'unsupported';

export interface SignerInfo {
  name: string;
  email: string;
  org: string;
  country: string;
  issuer: string;
  serial: string;
  notBefore?: string;
  notAfter?: string;
  selfSigned: boolean;
  fingerprint?: string;
}

export interface SignatureReport {
  index: number;
  status: SigStatus;
  /** One sentence for the panel. */
  summary: string;
  signer: SignerInfo | null;
  /** Never true: InkPad has no trust store. */
  trusted: false;
  /** ISO time: the signer's signingTime attribute, else the dictionary's /M. */
  signingTime?: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** /Name from the signature dictionary. */
  dictName?: string;
  subFilter?: string;
  isTimestamp: boolean;
  byteRange: number[];
  coversWholeFile: boolean;
  digestOk: boolean | null;
  signatureOk: boolean | null;
  digestAlgorithm?: string;
  /** Certificate valid at the signing time (null when unknown). */
  certValidAtSigning: boolean | null;
  problems: string[];
}

export interface RawSignature {
  byteRange: number[];
  /** DER bytes from /Contents (zero padding included). */
  contents: Uint8Array;
  dict: Record<string, string>;
  offset: number;
}

// ------------------------------------------------------------------ byte scanning

const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0) {
  const first = needle[0];
  const last = hay.length - needle.length;
  outer: for (let i = hay.indexOf(first, from); i !== -1 && i <= last; i = hay.indexOf(first, i + 1)) {
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function latin1(bytes: Uint8Array, start: number, end: number) {
  return bytesToBinary(bytes.subarray(Math.max(0, start), Math.min(bytes.length, end)));
}

const BYTE_RANGE = enc('/ByteRange');

/** Cheap check before parsing anything. */
export function hasSignatures(bytes: Uint8Array) {
  return indexOf(bytes, BYTE_RANGE) !== -1;
}

function hexToBytes(hex: string) {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

const isWs = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;

/** Read a PDF string ("(...)" or "<...>") starting at s[i]. */
function readPdfString(s: string, i: number): string | null {
  if (s[i] === '<') {
    const end = s.indexOf('>', i);
    if (end < 0) return null;
    return decodeTextBytes(hexToBytes(s.slice(i + 1, end)));
  }
  if (s[i] !== '(') return null;
  let depth = 0;
  const out: number[] = [];
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') {
      const n = s[++k];
      const map: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (n in map) out.push(map[n]);
      else if (/[0-7]/.test(n)) {
        let oct = n;
        while (oct.length < 3 && /[0-7]/.test(s[k + 1])) oct += s[++k];
        out.push(parseInt(oct, 8) & 0xff);
      } else if (n === '\r') {
        if (s[k + 1] === '\n') k++;
      } else if (n !== '\n') out.push(n.charCodeAt(0));
      continue;
    }
    if (c === '(') {
      if (depth++ === 0) continue;
    } else if (c === ')') {
      if (--depth === 0) return decodeTextBytes(Uint8Array.from(out));
    }
    out.push(c.charCodeAt(0) & 0xff);
  }
  return null;
}

/** PDF text string bytes → JS string (UTF-16BE / UTF-8 with BOM, else PDFDocEncoding ≈ Latin-1). */
export function decodeTextBytes(b: Uint8Array) {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    let s = '';
    for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
    return s;
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder().decode(b.subarray(3));
  return bytesToBinary(b);
}

/** D:YYYYMMDDHHmmSSOHH'mm' → Date */
export function parsePdfDate(s: string | undefined): Date | undefined {
  if (!s) return undefined;
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+\-])?(\d{2})?'?(\d{2})?/.exec(s);
  if (!m) return undefined;
  const [, Y, Mo = '01', D = '01', H = '00', Mi = '00', S = '00', tz, th = '00', tm = '00'] = m;
  let t = Date.UTC(+Y, +Mo - 1, +D, +H, +Mi, +S);
  if (tz === '+' || tz === '-') t -= (tz === '+' ? 1 : -1) * (+th * 60 + +tm) * 60_000;
  const d = new Date(t);
  return isNaN(d.getTime()) ? undefined : d;
}

function parseDict(text: string) {
  const out: Record<string, string> = {};
  for (const key of ['Reason', 'Location', 'ContactInfo', 'Name', 'M']) {
    const re = new RegExp(`/${key}\\s*(?=[(<](?!<))`, 'g');
    const m = re.exec(text);
    if (!m) continue;
    const v = readPdfString(text, m.index + m[0].length);
    if (v !== null) out[key] = v;
  }
  for (const key of ['Type', 'SubFilter', 'Filter']) {
    const m = new RegExp(`/${key}\\s*/([^\\s/<>\\[\\]()]+)`).exec(text);
    if (m) out[key] = m[1];
  }
  return out;
}

/** Find every signed signature dictionary in the file. */
export function findSignatures(bytes: Uint8Array): RawSignature[] {
  const found = new Map<string, RawSignature>();
  let pos = 0;
  while ((pos = indexOf(bytes, BYTE_RANGE, pos)) !== -1) {
    const head = latin1(bytes, pos, pos + 200);
    pos += BYTE_RANGE.length;
    const m = /^\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(head);
    if (!m) continue;
    const br = m.slice(1, 5).map(Number);
    const [a, b, c] = br;
    const gapStart = a + b, gapEnd = c;
    if (!(gapEnd > gapStart) || gapEnd > bytes.length || bytes[gapStart] !== 0x3c || bytes[gapEnd - 1] !== 0x3e) {
      // Not a usable range: still report it so the user sees a broken signature.
      found.set(br.join(' '), { byteRange: br, contents: new Uint8Array(), dict: {}, offset: pos });
      continue;
    }
    const hex = latin1(bytes, gapStart + 1, gapEnd - 1);
    // A PDF signature may exclude only its own hexadecimal /Contents string.
    if (!/\/Contents[\x00\t\n\f\r ]*$/.test(latin1(bytes, gapStart - 256, gapStart)) ||
        /[^0-9a-fA-F\x00\t\n\f\r ]/.test(hex)) {
      found.set(br.join(' '), { byteRange: br, contents: new Uint8Array(), dict: {}, offset: pos });
      continue;
    }
    const contents = hexToBytes(hex);
    if (!contents.some((x) => x !== 0)) continue; // empty placeholder, never signed
    // The dictionary around it: from the "obj" before it to the "endobj" after it (skipping /Contents).
    const before = Math.min(pos - BYTE_RANGE.length, gapStart);
    const winStart = Math.max(0, before - 8192);
    const pre = latin1(bytes, winStart, before);
    const objAt = Math.max(pre.lastIndexOf(' obj'), pre.lastIndexOf('\nobj'), pre.lastIndexOf('\robj'));
    const start = objAt >= 0 ? winStart + objAt : winStart;
    const afterFrom = Math.max(pos, gapEnd);
    const post = latin1(bytes, afterFrom, afterFrom + 8192);
    const endAt = post.indexOf('endobj');
    const end = afterFrom + (endAt >= 0 ? endAt : post.length);
    let text = '';
    if (gapStart >= start && gapEnd <= end) text = latin1(bytes, start, gapStart) + latin1(bytes, gapEnd, end);
    else text = latin1(bytes, start, end);
    found.set(br.join(' '), { byteRange: br, contents, dict: parseDict(text), offset: pos });
  }
  return [...found.values()].sort((x, y) => x.byteRange[2] + x.byteRange[3] - (y.byteRange[2] + y.byteRange[3]));
}

// ------------------------------------------------------------------ hashing

const DIGESTS: Record<string, { forge: () => forge.md.MessageDigest; subtle?: string }> = {
  sha1: { forge: () => forge.md.sha1.create(), subtle: 'SHA-1' },
  sha256: { forge: () => forge.md.sha256.create(), subtle: 'SHA-256' },
  sha384: { forge: () => forge.md.sha384.create(), subtle: 'SHA-384' },
  sha512: { forge: () => forge.md.sha512.create(), subtle: 'SHA-512' },
  md5: { forge: () => forge.md.md5.create() },
};

/** Hash byte chunks; WebCrypto when available (fast), node-forge otherwise. Returns a binary string. */
export async function digest(alg: string, chunks: Uint8Array[]): Promise<string> {
  const d = DIGESTS[alg];
  if (!d) throw new Error(`Unsupported digest algorithm ${alg}`);
  const subtle = (globalThis as any).crypto?.subtle as SubtleCrypto | undefined;
  if (d.subtle && subtle?.digest) {
    try {
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const all = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) all.set(c, (o += c.length) - c.length);
      return bytesToBinary(new Uint8Array(await subtle.digest(d.subtle, all)));
    } catch {
      /* fall back to forge */
    }
  }
  const md = d.forge();
  const step = 1 << 20;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i += step) {
      md.update(bytesToBinary(c.subarray(i, i + step)));
      if (c.length > step) await new Promise((r) => setTimeout(r, 0));
    }
  }
  return md.digest().getBytes();
}

// ------------------------------------------------------------------ ASN.1 helpers

type Asn1 = forge.asn1.Asn1;
const { Class, Type } = forge.asn1;

const kids = (n: Asn1 | undefined): Asn1[] => (n && Array.isArray(n.value) ? (n.value as Asn1[]) : []);
const isCtx = (n: Asn1 | undefined, tag: number) => !!n && n.tagClass === Class.CONTEXT_SPECIFIC && n.type === tag;
const oidOf = (n: Asn1 | undefined) => (n && n.type === Type.OID && typeof n.value === 'string' ? forge.asn1.derToOid(n.value) : '');
const oidName = (oid: string) => (forge.pki.oids as any)[oid] || oid;
const bytesOf = (n: Asn1 | undefined): string => {
  if (!n) return '';
  if (typeof n.value === 'string') return n.value;
  // constructed (BER) OCTET STRING
  return kids(n).map(bytesOf).join('');
};

const OID = {
  signedData: '1.2.840.113549.1.7.2',
  data: '1.2.840.113549.1.7.1',
  tstInfo: '1.2.840.113549.1.9.16.1.4',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  rsaEncryption: '1.2.840.113549.1.1.1',
  rsaPss: '1.2.840.113549.1.1.10',
  ecPublicKey: '1.2.840.10045.2.1',
};

const RSA_PKCS1 = new Set(['1.2.840.113549.1.1.1', '1.2.840.113549.1.1.4', '1.2.840.113549.1.1.5', '1.2.840.113549.1.1.11', '1.2.840.113549.1.1.12', '1.2.840.113549.1.1.13', '1.2.840.113549.1.1.14']);
const ECDSA: Record<string, string> = { '1.2.840.10045.4.1': 'SHA-1', '1.2.840.10045.4.3.2': 'SHA-256', '1.2.840.10045.4.3.3': 'SHA-384', '1.2.840.10045.4.3.4': 'SHA-512' };
const CURVES: Record<string, string> = { '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521' };

function asn1Time(n: Asn1 | undefined): Date | undefined {
  if (!n || typeof n.value !== 'string') return undefined;
  try {
    if (n.type === Type.UTCTIME) return forge.asn1.utcTimeToDate(n.value);
    if (n.type === Type.GENERALIZEDTIME) return forge.asn1.generalizedTimeToDate(n.value);
  } catch {
    /* ignore */
  }
  return undefined;
}

interface CertEntry {
  asn1: Asn1;
  cert: forge.pki.Certificate | null;
  info: SignerInfo;
  serialHex: string;
  issuerDer: string;
  ski: string;
  spkiDer: string;
  keyOid: string;
  curveOid: string;
}

const rdnValue = (attrs: any[], short: string, name?: string) => {
  const a = attrs.find((x) => x.shortName === short || (name && x.name === name));
  return a ? String(a.value ?? '') : '';
};

function readCert(node: Asn1): CertEntry {
  const tbs = kids(node)[0];
  const t = kids(tbs);
  const off = isCtx(t[0], 0) ? 1 : 0;
  const serialHex = forge.util.bytesToHex(bytesOf(t[off])).replace(/^(00)+(?=.)/, '');
  const issuerNode = t[off + 2];
  const validity = kids(t[off + 3]);
  const subjectNode = t[off + 4];
  const spki = t[off + 5];
  const issuerAttrs = issuerNode ? (forge.pki as any).RDNAttributesAsArray(issuerNode) : [];
  const subjectAttrs = subjectNode ? (forge.pki as any).RDNAttributesAsArray(subjectNode) : [];
  const keyAlg = kids(kids(spki)[0]);
  const der = forge.asn1.toDer(node).getBytes();
  let cert: forge.pki.Certificate | null = null;
  try {
    // forge's certificate reader needs decoded BIT STRINGs: re-read this certificate on its own.
    cert = forge.pki.certificateFromAsn1(forge.asn1.fromDer(der));
  } catch {
    cert = null; // not an RSA key: details are read by hand above
  }
  let ski = '';
  let email = rdnValue(subjectAttrs, 'E', 'emailAddress');
  if (cert) {
    const e = cert.getExtension('subjectKeyIdentifier') as any;
    if (e?.subjectKeyIdentifier) ski = String(e.subjectKeyIdentifier).toLowerCase();
    if (!email) {
      const san = cert.getExtension('subjectAltName') as any;
      const m = san?.altNames?.find((n: any) => n.type === 1);
      if (m) email = String(m.value);
    }
  }
  const name = rdnValue(subjectAttrs, 'CN', 'commonName') || rdnValue(subjectAttrs, 'O', 'organizationName') || 'Unknown signer';
  const issuer = rdnValue(issuerAttrs, 'CN', 'commonName') || rdnValue(issuerAttrs, 'O', 'organizationName') || 'Unknown issuer';
  const sameName = issuerNode && subjectNode && forge.asn1.toDer(issuerNode).getBytes() === forge.asn1.toDer(subjectNode).getBytes();
  let selfSigned = !!sameName;
  if (cert && sameName) {
    try {
      selfSigned = cert.verify(cert);
    } catch {
      selfSigned = true;
    }
  }
  return {
    asn1: node,
    cert,
    serialHex,
    issuerDer: issuerNode ? forge.asn1.toDer(issuerNode).getBytes() : '',
    ski,
    spkiDer: spki ? forge.asn1.toDer(spki).getBytes() : '',
    keyOid: oidOf(keyAlg[0]),
    curveOid: oidOf(keyAlg[1]),
    info: {
      name,
      email,
      org: rdnValue(subjectAttrs, 'O', 'organizationName'),
      country: rdnValue(subjectAttrs, 'C', 'countryName'),
      issuer,
      serial: serialHex,
      notBefore: asn1Time(validity[0])?.toISOString(),
      notAfter: asn1Time(validity[1])?.toISOString(),
      selfSigned,
      fingerprint: forge.md.sha256.create().update(der).digest().toHex(),
    },
  };
}

/** DER-encoded ECDSA signature → raw r||s for WebCrypto. */
function ecdsaRaw(sigDer: string, curve: string): Uint8Array {
  const size = curve === 'P-256' ? 32 : curve === 'P-384' ? 48 : 66;
  const seq = forge.asn1.fromDer(sigDer);
  const [r, s] = kids(seq).map((n) => binaryToBytes(bytesOf(n)));
  const fix = (v: Uint8Array) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    const t = v.subarray(i);
    const out = new Uint8Array(size);
    out.set(t.subarray(Math.max(0, t.length - size)), Math.max(0, size - t.length));
    return out;
  };
  const out = new Uint8Array(size * 2);
  out.set(fix(r), 0);
  out.set(fix(s), size);
  return out;
}

const SUBTLE_HASH: Record<string, string> = { sha1: 'SHA-1', sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };

/** Verify `signature` over `data` with the certificate's key. null = cannot check this algorithm here. */
async function verifySignature(entry: CertEntry, sigAlgOid: string, sigAlgParams: Asn1 | undefined, digestAlg: string, data: string, signature: string): Promise<boolean | null> {
  const subtle = (globalThis as any).crypto?.subtle as SubtleCrypto | undefined;
  if (RSA_PKCS1.has(sigAlgOid) && entry.cert) {
    const md = DIGESTS[digestAlg]?.forge();
    if (!md) return null;
    md.update(data);
    try {
      return (entry.cert.publicKey as forge.pki.rsa.PublicKey).verify(md.digest().getBytes(), signature);
    } catch {
      return false;
    }
  }
  if (!subtle?.importKey) return null;
  try {
    const spki = binaryToBytes(entry.spkiDer) as Uint8Array<ArrayBuffer>;
    const bytes = binaryToBytes(data) as Uint8Array<ArrayBuffer>;
    if (sigAlgOid === OID.rsaPss) {
      const p = kids(sigAlgParams);
      const hashOid = oidOf(kids(kids(p.find((n) => isCtx(n, 0)))[0])[0]) || '1.3.14.3.2.26';
      const hash = SUBTLE_HASH[oidName(hashOid)] || 'SHA-1';
      const saltNode = kids(p.find((n) => isCtx(n, 2)))[0];
      const saltLength = saltNode ? forge.util.createBuffer(bytesOf(saltNode)).getInt(bytesOf(saltNode).length * 8) : 20;
      const key = await subtle.importKey('spki', spki, { name: 'RSA-PSS', hash }, false, ['verify']);
      return await subtle.verify({ name: 'RSA-PSS', saltLength }, key, binaryToBytes(signature) as Uint8Array<ArrayBuffer>, bytes);
    }
    const ecHash = ECDSA[sigAlgOid] || (entry.keyOid === OID.ecPublicKey ? SUBTLE_HASH[digestAlg] : undefined);
    if (ecHash && entry.keyOid === OID.ecPublicKey) {
      const curve = CURVES[entry.curveOid];
      if (!curve) return null;
      const key = await subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: curve }, false, ['verify']);
      return await subtle.verify({ name: 'ECDSA', hash: ecHash }, key, ecdsaRaw(signature, curve) as Uint8Array<ArrayBuffer>, bytes);
    }
  } catch {
    return false;
  }
  return null;
}

// ------------------------------------------------------------------ validation

const STATUS_TEXT: Record<SigStatus, string> = {
  valid: 'The document has not been changed since it was signed.',
  appended: 'The signed version is intact, but changes were added to the file after it was signed.',
  changed: 'The document has been changed since it was signed.',
  invalid: 'The signature is not valid.',
  unsupported: 'InkPad can’t check this kind of signature.',
};

export function statusLabel(s: SigStatus) {
  return { valid: 'Valid', appended: 'Changed after signing', changed: 'Changed', invalid: 'Invalid', unsupported: 'Not checked' }[s];
}

async function validateOne(bytes: Uint8Array, raw: RawSignature, index: number): Promise<SignatureReport> {
  const [a, b, c, d] = raw.byteRange;
  const dictTime = parsePdfDate(raw.dict.M);
  const rep: SignatureReport = {
    index,
    status: 'invalid',
    summary: '',
    signer: null,
    trusted: false,
    signingTime: dictTime?.toISOString(),
    reason: raw.dict.Reason,
    location: raw.dict.Location,
    contactInfo: raw.dict.ContactInfo,
    dictName: raw.dict.Name,
    subFilter: raw.dict.SubFilter,
    isTimestamp: raw.dict.Type === 'DocTimeStamp' || raw.dict.SubFilter === 'ETSI.RFC3161',
    byteRange: raw.byteRange,
    coversWholeFile: false,
    digestOk: null,
    signatureOk: null,
    certValidAtSigning: null,
    problems: [],
  };
  const finish = (status: SigStatus, problem?: string) => {
    rep.status = status;
    if (problem) rep.problems.push(problem);
    rep.summary = problem && (status === 'invalid' || status === 'unsupported') ? problem : STATUS_TEXT[status];
    return rep;
  };

  const end = c + d;
  if (a !== 0 || !raw.contents.length || end > bytes.length) {
    return finish('invalid', end > bytes.length ? 'The file is shorter than the signed range: it was truncated or rewritten after signing.' : 'The signature’s byte range is malformed.');
  }
  let tail = end;
  while (tail < bytes.length && isWs(bytes[tail])) tail++;
  rep.coversWholeFile = tail === bytes.length;
  if (raw.dict.SubFilter === 'adbe.x509.rsa_sha1') return finish('unsupported', 'This older signature format (adbe.x509.rsa_sha1) can’t be checked in InkPad.');

  // --- parse CMS SignedData
  let sd: Asn1[];
  try {
    const ci = forge.asn1.fromDer(bytesToBinary(raw.contents), { strict: false, parseAllBytes: false, decodeBitStrings: false } as any);
    const ciKids = kids(ci);
    if (oidOf(ciKids[0]) !== OID.signedData) throw new Error('not SignedData');
    sd = kids(kids(ciKids[1])[0]);
  } catch {
    return finish('invalid', 'The signature data is damaged and can’t be read.');
  }
  const encap = kids(sd[2]);
  const eContentType = oidOf(encap[0]);
  const eContentNode = isCtx(encap[1], 0) ? kids(encap[1])[0] : undefined;
  const eContent = eContentNode ? bytesOf(eContentNode) : null;
  const certNode = sd.find((n, i) => i > 2 && isCtx(n, 0));
  const signerInfos = kids(sd[sd.length - 1]);
  const certs: CertEntry[] = [];
  for (const n of kids(certNode)) {
    if (n.tagClass !== Class.UNIVERSAL || n.type !== Type.SEQUENCE) continue;
    try {
      certs.push(readCert(n));
    } catch {
      /* skip unreadable certificate */
    }
  }
  const si = kids(signerInfos[0]);
  if (!si.length) return finish('invalid', 'The signature has no signer.');

  // SignerInfo: version, sid, digestAlgorithm, [0] signedAttrs?, signatureAlgorithm, signature, [1]?
  const sid = si[1];
  let entry: CertEntry | undefined;
  if (isCtx(sid, 0)) {
    const ski = forge.util.bytesToHex(bytesOf(sid)).toLowerCase();
    entry = ski ? certs.find((x) => x.ski === ski) : undefined;
  } else {
    const [iss, ser] = kids(sid);
    const serialHex = forge.util.bytesToHex(bytesOf(ser)).replace(/^(00)+(?=.)/, '');
    const issDer = iss ? forge.asn1.toDer(iss).getBytes() : '';
    entry = certs.find((x) => x.serialHex === serialHex && x.issuerDer === issDer);
  }
  if (entry) rep.signer = entry.info;
  const digestAlg = oidName(oidOf(kids(si[2])[0]));
  rep.digestAlgorithm = digestAlg;
  let k = 3;
  const signedAttrs = isCtx(si[k], 0) ? si[k++] : undefined;
  const sigAlg = kids(si[k++]);
  const signature = bytesOf(si[k]);
  const sigAlgOid = oidOf(sigAlg[0]);

  let messageDigest: string | null = null;
  let signerTime: Date | undefined;
  for (const attr of kids(signedAttrs)) {
    const [t, vals] = kids(attr);
    const oid = oidOf(t);
    const v = kids(vals)[0];
    if (oid === OID.messageDigest) {
      if (messageDigest !== null || kids(vals).length !== 1 || v.type !== Type.OCTETSTRING)
        return finish('invalid', 'The signed message digest is malformed.');
      messageDigest = bytesOf(v);
    }
    else if (oid === OID.signingTime) signerTime = asn1Time(v);
  }
  if (signedAttrs && messageDigest === null) return finish('invalid', 'The signed attributes have no message digest.');
  if (signerTime) rep.signingTime = signerTime.toISOString();

  // --- integrity: hash of the signed bytes
  const ranges = [bytes.subarray(a, a + b), bytes.subarray(c, c + d)];
  if (!DIGESTS[digestAlg]) return finish('unsupported', `The signature uses a digest InkPad can’t check (${digestAlg}).`);
  try {
    const rangeHash = (alg: string) => digest(alg, ranges);
    if (eContent !== null) {
      // adbe.pkcs7.sha1 (content = SHA-1 of the range) or an RFC 3161 timestamp token (TSTInfo).
      let contentOk = false;
      if (eContentType === OID.tstInfo) {
        const tst = kids(forge.asn1.fromDer(eContent, { strict: false, parseAllBytes: false } as any));
        const imprint = kids(tst[2]);
        const alg = oidName(oidOf(kids(imprint[0])[0]));
        rep.isTimestamp = true;
        const genTime = asn1Time(tst.find((n) => n.type === Type.GENERALIZEDTIME));
        if (genTime) rep.signingTime = genTime.toISOString();
        contentOk = !!DIGESTS[alg] && (await rangeHash(alg)) === bytesOf(imprint[1]);
      } else {
        contentOk = (await rangeHash('sha1')) === eContent;
      }
      const attrOk = messageDigest === null ? true : (await digest(digestAlg, [binaryToBytes(eContent)])) === messageDigest;
      rep.digestOk = contentOk && attrOk;
    } else if (messageDigest !== null) {
      rep.digestOk = (await rangeHash(digestAlg)) === messageDigest;
    }
  } catch {
    rep.digestOk = false;
  }

  // --- the signature itself
  if (!entry) {
    rep.signatureOk = null;
  } else if (signedAttrs) {
    const asSet = forge.asn1.create(Class.UNIVERSAL, Type.SET, true, kids(signedAttrs));
    const der = forge.asn1.toDer(asSet).getBytes();
    rep.signatureOk = await verifySignature(entry, sigAlgOid, sigAlg[1], digestAlg, der, signature);
  } else if (eContent === null) {
    // No signed attributes: the signature is over the range itself.
    const data = bytesToBinary(ranges[0]) + bytesToBinary(ranges[1]);
    rep.signatureOk = await verifySignature(entry, sigAlgOid, sigAlg[1], digestAlg, data, signature);
    rep.digestOk = rep.signatureOk;
  } else {
    rep.signatureOk = await verifySignature(entry, sigAlgOid, sigAlg[1], digestAlg, eContent, signature);
  }

  // --- certificate validity at signing time
  if (rep.signer?.notBefore && rep.signer.notAfter) {
    const when = new Date(rep.signingTime || Date.now());
    rep.certValidAtSigning = when >= new Date(rep.signer.notBefore) && when <= new Date(rep.signer.notAfter);
    if (!rep.certValidAtSigning) rep.problems.push('The signer’s certificate was not valid at the signing time.');
  }

  if (rep.digestOk === false) return finish('changed');
  if (rep.signatureOk === false) return finish('invalid', 'The signature does not match the signer’s certificate: the signature or the certificate was altered.');
  if (!entry) return finish('invalid', 'The signer’s certificate is missing from the signature.');
  if (rep.digestOk === null) return finish('invalid', 'The signature has no message digest to check.');
  if (rep.signatureOk === null) return finish('unsupported', `InkPad can’t check this signature algorithm (${oidName(sigAlgOid)}). The document itself was not changed.`);
  if (!rep.coversWholeFile) return finish('appended');
  return finish('valid');
}

/** Find and validate every signature. `onProgress` gets (done, total). */
export async function validateSignatures(bytes: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<SignatureReport[]> {
  const raws = findSignatures(bytes);
  const out: SignatureReport[] = [];
  for (let i = 0; i < raws.length; i++) {
    onProgress?.(i, raws.length);
    try {
      out.push(await validateOne(bytes, raws[i], i));
    } catch (err) {
      out.push({
        index: i,
        status: 'invalid',
        summary: 'The signature could not be checked.',
        signer: null,
        trusted: false,
        isTimestamp: false,
        byteRange: raws[i].byteRange,
        coversWholeFile: false,
        digestOk: null,
        signatureOk: null,
        certValidAtSigning: null,
        problems: [err instanceof Error ? err.message : String(err)],
      });
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  onProgress?.(raws.length, raws.length);
  // A signature followed only by later signatures/timestamps is the normal multi-signature case.
  for (let i = 0; i < out.length - 1; i++) {
    if (out[i].status === 'appended') out[i].summary = 'The signed version is intact. Later revisions were added after it, for example more signatures.';
  }
  return out;
}

/** Plain-language identity note. */
export function identityNote(r: SignatureReport) {
  if (!r.signer) return 'The signer’s identity is unknown.';
  return r.signer.selfSigned
    ? 'Self-signed: the signer’s identity is not confirmed by a trusted authority.'
    : `Issued by ${r.signer.issuer}, which is not in a trusted list, so the identity is not confirmed.`;
}
