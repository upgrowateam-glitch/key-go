import { Logger } from '@nestjs/common';
import { dirname, join } from 'node:path';
import { createWorker, type Worker } from 'tesseract.js';

/**
 * Reads the printed text of a document photo on this server (Tesseract, open source; the photo never leaves KeyGo)
 * and picks out the licence number and expiry, or the Aadhaar number and date of birth. What is read is only a
 * suggestion: the customer confirms or corrects it, and staff still verify the papers.
 */
const log = new Logger('DocumentReader');
let worker: Promise<Worker> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function getWorker() {
  if (!worker) {
    // English model shipped with the server (npm @tesseract.js-data/eng), so nothing is downloaded at run time
    const langPath = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
    worker = createWorker('eng', 1, { langPath, gzip: true, cachePath: join(process.cwd(), '.ocr-cache') }).catch((e: unknown) => {
      worker = null;
      throw e;
    });
  }
  return worker;
}

/** The text of a photo, '' when it cannot be read. One photo at a time, at most `ms` milliseconds. */
export async function readText(image: Buffer, ms = 25_000): Promise<string> {
  const job = queue.then(async () => {
    const w = await getWorker();
    const res = await w.recognize(image);
    return res.data.text ?? '';
  });
  queue = job.catch(() => undefined);
  try {
    return await Promise.race([job, new Promise<string>((resolve) => setTimeout(() => resolve(''), ms))]);
  } catch (e) {
    log.warn(`Could not read a document photo: ${(e as Error).message}`);
    return '';
  }
}

// ---------------------------------------------------------------- picking out the details

const pad = (n: number) => String(n).padStart(2, '0');

/** "15-02-2030", "15/02/2030", "15.02.2030" → "2030-02-15"; '' when not a real date. */
function isoOf(d: string, m: string, y: string) {
  const day = Number(d);
  const month = Number(m);
  const year = Number(y);
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2100) return '';
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCMonth() !== month - 1) return '';
  return `${year}-${pad(month)}-${pad(day)}`;
}

const DATE_RE = /(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*((?:19|20)\d{2})/g;

function datesIn(text: string) {
  const out: { iso: string; at: number }[] = [];
  for (const m of text.matchAll(DATE_RE)) {
    const iso = isoOf(m[1], m[2], m[3]);
    if (iso) out.push({ iso, at: m.index ?? 0 });
  }
  return out;
}

/** Letters OCR often reads in place of digits. */
const digitsOnly = (s: string) => s.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2');

/** Licence number ("KL13 20190012345") and the expiry ("Valid till" / validity date) from the front of a licence. */
export function readLicence(text: string): { dlNumber?: string; dlExpiry?: string } {
  const upper = text.toUpperCase();
  let dlNumber: string | undefined;
  // state (2 letters), RTO (2 digits), year (4 digits), number (7 digits), with spaces or dashes in between
  const m = /\b([A-Z]{2})[\s-]?([0-9OIL]{2})[\s-]?((?:19|20)[0-9OIL]{2})[\s-]?([0-9OIL]{7})\b/.exec(upper);
  if (m) dlNumber = `${m[1]}${digitsOnly(m[2])} ${digitsOnly(m[3])}${digitsOnly(m[4])}`;
  else {
    // older format: state + RTO + up to 11 digits in one run
    const old = /\b([A-Z]{2})[\s-]?(\d{2})[\s-]?(\d{9,11})\b/.exec(upper);
    if (old) dlNumber = `${old[1]}${old[2]} ${old[3]}`;
  }
  const dates = datesIn(upper);
  // the valid-till date is the latest date on a licence: birth and issue dates come earlier. (The date written after
  // a "valid" label is not used: on new cards that label sits next to the issue date.) Transport validity (TR) is
  // shorter than the car validity (NT), so the latest is the one for cars.
  let dlExpiry = dates.length ? dates.map((d) => d.iso).sort().at(-1) : undefined;
  if (dlExpiry && dlExpiry < '2000-01-01') dlExpiry = undefined;
  return { dlNumber, dlExpiry };
}

// Verhoeff check digit (used by Aadhaar): a wrong read almost never passes it
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** True for a 12-digit number that can be an Aadhaar number (does not start with 0 or 1; Verhoeff check digit). */
export function aadhaarValid(value: string) {
  const digits = value.replace(/\D/g, '');
  if (!/^[2-9]\d{11}$/.test(digits)) return false;
  let c = 0;
  digits
    .split('')
    .reverse()
    .forEach((ch, i) => {
      c = D[c][P[i % 8][Number(ch)]];
    });
  return c === 0;
}

/** Aadhaar number ("2345 6789 0123") and the date (or year) of birth from the front of an Aadhaar card. */
export function readAadhaar(text: string): { aadhaarNo?: string; dob?: string } {
  let aadhaarNo: string | undefined;
  // groups of 4 digits; a 16-digit VID next to it is skipped by the check digit
  for (const m of text.matchAll(/(?<!\d)([0-9OIl]{4})\s?([0-9OIl]{4})\s?([0-9OIl]{4})(?!\s?\d)/g)) {
    const digits = digitsOnly(`${m[1]}${m[2]}${m[3]}`);
    if (aadhaarValid(digits)) {
      aadhaarNo = `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}`;
      break;
    }
  }
  const upper = text.toUpperCase();
  let dob: string | undefined;
  const label = /DOB|BIRTH|D\.O\.B/.exec(upper);
  const dates = datesIn(upper);
  if (label) dob = dates.find((d) => d.at > label.index)?.iso;
  if (!dob && dates.length) dob = dates[0].iso;
  if (dob && dob > new Date().toISOString().slice(0, 10)) dob = undefined;
  return { aadhaarNo, dob };
}
