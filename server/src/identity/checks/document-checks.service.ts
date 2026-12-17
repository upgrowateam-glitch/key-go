import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { PrismaService } from '../../prisma/prisma.service';
import type { Actor } from '../audit.service';
import { AuditService } from '../audit.service';
import { IdentityService } from '../identity.service';
import { encrypt } from '../../common/crypto';
import { readAadhaar, readLicence, readText } from '../ocr';
import { compareDob, compareNames, looksLikeSecureQr, mobileMatches, readSecureQr, type AadhaarQr } from './aadhaar-qr';
import { faceMatchAvailable, readFace, similarityOf, toRgb, verdictOf, type FaceVerdict } from './faces';
import { checkLicenceNumber, sarathiUrl } from './licence-check';
import { eAadhaarPasswords, qrInPdf, qrInPhoto } from './qr-read';

const log = new Logger('DocumentChecks');

type CheckKind = 'aadhaar_qr' | 'licence' | 'face';

/** The customer details the checks compare with. */
interface Person {
  id: string;
  firstName: string;
  lastName: string;
  dob: string | null;
  phone: string | null;
  aadhaarLast4: string | null;
  dlNumber: string | null;
  dlExpiry: string | null;
}

interface Doc {
  id: string;
  kind: string;
}

type QrFind = { status: 'found'; qr: AadhaarQr; doc: Doc } | { status: 'old_qr' | 'other_qr' | 'locked' | 'not_found' | 'unreadable'; doc?: Doc };

/** What kind of text a QR held, without its content (for the log). */
const shapeOf = (t: string) => `${t.length} characters, ${/^\d+$/.test(t.trim()) ? 'digits only' : /^https?:/i.test(t) ? 'a web address' : t.trim().startsWith('<') ? 'XML' : 'text'}`;

/** The instant QR result of each uploaded Aadhaar side, kept per customer and side with the file it was read from. */
const QUICK_QR = 'aadhaarQuickQr';
/** Results that mean KeyGo could read the Aadhaar QR (staff check the unconfirmed and older ones). */
const QR_READ = ['found', 'found_unsigned', 'old_qr'];
export type QuickQrResult = 'found' | 'found_unsigned' | 'old_qr' | 'other_qr' | 'locked' | 'not_found';

/** Who fills empty profile fields from the documents (shown in the customer's history). */
const AUTO_FILL: Actor = { name: 'KeyGo (read from the documents)', role: 'System' };

/** What the licence check read, for filling the profile. */
interface LicenceRead {
  number?: string;
  numberOk?: boolean;
  state?: string;
  expiry?: string;
}

const FIELD_NAMES: Record<string, string> = {
  licenceNumber: 'Licence number',
  licenceState: 'issuing state',
  licenceExpiry: 'licence expiry',
  aadhaarNumber: 'Aadhaar number',
  aadhaarLast4: 'last 4 digits of the Aadhaar',
  dateOfBirth: 'date of birth',
};

