/**
 * Lightweight browser Canvas → A4 PDF generator & direct file downloader (no external dependencies).
 * Renders crisp high-DPI A4 pages (with full Unicode currency/symbols like ₹ and vector SVG paths)
 * and packages them into a standard PDF 1.4 file with exact byte offsets for immediate download.
 */

const PAGE_W_PT = 595.28;
const PAGE_H_PT = 841.89;
// ~192 DPI A4 canvas: razor-sharp text & thin hairlines while keeping PDFs compact (~150 KB/page)
export const PDF_W = 1588;
export const PDF_H = 2246;
export const PDF_MARGIN = 96;
export const PDF_CONTENT_W = PDF_W - PDF_MARGIN * 2;
const BOTTOM_LIMIT = PDF_H - 110;
const FONT_FAMILY = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

interface PageCanvas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function buildPdfBlob(pages: PageCanvas[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // obj 0 is free head
  let bytePos = 0;

  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    bytePos += b.byteLength;
  };
  const pushStr = (s: string) => pushBytes(enc.encode(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Objects: 1 = Catalog, 2 = Pages, then per page i: Image (3+3i), Contents (4+3i), Page (5+3i)
  const pageObjIds: number[] = [];
  const nextPageId = (i: number) => 5 + i * 3;
  for (let i = 0; i < pages.length; i++) pageObjIds.push(nextPageId(i));

  // Obj 1: Catalog
  offsets.push(bytePos);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages
  offsets.push(bytePos);
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`);

  for (let i = 0; i < pages.length; i++) {
    const imgId = 3 + i * 3;
    const contentId = 4 + i * 3;
    const pageId = 5 + i * 3;
    const dataUrl = pages[i].canvas.toDataURL('image/jpeg', 0.93);
    const jpegBytes = base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1));

    // Image XObject
    offsets.push(bytePos);
    pushStr(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${PDF_W} /Height ${PDF_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`,
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream\nendobj\n');

    // Content stream drawing the page image full-bleed
    const streamStr = `q ${PAGE_W_PT.toFixed(2)} 0 0 ${PAGE_H_PT.toFixed(2)} 0 0 cm /Im0 Do Q\n`;
    const streamBytes = enc.encode(streamStr);
    offsets.push(bytePos);
    pushStr(`${contentId} 0 obj\n<< /Length ${streamBytes.byteLength} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('endstream\nendobj\n');

    // Page object
    offsets.push(bytePos);
    pushStr(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W_PT.toFixed(2)} ${PAGE_H_PT.toFixed(2)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
  }

  const xrefOffset = bytePos;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const merged = new Uint8Array(bytePos);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  return new Blob([merged], { type: 'application/pdf' });
}

function triggerDownload(filename: string, blob: Blob) {
  const safeName = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Stateful multi-page A4 canvas composer. */
export class PdfBuilder {
  private pages: PageCanvas[] = [];
  private y = PDF_MARGIN;

  constructor(private readonly footerLabel = 'KeyGo Rentals') {
    this.addPage();
  }

  private addPage() {
    const canvas = document.createElement('canvas');
    canvas.width = PDF_W;
    canvas.height = PDF_H;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PDF_W, PDF_H);
    this.pages.push({ canvas, ctx });
    this.y = PDF_MARGIN;
  }

  get ctx() {
    return this.pages[this.pages.length - 1].ctx;
  }

  get cursorY() {
    return this.y;
  }

  set cursorY(val: number) {
    this.y = val;
  }

  ensureSpace(height: number): boolean {
    if (this.y + height > BOTTOM_LIMIT) {
      this.addPage();
      return true;
    }
    return false;
  }

  font(size: number, weight: 400 | 500 | 600 | 700 | 800 = 400) {
    this.ctx.font = `${weight} ${size}px ${FONT_FAMILY}`;
  }

  wrapText(text: string, maxWidth: number, size: number, weight: 400 | 500 | 600 | 700 | 800 = 400): string[] {
    this.font(size, weight);
    const paragraphs = String(text ?? '').split('\n');
    const lines: string[] = [];
    for (const para of paragraphs) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (!words.length) {
        lines.push('');
        continue;
      }
      let cur = words[0];
      for (let i = 1; i < words.length; i++) {
        const next = `${cur} ${words[i]}`;
        if (this.ctx.measureText(next).width <= maxWidth) cur = next;
        else {
          lines.push(cur);
          cur = words[i];
        }
      }
      lines.push(cur);
    }
    return lines;
  }

  drawLogo(x: number, y: number) {
    const ctx = this.ctx;
    // Emerald square badge with rounded corners
    ctx.fillStyle = '#0C3B2E';
    roundRect(ctx, x, y, 54, 54, 14);
    ctx.fill();

    // Gold key mark inside badge
    ctx.strokeStyle = '#FFBA00';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.arc(x + 20, y + 27, 7, 0, Math.PI * 2);
    ctx.moveTo(x + 27, y + 27);
    ctx.lineTo(x + 42, y + 27);
    ctx.moveTo(x + 36, y + 27);
    ctx.lineTo(x + 36, y + 34);
    ctx.moveTo(x + 42, y + 27);
    ctx.lineTo(x + 42, y + 34);
    ctx.stroke();

    // "KeyGo" wordmark
    this.font(38, 800);
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#0B3A2C';
    ctx.fillText('Key', x + 70, y + 39);
    const keyW = ctx.measureText('Key').width;
    ctx.fillStyle = '#E0A100';
    ctx.fillText('Go', x + 70 + keyW, y + 39);
  }

  drawCompanyHeader(opts: {
    companyLines: string[];
    title: string;
    docId?: string;
    metaLines: { text: string; color?: string; bold?: boolean }[];
  }) {
    const ctx = this.ctx;
    const startY = this.y;
    this.drawLogo(PDF_MARGIN, startY);

    let ly = startY + 76;
    for (const line of opts.companyLines.filter(Boolean)) {
      const wrapped = this.wrapText(line, 660, 22, 400);
      for (const w of wrapped) {
        this.font(22, 400);
        ctx.fillStyle = '#5B6560';
        ctx.textAlign = 'left';
        ctx.fillText(w, PDF_MARGIN, ly);
        ly += 31;
      }
    }

    let ry = startY + 34;
    const rightX = PDF_W - PDF_MARGIN;
    ctx.textAlign = 'right';
    this.font(36, 800);
    ctx.fillStyle = '#0B3A2C';
    ctx.fillText(opts.title, rightX, ry);
    ry += 38;

    if (opts.docId) {
      this.font(28, 800);
      ctx.fillStyle = '#1F2421';
      ctx.fillText(opts.docId, rightX, ry);
      ry += 34;
    }

    for (const m of opts.metaLines) {
      this.font(22, m.bold ? 700 : 400);
      ctx.fillStyle = m.color ?? '#5B6560';
      ctx.fillText(m.text, rightX, ry);
      ry += 30;
    }

    ctx.textAlign = 'left';
    this.y = Math.max(ly, ry) + 22;
    ctx.strokeStyle = '#E3E7E4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(PDF_MARGIN, this.y);
    ctx.lineTo(PDF_W - PDF_MARGIN, this.y);
    ctx.stroke();
    this.y += 32;
  }

  drawBoxPair(
    left: { label: string; title: string; lines: string[] },
    right: { label: string; title: string; lines: string[] },
  ) {
    const gap = 28;
    const boxW = (PDF_CONTENT_W - gap) / 2;
    const innerW = boxW - 52;

    const measure = (box: { title: string; lines: string[] }) => {
      const tLines = this.wrapText(box.title, innerW, 25, 700);
      const bLines = box.lines.filter(Boolean).flatMap((l) => this.wrapText(l, innerW, 22, 400));
      return { tLines, bLines, h: 48 + tLines.length * 32 + bLines.length * 29 + 20 };
    };

    const ml = measure(left);
    const mr = measure(right);
    const boxH = Math.max(ml.h, mr.h);
    this.ensureSpace(boxH + 22);

    const drawOne = (x: number, box: { label: string }, m: { tLines: string[]; bLines: string[] }) => {
      const ctx = this.ctx;
      ctx.fillStyle = '#F5F7F5';
      roundRect(ctx, x, this.y, boxW, boxH, 16);
      ctx.fill();

      let cy = this.y + 34;
      this.font(18, 800);
      ctx.fillStyle = '#5B6560';
      ctx.fillText(box.label.toUpperCase(), x + 26, cy);
      cy += 34;

      this.font(25, 700);
      ctx.fillStyle = '#1F2421';
      for (const line of m.tLines) {
        ctx.fillText(line, x + 26, cy);
        cy += 32;
      }

      this.font(22, 400);
      ctx.fillStyle = '#5B6560';
      for (const line of m.bLines) {
        ctx.fillText(line, x + 26, cy);
        cy += 29;
      }
    };

    drawOne(PDF_MARGIN, left, ml);
    drawOne(PDF_MARGIN + boxW + gap, right, mr);
    this.y += boxH + 24;
  }

  drawSectionTitle(title: string) {
    this.ensureSpace(64);
    this.font(20, 800);
    this.ctx.fillStyle = '#0B3A2C';
    this.ctx.fillText(title.toUpperCase(), PDF_MARGIN, this.y + 24);
    this.y += 40;
  }

  drawSummaryRows(rows: { label: string; value: string; strong?: boolean }[]) {
    const rowH = 66;
    const totalH = rows.length * rowH;
    this.ensureSpace(totalH + 28);

    const ctx = this.ctx;
    const x = PDF_MARGIN;
    const y0 = this.y;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const ry = y0 + i * rowH;
      ctx.fillStyle = r.strong ? '#F1F6F2' : '#FFFFFF';
      ctx.fillRect(x, ry, PDF_CONTENT_W, rowH);
      if (i > 0) {
        ctx.strokeStyle = '#E3E7E4';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, ry);
        ctx.lineTo(x + PDF_CONTENT_W, ry);
        ctx.stroke();
      }
      ctx.textAlign = 'left';
      this.font(24, r.strong ? 700 : 400);
      ctx.fillStyle = '#1F2421';
      ctx.fillText(r.label, x + 26, ry + 41);

      ctx.textAlign = 'right';
      this.font(r.strong ? 28 : 24, r.strong ? 700 : 500);
      ctx.fillText(r.value, x + PDF_CONTENT_W - 26, ry + 42);
      ctx.textAlign = 'left';
    }

    ctx.strokeStyle = '#D8DFDA';
    ctx.lineWidth = 2;
    roundRect(ctx, x, y0, PDF_CONTENT_W, totalH, 16);
    ctx.stroke();
    this.y = y0 + totalH + 30;
  }

  drawKeyValueList(rows: { label: string; value: string }[]) {
    for (const r of rows) {
      const valLines = this.wrapText(r.value || '—', PDF_CONTENT_W * 0.6, 22, 600);
      const h = Math.max(44, valLines.length * 30 + 16);
      this.ensureSpace(h);
      const ctx = this.ctx;

      this.font(22, 500);
      ctx.fillStyle = '#5B6560';
      ctx.textAlign = 'left';
      ctx.fillText(r.label, PDF_MARGIN, this.y + 26);

      this.font(22, 600);
      ctx.fillStyle = '#1F2421';
      ctx.textAlign = 'right';
      let vy = this.y + 26;
      for (const line of valLines) {
        ctx.fillText(line, PDF_W - PDF_MARGIN, vy);
        vy += 30;
      }
      ctx.textAlign = 'left';
      ctx.strokeStyle = '#EEF1EF';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(PDF_MARGIN, this.y + h - 4);
      ctx.lineTo(PDF_W - PDF_MARGIN, this.y + h - 4);
      ctx.stroke();
      this.y += h;
    }
    this.y += 18;
  }

  drawTable(headers: string[], rows: (string | number)[][], weights?: number[]) {
    const colCount = headers.length;
    const rawWeights = weights && weights.length === colCount ? weights : headers.map(() => 1);
    const totalW = rawWeights.reduce((a, b) => a + b, 0);
    const colWidths = rawWeights.map((w) => (w / totalW) * PDF_CONTENT_W);

    const drawHeader = () => {
      const ctx = this.ctx;
      const h = 54;
      ctx.fillStyle = '#F3F6F4';
      ctx.fillRect(PDF_MARGIN, this.y, PDF_CONTENT_W, h);
      ctx.strokeStyle = '#DCE2DE';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(PDF_MARGIN, this.y, PDF_CONTENT_W, h);
      this.font(18, 700);
      ctx.fillStyle = '#5B6560';
      let cx = PDF_MARGIN;
      for (let c = 0; c < colCount; c++) {
        ctx.fillText(headers[c].toUpperCase(), cx + 14, this.y + 34, colWidths[c] - 28);
        cx += colWidths[c];
      }
      this.y += h;
    };

    this.ensureSpace(120);
    drawHeader();

    for (const row of rows) {
      const cellLines = row.map((cell, c) => this.wrapText(String(cell ?? ''), Math.max(40, colWidths[c] - 28), 20, 400));
      const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
      const rowH = Math.max(50, maxLines * 27 + 22);

      if (this.ensureSpace(rowH)) drawHeader();

      const ctx = this.ctx;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(PDF_MARGIN, this.y, PDF_CONTENT_W, rowH);
      ctx.strokeStyle = '#E8ECE9';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(PDF_MARGIN, this.y + rowH);
      ctx.lineTo(PDF_W - PDF_MARGIN, this.y + rowH);
      ctx.stroke();

      this.font(20, 400);
      ctx.fillStyle = '#1F2421';
      let cx = PDF_MARGIN;
      for (let c = 0; c < colCount; c++) {
        let ly = this.y + 33;
        for (const line of cellLines[c]) {
          ctx.fillText(line, cx + 14, ly, colWidths[c] - 28);
          ly += 27;
        }
        cx += colWidths[c];
      }
      this.y += rowH;
    }
    this.y += 28;
  }

  drawNotes(lines: string[]) {
    for (const text of lines.filter(Boolean)) {
      const wrapped = this.wrapText(text, PDF_CONTENT_W, 21, 400);
      this.ensureSpace(wrapped.length * 30 + 10);
      this.font(21, 400);
      this.ctx.fillStyle = '#5B6560';
      for (const line of wrapped) {
        this.ctx.fillText(line, PDF_MARGIN, this.y + 22);
        this.y += 30;
      }
      this.y += 6;
    }
  }

  drawSignature(svgPath: string, caption: string) {
    this.ensureSpace(210);
    const ctx = this.ctx;
    ctx.fillStyle = '#FAFBFA';
    roundRect(ctx, PDF_MARGIN, this.y, PDF_CONTENT_W, 140, 14);
    ctx.fill();
    ctx.strokeStyle = '#DCE2DE';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    if (svgPath && typeof Path2D !== 'undefined') {
      ctx.save();
      ctx.translate(PDF_MARGIN + 24, this.y + 12);
      ctx.scale(0.72, 0.72);
      ctx.strokeStyle = '#1F2421';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(new Path2D(svgPath));
      ctx.restore();
    } else {
      this.font(22, 500);
      ctx.fillStyle = '#5B6560';
      ctx.fillText(caption || 'Awaiting signature', PDF_MARGIN + 24, this.y + 78);
    }

    this.y += 168;
    this.font(21, 600);
    ctx.fillStyle = '#5B6560';
    ctx.fillText(caption, PDF_MARGIN, this.y);
    this.y += 36;
  }

  save(filename: string): boolean {
    if (typeof document === 'undefined') return false;
    const total = this.pages.length;
    const now = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    for (let i = 0; i < total; i++) {
      const ctx = this.pages[i].ctx;
      ctx.font = `500 18px ${FONT_FAMILY}`;
      ctx.fillStyle = '#7A857F';
      ctx.textAlign = 'left';
      ctx.fillText(`${this.footerLabel} · Generated ${now}`, PDF_MARGIN, PDF_H - 48);
      ctx.textAlign = 'right';
      ctx.fillText(`Page ${i + 1} of ${total}`, PDF_W - PDF_MARGIN, PDF_H - 48);
      ctx.textAlign = 'left';
    }
    const blob = buildPdfBlob(this.pages);
    triggerDownload(filename, blob);
    return true;
  }
}
