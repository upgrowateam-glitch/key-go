import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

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

async function scan(png: Buffer): Promise<string[]> {
  const z = await reader();
  const found = await z.readBarcodes(new Uint8Array(png), { formats: ['QRCode'], tryHarder: true, tryRotate: true, tryInvert: false, tryDownscale: true, maxNumberOfSymbols: 4 });
  return found.filter((r) => r.isValid && r.text).map((r) => r.text);
}

/** The QR texts in a photo (several attempts, stops at the first that finds something). */
export async function qrInPhoto(image: Buffer): Promise<string[]> {
  const base = () => sharp(image, { failOn: 'none' }).rotate();
  const meta = await base().metadata();
  const long = Math.max(meta.width ?? 0, meta.height ?? 0);
  const tries: (() => Promise<Buffer>)[] = [
    () => base().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).png().toBuffer(),
    () => base().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).greyscale().normalise().sharpen().png().toBuffer(),
    // a small QR in a big photo reads better a bit larger
    ...(long && long < 2400 ? [() => base().resize({ width: Math.min(3200, long * 2), height: Math.min(3200, long * 2), fit: 'inside' }).greyscale().normalise().png().toBuffer()] : []),
    () => base().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).greyscale().normalise().threshold(140).png().toBuffer(),
  ];
  for (const t of tries) {
    try {
      const texts = await scan(await t());
      if (texts.length) return texts;
    } catch (e) {
      log.warn(`QR attempt failed: ${(e as Error).message}`);
    }
  }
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