/** "Licence number and licence expiry from the licence photo; Aadhaar number from the Aadhaar photo. Check them with the cards." */
function describeFill(filled: Record<string, string>) {
  const bySource = new Map<string, string[]>();
  for (const [field, source] of Object.entries(filled)) bySource.set(source, [...(bySource.get(source) ?? []), FIELD_NAMES[field] ?? field]);
  const parts = [...bySource].map(([source, fields]) => `${fields.join(' and ')} from the ${source}`);
  const text = parts.join('; ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}. Check them with the cards.`;
}

const isoDay = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

async function withTime<T>(job: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([job, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Automatic checks on a customer's documents, run on KeyGo's server after every upload (free, nothing is sent out):
 * - Aadhaar Secure QR: read the QR, check UIDAI's digital signature, compare name, date of birth and phone,
 * - driving licence: read the number and expiry from the photo, check the number format and the expiry,
 * - face: compare the selfie (or counter photo) with the Aadhaar QR photo, the ID card and the licence.
 * Only the results are stored. They help staff, who still verify every document themselves.
 */
@Injectable()
export class DocumentChecksService implements OnModuleInit {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Set<string>();
  /** Photo files already searched without finding a QR (file id → when), so a re-check does not search them again. */
  private readonly noQr = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.identity.onDocumentsChanged((ownerType, ownerId) => {
      if (ownerType === 'customer') this.schedule(ownerId);
    });
  }

  /** Runs the checks a moment after the last change (several uploads in a row run once). */
  schedule(customerId: string, ms = 2000) {
    clearTimeout(this.timers.get(customerId));
    this.running.add(customerId);
    this.timers.set(
      customerId,
      setTimeout(() => {
        this.timers.delete(customerId);
        this.runNow(customerId).catch((e: unknown) => log.error(`Checks for ${customerId} failed: ${(e as Error).message}`));
      }, ms),
    );
  }

  /** One customer at a time, so a busy counter does not slow the server down. */
  runNow(customerId: string) {
    this.running.add(customerId);
    const job = this.queue.then(() => this.run(customerId));
    this.queue = job.catch(() => undefined);
    return job.finally(() => {
      if (!this.timers.has(customerId)) this.running.delete(customerId);
    });
  }

  isRunning(customerId: string) {
    return this.running.has(customerId);
  }

  // ---------------------------------------------------------------- results for the admin portal

  async results(customerId: string) {
    const rows = await this.prisma.identityCheck.findMany({ where: { ownerType: 'customer', ownerId: customerId } });
    const get = (kind: CheckKind) => {
      const r = rows.find((x) => x.kind === kind);
      return r ? { status: r.status, checkedAt: r.checkedAt.toISOString(), ...(r.result as Record<string, unknown>) } : undefined;
    };
    const licence = get('licence');
    return { running: this.isRunning(customerId), aadhaar: get('aadhaar_qr'), licence, face: get('face'), parivahanUrl: sarathiUrl((licence as { stateCode?: string } | undefined)?.stateCode) };
  }

  /** The photo stored inside the Aadhaar QR, as a PNG (read again from the document; recorded as an opening). */
  async qrPhoto(customerId: string, actor: Actor) {
    const person = await this.person(customerId);
    if (!person) return null;
    const docs = await this.docs(customerId);
    const found = await this.findQr(person, docs);
    if (found.status !== 'found') return null;
    const png = await jp2ToPng(found.qr.photo);
    if (!png) return null;
    await this.audit.log(actor, 'document.viewed', { type: 'customer', id: customerId, name: `${person.firstName} ${person.lastName}`.trim() }, { kind: 'aadhaar_qr_photo', label: 'Photo in the Aadhaar QR code', documentId: found.doc.id });
    return png;
  }

  // ---------------------------------------------------------------- instant feedback on the upload page

  /** Right after a customer uploads an ID side: is there an Aadhaar QR KeyGo can read? (at most ~15 seconds) */
  async quickQr(customerId: string, file: Express.Multer.File | undefined) {
    if (!file?.buffer?.length) return undefined;
    const person = await this.person(customerId);
    const passwords = person ? eAadhaarPasswords([person.firstName, `${person.firstName}${person.lastName}`], person.dob) : [];
    const job = (async () => {
      const texts = file.mimetype === 'application/pdf' || file.buffer.subarray(0, 4).toString() === '%PDF' ? await qrInPdf(file.buffer, passwords) : { texts: await qrInPhoto(file.buffer, 12_000) };
      if ('locked' in texts && texts.locked) return 'locked' as const;
      const secure = texts.texts.find(looksLikeSecureQr);
      if (secure) {
        try {
          const qr = readSecureQr(secure);
          return qr.signatureValid === false ? ('found_unsigned' as const) : ('found' as const);
        } catch {
          return 'not_found' as const;
        }
      }
      if (texts.texts.some((t) => t.includes('<?xml') || t.includes('PrintLetterBarcodeData'))) return 'old_qr' as const;
      if (texts.texts.length) {
        log.log(`QR found but not an Aadhaar Secure QR (${texts.texts.map(shapeOf).join('; ')})`);
        return 'other_qr' as const;
      }
      return 'not_found' as const;
    })().catch((e: unknown) => {
      log.warn(`Quick QR check failed: ${(e as Error).message}`);
      return 'not_found' as const;
    });
    const qr = await withTime(job, 15_000, 'not_found' as const);
    return { qr };
  }

  /** Keeps the instant QR result of an Aadhaar side just uploaded (tied to that file, so a new upload replaces it). */
  async rememberQuickQr(customerId: string, kind: string, result: QuickQrResult) {
    const doc = await this.prisma.identityDocument.findUnique({ where: { ownerType_ownerId_kind: { ownerType: 'customer', ownerId: customerId, kind } }, select: { fileId: true } });
    if (!doc) return;
    const id = `${customerId}:${kind}`;
    const data = { id, customerId, kind, fileId: doc.fileId, result, at: new Date().toISOString() };
    await this.prisma.appRecord.upsert({ where: { collection_id: { collection: QUICK_QR, id } }, create: { collection: QUICK_QR, id, data }, update: { data } });
  }

  /**
   * Could KeyGo read the customer's Aadhaar QR on the sides they uploaded? 'read' when one side's QR was read (or KeyGo
   * already verified the card), 'not_read' when the uploaded sides were tried and none could be read, 'unknown' when
   * nothing was tried (no Aadhaar yet, or uploaded before this check existed).
   */
  async aadhaarQrState(customerId: string): Promise<'read' | 'not_read' | 'unknown'> {
    const docs = await this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: customerId, kind: { in: ['id_front', 'id_back'] } }, select: { kind: true, fileId: true, status: true } });
    if (!docs.length) return 'unknown';
    if (docs.some((d) => d.status === 'VERIFIED')) return 'read';
    const rows = await this.prisma.appRecord.findMany({ where: { collection: QUICK_QR, id: { in: docs.map((d) => `${customerId}:${d.kind}`) } } });
    // only results read from the file that is there now
    const results = docs
      .map((d) => rows.map((r) => r.data as { kind?: string; fileId?: string; result?: string }).find((r) => r.kind === d.kind && r.fileId === d.fileId)?.result)
      .filter((r): r is string => !!r);
    if (results.some((r) => QR_READ.includes(r))) return 'read';
    return results.length ? 'not_read' : 'unknown';
  }

  // ---------------------------------------------------------------- the checks

  private async person(customerId: string): Promise<Person | null> {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, firstName: true, lastName: true, dob: true, phone: true, aadhaarLast4: true, dlNumber: true, dlExpiry: true } });
    return c ? { ...c, dob: isoDay(c.dob), dlExpiry: isoDay(c.dlExpiry) } : null;
  }

  private docs(customerId: string) {
    return this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: customerId }, select: { id: true, kind: true } });
  }

  private async save(customerId: string, kind: CheckKind, status: string, result: Record<string, unknown> | null) {
    const where = { ownerType_ownerId_kind: { ownerType: 'customer', ownerId: customerId, kind } };
    if (!result) {
      await this.prisma.identityCheck.deleteMany({ where: { ownerType: 'customer', ownerId: customerId, kind } });
      return;
    }
    const data = { status, result: result as Prisma.InputJsonValue, checkedAt: new Date() };
    await this.prisma.identityCheck.upsert({ where, create: { ownerType: 'customer', ownerId: customerId, kind, ...data }, update: data });
  }

  private async run(customerId: string) {
    const person = await this.person(customerId);
    if (!person) {
      await this.prisma.identityCheck.deleteMany({ where: { ownerType: 'customer', ownerId: customerId } });
      return;
    }
    const docs = await this.docs(customerId);
    const started = Date.now();

    // 1. Aadhaar QR
    let qrPhoto: Buffer | null = null;
    let qrRead: AadhaarQr | null = null;
    const ids = docs.filter((d) => d.kind === 'id_front' || d.kind === 'id_back');
    if (!ids.length) await this.save(customerId, 'aadhaar_qr', '', null);
    else {
      const found = await this.findQr(person, docs).catch((e: unknown): QrFind => {
        log.warn(`Aadhaar QR check failed: ${(e as Error).message}`);
        return { status: 'unreadable' };
      });
      if (found.status === 'found') {
        const { qr } = found;
        qrPhoto = qr.photo;
        qrRead = qr;
        const status = qr.signatureValid === true ? 'genuine' : qr.signatureValid === false ? 'failed' : 'unverified';
        await this.save(customerId, 'aadhaar_qr', status, {
          documentId: found.doc.id,
          documentKind: found.doc.kind,
          version: qr.version,
          last4: qr.last4 || undefined,
          last4Match: qr.last4 && person.aadhaarLast4 ? qr.last4 === person.aadhaarLast4 : undefined,
          nameOnCard: qr.name,
          nameMatch: compareNames(qr.name, `${person.firstName} ${person.lastName}`),
          dobMatch: compareDob(qr.dob, person.dob),
          yearOnly: /^\d{4}$/.test(qr.dob) || undefined,
          gender: qr.gender || undefined,
          place: [qr.district, qr.state].filter(Boolean).join(', ') || undefined,
          mobileMatch: mobileMatches(qr, person.phone),
          mobileLinked: qr.hasMobileHash || !!qr.mobileLast4,
          signedWith: qr.signedWith,
          hasPhoto: qr.photo.length > 100,
        });
      } else {
        await this.save(customerId, 'aadhaar_qr', found.status, { documentKind: found.doc?.kind });
      }
    }

    // 2. Driving licence
    const licence = await this.checkLicence(person, docs).catch((e: unknown) => {
      log.warn(`Licence check failed: ${(e as Error).message}`);
      return null;
    });

    // 3. Face
    await this.checkFaces(person, docs, qrPhoto).catch((e: unknown) => log.warn(`Face check failed: ${(e as Error).message}`));

    // 4. Empty profile fields filled in from what was read
    await this.fillProfile(customerId, docs, qrRead, licence).catch((e: unknown) => log.warn(`Profile could not be filled in: ${(e as Error).message}`));

    log.log(`Checked documents of customer ${customerId} in ${Date.now() - started} ms`);
  }

  /** The first Aadhaar Secure QR on the ID card (front, then back). */
  private async findQr(person: Person, docs: Doc[]): Promise<QrFind> {
    const ids = ['id_front', 'id_back'].map((k) => docs.find((d) => d.kind === k)).filter((d): d is Doc => !!d);
    let other: QrFind = { status: 'not_found', doc: ids[0] };
    const passwords = eAadhaarPasswords([person.firstName, `${person.firstName}${person.lastName}`], person.dob);
    for (const doc of ids) {
      const file = await this.identity.contentForCheck(doc.id);
      if (!file) continue;
      const pdf = file.mimeType === 'application/pdf';
      // a photo with no QR stays without one: skip it on re-checks (a PDF depends on the password guesses, so it is tried again)
      const known = !pdf && this.noQr.has(file.fileId);
      const read = pdf ? await qrInPdf(file.content, passwords) : { texts: known ? [] : await qrInPhoto(file.content) };
      if (!pdf && !known && !read.texts.length) {
        if (this.noQr.size > 500) this.noQr.delete(this.noQr.keys().next().value!);
        this.noQr.set(file.fileId, Date.now());
      }
      if (read.locked) {
        other = { status: 'locked', doc };
        continue;
      }
      const secure = read.texts.find(looksLikeSecureQr);
      if (secure) {
        try {
          return { status: 'found', qr: readSecureQr(secure), doc };
        } catch (e) {
          log.warn(`Aadhaar QR could not be read: ${(e as Error).message}`);
          other = { status: 'unreadable', doc };
          continue;
        }
      }
      if (read.texts.some((t) => t.includes('<?xml') || t.includes('PrintLetterBarcodeData')) && other.status === 'not_found') other = { status: 'old_qr', doc };
      else if (read.texts.length && other.status === 'not_found') {
        log.log(`QR found on ${doc.kind} but not an Aadhaar Secure QR (${read.texts.map(shapeOf).join('; ')})`);
        other = { status: 'other_qr', doc };
      }
    }
    return other;
  }

  private async checkLicence(person: Person, docs: Doc[]): Promise<LicenceRead | null> {
    const front = docs.find((d) => d.kind === 'dl_front');
    if (!front && !person.dlNumber) {
      await this.save(person.id, 'licence', '', null);
      return null;
    }
    let read: { dlNumber?: string; dlExpiry?: string } = {};
    let pdf = false;
    if (front) {
      const file = await this.identity.contentForCheck(front.id);
      if (file?.mimeType.startsWith('image/')) read = readLicence(await readText(file.content));
      else pdf = !!file;
    }
    const number = read.dlNumber ?? person.dlNumber ?? '';
    const numberFrom = read.dlNumber ? 'photo' : person.dlNumber ? 'profile' : undefined;
    const check = number ? checkLicenceNumber(number) : null;
    const compact = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[\s-]/g, '');
    // a date read from the photo that is not after the year of issue is the issue date, not the valid-till date
    const photoExpiry = read.dlExpiry && !(check?.year && Number(read.dlExpiry.slice(0, 4)) <= check.year) ? read.dlExpiry : undefined;
    // what staff typed on the profile comes first; the photo is only read by a machine
    const expiry = person.dlExpiry ?? photoExpiry;
    const photoDiffers = !!person.dlExpiry && !!photoExpiry && photoExpiry !== person.dlExpiry;
    const today = new Date().toISOString().slice(0, 10);
    // the last return date of the customer's open bookings
    const open = await this.prisma.booking.findFirst({
      where: { customerId: person.id, status: { in: ['QUOTED', 'PENDING', 'CONFIRMED', 'ACTIVE'] } },
      orderBy: { returnAt: 'desc' },
      select: { returnAt: true, id: true },
    });
    const returnDay = isoDay(open?.returnAt);
    const problems = [...(check?.problems ?? [])];
    if (expiry && expiry < today) problems.push(`The licence expired on ${expiry}.`);
    else if (expiry && returnDay && expiry < returnDay) problems.push(`The licence expires on ${expiry}, before the car is due back (${returnDay}).`);
    if (read.dlNumber && person.dlNumber && compact(read.dlNumber) !== compact(person.dlNumber)) problems.push('The number on the photo is different from the number on the customer profile.');
    const status = !number ? 'unread' : problems.length ? 'problems' : 'ok';
    await this.save(person.id, 'licence', status, {
      number: check?.number || undefined,
      numberFrom,
      numberOk: check?.ok,
      state: check?.state,
      rto: check?.rto,
      issueYear: check?.year,
      expiry,
      expiryFrom: person.dlExpiry ? 'profile' : photoExpiry ? 'photo' : undefined,
      expiryOnPhoto: photoDiffers ? photoExpiry : undefined,
      returnDay: returnDay ?? undefined,
      bookingNo: open?.id,
      problems,
      pdf: pdf || undefined,
      dob: person.dob ?? undefined,
      stateCode: check?.number.slice(0, 2),
    });
    return { number: read.dlNumber ? check?.number : undefined, numberOk: check?.ok, state: check?.state, expiry: photoExpiry };
  }

  /**
   * Fills the customer's EMPTY profile fields from the documents: what staff or the customer typed is never changed.
   * - licence number (from the photo, only when it has the right shape), issuing state, valid-till date,
   * - Aadhaar number from the printed number on the card (12 digits with a correct check digit; when the QR was read,
   *   its last 4 digits must match), saved encrypted like a typed one; else the last 4 digits from a UIDAI-signed QR,
   * - date of birth from a UIDAI-signed QR.
   * Staff still open the documents and press Verify. Each fill is written to the customer's history.
   */
  private async fillProfile(customerId: string, docs: Doc[], qr: AadhaarQr | null, lic: LicenceRead | null) {
    const c = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { firstName: true, lastName: true, dob: true, aadhaarNoEnc: true, aadhaarLast4: true, dlNumber: true, dlState: true, dlExpiry: true },
    });
    if (!c) return;
    const data: Prisma.CustomerUpdateInput = {};
    const filled: Record<string, string> = {};
    const genuine = qr?.signatureValid === true;

    if (!c.dlNumber && lic?.number && lic.numberOk) {
      data.dlNumber = lic.number;
      filled.licenceNumber = 'licence photo';
    }
    if (!c.dlState && lic?.state && (c.dlNumber || data.dlNumber)) {
      data.dlState = lic.state;
      filled.licenceState = 'licence number';
    }
    if (!c.dlExpiry && lic?.expiry) {
      data.dlExpiry = new Date(`${lic.expiry}T00:00:00.000Z`);
      filled.licenceExpiry = 'licence photo';
    }

    if (!c.aadhaarNoEnc && !c.aadhaarLast4) {
      let number: string | undefined;
      for (const kind of ['id_front', 'id_back']) {
        const doc = docs.find((d) => d.kind === kind);
        if (!doc) continue;
        const file = await this.identity.contentForCheck(doc.id);
        if (!file?.mimeType.startsWith('image/')) continue;
        const digits = readAadhaar(await readText(file.content)).aadhaarNo?.replace(/\D/g, '');
        if (digits && (!qr?.last4 || digits.endsWith(qr.last4))) {
          number = digits;
          break;
        }
      }
      if (number) {
        data.aadhaarNoEnc = encrypt(number);
        data.aadhaarLast4 = number.slice(-4);
        filled.aadhaarNumber = 'Aadhaar photo';
      } else if (genuine && /^\d{4}$/.test(qr.last4 ?? '')) {
        data.aadhaarLast4 = qr.last4;
        filled.aadhaarLast4 = 'Aadhaar QR (signed by UIDAI)';
      }
    }

    if (!c.dob && genuine && /^\d{4}-\d{2}-\d{2}$/.test(qr.dob)) {
      data.dob = new Date(`${qr.dob}T00:00:00.000Z`);
      filled.dateOfBirth = 'Aadhaar QR (signed by UIDAI)';
    }

    if (!Object.keys(filled).length) return;
    // only where still empty, in case someone typed a value while the documents were being read
    const where: Prisma.CustomerWhereInput = { id: customerId };
    if (data.dlNumber) where.dlNumber = null;
    if (data.dlExpiry) where.dlExpiry = null;
    if (data.aadhaarLast4) where.aadhaarLast4 = null;
    if (data.dob) where.dob = null;
    const done = await this.prisma.customer.updateMany({ where, data: data as Prisma.CustomerUpdateManyMutationInput });
    if (!done.count) return;
    log.log(`Filled in ${Object.keys(filled).join(', ')} of customer ${customerId} from the documents`);
    await this.audit.log(AUTO_FILL, 'profile.filled_from_documents', { type: 'customer', id: customerId, name: `${c.firstName} ${c.lastName}`.trim() }, { filled, label: describeFill(filled) });
  }

  private async checkFaces(person: Person, docs: Doc[], qrPhoto: Buffer | null) {
    const faceDoc = docs.find((d) => d.kind === 'selfie') ?? docs.find((d) => d.kind === 'photo');
    const refs = [
      ...(qrPhoto ? [{ against: 'aadhaar_qr', label: 'Photo in the Aadhaar QR' }] : []),
      ...docs.filter((d) => d.kind === 'id_front').map(() => ({ against: 'id_front', label: 'ID card photo' })),
      ...docs.filter((d) => d.kind === 'dl_front').map(() => ({ against: 'dl_front', label: 'Licence photo' })),
    ];
    if (!faceDoc || !refs.length) return this.save(person.id, 'face', '', null);
    if (!(await faceMatchAvailable())) return this.save(person.id, 'face', 'off', { faceKind: faceDoc.kind });

    const file = await this.identity.contentForCheck(faceDoc.id);
    const mine = file?.mimeType.startsWith('image/') ? await readFace(file.content) : null;
    if (!mine) return this.save(person.id, 'face', 'no_face', { faceKind: faceDoc.kind });

    const compared: { against: string; label: string; score?: number; verdict: FaceVerdict | 'no_face' | 'pdf' }[] = [];
    for (const ref of refs) {
      let picture: Awaited<ReturnType<typeof readFace>> = null;
      if (ref.against === 'aadhaar_qr') {
        const png = qrPhoto ? await jp2ToPng(qrPhoto) : null;
        picture = png ? await readFace(png, { small: true }) : null;
      } else {
        const doc = docs.find((d) => d.kind === ref.against)!;
        const f = await this.identity.contentForCheck(doc.id);
        if (!f?.mimeType.startsWith('image/')) {
          compared.push({ ...ref, verdict: 'pdf' });
          continue;
        }
        picture = await readFace(await toRgb(f.content, 2000));
      }
      if (!picture) compared.push({ ...ref, verdict: 'no_face' });
      else {
        const score = similarityOf(mine.vector, picture.vector);
        compared.push({ ...ref, score, verdict: verdictOf(score) });
      }
    }
    const scored = compared.filter((c) => c.score !== undefined);
    const status = !scored.length ? 'not_compared' : scored.some((c) => c.verdict === 'different') ? 'different' : scored.every((c) => c.verdict === 'same') ? 'same' : 'unsure';
    await this.save(person.id, 'face', status, { faceKind: faceDoc.kind, compared, faces: mine.faces });
  }
}

/** The JPEG 2000 photo of an Aadhaar QR as a PNG. */
export async function jp2ToPng(jp2: Buffer): Promise<Buffer | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { JpxImage } = require('jpeg2000') as { JpxImage: new () => { parse(d: Buffer): void; width: number; height: number; componentsCount: number; tiles: { left: number; top: number; width: number; height: number; items: Uint8ClampedArray }[] } };
    const jpx = new JpxImage();
    jpx.parse(Buffer.from(jp2));
    const { width, height, componentsCount: n } = jpx;
    const rgb = Buffer.alloc(width * height * 3);
    for (const t of jpx.tiles) {
      for (let y = 0; y < t.height; y++) {
        for (let x = 0; x < t.width; x++) {
          const src = (y * t.width + x) * n;
          const dst = ((t.top + y) * width + t.left + x) * 3;
          rgb[dst] = t.items[src];
          rgb[dst + 1] = t.items[src + (n >= 3 ? 1 : 0)];
          rgb[dst + 2] = t.items[src + (n >= 3 ? 2 : 0)];
        }
      }
    }
    return await sharp(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer();
  } catch (e) {
    log.warn(`Aadhaar QR photo could not be opened: ${(e as Error).message}`);
    return null;
  }
}
