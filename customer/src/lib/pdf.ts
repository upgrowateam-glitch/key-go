import { formatDate, formatINR } from './format';
import type { AgreementFine, Booking, CustomerPayment } from '../types';

const PAGE_W_PT = 595.28;
const PAGE_H_PT = 841.89;
const PDF_W = 1588;
const PDF_H = 2246;
const MARGIN = 96;
const CONTENT_W = PDF_W - MARGIN * 2;
const FONT_FAMILY = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function buildPdfBlob(pages: HTMLCanvasElement[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let bytePos = 0;
  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    bytePos += b.byteLength;
  };
  const pushStr = (s: string) => pushBytes(enc.encode(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');
  const pageObjIds = pages.map((_, i) => 5 + i * 3);
  offsets.push(bytePos);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  offsets.push(bytePos);
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`);

  for (let i = 0; i < pages.length; i++) {
    const imgId = 3 + i * 3;
    const contentId = 4 + i * 3;
    const pageId = 5 + i * 3;
    const dataUrl = pages[i].toDataURL('image/jpeg', 0.93);
    const jpegBytes = base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1));

    offsets.push(bytePos);
    pushStr(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${PDF_W} /Height ${PDF_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`,
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream\nendobj\n');

    const streamBytes = enc.encode(`q ${PAGE_W_PT.toFixed(2)} 0 0 ${PAGE_H_PT.toFixed(2)} 0 0 cm /Im0 Do Q\n`);
    offsets.push(bytePos);
    pushStr(`${contentId} 0 obj\n<< /Length ${streamBytes.byteLength} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('endstream\nendobj\n');

    offsets.push(bytePos);
    pushStr(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W_PT.toFixed(2)} ${PAGE_H_PT.toFixed(2)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
  }

  const xrefOffset = bytePos;
  pushStr(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const merged = new Uint8Array(bytePos);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  return new Blob([merged], { type: 'application/pdf' });
}

/** Downloads a customer rental agreement directly as a `.pdf` on web. */
export function downloadCustomerAgreementPdf(opts: {
  booking: Booking;
  deposit: number;
  discount: number;
  fines: AgreementFine[];
  signer: string;
  signature: string;
  signedDate?: string;
}): boolean {
  if (typeof document === 'undefined') return false;
  const { booking: b } = opts;
  const pages: HTMLCanvasElement[] = [];
  let y = MARGIN;

  const newPage = () => {
    const c = document.createElement('canvas');
    c.width = PDF_W;
    c.height = PDF_H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PDF_W, PDF_H);
    pages.push(c);
    y = MARGIN;
    return ctx;
  };
  let ctx = newPage();
  const ensure = (h: number) => {
    if (y + h > PDF_H - 110) ctx = newPage();
  };

  ctx.fillStyle = '#0C3B2E';
  ctx.beginPath();
  ctx.roundRect(MARGIN, y, 52, 52, 13);
  ctx.fill();
  ctx.font = `800 32px ${FONT_FAMILY}`;
  ctx.fillStyle = '#0B3A2C';
  ctx.fillText('KeyGo Car Rentals', MARGIN + 68, y + 36);
  y += 72;
  ctx.font = `800 34px ${FONT_FAMILY}`;
  ctx.fillStyle = '#1F2421';
  ctx.fillText('Vehicle Rental Agreement', MARGIN, y);
  y += 38;
  ctx.font = `500 22px ${FONT_FAMILY}`;
  ctx.fillStyle = '#5B6560';
  ctx.fillText(`Booking ${b.id} · ${formatDate(opts.signedDate ?? b.createdAt)}`, MARGIN, y);
  y += 28;
  ctx.strokeStyle = '#0B3A2C';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(MARGIN, y);
  ctx.lineTo(PDF_W - MARGIN, y);
  ctx.stroke();
  y += 36;

  const section = (title: string, rows: [string, string][]) => {
    ensure(60);
    ctx.font = `800 20px ${FONT_FAMILY}`;
    ctx.fillStyle = '#0B3A2C';
    ctx.fillText(title.toUpperCase(), MARGIN, y);
    y += 36;
    for (const [k, v] of rows) {
      ensure(48);
      ctx.font = `500 22px ${FONT_FAMILY}`;
      ctx.fillStyle = '#5B6560';
      ctx.textAlign = 'left';
      ctx.fillText(k, MARGIN, y);
      ctx.font = `600 22px ${FONT_FAMILY}`;
      ctx.fillStyle = '#1F2421';
      ctx.textAlign = 'right';
      ctx.fillText(v, PDF_W - MARGIN, y, CONTENT_W * 0.65);
      ctx.textAlign = 'left';
      y += 14;
      ctx.strokeStyle = '#EEF1EF';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(MARGIN, y);
      ctx.lineTo(PDF_W - MARGIN, y);
      ctx.stroke();
      y += 32;
    }
    y += 14;
  };

  section('Parties & vehicle', [
    ['Customer', `${b.customerName} · ${b.customerPhone}`],
    ['Vehicle', `${b.vehicleName} · ${b.vehicleNumber}`],
    ['Rental period', `${formatDate(b.pickupDate, false)} ${b.pickupTime} → ${formatDate(b.returnDate, false)} ${b.returnTime}`],
    ['Pickup location', b.pickupLocation],
    ['Term / purpose', `${b.term} · ${b.purpose}`],
  ]);

  section('Charges', [
    ['Rental amount (incl. GST)', formatINR(b.totalAmount)],
    ['Agreement discount', opts.discount ? `− ${formatINR(opts.discount)}` : '—'],
    ['Security deposit', formatINR(opts.deposit)],
  ]);

  section(
    'Fines & penalties',
    opts.fines.length ? opts.fines.map((f) => [f.label || 'Untitled fine', formatINR(f.amount)]) : [['Fines', 'None']],
  );

  ensure(220);
  ctx.font = `800 20px ${FONT_FAMILY}`;
  ctx.fillStyle = '#0B3A2C';
  ctx.fillText('SIGNATURE', MARGIN, y);
  y += 24;
  ctx.fillStyle = '#FAFBFA';
  ctx.beginPath();
  ctx.roundRect(MARGIN, y, CONTENT_W, 140, 14);
  ctx.fill();
  ctx.strokeStyle = '#DCE2DE';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (opts.signature && typeof Path2D !== 'undefined') {
    ctx.save();
    ctx.translate(MARGIN + 24, y + 12);
    ctx.scale(0.72, 0.72);
    ctx.strokeStyle = '#1F2421';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke(new Path2D(opts.signature));
    ctx.restore();
  }
  y += 172;
  ctx.font = `600 22px ${FONT_FAMILY}`;
  ctx.fillStyle = '#5B6560';
  ctx.fillText(`${opts.signer || '—'}${opts.signedDate ? ` · signed ${formatDate(opts.signedDate)}` : ''}`, MARGIN, y);

  const blob = buildPdfBlob(pages);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${b.id}-agreement.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** Downloads a KeyGo payment receipt PDF on web. Returns false on native. */
export function downloadCustomerReceiptPdf(p: CustomerPayment, b?: Booking): boolean {
  if (typeof document === 'undefined') return false;
  const page = document.createElement('canvas');
  page.width = PDF_W;
  page.height = PDF_H;
  const ctx = page.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, PDF_W, PDF_H);

  const receiptLabel = p.receiptNo ?? p.id;
  let y = 104;

  // Brand + title
  ctx.fillStyle = '#0C3B2E';
  ctx.beginPath();
  ctx.roundRect(MARGIN, y - 40, 52, 52, 13);
  ctx.fill();
  ctx.fillStyle = '#0B3A2C';
  ctx.font = `800 38px ${FONT_FAMILY}`;
  ctx.fillText('KeyGo', MARGIN + 68, y);
  ctx.font = `800 32px ${FONT_FAMILY}`;
  ctx.textAlign = 'right';
  ctx.fillText('Payment receipt', PDF_W - MARGIN, y - 6);
  ctx.textAlign = 'left';
  y += 38;
  ctx.font = `500 22px ${FONT_FAMILY}`;
  ctx.fillStyle = '#5B6560';
  ctx.fillText(`Receipt ${receiptLabel} · ${formatDate(p.date)}`, MARGIN, y);
  y += 28;
  ctx.strokeStyle = '#0B3A2C';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(MARGIN, y);
  ctx.lineTo(PDF_W - MARGIN, y);
  ctx.stroke();
  y += 42;

  const drawRows = (title: string, rows: [string, string][]) => {
    ctx.font = `800 20px ${FONT_FAMILY}`;
    ctx.fillStyle = '#0B3A2C';
    ctx.fillText(title.toUpperCase(), MARGIN, y);
    y += 36;
    for (const [k, v] of rows) {
      ctx.font = `500 22px ${FONT_FAMILY}`;
      ctx.fillStyle = '#5B6560';
      ctx.textAlign = 'left';
      ctx.fillText(k, MARGIN, y);
      ctx.font = `600 22px ${FONT_FAMILY}`;
      ctx.fillStyle = '#1F2421';
      ctx.textAlign = 'right';
      ctx.fillText(v, PDF_W - MARGIN, y, CONTENT_W * 0.65);
      ctx.textAlign = 'left';
      y += 14;
      ctx.strokeStyle = '#EEF1EF';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(MARGIN, y);
      ctx.lineTo(PDF_W - MARGIN, y);
      ctx.stroke();
      y += 34;
    }
    y += 16;
  };

  drawRows('Transaction details', [
    ['Receipt number', receiptLabel],
    ['Transaction ref', p.txnRef],
    ...(p.orderId ? [['Order ID', p.orderId] as [string, string]] : []),
    ['Customer', p.customerName],
    ['Method', p.method],
    ['Gateway', p.gateway === 'Razorpay' ? `Razorpay (${p.mode === 'razorpay' ? 'Online Checkout' : 'Test Mode'})` : 'Manual'],
    ['Status', p.status],
    ['Amount paid', formatINR(p.amount)],
  ]);

  if (b) {
    drawRows('Booking summary', [
      ['Booking ID', b.id],
      ['Vehicle', `${b.vehicleName} · ${b.vehicleNumber}`],
      ['Trip dates', `${formatDate(b.pickupDate, false)} – ${formatDate(b.returnDate, false)} (${b.days}d)`],
      ['Rental total', formatINR(b.totalAmount)],
      ['Security deposit', formatINR(b.depositAmount)],
      ['Payment status', b.paymentStatus],
    ]);
  }

  const blob = buildPdfBlob([page]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${receiptLabel}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
