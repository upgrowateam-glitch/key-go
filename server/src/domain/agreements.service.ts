import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { BookingsService } from './bookings.service';
import { DEFAULT_PENALTIES, DEFAULT_TERMS, SETTING_PENALTIES, SETTING_TERMS } from './defaults';
import { FINANCE_BOOK_KEY } from './finance-book';
import { InspectionsService } from './inspections.service';
import { bookingToApi, type Json } from './mappers';
import { StoreService } from './store.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';

export interface SignInput {
  signedBy: unknown;
  signaturePath: unknown;
  /** Staff only: the deposit, an extra agreement discount and the fines schedule (otherwise from the booking and settings). */
  securityDeposit?: unknown;
  discount?: unknown;
  fines?: unknown;
}

export interface Signer {
  via: 'staff' | 'app';
  staffName?: string;
  customerId?: string;
  ip?: string;
  device?: string;
}

type Fine = { id: string; label: string; amount: number };

const money = (n: unknown) => `Rs. ${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** JSON with object keys sorted at every level: the database may store fields in another order, the fingerprint must not change. */
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v as Json)
          .filter((k) => (v as Json)[k] !== undefined)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical((v as Json)[k])}`)
          .join(',')}}`
      : JSON.stringify(v ?? null);
/** "2090-02-10 10:00 AM" → "10 Feb 2090, 10:00 AM" */
const when = (s: unknown) => {
  const m = /^(\d{4}-\d{2}-\d{2})\s*(.*)$/.exec(String(s ?? ''));
  return m ? `${dayLabel(m[1])}${m[2] ? `, ${m[2]}` : ''}` : String(s ?? '');
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const nonNeg = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
};
const istStamp = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const dayLabel = (iso: unknown) => {
  const d = typeof iso === 'string' ? new Date(`${iso}T00:00:00Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : String(iso ?? '');
};

/**
 * Level 6 rental agreements. The server makes every agreement (staff portal and customer app): one per booking,
 * numbered AGR-<booking ID>, with the exact terms and fines it was signed under, the signature and a signing record
 * (who, when, how, from which device), and a fingerprint of the signed content so it can be shown it was not changed.
 * Also renders the agreement and payment receipts as PDFs, and short-lived links for the phone app to open them.
 */
