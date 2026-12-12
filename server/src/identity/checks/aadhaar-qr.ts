import { createHash, createVerify, type KeyObject, X509Certificate } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, inflateSync } from 'node:zlib';

/**
 * UIDAI "Secure QR code" (on every Aadhaar card, e-Aadhaar PDF and mAadhaar since 2019).
 *
 * The QR holds a very long decimal number. As bytes it is GZip data; unpacked, the fields are separated by byte 255:
 *   [V2 ·] email/mobile indicator · reference id (last 4 Aadhaar digits + time) · name · date of birth · gender ·
 *   care of · district · landmark · house · location · PIN · post office · state · street · sub-district · VTC ·
 *   [V2: last 4 digits of mobile ·] photo (JPEG 2000) · [email hash] · [mobile hash] · signature (256 bytes)
 * The signature is RSA 2048 / SHA-256 over everything before it, made with UIDAI's private key. It is checked here
 * with UIDAI's public certificates (server/certs/uidai, downloaded from uidai.gov.in), so nothing is sent anywhere.
 */

const FIELDS_V1 = ['emailMobile', 'referenceId', 'name', 'dob', 'gender', 'careOf', 'district', 'landmark', 'house', 'location', 'pincode', 'postOffice', 'state', 'street', 'subDistrict', 'vtc'] as const;
const FIELDS_V2 = ['version', ...FIELDS_V1, 'mobileLast4'] as const;

export interface AadhaarQr {
  version: 'V1' | 'V2' | 'V3' | string;
  /** Last 4 digits of the Aadhaar number. */
  last4: string;
  name: string;
  /** "YYYY-MM-DD" when the full date is there, else the year. */
  dob: string;
  gender: string;
  pincode: string;
  state: string;
  district: string;
  /** Only in V2 and later. */
  mobileLast4?: string;
  /** The photo stored in the QR (JPEG 2000). */
  photo: Buffer;
  hasMobileHash: boolean;
  hasEmailHash: boolean;
  /** Signed by UIDAI (one of the bundled certificates). null when no certificate could be loaded. */
  signatureValid: boolean | null;
  /** Which certificate matched (file name), for the record. */
  signedWith?: string;
  /** Kept only to check a phone number; never stored. */
  mobileHash?: Buffer;
  aadhaarLastDigit: number;
}

// ---------------------------------------------------------------- certificates

let certs: { name: string; key: KeyObject }[] | null = null;

/** UIDAI public certificates shipped with the server; AADHAAR_QR_CERTS_DIR can point to another folder (tests). */
export function uidaiCerts() {
  if (certs) return certs;
  const dirs = [process.env.AADHAAR_QR_CERTS_DIR, join(process.cwd(), 'certs', 'uidai'), join(__dirname, '..', '..', '..', 'certs', 'uidai')].filter((d): d is string => !!d);
  const dir = dirs.find((d) => existsSync(d));
  certs = [];
  if (!dir) return certs;
  for (const file of readdirSync(dir).filter((f) => /\.(cer|crt|pem)$/i.test(f)).sort()) {
    try {
      const raw = readFileSync(join(dir, file));
      const text = raw.toString('latin1');
      const x = new X509Certificate(text.includes('BEGIN CERTIFICATE') ? text : raw);
      certs.push({ name: file, key: x.publicKey });
    } catch {
      // not a certificate: skip
    }
  }
  return certs;
}

/** For tests: load certificates again (e.g. after changing AADHAAR_QR_CERTS_DIR). */
export function resetUidaiCerts() {
  certs = null;
}

// ---------------------------------------------------------------- reading

/** True when the text looks like a Secure QR (a long run of digits). */
export const looksLikeSecureQr = (text: string) => /^\d{500,}$/.test(text.trim());

function decimalToBytes(text: string): Buffer {
  let hex = BigInt(text.trim()).toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return Buffer.from(hex, 'hex');
}

function unpack(bytes: Buffer): Buffer {
  try {
    return gunzipSync(bytes);
  } catch {
    return inflateSync(bytes);
  }
}

const latin = (b: Buffer) => b.toString('latin1').trim();

/** "15-08-1990" / "15/08/1990" → "1990-08-15"; a year stays a year. */
function isoDob(v: string) {
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v.trim());
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return v.trim();
}

