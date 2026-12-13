import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import sharp, { type Sharp } from 'sharp';

/**
 * Finds QR codes in a document photo or PDF on KeyGo's server (ZXing, open source). Aadhaar's Secure QR is dense,
 * so a photo is tried a few ways (as it is, sharper, larger, in black and white). A PDF (e-Aadhaar) is drawn page by
 * page first; e-Aadhaar PDFs are locked with a password made of the first 4 letters of the name (capitals) and
 * the year of birth, which is tried from what the customer gave us.
 */

const log = new Logger('QrReader');

type Zxing = typeof import('zxing-wasm/reader');
let zxing: Promise<Zxing> | null = null;

function reader() {
  if (!zxing) {
    zxing = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const z = require('zxing-wasm/reader') as Zxing;
      // the WASM file comes from node_modules, never from the internet
      const wasm = readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
      await z.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer }, fireImmediately: true });
      return z;
    })().catch((e: unknown) => {
      zxing = null;
      throw e;
    });
  }
  return zxing;
}

type Binarizer = 'LocalAverage' | 'GlobalHistogram';

async function scan(png: Buffer, binarizer: Binarizer = 'LocalAverage', tryDenoise = false): Promise<string[]> {
  const z = await reader();
  const found = await z.readBarcodes(new Uint8Array(png), { formats: ['QRCode'], tryHarder: true, tryRotate: true, tryInvert: false, tryDownscale: true, binarizer, tryDenoise, maxNumberOfSymbols: 4 });
  return found.filter((r) => r.isValid && r.text).map((r) => r.text);
}

/**
 * The QR texts in a photo. Aadhaar's QR is very dense, and a phone photo of a card has glare, blur and a tilt, so it
 * is tried many ways: the whole photo (sharper, black and white, other light thresholds), then each part of the
 * photo enlarged (the QR fills only a part of the card). Stops at the first attempt that reads something.
 */
export async function qrInPhoto(image: Buffer, budgetMs = 20_000): Promise<string[]> {
  const started = Date.now();
  const base = () => sharp(image, { failOn: 'none' }).rotate();
  const upright = await base().png().toBuffer({ resolveWithObject: true });
  const W = upright.info.width;
  const H = upright.info.height;
  const fit = (s: Sharp, max: number) => s.resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true });
  const grey = (s: Sharp) => s.greyscale().normalise();

  const tries: { make: () => Promise<Buffer>; binarizer?: Binarizer; denoise?: boolean }[] = [
    { make: () => fit(base(), 2400).png().toBuffer() },
    { make: () => fit(grey(base()), 2400).sharpen().png().toBuffer() },
    { make: () => fit(grey(base()), 2400).png().toBuffer(), binarizer: 'GlobalHistogram' },
    { make: () => fit(grey(base()), 2400).png().toBuffer(), denoise: true },
    // a small QR in a big photo reads better larger
    ...(Math.max(W, H) < 2400 ? [{ make: () => grey(base()).resize({ width: Math.min(3600, W * 2), height: Math.min(3600, H * 2), fit: 'inside' as const }).sharpen().png().toBuffer() }] : []),
  ];
  // parts of the photo: halves and overlapping quarters, each enlarged
  const parts: [number, number, number, number][] = [
    [0, 0, 0.6, 1],
    [0.4, 0, 0.6, 1],
    [0, 0, 1, 0.6],
    [0, 0.4, 1, 0.6],
    [0, 0, 0.6, 0.6],
    [0.4, 0, 0.6, 0.6],
    [0, 0.4, 0.6, 0.6],
    [0.4, 0.4, 0.6, 0.6],
  ];
  for (const [x, y, w, h] of parts) {
    const region = { left: Math.floor(W * x), top: Math.floor(H * y), width: Math.max(1, Math.floor(W * w)), height: Math.max(1, Math.floor(H * h)) };
    const crop = () => grey(sharp(upright.data).extract(region));
    const size = Math.min(2400, Math.max(region.width, region.height) * 2);
    tries.push({ make: () => crop().resize({ width: size, height: size, fit: 'inside' }).sharpen().png().toBuffer() });
    tries.push({ make: () => crop().resize({ width: size, height: size, fit: 'inside' }).png().toBuffer(), binarizer: 'GlobalHistogram' });
  }

  let attempts = 0;
  for (const t of tries) {
    if (Date.now() - started > budgetMs) break;
    attempts++;
    try {
      const texts = await scan(await t.make(), t.binarizer, t.denoise);
      if (texts.length) {
        log.log(`QR read on attempt ${attempts} (${W}×${H} photo, ${Date.now() - started} ms, ${texts.map((s) => s.length).join('/')} characters)`);
        return texts;
      }
    } catch (e) {
      log.warn(`QR attempt failed: ${(e as Error).message}`);
    }
  }
  log.log(`No QR found in a ${W}×${H} photo after ${attempts} attempts (${Date.now() - started} ms)`);
  return [];
}

export type PdfQr = { texts: string[]; locked?: boolean };

/** The QR texts in a PDF (first 3 pages). `passwords` are tried when the PDF is locked. */
export async function qrInPdf(pdf: Buffer, passwords: string[] = []): Promise<PdfQr> {
  // pdf.js is an ES module: load it with a real import()
  const load = new Function('m', 'return import(m)') as (m: string) => Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')>;
  const pdfjs = await load('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');
  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']> | null = null;
  let task: ReturnType<typeof pdfjs.getDocument> | null = null;
  for (const password of ['', ...passwords]) {
    task = pdfjs.getDocument({ data: new Uint8Array(pdf), password: password || undefined, useSystemFonts: false, verbosity: 0 });
    try {
      doc = await task.promise;
      break;
    } catch (e) {
      await task.destroy();
      if ((e as { name?: string }).name !== 'PasswordException') throw e;
    }
  }
  if (!doc || !task) return { texts: [], locked: true };
  try {
    for (let p = 1; p <= Math.min(3, doc.numPages); p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 4 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport }).promise;
      const texts = await qrInPhoto(Buffer.from(await canvas.encode('png')));
      if (texts.length) return { texts };
    }
    return { texts: [] };
  } finally {
    await task.destroy();
  }
}

/** e-Aadhaar password guesses: first 4 letters of the name in capitals + year of birth (and with the surname). */
export function eAadhaarPasswords(names: string[], dob: string | null | undefined) {
  const year = (dob ?? '').slice(0, 4);
  if (!/^\d{4}$/.test(year)) return [];
  const out = new Set<string>();
  for (const n of names) {
    const letters = n.toUpperCase().replace(/[^A-Z]/g, '');
    if (letters.length) out.add(`${letters.slice(0, 4)}${year}`);
  }
  return [...out];
}
