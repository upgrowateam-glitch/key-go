import { BadRequestException, ConflictException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { addDays, dateTime, daysBetween, isIsoDate, parseClock, todayIst } from '../common/dates';
import { BookingsService } from './bookings.service';
import { StoreService } from './store.service';
import { adultProblem, customerFromApi, normaliseEmail, type Json } from './mappers';
import { phoneProblem, storedPhone } from './phone';
import { computeQuote, type Rates, type Term } from './pricing';
import { wallNow } from './booking-rules';
import { IdentityService } from '../identity/identity.service';
import { IdentityLinksService } from '../identity/identity-links.service';
import { portalBase } from '../common/portal-url';
import { kindLabel } from '../identity/identity-kinds';
import { aadhaarValid, readAadhaar, readLicence, readText } from '../identity/ocr';
import { encrypt } from '../common/crypto';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { DEFAULT_TERMS, SETTING_TERMS } from './defaults';
import { DocumentChecksService } from '../identity/checks/document-checks.service';

/** Shown when the uploaded Aadhaar sides were tried and no QR code could be read. */
const QR_NOT_READ = "We can't read your Aadhaar QR code. Please re-upload a clear photo of the Aadhaar side with the big QR code (or your e-Aadhaar PDF), then tap Send request.";

/** Collection of booking form links and the requests customers send through them. */
const FORMS = 'bookingForms';
const LINK_DAYS = 7;
const MAX_TRIP_DAYS = 90;
const PURPOSES = ['Personal', 'Business', 'Outstation', 'Vacation'] as const;
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'];
const CATEGORIES = ['Regional', 'Abroad'] as const;
/** Documents a customer can add on the form, in the order asked; the licence only when they have one. */
const FORM_DOCS = ['selfie', 'dl_front', 'dl_back', 'id_front', 'id_back'];
const REQUIRED_DOCS = ['selfie', 'dl_front', 'id_front'];
const MAX_FORM_UPLOADS = 40;

/** Open: waiting for the customer. Documents: answers sent, the customer is adding documents. Submitted: sent to staff. */
export type FormStatus = 'Open' | 'Documents' | 'Submitted' | 'Accepted' | 'Declined' | 'Cancelled' | 'Expired';

export interface FormAnswers {
  name: string;
  phone: string;
  email?: string;
  dob: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  branch: string;
  /** Where the customer wants the car, shared from their phone on the map (when they chose "Share my location"). */
  pickupLocation?: { lat: number; lng: number; accuracy?: number };
  /** The car the customer chose; empty when they asked KeyGo to suggest one. */
  vehicleId?: string;
  vehicleName?: string;
  withDriver: boolean;
  purpose: string;
  tripReason: string;
  hasLicence: 'Yes' | 'No';
  notes?: string;
  fatherName?: string;
  bloodGroup?: string;
  altPhone?: string;
  address: string;
  /** "Same as address" or the address where they stay now. */
  presentAddress: string;
  pinCode: string;
  category: 'Regional' | 'Abroad';
  dlNumber?: string;
  dlExpiry?: string;
  careOfName?: string;
  careOfRelation?: string;
  careOfPhone?: string;
  /** Only the last 4 digits are kept with the request; the full number is saved encrypted on the customer. */
  aadhaarLast4?: string;
  /** Document photos sent with the answers. */
  documents?: string[];
}

/** Who signed the form and from where (the address and browser, as with rental agreements). */
export interface FormSigner {
  ip?: string;
  device?: string;
}

const MAX_SIGNATURE_IMAGE = 400_000;
const SIGN_FIRST = 'Please sign before sending your request. If you do not see the Sign button, reload this page.';

/**
 * The customer's e-signature from the form: drawn on the pad (SVG path in a box of width × height) or an uploaded
 * picture of their signature (a small PNG, JPEG or WebP data URL). Anything else is refused.
 */
function checkSignature(v: unknown): Json {
  if (!v || typeof v !== 'object') throw new BadRequestException(SIGN_FIRST);
  const s = v as Json;
  if (s.kind === 'drawn') {
    const path = typeof s.path === 'string' ? s.path.trim() : '';
    const width = Number(s.width);
    const height = Number(s.height);
    if (path.length < 10 || path.length > 150_000 || !/^[MLQl0-9.\s-]+$/.test(path)) throw new BadRequestException('Please draw your signature again.');
    if (!(width >= 20 && width <= 5000 && height >= 10 && height <= 5000)) throw new BadRequestException('Please draw your signature again.');
    return { kind: 'drawn', path, width: Math.round(width), height: Math.round(height) };
  }
  if (s.kind === 'image') {
    const image = typeof s.image === 'string' ? s.image : '';
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
    if (!m || image.length > MAX_SIGNATURE_IMAGE) throw new BadRequestException('Please upload a smaller picture of your signature (PNG or JPG).');
    const head = Buffer.from(m[2].slice(0, 24), 'base64');
    const ok =
      (m[1] === 'png' && head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) ||
      (m[1] === 'jpeg' && head[0] === 0xff && head[1] === 0xd8) ||
      (m[1] === 'webp' && head.subarray(8, 12).toString('latin1') === 'WEBP');
    if (!ok) throw new BadRequestException('That file is not a picture. Please upload a PNG or JPG of your signature.');
    return { kind: 'image', image };
  }
  throw new BadRequestException(SIGN_FIRST);
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const clock = (v: unknown) => {
  if (typeof v !== 'string' || !/^\s*\d{1,2}(:\d{2})?\s*([AaPp][Mm])?\s*$/.test(v)) return '';
  const [h, m] = parseClock(v);
  return `${String(h % 12 || 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/**
 * Booking form links: staff send a customer a link (no app or sign-in needed); the customer answers a short chat,
 * choosing from the cars free on their dates; staff accept the request (which adds the customer if new and makes a
 * quotation for the chosen car) or decline it. The normal rules then apply (documents verified before Confirm).
 */
@Injectable()
export class BookingFormsService {
  /** Car-list lookups per link in the last 10 minutes (a simple brake on scripted use of a link). */
  private lookups = new Map<string, number[]>();
  /** Documents added per link (a brake on misuse of a link). */
  private uploads = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    private readonly identity: IdentityService,
    private readonly whatsapp: WhatsAppService,
    private readonly links: IdentityLinksService,
    private readonly checks: DocumentChecksService,
  ) {}

  /** The WhatsApp message with the link (also used by the admin app when it opens WhatsApp itself). */
  private inviteText(f: Json) {
    const name = text((f.prefill as Json | undefined)?.name, 80).split(/\s+/)[0] || 'there';
    return [
      `Hi ${name} 👋`,
      '',
      '*Book your KeyGo car* 🚗',
      'Answer a few quick questions, choose a car that is free on your dates and add your documents. We confirm on WhatsApp.',
      '',
      `👉 ${f.url}`,
      '',
      '_The link is only for you and works for 7 days._',
      '— Team KeyGo',
    ].join('\n');
  }

  /** Sends the link from KeyGo's own WhatsApp number (linked in System → Reminders & Notifications → WhatsApp & SMS Settings). */
  async sendOnWhatsApp(id: string, input: { phone?: unknown }, by: string) {
    const f = await this.mustGet(id);
    if (f.status !== 'Open') throw new BadRequestException('This link can no longer be used. Make a new one.');
    const raw = text(input.phone, 24) || text((f.prefill as Json | undefined)?.phone, 24);
    if (!raw) throw new BadRequestException('Enter the customer’s WhatsApp number.');
    const problem = phoneProblem(raw, true);
    if (problem) throw new BadRequestException(problem);
    const phone = storedPhone(raw)!;
    const sent = await this.whatsapp.sendText(phone, this.inviteText(f));
    const prefill = { ...((f.prefill ?? {}) as Json), phone };
    const saved = await this.store.patch(FORMS, id, { prefill, sentTo: phone, sentAt: new Date().toISOString(), sentBy: by });
    return { to: sent.to, form: this.withStatus(saved!) };
  }

  // ---------------------------------------------------------------- staff

  async create(input: { name?: unknown; phone?: unknown }, by: string, site: string, portal?: string) {
    const name = text(input.name, 80);
    const phoneRaw = text(input.phone, 24);
    if (phoneRaw) {
      const problem = phoneProblem(phoneRaw, false);
      if (problem) throw new BadRequestException(problem);
    }
    const id = `BF-${randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date();
    const token = randomBytes(24).toString('base64url');
    return this.store.put(FORMS, id, {
      token,
      url: `${site}/request/${token}`,
      // the admin site whose upload page (/verify) the customer is sent to for their documents
      ...(portal ? { portal } : {}),
      status: 'Open',
      createdAt: now.toISOString(),
      createdBy: by,
      expiresAt: new Date(now.getTime() + LINK_DAYS * 86_400_000).toISOString(),
      prefill: { name, phone: phoneRaw ? storedPhone(phoneRaw) : '' },
    });
  }

  async list() {
    const all = (await this.store.list(FORMS)).map((f) => this.withStatus(f));
    // photos of links that expired unanswered are let go (the storage clean-up removes them a week later)
    for (const f of all) {
      if (f.status === 'Expired' && f.pendingDocs && Object.keys(f.pendingDocs as Json).length) {
        await this.releasePhotos(f);
        await this.store.patch(FORMS, f.id as string, { pendingDocs: {} });
        f.pendingDocs = {};
      }
    }
    // how far each customer is with their documents (uploaded on KeyGo's upload page after sending the form)
    const ids = [...new Set(all.map((f) => f.customerId).filter((x): x is string => typeof x === 'string'))];
    const docs = ids.length ? await this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: { in: ids } }, select: { ownerId: true, kind: true, status: true } }) : [];
    return all.map(({ pendingDocs: _p, portal: _s, signature: sig, ...form }) => {
      // the list carries only who signed and when; the picture itself is loaded on its own (GET :id/signature)
      const s = sig && typeof sig === 'object' ? (sig as Json) : null;
      const rest: Json = s ? { ...form, signature: { kind: s.kind, signedBy: s.signedBy, signedAt: s.signedAt, device: s.device, ip: s.ip } } : form;
      if (typeof rest.customerId !== 'string') return rest;
      const needed = ['selfie', 'id_front', ...((rest.answers as Json | undefined)?.hasLicence === 'Yes' ? ['dl_front'] : [])];
      const mine = docs.filter((d) => d.ownerId === rest.customerId && needed.includes(d.kind));
      return { ...rest, docs: { needed: needed.length, uploaded: mine.length, verified: mine.filter((d) => d.status === 'VERIFIED').length, rejected: mine.filter((d) => d.status === 'REJECTED').length } };
    });
  }

  private async releasePhotos(f: Json) {
    for (const fileId of Object.values((f.pendingDocs ?? {}) as Record<string, string>)) await this.identity.dropSealed(fileId).catch(() => undefined);
  }

  /**
   * A document photo sent during the chat (before the answers): stored encrypted and kept with the form until the
   * customer sends it. The front of a licence or Aadhaar card is read to fill in the details for the customer to check.
   */
  async addPhoto(token: string, kind: string, file: Express.Multer.File | undefined) {
    const f = await this.openForm(token);
    if (!FORM_DOCS.includes(kind)) throw new BadRequestException('This document cannot be added here.');
    const count = this.uploads.get(f.id as string) ?? 0;
    if (count >= MAX_FORM_UPLOADS) throw new BadRequestException('Too many uploads on this link. Please call KeyGo.');
    this.uploads.set(f.id as string, count + 1);
    const sealed = await this.identity.seal(kind, file, 'Customer (booking form)');
    // read before saving the record, so a slow read does not hold the link
    let read: Json = {};
    if (sealed.type.startsWith('image/') && (kind === 'dl_front' || kind === 'id_front')) {
      const text = await readText(file!.buffer);
      read = kind === 'dl_front' ? readLicence(text) : readAadhaar(text);
    }
    const latest = (await this.store.get(FORMS, f.id as string)) ?? f;
    const pending = { ...((latest.pendingDocs ?? {}) as Record<string, string>) };
    const old = pending[kind];
    pending[kind] = sealed.id;
    await this.store.patch(FORMS, f.id as string, { pendingDocs: pending });
    if (old) await this.identity.dropSealed(old).catch(() => undefined);
    return { kind, added: Object.keys(pending), read: Object.fromEntries(Object.entries(read).filter(([, v]) => v)) };
  }

  async cancel(id: string, by: string) {
    const f = await this.mustGet(id);
    if (f.status !== 'Open') throw new BadRequestException('Only a link that is still waiting for the customer can be cancelled.');
    await this.releasePhotos(f);
    return this.withStatus((await this.store.patch(FORMS, id, { status: 'Cancelled', decidedAt: new Date().toISOString(), decidedBy: by, pendingDocs: {} }))!);
  }

  async decline(id: string, reason: unknown, by: string) {
    const f = await this.mustGet(id);
    if (f.status !== 'Submitted' && f.status !== 'Documents') throw new BadRequestException('Only a submitted request can be declined.');
    const why = text(reason, 300);
    if (why.length < 3) throw new BadRequestException('Enter a reason for the customer.');
    return this.withStatus((await this.store.patch(FORMS, id, { status: 'Declined', declineReason: why, decidedAt: new Date().toISOString(), decidedBy: by }))!);
  }

  /** Cars staff may give this request: free on its dates (the customer's choice first). */
  async carsForRequest(id: string) {
    const f = await this.mustGet(id);
    const a = f.answers as FormAnswers | undefined;
    if (!a) throw new BadRequestException('The customer has not sent this form yet.');
    return this.freeCars(a.pickupDate, a.pickupTime, a.returnDate, a.returnTime);
  }

  /**
   * Accepts a request: finds the customer by phone (or adds them), then makes a quotation for the chosen car. Staff
   * confirm it later as usual, after the customer's documents are verified.
   */
  async accept(id: string, input: { vehicleId?: unknown }, by: string) {
    const f = await this.mustGet(id);
    if (f.status !== 'Submitted' && f.status !== 'Documents') throw new BadRequestException('Only a submitted request can be accepted.');
    const a = f.answers as FormAnswers;
    const vehicleId = text(input.vehicleId, 40) || a.vehicleId || '';
    if (!vehicleId) throw new BadRequestException('Choose the car for this booking.');
    const free = await this.freeCars(a.pickupDate, a.pickupTime, a.returnDate, a.returnTime);
    const car = free.find((c) => c.id === vehicleId);
    if (!car) throw new ConflictException('That car is no longer free on these dates. Choose another car.');

    const customer = await this.findOrAddCustomer(a, typeof f.customerId === 'string' ? f.customerId : undefined);
    const vehicle = await this.bookings.vehicleWithRates(vehicleId);
    const rules = await this.bookings.pricing();
    const rates = this.bookings.ratesFor(vehicle, rules);
    if (!rates) throw new BadRequestException('This car has no price yet. Set its price in Fleet first.');
    const days = this.daysOf(a);
    const term = this.termFor(days, rules.minDays);
    const q = computeQuote(rates, days, term, 0, rules.taxRate);
    const booking = await this.bookings.createBooking({
      customerId: customer.id,
      customerName: `${customer.firstName} ${customer.lastName}`.trim(),
      customerPhone: customer.phone ?? '',
      vehicleId: vehicle.id,
      vehicleName: vehicle.name,
      vehicleNumber: vehicle.registrationNo,
      vehicleCategory: vehicle.type,
      pickupLocation: a.branch,
      pickupDate: a.pickupDate,
      pickupTime: a.pickupTime,
      returnDate: a.returnDate,
      returnTime: a.returnTime,
      days,
      term,
      purpose: (PURPOSES as readonly string[]).includes(a.purpose) ? a.purpose : 'Personal',
      classification: 'Online',
      tripReason: a.tripReason,
      tripDays: days,
      withDriver: a.withDriver || undefined,
      formRequestId: f.id,
      customerNotes: [a.notes, a.pickupLocation ? `Pickup location: https://www.google.com/maps?q=${a.pickupLocation.lat},${a.pickupLocation.lng}` : ''].filter(Boolean).join('\n') || undefined,
      baseRatePerDay: q.ratePerDay,
      subtotal: q.subtotal,
      discount: q.manualDiscount + q.termDiscount,
      tax: q.tax,
      totalAmount: q.total,
      depositAmount: q.deposit,
    });
    const saved = await this.store.patch(FORMS, id, {
      status: 'Accepted',
      decidedAt: new Date().toISOString(),
      decidedBy: by,
      bookingId: booking.id,
      customerId: customer.id,
      customerAdded: !!(f.customerAdded ?? customer.added),
      assignedVehicleId: vehicle.id,
      assignedVehicleName: vehicle.name,
    });
    return { form: this.withStatus(saved!), bookingId: booking.id, customerId: customer.id, customerAdded: !!(f.customerAdded ?? customer.added) };
  }

  // ---------------------------------------------------------------- customer (the link is the only permission)

  async describe(token: string) {
    const f = await this.openForm(token, ['Open', 'Documents', 'Submitted', 'Accepted']);
    // already sent: the page shows "Request sent" (and the upload button only while a required document is missing)
    if (f.status === 'Submitted' || f.status === 'Accepted') {
      const docsMissing = typeof f.customerId !== 'string' || (await this.docSlots(f)).some((d) => d.required && !d.added);
      return { status: 'Sent', expiresAt: f.expiresAt, name: text((f.answers as Json | undefined)?.name, 80).split(/\s+/)[0], phone: (f.answers as Json | undefined)?.phone, docsMissing };
    }
    const [company, branches, policies, terms] = await Promise.all([
      this.store.setting<Json>('settings.company', {}),
      this.store.setting<unknown>('settings.branches', []),
      this.bookings.bookingPolicies(),
      this.terms(),
    ]);
    const active = (Array.isArray(branches) ? branches : [])
      .filter((b): b is Json => !!b && typeof b === 'object' && (b as Json).active !== false && !!text((b as Json).name, 80))
      .map((b) => {
        const name = text(b.name, 80);
        const city = text(b.city, 60);
        return { name, city, address: text(b.address, 200), label: city && !name.toLowerCase().includes(city.toLowerCase()) ? `${name}, ${city}` : name };
      });
    return {
      status: f.status,
      expiresAt: f.expiresAt,
      prefill: f.prefill ?? {},
      company: { name: text(company.name, 80) || 'KeyGo', address: text(company.address, 200) },
      branches: active,
      minDriverAge: Number((policies as Json).minDriverAge) || 18,
      today: todayIst(),
      // what the customer agrees to when they sign (Rental Agreements → Terms)
      terms,
      ...(f.status === 'Documents' ? { name: (f.answers as Json)?.name, documents: await this.docSlots(f) } : {}),
    };
  }

  /** Cars free on the customer's dates, with an estimate. */
  async carsForCustomer(token: string, q: { pickupDate?: unknown; pickupTime?: unknown; returnDate?: unknown; returnTime?: unknown; withDriver?: unknown }) {
    const f = await this.openForm(token);
    this.brake(f.id as string);
    const when = this.checkDates(q.pickupDate, q.pickupTime, q.returnDate, q.returnTime);
    const cars = await this.freeCars(when.pickupDate, when.pickupTime, when.returnDate, when.returnTime);
    const withDriver = q.withDriver === true || q.withDriver === 'true';
    return cars.map((c) => ({ ...c, estimate: withDriver ? c.estimate + c.driverPerDay * when.days : c.estimate }));
  }

  /**
   * "Upload documents" in the chat: saves the answers, adds the customer (or matches them by phone) and opens KeyGo's
   * upload page for them. The request goes to staff when the customer then taps Send request.
   */
  async documentsLink(token: string, body: Json, corsOrigins: string | undefined) {
    const f = await this.openForm(token, ['Open', 'Documents']);
    this.brake(f.id as string);
    const a = await this.checkAnswers(body);
    const customer = await this.findOrAddCustomer(a, typeof f.customerId === 'string' ? f.customerId : undefined);
    const saved = await this.store.patch(FORMS, f.id as string, {
      status: 'Documents',
      answeredAt: new Date().toISOString(),
      answers: a as unknown as Json,
      customerId: customer.id,
      customerAdded: f.customerAdded ?? customer.added,
    });
    return { ...(await this.makeUploadLink(saved!, corsOrigins, true)), documents: await this.docSlots(saved!) };
  }

  /** The documents checklist in the chat (refreshed when the customer comes back from the upload page). */
  async documentStatus(token: string) {
    const f = await this.openForm(token, ['Open', 'Documents']);
    return { documents: f.status === 'Documents' ? await this.docSlots(f) : [] };
  }

  async submit(token: string, body: Json, signer: FormSigner = {}) {
    const f = await this.openForm(token, ['Open', 'Documents']);
    const a = await this.checkAnswers(body);
    if (f.status !== 'Documents' || typeof f.customerId !== 'string') throw new BadRequestException('Please complete your documents upload first.');
    const missing = (await this.docSlots({ ...f, answers: a as unknown as Json })).filter((d) => d.required && !d.added);
    if (missing.length) throw new BadRequestException(`Please complete your documents upload first: ${missing.map((d) => d.label).join(', ')}.`);
    if ((await this.aadhaarQr({ ...f, answers: a as unknown as Json })) === 'not_read') throw new BadRequestException(QR_NOT_READ);
    const signature = await this.signed(body.signature, a.name, signer);
    if (a.vehicleId) {
      const free = await this.freeCars(a.pickupDate, a.pickupTime, a.returnDate, a.returnTime);
      const car = free.find((c) => c.id === a.vehicleId);
      if (!car) throw new ConflictException('Sorry, that car was just booked for these dates. Choose another car, or let KeyGo suggest one.');
      a.vehicleName = car.name;
    }
    // documents are uploaded afterwards on KeyGo's upload page (photos sent by an older version of the form are kept)
    const pending = (f.pendingDocs ?? {}) as Record<string, string>;
    const aadhaar = text(body.aadhaarNo, 20).replace(/\D/g, '');
    if (aadhaar && !aadhaarValid(aadhaar)) throw new BadRequestException('That Aadhaar number is not valid. Check it, or skip it.');
    if (aadhaar) a.aadhaarLast4 = aadhaar.slice(-4);

    // the customer is added now, and the photos are stored with them (encrypted, as from the app)
    const customer = await this.findOrAddCustomer(a, f.customerId, aadhaar || undefined);
    const actor = { name: `${a.name} (booking form)` };
    const kept: string[] = [];
    for (const [kind, fileId] of Object.entries(pending)) {
      const current = await this.prisma.identityDocument.findUnique({ where: { ownerType_ownerId_kind: { ownerType: 'customer', ownerId: customer.id, kind } } });
      // a document KeyGo already checked is kept: a link never replaces it
      if (current?.status === 'VERIFIED') {
        await this.identity.dropSealed(fileId).catch(() => undefined);
        continue;
      }
      await this.identity.attach('customer', customer.id, kind, fileId, actor, 'booking-form');
      kept.push(kind);
    }
    a.documents = Object.keys(pending);
    const now = new Date().toISOString();
    const saved = await this.store.patch(FORMS, f.id as string, {
      status: 'Submitted',
      answeredAt: now,
      submittedAt: now,
      answers: a as unknown as Json,
      customerId: customer.id,
      customerAdded: f.customerAdded ?? customer.added,
      pendingDocs: {},
      signature,
    });
    await this.store.notify({
      type: 'booking',
      title: 'New booking form request',
      message: `${a.name} asked for ${a.vehicleName ?? 'a car (KeyGo to suggest)'} from ${a.pickupDate} to ${a.returnDate}, and uploaded their documents. Open Bookings → Booking Forms to accept or decline.`,
    });
    return { status: saved?.status, ref: f.id };
  }

  /**
   * A 30-minute upload page (KeyGo's /verify page) for the customer of a sent form, so they can add their ID, licence
   * and selfie. Opening it again gives a fresh page while the form link is valid and the request was not declined.
   */
  async uploadLink(token: string, corsOrigins: string | undefined) {
    const f = await this.openForm(token, ['Open', 'Documents', 'Submitted', 'Accepted']);
    if (f.status === 'Open') throw new BadRequestException('Answer the questions first, then upload your documents.');
    if (typeof f.customerId !== 'string') throw new GoneException('This request has no customer yet. KeyGo will contact you on WhatsApp.');
    return this.makeUploadLink(f, corsOrigins, false);
  }

  private async makeUploadLink(f: Json, corsOrigins: string | undefined, beforeSending: boolean) {
    const first = text((f.answers as Json | undefined)?.name, 80) || 'Customer';
    const hint = beforeSending ? 'When you are done, go back to your booking form and tap Send request.' : undefined;
    const link = await this.links.create('customer', String(f.customerId), 'booking-form', { name: `${first} (booking form)` }, hint);
    return { url: `${portalBase(corsOrigins, typeof f.portal === 'string' ? f.portal : undefined)}/verify?token=${encodeURIComponent(link.token)}`, expiresAt: link.expiresAt };
  }

  private docLabel(kind: string) {
    return kindLabel('customer', kind);
  }

  /** Adds one document (photo or PDF) for the customer of a form in the documents step. */
  async uploadDocument(token: string, kind: string, file: Express.Multer.File | undefined) {
    const f = await this.openForm(token, ['Documents']);
    const a = f.answers as FormAnswers;
    if (!this.formDocs(a).includes(kind)) throw new BadRequestException('This document cannot be added here.');
    const count = this.uploads.get(f.id as string) ?? 0;
    if (count >= MAX_FORM_UPLOADS) throw new BadRequestException('Too many uploads on this link. Please call KeyGo.');
    const customerId = String(f.customerId);
    // a document KeyGo already checked is kept: a link must never replace it
    const current = await this.prisma.identityDocument.findUnique({ where: { ownerType_ownerId_kind: { ownerType: 'customer', ownerId: customerId, kind } } });
    if (current?.status === 'VERIFIED') throw new BadRequestException('KeyGo already has this document checked. You do not need to send it again.');
    this.uploads.set(f.id as string, count + 1);
    await this.identity.upload('customer', customerId, kind, file, { name: `${a.name} (booking form)` }, 'booking-form');
    return { documents: await this.docSlots(f) };
  }

  /** Sends the request to KeyGo once the required documents are added. */
  async finish(token: string, body: Json = {}, signer: FormSigner = {}) {
    const f = await this.openForm(token, ['Documents']);
    const a = f.answers as FormAnswers;
    const missing = (await this.docSlots(f)).filter((d) => d.required && !d.added);
    if (missing.length) throw new BadRequestException(`Please complete your documents upload first: ${missing.map((d) => d.label).join(', ')}.`);
    if ((await this.aadhaarQr(f)) === 'not_read') throw new BadRequestException(QR_NOT_READ);
    const signature = await this.signed(body.signature, a.name, signer);
    const saved = await this.store.patch(FORMS, f.id as string, { status: 'Submitted', submittedAt: new Date().toISOString(), signature });
    await this.store.notify({
      type: 'booking',
      title: 'New booking form request',
      message: `${a.name} asked for ${a.vehicleName ?? 'a car (KeyGo to suggest)'} from ${a.pickupDate} to ${a.returnDate}, and added their documents. Open Bookings → Booking Forms to accept or decline.`,
    });
    return { status: saved?.status, ref: f.id };
  }

  private formDocs(a: FormAnswers) {
    return FORM_DOCS.filter((k) => a.hasLicence === 'Yes' || !k.startsWith('dl_'));
  }

  /** The documents this form asks for, and which are already on file for the customer. */
  private async docSlots(f: Json) {
    const a = f.answers as FormAnswers;
    const docs = await this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: String(f.customerId) }, select: { kind: true, status: true } });
    const qrNotRead = (await this.aadhaarQr(f)) === 'not_read';
    return this.formDocs(a).map((kind) => {
      const d = docs.find((x) => x.kind === kind);
      return {
        kind,
        label: this.docLabel(kind),
        required: REQUIRED_DOCS.includes(kind),
        added: !!d && d.status !== 'REJECTED',
        checked: d?.status === 'VERIFIED',
        photoOnly: kind === 'selfie',
        // the Aadhaar was uploaded but its QR code could not be read: the customer must upload the QR side again
        ...(qrNotRead && kind.startsWith('id_') ? { qrNotRead: true } : {}),
      };
    });
  }

  /** Could KeyGo read the Aadhaar QR on what the customer uploaded? (Not asked of customers from abroad.) */
  private async aadhaarQr(f: Json) {
    if (typeof f.customerId !== 'string' || (f.answers as FormAnswers | undefined)?.category === 'Abroad') return 'unknown' as const;
    return this.checks.aadhaarQrState(f.customerId).catch(() => 'unknown' as const);
  }

  // ---------------------------------------------------------------- helpers

  /** The terms in force (Rental Agreements → Terms): what the customer agrees to when they sign the form. */
  private async terms() {
    const doc = await this.store.setting<Json>(SETTING_TERMS, DEFAULT_TERMS as unknown as Json);
    const clauses = (Array.isArray(doc?.clauses) ? (doc.clauses as Json[]) : (DEFAULT_TERMS.clauses as unknown as Json[]))
      .filter((c) => c.active !== false)
      .map((c) => ({ title: text(c.title, 200), body: text(c.body, 4000) }))
      .filter((c) => c.body);
    return { version: Number(doc?.version) || 1, clauses };
  }

  /** The checked signature with its signing record: who, when, from which address and browser, the terms version and a fingerprint. */
  private async signed(v: unknown, name: string, signer: FormSigner): Promise<Json> {
    const sig = checkSignature(v);
    const terms = await this.terms();
    const data = String(sig.kind === 'drawn' ? sig.path : sig.image);
    return {
      ...sig,
      signedBy: text(name, 80),
      signedAt: new Date().toISOString(),
      statement: 'I confirm my details are correct and I agree to the rental terms.',
      termsVersion: terms.version,
      ...(signer.ip ? { ip: signer.ip.slice(0, 60) } : {}),
      ...(signer.device ? { device: signer.device.slice(0, 200) } : {}),
      hash: createHash('sha256').update(data).digest('hex'),
    };
  }

  /** The customer's signature on a request, for staff (Bookings → Booking Forms). */
  async signatureOf(id: string) {
    const f = await this.mustGet(id);
    if (!f.signature || typeof f.signature !== 'object') throw new NotFoundException('This request was not signed.');
    return f.signature as Json;
  }

  private withStatus(f: Json): Json {
    const expired = f.status === 'Open' && Date.parse(String(f.expiresAt)) < Date.now();
    return { ...f, status: expired ? 'Expired' : f.status };
  }

  private async mustGet(id: string) {
    const f = await this.store.get(FORMS, id);
    if (!f) throw new NotFoundException('Booking form not found.');
    return this.withStatus(f);
  }

  /** The form behind a link, if it can still be answered. */
  private async openForm(token: string, allowed: string[] = ['Open']) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 64) throw new NotFoundException('This link is not valid. Ask KeyGo for a new one.');
    const row = await this.prisma.appRecord.findFirst({ where: { collection: FORMS, data: { path: ['token'], equals: token } } });
    if (!row) throw new NotFoundException('This link is not valid. Ask KeyGo for a new one.');
    const f = this.withStatus({ ...(row.data as Json), id: row.id });
    if (f.status === 'Expired') throw new GoneException('This link has expired. Ask KeyGo to send you a new one.');
    if (f.status === 'Cancelled') throw new GoneException('This link was cancelled. Ask KeyGo to send you a new one.');
    if ((f.status === 'Documents' || ((f.status === 'Submitted' || f.status === 'Accepted') && allowed.includes(String(f.status)))) && Date.parse(String(f.expiresAt)) < Date.now()) {
      throw new GoneException('This link has expired. KeyGo will contact you on WhatsApp.');
    }
    if (f.status === 'Documents' && !allowed.includes('Documents')) throw new GoneException('Your answers are already saved. Add your documents to finish.');
    if (!allowed.includes(String(f.status))) throw new GoneException('This form has already been sent. KeyGo will contact you on WhatsApp.');
    return f;
  }

  private brake(id: string) {
    const now = Date.now();
    const recent = (this.lookups.get(id) ?? []).filter((t) => now - t < 600_000);
    if (recent.length >= 60) throw new BadRequestException('Too many searches. Please wait a few minutes and try again.');
    recent.push(now);
    this.lookups.set(id, recent);
  }

  private daysOf(a: { pickupDate: string; returnDate: string }) {
    return Math.max(1, daysBetween(a.pickupDate, a.returnDate) || 1);
  }

  private termFor(days: number, minDays: Record<Term, number>): Term {
    if (days >= minDays.Monthly) return 'Monthly';
    if (days >= minDays.Weekly) return 'Weekly';
    return 'Daily';
  }

  private checkDates(pd: unknown, pt: unknown, rd: unknown, rt: unknown) {
    const pickupDate = typeof pd === 'string' ? pd : '';
    const returnDate = typeof rd === 'string' ? rd : '';
    const pickupTime = clock(pt);
    const returnTime = clock(rt);
    if (!isIsoDate(pickupDate) || !pickupTime) throw new BadRequestException('Choose the pickup date and time.');
    if (!isIsoDate(returnDate) || !returnTime) throw new BadRequestException('Choose the return date and time.');
    if (pickupDate < todayIst()) throw new BadRequestException('The pickup date cannot be in the past.');
    if (pickupDate > addDays(todayIst(), 365)) throw new BadRequestException('Choose a pickup date within the next year.');
    const from = dateTime(pickupDate, pickupTime)!;
    const to = dateTime(returnDate, returnTime)!;
    if (to <= from) throw new BadRequestException('The return must be after the pickup.');
    const days = Math.max(1, daysBetween(pickupDate, returnDate) || 1);
    if (days > MAX_TRIP_DAYS) throw new BadRequestException(`For more than ${MAX_TRIP_DAYS} days, please call KeyGo.`);
    return { pickupDate, pickupTime, returnDate, returnTime, days, from, to };
  }

  private async checkAnswers(body: Json): Promise<FormAnswers> {
    const name = text(body.name, 80);
    if (name.length < 2) throw new BadRequestException('Enter your full name.');
    const phoneRaw = text(body.phone, 24);
    const phoneError = phoneProblem(phoneRaw, true);
    if (phoneError) throw new BadRequestException(phoneError);
    const email = text(body.email, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address, or skip it.');
    const dob = text(body.dob, 10);
    if (!isIsoDate(dob)) throw new BadRequestException('Enter your date of birth.');
    const ageError = adultProblem(dob);
    if (ageError) throw new BadRequestException(ageError);
    const when = this.checkDates(body.pickupDate, body.pickupTime, body.returnDate, body.returnTime);
    const branch = text(body.branch, 300);
    if (!branch) throw new BadRequestException('Choose the pickup branch.');
    const purpose = text(body.purpose, 80);
    if (!purpose) throw new BadRequestException('Tell us the purpose of the rental.');
    const tripReason = text(body.tripReason, 200);
    if (tripReason.length < 2) throw new BadRequestException('Tell us where you are going.');
    const hasLicence = body.hasLicence === 'Yes' ? 'Yes' : body.hasLicence === 'No' ? 'No' : null;
    if (!hasLicence) throw new BadRequestException('Tell us if you have a valid driving licence.');
    const fatherName = text(body.fatherName, 80);
    const bloodGroup = text(body.bloodGroup, 20);
    if (bloodGroup && !BLOOD_GROUPS.includes(bloodGroup) && bloodGroup !== "I don't know") throw new BadRequestException('Choose your blood group.');
    const altRaw = text(body.altPhone, 24);
    if (altRaw) {
      const altError = phoneProblem(altRaw, false);
      if (altError) throw new BadRequestException(`Alternate phone: ${altError}`);
      if (storedPhone(altRaw) === storedPhone(phoneRaw)) throw new BadRequestException('The alternate phone must be a different number.');
    }
    const category = (CATEGORIES as readonly string[]).includes(text(body.category, 20)) ? (text(body.category, 20) as FormAnswers['category']) : null;
    if (!category) throw new BadRequestException('Choose Regional or Abroad.');
    const address = text(body.address, 300);
    if (address.length < 5) throw new BadRequestException('Enter your address.');
    const presentAddress = text(body.presentAddress, 300) || 'Same as address';
    const pinCode = text(body.pinCode, 12).toUpperCase();
    if (category === 'Regional' ? !/^\d{6}$/.test(pinCode) : !/^[A-Z0-9 -]{3,10}$/.test(pinCode)) throw new BadRequestException(category === 'Regional' ? 'Enter the 6-digit PIN code.' : 'Enter your postal code.');
    // the licence number and expiry are read by staff from the uploaded licence (older versions of the form sent them)
    const dlNumber = hasLicence === 'Yes' ? text(body.dlNumber, 30).toUpperCase() : '';
    const dlExpiry = hasLicence === 'Yes' && isIsoDate(text(body.dlExpiry, 10)) ? text(body.dlExpiry, 10) : '';
    const loc = body.pickupLocation as Json | undefined;
    const lat = Number(loc?.lat);
    const lng = Number(loc?.lng);
    const pickupLocation =
      loc && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
        ? { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, ...(Number.isFinite(Number(loc.accuracy)) ? { accuracy: Math.round(Number(loc.accuracy)) } : {}) }
        : undefined;
    const careOfName = text(body.careOfName, 80);
    const careOfRelation = text(body.careOfRelation, 40);
    const careRaw = text(body.careOfPhone, 24);
    if (careRaw) {
      const careError = phoneProblem(careRaw, false);
      if (careError) throw new BadRequestException(`Care-of phone: ${careError}`);
    }
    return {
      name,
      phone: storedPhone(phoneRaw)!,
      email: email ? normaliseEmail(email) ?? undefined : undefined,
      dob,
      pickupDate: when.pickupDate,
      pickupTime: when.pickupTime,
      returnDate: when.returnDate,
      returnTime: when.returnTime,
      branch,
      pickupLocation,
      vehicleId: text(body.vehicleId, 40) || undefined,
      withDriver: body.withDriver === true,
      purpose,
      tripReason,
      hasLicence,
      notes: text(body.notes, 500) || undefined,
      fatherName: fatherName || undefined,
      bloodGroup: bloodGroup || undefined,
      altPhone: altRaw ? storedPhone(altRaw)! : undefined,
      address,
      presentAddress,
      pinCode,
      category,
      dlNumber: dlNumber || undefined,
      dlExpiry: dlExpiry || undefined,
      careOfName: careOfName || undefined,
      careOfRelation: careOfRelation || undefined,
      careOfPhone: careRaw ? storedPhone(careRaw)! : undefined,
    };
  }

  /** Cars that can be booked for these times: not sold, not in maintenance, and not held by another booking. */
  private async freeCars(pickupDate: string, pickupTime: string, returnDate: string, returnTime: string) {
    const from = dateTime(pickupDate, pickupTime);
    const to = dateTime(returnDate, returnTime);
    if (!from || !to) return [];
    const days = Math.max(1, daysBetween(pickupDate, returnDate) || 1);
    const [cars, rules, held] = await Promise.all([
      this.bookings.listVehicles({ status: { notIn: ['SOLD', 'MAINTENANCE'] } }),
      this.bookings.pricing(),
      // the same rule as BookingsService.findClashes, for every car at once
      this.prisma.booking.findMany({ where: { status: { in: ['CONFIRMED', 'ACTIVE'] }, pickupAt: { lt: to } }, select: { vehicleId: true, status: true, returnAt: true } }),
    ]);
    const now = wallNow();
    const busy = new Set(held.filter((b) => (b.status === 'ACTIVE' && b.returnAt < now ? new Date(now.getTime() + 60_000) : b.returnAt) > from).map((b) => b.vehicleId));
    const free: { id: string; name: string; type: string; seats: number; transmission: string; fuel: string; photo?: string; photoKey?: string; pricePerDay: number; driverPerDay: number; estimate: number; term: Term }[] = [];
    for (const c of cars) {
      const rates = c.rates as Rates | undefined;
      if (!rates?.daily) continue;
      if (busy.has(String(c.id))) continue;
      const term = this.termFor(days, rules.minDays);
      free.push({
        id: String(c.id),
        name: String(c.name),
        type: String(c.type ?? ''),
        seats: Number(c.seats) || 0,
        transmission: String(c.transmission ?? ''),
        fuel: String(c.fuel ?? ''),
        photo: typeof c.mainPhotoPath === 'string' ? c.mainPhotoPath : typeof c.photoUrl === 'string' ? c.photoUrl : undefined,
        // the stock picture of the model shipped with the apps, shown when no photo was uploaded (as in the app)
        photoKey: typeof c.photoKey === 'string' && c.photoKey ? c.photoKey : undefined,
        pricePerDay: rates.daily,
        driverPerDay: rates.driverPerDay,
        estimate: computeQuote(rates, days, term, 0, rules.taxRate).total,
        term,
      });
    }
    return free.sort((x, y) => x.pricePerDay - y.pricePerDay);
  }

  /** The customer with this phone number, or a new customer record from the form (no app sign-in). */
  private async findOrAddCustomer(a: FormAnswers, knownId?: string, aadhaarNo?: string) {
    if (knownId) {
      const known = await this.prisma.customer.findUnique({ where: { id: knownId } });
      if (known) return { ...known, added: false };
    }
    const national = a.phone.startsWith('+91') ? a.phone.slice(3) : undefined;
    const existing = await this.prisma.customer.findFirst({ where: { phone: { in: [a.phone, ...(national ? [national] : [])] } } });
    const profile = {
      address: a.address,
      dlNumber: a.dlNumber,
      dlExpiry: a.dlExpiry,
      careOfName: a.careOfName,
      careOfRelation: a.careOfRelation,
      careOfPhone: a.careOfPhone,
    };
    const extra: Json = { fatherName: a.fatherName, bloodGroup: a.bloodGroup, altPhone: a.altPhone, presentAddress: a.presentAddress, pinCode: a.pinCode, category: a.category };
    if (existing) {
      // a link must not overwrite what KeyGo already has: fill in only the blanks
      const blanks: Prisma.CustomerUncheckedUpdateInput = {};
      if (!existing.address && profile.address) blanks.address = profile.address;
      if (!existing.dlNumber && profile.dlNumber) blanks.dlNumber = profile.dlNumber;
      if (!existing.dlExpiry && profile.dlExpiry) blanks.dlExpiry = new Date(`${profile.dlExpiry}T00:00:00Z`);
      if (!existing.careOfName && profile.careOfName) blanks.careOfName = profile.careOfName;
      if (!existing.careOfRelation && profile.careOfRelation) blanks.careOfRelation = profile.careOfRelation;
      if (!existing.careOfPhone && profile.careOfPhone) blanks.careOfPhone = profile.careOfPhone;
      if (!existing.aadhaarNoEnc && aadhaarNo) {
        blanks.aadhaarNoEnc = encrypt(aadhaarNo);
        blanks.aadhaarLast4 = aadhaarNo.slice(-4);
      }
      const details = (existing.details && typeof existing.details === 'object' ? existing.details : {}) as Json;
      const newDetails = Object.fromEntries(Object.entries(extra).filter(([k, v]) => v && !details[k]));
      if (Object.keys(newDetails).length) blanks.details = { ...details, ...newDetails } as Prisma.InputJsonValue;
      const updated = Object.keys(blanks).length ? await this.prisma.customer.update({ where: { id: existing.id }, data: blanks }) : existing;
      return { ...updated, added: false };
    }
    const [firstName, ...rest] = a.name.split(/\s+/);
    const data = customerFromApi({
      firstName,
      lastName: rest.join(' '),
      phone: a.phone,
      email: a.email,
      dob: a.dob,
      ...profile,
      ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v)),
      ...(aadhaarNo ? { aadhaarNo } : {}),
      addedFrom: 'Booking form',
    });
    if (a.email && (await this.prisma.customer.count({ where: { email: data.email } }))) data.email = null;
    const created = await this.prisma.customer.create({ data: { ...data, customerCode: await this.freeCustomerCode() } as Prisma.CustomerUncheckedCreateInput });
    return { ...created, added: true };
  }

  /** The next free KG1001-style customer code (same rule as app sign-up). */
  private async freeCustomerCode() {
    const rows = await this.prisma.$queryRaw<{ n: number | null }[]>`SELECT MAX(CAST(SUBSTRING(customer_code FROM 3) AS INTEGER)) AS n FROM customers WHERE customer_code ~ '^KG[0-9]{1,9}$'`;
    let next = Math.max(1001, (Number(rows[0]?.n) || 1000) + 1);
    for (let i = 0; i < 20; i++, next++) {
      const code = `KG${next}`;
      if (!(await this.prisma.customer.count({ where: { customerCode: code } }))) return code;
    }
    return `KG${Date.now()}`;
  }
}