/** Reads a Secure QR. Throws when the data is not one. */
export function readSecureQr(text: string): AadhaarQr {
  if (!looksLikeSecureQr(text)) throw new Error('Not an Aadhaar Secure QR code.');
  const data = unpack(decimalToBytes(text));
  if (data.length < 300) throw new Error('The QR data is too short.');
  const v2 = data[0] === 0x56; // "V"
  const names = v2 ? FIELDS_V2 : FIELDS_V1;
  const cuts: number[] = [];
  for (let i = 0; i < data.length && cuts.length < names.length; i++) if (data[i] === 255) cuts.push(i);
  if (cuts.length < names.length) throw new Error('The QR data is incomplete.');
  const f: Record<string, string> = {};
  let start = 0;
  names.forEach((n, i) => {
    f[n] = latin(data.subarray(start, cuts[i]));
    start = cuts[i] + 1;
  });

  const indicator = Number(f.emailMobile) || 0; // 0 none, 1 email, 2 mobile, 3 both
  const hasEmailHash = indicator === 1 || indicator === 3;
  const hasMobileHash = indicator === 2 || indicator === 3;
  const sigAt = data.length - 256;
  const hashes = (hasEmailHash ? 32 : 0) + (hasMobileHash ? 32 : 0);
  const photo = data.subarray(start, sigAt - hashes);
  const mobileHash = hasMobileHash ? data.subarray(sigAt - 32, sigAt) : undefined;
  const signature = data.subarray(sigAt);
  const signed = data.subarray(0, sigAt);

  let signatureValid: boolean | null = null;
  let signedWith: string | undefined;
  const list = uidaiCerts();
  if (list.length) {
    signatureValid = false;
    for (const c of list) {
      try {
        const ok = createVerify('RSA-SHA256').update(signed).verify(c.key, signature);
        if (ok) {
          signatureValid = true;
          signedWith = c.name;
          break;
        }
      } catch {
        // wrong key type: try the next
      }
    }
  }

  const ref = f.referenceId ?? '';
  const last4 = /^\d{4}/.test(ref) ? ref.slice(0, 4) : '';
  return {
    version: v2 ? f.version || 'V2' : 'V1',
    last4,
    name: f.name ?? '',
    dob: isoDob(f.dob ?? ''),
    gender: f.gender ?? '',
    pincode: f.pincode ?? '',
    state: f.state ?? '',
    district: f.district ?? '',
    mobileLast4: v2 && /^\d{4}$/.test(f.mobileLast4 ?? '') ? f.mobileLast4 : undefined,
    photo: Buffer.from(photo),
    hasMobileHash,
    hasEmailHash,
    signatureValid,
    signedWith,
    mobileHash: mobileHash ? Buffer.from(mobileHash) : undefined,
    aadhaarLastDigit: last4 ? Number(last4[3]) : 0,
  };
}

/**
 * True/false when the QR has a mobile hash: is this the mobile number linked to the Aadhaar? (UIDAI: SHA-256 of the
 * 10-digit number, repeated as many times as the last digit of the Aadhaar number; once for 0 and 1.)
 */
export function mobileMatches(qr: AadhaarQr, phone: string | null | undefined): boolean | undefined {
  const digits = (phone ?? '').replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) return undefined;
  if (qr.mobileHash) {
    const times = Math.max(1, qr.aadhaarLastDigit);
    let h = digits;
    for (let i = 0; i < times; i++) h = createHash('sha256').update(h).digest('hex');
    return h === qr.mobileHash.toString('hex');
  }
  if (qr.mobileLast4) return qr.mobileLast4 === digits.slice(-4);
  return undefined;
}

// ---------------------------------------------------------------- comparing with the customer

const words = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** same: every word matches; partly: initials or some words differ; different: nothing in common. */
export function compareNames(a: string, b: string): 'same' | 'partly' | 'different' | 'unknown' {
  const x = words(a);
  const y = words(b);
  if (!x.length || !y.length) return 'unknown';
  if (x.join(' ') === y.join(' ') || [...x].sort().join(' ') === [...y].sort().join(' ')) return 'same';
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const used = new Set<number>();
  let full = 0;
  let initials = 0;
  for (const w of short) {
    let i = long.findIndex((v, k) => !used.has(k) && v === w);
    if (i >= 0) full++;
    else {
      i = long.findIndex((v, k) => !used.has(k) && (v[0] === w[0]) && (v.length === 1 || w.length === 1));
      if (i >= 0) initials++;
    }
    if (i >= 0) used.add(i);
  }
  if (full === short.length && short.length >= 2) return 'same';
  if (full >= 1 && full + initials === short.length) return 'partly';
  if (full >= 1) return 'partly';
  return 'different';
}

/** same / different / unknown; a QR with only the year matches the year. */
export function compareDob(qrDob: string, dob: string | null | undefined): 'same' | 'different' | 'unknown' {
  if (!qrDob || !dob) return 'unknown';
  if (/^\d{4}$/.test(qrDob)) return dob.startsWith(qrDob) ? 'same' : 'different';
  return qrDob === dob.slice(0, 10) ? 'same' : 'different';
}