@Injectable()
export class AgreementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    private readonly jwt: JwtService,
    private readonly whatsapp: WhatsAppService,
    private readonly inspections: InspectionsService,
  ) {}

  /** The terms in force: the active clauses of Rental Agreements → Terms, with their version. */
  async currentTerms() {
    const doc = await this.store.setting<Json>(SETTING_TERMS, DEFAULT_TERMS as unknown as Json);
    const clauses = (Array.isArray(doc?.clauses) ? (doc.clauses as Json[]) : (DEFAULT_TERMS.clauses as unknown as Json[]))
      .filter((c) => c.active !== false)
      .map((c) => ({ id: String(c.id ?? ''), title: String(c.title ?? ''), body: String(c.body ?? '') }))
      .filter((c) => c.body);
    return { version: Number(doc?.version) || 1, clauses };
  }

  async currentFines(): Promise<Fine[]> {
    const list = await this.store.setting<Json[]>(SETTING_PENALTIES, DEFAULT_PENALTIES as unknown as Json[]);
    return (Array.isArray(list) ? list : []).filter((p) => p.active !== false).map((p) => ({ id: String(p.id), label: String(p.label), amount: nonNeg(p.amount, 0) }));
  }

  /**
   * Before signing: the booking policies' documents must be checked by KeyGo (verified, not only uploaded): licence
   * and ID card when required, and the face check when Settings → Booking policies asks for it.
   */
  private async checkDocuments(customerId: string | null, via: Signer['via']) {
    const p = await this.bookings.bookingPolicies();
    if (!p.requireLicence && !p.requireAadhaar && !p.requireFaceCheck) return;
    if (!customerId) {
      throw new BadRequestException('Add this walk-in as a customer and verify their documents before signing (Settings → Booking policies).');
    }
    const docs = await this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: customerId }, select: { kind: true, status: true } });
    const verified = (kind: string) => docs.some((d) => d.kind === kind && d.status === 'VERIFIED');
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { faceVerification: true } });
    const missing = [
      p.requireLicence && !verified('dl_front') ? 'driving licence' : '',
      p.requireAadhaar && !verified('id_front') ? 'ID card' : '',
      p.requireFaceCheck && customer?.faceVerification !== 'VERIFIED' ? 'face check' : '',
    ].filter(Boolean);
    if (!missing.length) return;
    throw new BadRequestException(
      via === 'app'
        ? `KeyGo needs to verify your ${missing.join(', ')} before you sign. We'll let you know when it's done.`
        : `Verify the customer's ${missing.join(', ')} first (Customers → Documents).`
    );
  }

  /** Signs the agreement for a confirmed or active booking. */
  async sign(bookingId: string, input: SignInput, signer: Signer) {
    const row = await this.bookings.getBooking(bookingId);
    if (signer.via === 'app' && row.customerId !== signer.customerId) throw new NotFoundException('Booking not found.');
    if (row.status !== 'CONFIRMED' && row.status !== 'ACTIVE') throw new BadRequestException('Confirm the booking before signing the agreement.');
    const b = bookingToApi(row);
    const id = `AGR-${bookingId}`;
    if (b.agreementId || (await this.store.get('agreements', id))) throw new BadRequestException('This booking already has a signed agreement.');

    const signedBy = str(input.signedBy);
    const signaturePath = str(input.signaturePath);
    if (signedBy.length < 2 || signedBy.length > 80) throw new BadRequestException('Type the full name of the person signing.');
    if (signaturePath.length < 10 || signaturePath.length > 200_000) throw new BadRequestException('Draw the signature first.');
    await this.checkDocuments(row.customerId, signer.via);

    const staff = signer.via === 'staff';
    const deposit = staff ? nonNeg(input.securityDeposit, Number(b.depositAmount) || 0) : Number(b.depositAmount) || 0;
    const discount = staff ? nonNeg(input.discount, 0) : 0;
    const fines: Fine[] =
      staff && Array.isArray(input.fines)
        ? (input.fines as Json[]).map((f, i) => ({ id: str(f.id) || `f${i + 1}`, label: str(f.label), amount: nonNeg(f.amount, 0) })).filter((f) => f.label)
        : await this.currentFines();
    const terms = await this.currentTerms();
    const signedAt = new Date().toISOString();

    // What was agreed, fixed at signing: its fingerprint shows later that nothing was changed
    const content = {
      agreementId: id,
      booking: {
        id: bookingId,
        customerName: b.customerName,
        customerPhone: b.customerPhone,
        vehicleName: b.vehicleName,
        vehicleNumber: b.vehicleNumber,
        pickup: `${b.pickupDate} ${b.pickupTime}`,
        return: `${b.returnDate} ${b.returnTime}`,
        pickupLocation: b.pickupLocation,
        days: b.days,
        term: b.term,
        purpose: b.purpose,
        rate: b.baseRatePerDay,
        subtotal: b.subtotal,
        quoteDiscount: b.discount,
        tax: b.tax,
        total: b.totalAmount,
      },
      securityDeposit: deposit,
      discount,
      fines,
      terms,
      signedBy,
      signedAt,
      signatureHash: sha256(signaturePath),
    };
    const agreement: Json = {
      bookingId,
      customerId: row.customerId ?? undefined,
      customerName: b.customerName,
      vehicleName: b.vehicleName,
      vehicleNumber: b.vehicleNumber ?? '',
      signedDate: todayIst(),
      status: 'Active',
      depositTermsAccepted: true,
      signaturePreview: `${signedBy} (Digitally Signed)`,
      signaturePath,
      rentalAmount: b.totalAmount,
      securityDeposit: deposit,
      discount,
      fines,
      terms,
      signature: { signedBy, signedAt, via: signer.via, staffName: signer.staffName, ip: signer.ip, device: signer.device?.slice(0, 200) },
      content,
      documentHash: sha256(canonical(content)),
    };
    const saved = await this.store.put('agreements', id, agreement);
    const booking = await this.bookings.patchBooking(bookingId, { agreementId: id, ...(staff ? { depositAmount: deposit } : {}) });
    if (row.customerId) {
      await this.store.notify({ type: 'booking', customerId: row.customerId, title: 'Agreement signed', message: `Your rental agreement ${id} is signed. You can download it from the booking.` });
    }
    await this.store.notify({ type: 'booking', title: 'Agreement signed', message: `${id} · ${b.customerName} · signed ${staff ? `at the counter (${signer.staffName ?? 'staff'})` : 'in the app'}` });
    return { agreement: saved, booking };
  }

  /** Asks the customer to review and sign the agreement in the app (app notification, and WhatsApp when linked). */
  async askToSign(bookingId: string) {
    const row = await this.bookings.getBooking(bookingId);
    if (row.status !== 'CONFIRMED' && row.status !== 'ACTIVE') throw new BadRequestException('Confirm the booking first.');
    const b = bookingToApi(row);
    if (b.agreementId) throw new BadRequestException('This booking already has a signed agreement.');
    if (!row.customerId) throw new BadRequestException('This walk-in has no KeyGo app account. Sign the agreement at the counter.');
    const first = String(b.customerName ?? '').split(' ')[0] || 'there';
    await this.store.notify({ type: 'booking', customerId: row.customerId, title: 'Please sign your rental agreement', message: `Open booking ${bookingId} → Review & sign agreement before pickup.` });
    let whatsapp = false;
    let whatsappError: string | undefined;
    if (b.customerPhone) {
      try {
        await this.whatsapp.sendText(
          String(b.customerPhone),
          `Hi ${first}, please sign the rental agreement for your KeyGo booking ${bookingId} before pickup: open the KeyGo app → Bookings → ${bookingId} → Review & sign agreement. Thank you!`
        );
        whatsapp = true;
      } catch (e) {
        whatsappError = (e as Error).message;
      }
    }
    return { app: true, whatsapp, whatsappError };
  }

  /**
   * Keeps what was signed from being changed by a later save from the admin portal (it may change the status, e.g.
   * Closed, but not the signature, terms, money or fingerprint).
   */
  async protectSigned(id: string, body: Json): Promise<Json> {
    const before = await this.store.get('agreements', id);
    if (!before?.documentHash) return body;
    const keep = ['bookingId', 'customerId', 'signaturePath', 'signaturePreview', 'signedDate', 'signature', 'terms', 'content', 'documentHash', 'securityDeposit', 'discount', 'fines', 'rentalAmount'];
    return { ...body, ...Object.fromEntries(keep.filter((k) => k in before).map((k) => [k, before[k]])) };
  }

  /** Recomputes the fingerprint: true when the stored content still matches what was signed. */
  verifyIntegrity(a: Json) {
    return !!a.content && sha256(canonical(a.content)) === a.documentHash;
  }

  // ---------------------------------------------------------------- PDFs

  private async company() {
    const c = await this.store.setting<Json>('settings.company', {});
    return {
      name: str(c?.legalName) || str(c?.name) || 'KeyGo',
      address: str(c?.address),
      contact: [str(c?.phone), str(c?.email)].filter(Boolean).join(' · '),
      gstin: str(c?.gstin),
    };
  }

  private render(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Producer: 'KeyGo', Creator: 'KeyGo' } });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      draw(doc);
      doc.end();
    });
  }

  private header(doc: PDFKit.PDFDocument, company: Awaited<ReturnType<AgreementsService['company']>>, title: string, ref: string) {
    doc.fillColor('#0B3A2C').font('Helvetica-Bold').fontSize(20).text('KeyGo', 48, 48);
    doc.fillColor('#5B6560').font('Helvetica').fontSize(9).text(company.name, 48, 74);
    if (company.address) doc.text(company.address, { width: 260 });
    if (company.contact) doc.text(company.contact);
    if (company.gstin) doc.text(`GSTIN ${company.gstin}`);
    doc.fillColor('#0B3A2C').font('Helvetica-Bold').fontSize(16).text(title, 300, 48, { width: 247, align: 'right' });
    doc.fillColor('#1F2421').fontSize(11).text(ref, 300, 70, { width: 247, align: 'right' });
    doc.moveTo(48, 132).lineTo(547, 132).strokeColor('#DCE3DE').lineWidth(1).stroke();
    doc.y = 144;
    doc.x = 48;
  }

  private heading(doc: PDFKit.PDFDocument, text: string) {
    if (doc.y > 720) doc.addPage();
    doc.moveDown(0.6).fillColor('#0B3A2C').font('Helvetica-Bold').fontSize(11).text(text.toUpperCase(), 48, doc.y, { characterSpacing: 0.6 });
    doc.moveDown(0.3).fillColor('#1F2421').font('Helvetica').fontSize(10);
  }

  private row(doc: PDFKit.PDFDocument, label: string, value: string, bold = false) {
    if (doc.y > 760) doc.addPage();
    const y = doc.y;
    doc.font('Helvetica').fillColor('#5B6560').fontSize(10).text(label, 48, y, { width: 300 });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor('#1F2421').text(value, 348, y, { width: 199, align: 'right' });
    doc.y = Math.max(doc.y, y + 15);
  }

  /** Draws the signature (SVG path from the signature pad) scaled into a box. */
  private signature(doc: PDFKit.PDFDocument, path: string, x: number, y: number, w: number, h: number) {
    const nums = (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    if (nums.length < 4) return;
    const xs = nums.filter((_, i) => i % 2 === 0);
    const ys = nums.filter((_, i) => i % 2 === 1);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    // fit into the box with a margin (curves can bulge past their points), and never draw outside it
    const scale = Math.min((w * 0.8) / Math.max(1, maxX - minX), (h * 0.7) / Math.max(1, maxY - minY));
    const offX = x + (w - (maxX - minX) * scale) / 2;
    const offY = y + (h - (maxY - minY) * scale) / 2;
    doc.save();
    doc.rect(x - 8, y - 6, w + 16, h + 12).clip();
    doc.translate(offX - minX * scale, offY - minY * scale).scale(scale);
    doc.path(path).lineWidth(2 / scale).strokeColor('#1F2421').lineCap('round').lineJoin('round').stroke();
    doc.restore();
  }

  async agreementPdf(id: string): Promise<{ file: Buffer; name: string; agreement: Json }> {
    const a = await this.store.get('agreements', id);
    if (!a) throw new NotFoundException('Agreement not found.');
    const company = await this.company();
    const c = (a.content ?? {}) as Json;
    const bk = (c.booking ?? {}) as Json;
    const row = a.bookingId ? await this.prisma.booking.findUnique({ where: { id: String(a.bookingId) } }) : null;
    const b = row ? bookingToApi(row) : ({} as Json);
    const pick = (k: string, fallback?: unknown) => (bk[k] ?? b[k] ?? fallback) as unknown;
    const terms = ((a.terms as Json)?.clauses as Json[]) ?? [];
    const fines = (Array.isArray(a.fines) ? a.fines : []) as Json[];
    const sig = (a.signature ?? {}) as Json;

    const file = await this.render((doc) => {
      this.header(doc, company, 'Rental agreement', id);
      this.heading(doc, 'Parties and vehicle');
      this.row(doc, 'Customer', `${pick('customerName', a.customerName)}${pick('customerPhone') ? ` · ${pick('customerPhone')}` : ''}`);
      this.row(doc, 'Vehicle', `${pick('vehicleName', a.vehicleName) ?? ''} · ${pick('vehicleNumber', a.vehicleNumber) ?? ''}`);
      this.row(doc, 'Booking', String(a.bookingId ?? ''));
      this.heading(doc, 'Rental period');
      this.row(doc, 'Pickup', when(bk.pickup ?? `${b.pickupDate} ${b.pickupTime ?? ''}`));
      this.row(doc, 'Return', when(bk.return ?? `${b.returnDate} ${b.returnTime ?? ''}`));
      this.row(doc, 'Pickup location', String(pick('pickupLocation', '') ?? ''));
      this.row(doc, 'Length · plan · purpose', `${pick('days', '')} day(s) · ${pick('term', '')} · ${pick('purpose', '')}`);
      this.heading(doc, 'Charges');
      this.row(doc, `Rent (${money(pick('rate', b.baseRatePerDay))} per day)`, money(Number(pick('subtotal', b.subtotal)) + Number(pick('quoteDiscount', b.discount) ?? 0)));
      if (Number(pick('quoteDiscount', b.discount))) this.row(doc, 'Discount in the quotation', `- ${money(pick('quoteDiscount', b.discount))}`);
      if (Number(a.discount)) this.row(doc, 'Agreement discount', `- ${money(a.discount)}`);
      this.row(doc, 'GST', money(pick('tax', b.tax)));
      this.row(doc, 'Total rental', money(Number(pick('total', b.totalAmount)) - (Number(a.discount) || 0)), true);
      this.row(doc, 'Refundable security deposit', money(a.securityDeposit), true);
      if (fines.length) {
        this.heading(doc, 'Fines and penalties');
        fines.forEach((f) => this.row(doc, String(f.label), money(f.amount)));
      }
      this.heading(doc, `Terms and conditions (version ${(a.terms as Json)?.version ?? 1})`);
      terms.forEach((t, i) => {
        if (doc.y > 740) doc.addPage();
        doc.font('Helvetica-Bold').fillColor('#1F2421').fontSize(9.5).text(`${i + 1}. ${t.title ?? ''}`, 48, doc.y, { width: 499 });
        doc.font('Helvetica').fillColor('#3C4741').text(String(t.body ?? ''), { width: 499 });
        doc.moveDown(0.3);
      });
      if (doc.y > 640) doc.addPage();
      this.heading(doc, 'Signature');
      const top = doc.y + 4;
      doc.rect(48, top, 240, 80).strokeColor('#DCE3DE').stroke();
      if (typeof a.signaturePath === 'string') this.signature(doc, a.signaturePath, 58, top + 8, 220, 64);
      doc.font('Helvetica').fontSize(9).fillColor('#3C4741');
      const info = [
        `Signed by ${sig.signedBy ?? String(a.signaturePreview ?? '').replace(' (Digitally Signed)', '')}`,
        sig.signedAt ? `On ${istStamp(String(sig.signedAt))} (India time)` : `On ${a.signedDate ?? ''}`,
        sig.via === 'staff' ? `At the KeyGo counter${sig.staffName ? `, witnessed by ${sig.staffName}` : ''}` : sig.via === 'app' ? 'In the KeyGo app' : '',
        sig.ip ? `From ${sig.ip}` : '',
      ].filter(Boolean);
      doc.text(info.join('\n'), 300, top + 4, { width: 247 });
      doc.y = top + 92;
      doc.x = 48;
      if (a.documentHash) {
        doc.fontSize(8).fillColor('#5B6560').text(`Document fingerprint (SHA-256): ${a.documentHash}`, 48, doc.y, { width: 499 });
        doc.text(this.verifyIntegrity(a) ? 'The content above is unchanged since it was signed.' : 'Warning: the stored content no longer matches the fingerprint.', { width: 499 });
      }
    });
    return { file, name: `${id}.pdf`, agreement: a };
  }

  async receiptPdf(paymentId: string): Promise<{ file: Buffer; name: string; payment: Json }> {
    const book = await this.store.setting<Json>(FINANCE_BOOK_KEY, {});
    const p = ((book?.payments as Json[]) ?? []).find((x) => x.id === paymentId || x.receiptNo === paymentId);
    if (!p) throw new NotFoundException('Receipt not found.');
    const company = await this.company();
    const row = p.bookingId ? await this.prisma.booking.findUnique({ where: { id: String(p.bookingId) } }) : null;
    const b = row ? bookingToApi(row) : ({} as Json);
    const file = await this.render((doc) => {
      this.header(doc, company, p.status === 'Voided' ? 'Payment receipt (VOID)' : 'Payment receipt', String(p.receiptNo ?? p.id));
      this.heading(doc, 'Payment');
      this.row(doc, 'Amount received', money(p.amount), true);
      this.row(doc, 'For', p.stage === 'deposit' ? 'Refundable security deposit' : p.stage === 'charges' ? 'Return charges (balance after the deposit)' : 'Rental');
      this.row(doc, 'Date', dayLabel(p.date));
      this.row(doc, 'Method', String(p.method ?? ''));
      this.row(doc, 'Transaction reference', String(p.txnRef ?? ''));
      if (p.gateway) this.row(doc, 'Through', String(p.gateway));
      this.heading(doc, 'Booking');
      this.row(doc, 'Booking', String(p.bookingId ?? ''));
      this.row(doc, 'Customer', String(p.customerName ?? b.customerName ?? ''));
      if (b.vehicleName) this.row(doc, 'Vehicle', `${b.vehicleName} · ${b.vehicleNumber ?? ''}`);
      if (b.pickupDate) this.row(doc, 'Rental', `${dayLabel(b.pickupDate)} ${b.pickupTime} to ${dayLabel(b.returnDate)} ${b.returnTime}`);
      if (b.totalAmount !== undefined) this.row(doc, 'Booking total', money(b.totalAmount));
      doc.moveDown(1.2).fontSize(8.5).fillColor('#5B6560').text('This is a computer-generated receipt and does not need a signature.', 48, doc.y, { width: 499 });
    });
    return { file, name: `${p.receiptNo ?? p.id}.pdf`, payment: p };
  }

  /** A pickup or return inspection report as a PDF, with its photos. */
  async inspectionPdf(id: string): Promise<{ file: Buffer; name: string; inspection: Json }> {
    const insp = await this.inspections.getInspection(id);
    const company = await this.company();
    const ret = insp.type === 'Return';
    const pickup = ret && insp.pickupInspectionId ? await this.store.get('inspections', String(insp.pickupInspectionId)) : null;
    const marks = (Array.isArray(insp.damageMarks) ? insp.damageMarks : []) as Json[];
    const checklist = (insp.checklist && typeof insp.checklist === 'object' ? insp.checklist : {}) as Json;
    const photoIds = (insp.photoFileIds && typeof insp.photoFileIds === 'object' ? insp.photoFileIds : {}) as Json;
    const photos: { slot: string; path: string }[] = [];
    for (const [slot, fileId] of Object.entries(photoIds)) {
      try {
        const f = await this.inspections.photoFile(String(fileId));
        if (f.mimeType === 'image/jpeg' || f.mimeType === 'image/png') photos.push({ slot, path: f.path });
      } catch {
        // a missing photo is listed but not drawn
      }
    }
    const km = (n: unknown) => `${Math.round(Number(n) || 0).toLocaleString('en-IN')} km`;
    const file = await this.render((doc) => {
      this.header(doc, company, `${ret ? 'Return' : 'Pickup'} inspection`, id);
      this.heading(doc, 'Rental');
      this.row(doc, 'Booking', String(insp.bookingId ?? ''));
      if (insp.customerName) this.row(doc, 'Customer', String(insp.customerName));
      this.row(doc, 'Vehicle', `${insp.vehicleName ?? ''} · ${insp.vehicleNumber ?? ''}`);
      this.row(doc, 'Inspected by', String(insp.inspectorName ?? ''));
      this.row(doc, 'Date', when(insp.date));
      this.heading(doc, 'Readings');
      this.row(doc, 'Odometer', km(insp.odometerKm));
      this.row(doc, 'Fuel level', `${insp.fuelPercent ?? 0}%`);
      if (ret && pickup) {
        this.row(doc, 'At pickup', `${km(pickup.odometerKm)} · fuel ${pickup.fuelPercent}%`);
        this.row(doc, 'Distance driven', km(insp.kmDriven));
        this.row(doc, 'Fuel used', Number(insp.fuelDrop) ? `${insp.fuelDrop}% lower than at pickup` : 'Returned at or above the pickup level');
      }
      const items = Object.entries(checklist);
      if (items.length) {
        this.heading(doc, 'Condition checklist');
        items.forEach(([item, ok]) => this.row(doc, item, ok ? 'OK' : 'Issue'));
      }
      this.heading(doc, ret ? 'Damage found at return' : 'Existing damage (not charged)');
      if (!marks.length) this.row(doc, 'No damage marked', '');
      marks.forEach((m) =>
        this.row(doc, `${m.zone} · ${m.kind} (${m.severity})`, !ret ? 'Existing' : m.existing ? 'Already at pickup · not charged' : money(m.estimatedCost))
      );
      if (ret) {
        this.heading(doc, 'Charges from this inspection');
        this.row(doc, 'New damage', money(insp.estimatedDamageCost));
        this.row(doc, 'Fuel', money(insp.fuelShortfallCharge));
        this.row(doc, 'Total', money((Number(insp.estimatedDamageCost) || 0) + (Number(insp.fuelShortfallCharge) || 0)), true);
        doc.fontSize(8.5).fillColor('#5B6560').text('Final charges are settled when the rental is closed (taken from the security deposit first).', 48, doc.y + 4, { width: 499 });
      }
      if (insp.notes) {
        this.heading(doc, 'Notes');
        doc.text(String(insp.notes), 48, doc.y, { width: 499 });
      }
      if (photos.length) {
        doc.addPage();
        this.heading(doc, `Photos (${photos.length})`);
        const w = 240, h = 170;
        let i = 0;
        let top = doc.y + 4;
        for (const p of photos) {
          const col = i % 2;
          if (col === 0 && i > 0) top += h + 26;
          if (top + h + 20 > 800) {
            doc.addPage();
            top = 56;
          }
          const x = 48 + col * (w + 19);
          try {
            doc.image(p.path, x, top, { fit: [w, h], align: 'center', valign: 'center' });
          } catch {
            doc.rect(x, top, w, h).strokeColor('#DCE3DE').stroke();
          }
          doc.font('Helvetica').fontSize(9).fillColor('#3C4741').text(p.slot, x, top + h + 4, { width: w, align: 'center' });
          i++;
        }
      }
    });
    return { file, name: `${id}.pdf`, inspection: insp };
  }

  // ---------------------------------------------------------------- links for the phone app

  /** A link the app can open in the browser to get a PDF (valid 15 minutes; only for the customer's own documents). */
  async pdfLink(kind: 'agreement' | 'receipt' | 'inspection', id: string, customerId: string, apiOrigin: string) {
    if (kind === 'inspection') {
      await this.inspections.checkCustomerInspection(id, customerId);
    } else if (kind === 'agreement') {
      const a = await this.store.get('agreements', id);
      if (!a) throw new NotFoundException('Agreement not found.');
      const row = a.bookingId ? await this.prisma.booking.findUnique({ where: { id: String(a.bookingId) }, select: { customerId: true } }) : null;
      if ((a.customerId ?? row?.customerId) !== customerId) throw new ForbiddenException();
    } else {
      const book = await this.store.setting<Json>(FINANCE_BOOK_KEY, {});
      const p = ((book?.payments as Json[]) ?? []).find((x) => x.id === id || x.receiptNo === id);
      const owner = p?.bookingId ? await this.prisma.booking.findUnique({ where: { id: String(p.bookingId) }, select: { customerId: true } }) : null;
      if (!p || (p.customerId !== customerId && owner?.customerId !== customerId)) throw new ForbiddenException();
    }
    const token = await this.jwt.signAsync({ purpose: 'pdf', kind, id }, { expiresIn: '15m' });
    return { url: `${apiOrigin}/public/pdf/${encodeURIComponent(token)}`, expiresInMinutes: 15 };
  }

  async pdfFromToken(token: string) {
    let payload: { purpose?: string; kind?: string; id?: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new ForbiddenException('This link has expired. Open the document from the app again.');
    }
    if (payload.purpose !== 'pdf' || !payload.id) throw new ForbiddenException();
    return payload.kind === 'receipt' ? this.receiptPdf(payload.id) : payload.kind === 'inspection' ? this.inspectionPdf(payload.id) : this.agreementPdf(payload.id);
  }
}
