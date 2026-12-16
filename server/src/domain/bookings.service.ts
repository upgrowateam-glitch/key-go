import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { rethrowDbError } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { daysBetween, isIsoDate, isoDate, todayIst } from '../common/dates';
import { computeQuote, type Term } from './pricing';
import { pricingRules, SETTING_PRICING, type PricingRules } from './catalog';
import { codeNumber, normaliseRegistration, vehicleCode } from './vehicle-rules';
import { bookingFromApi, bookingToApi, currentRate, ratesToApi, vehicleFromApi, vehicleToApi, type Json } from './mappers';
import { CommissionService } from './commission.service';
import { termEnum } from '../common/enums';
import { MarketingService } from './marketing.service';
import { bookingIdPrefix, bookingRules, nextBookingId, quoteValidUntil, reminderDueAt, SETTING_BOOKING_RULES, wallNow, type BookingRules } from './booking-rules';

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
/** Details only the server writes (the apps send back older copies of a booking, which must not undo them). */
const SERVER_DETAILS = [
  'request',
  'advancePercent',
  'reminderLog',
  'quoteValidUntil',
  'quoteSentAt',
  'quoteSentBy',
  'quoteRenewedAt',
  'pickupInspectionId',
  'returnInspectionId',
  'settlement',
  'fuelReview',
  'kmDriven',
  'odometerUpdate',
  'gpsStartKm',
  'overdueAlert',
  'referral',
  'commissionPaid',
  'offer',
  'pointsUsed',
  'marketingDone',
  'marketingReleased',
  'returnReminder',
  'paymentReminder',
  'balanceReminder',
] as const;
/** Lock that makes the day's booking numbers be given out one at a time. */
const BOOKING_ID_LOCK = 51_302_611;
/** Lock for every decision that gives a car to someone: holds, booking requests, confirming. One at a time. */
const CAR_LOCK = 51_302_612;

/** What a customer is told when another customer is booking the same car for those dates right now. */
export const CAR_HELD = 'This car is being booked by another customer right now. Try again in a few minutes, or choose other dates.';
export const CAR_TAKEN_FOR_CUSTOMER = 'Sorry, this car is already booked for these dates. Choose other dates or another car.';
/** "26 Nov 10:00 AM" */
const shortWhen = (date: unknown, time: unknown) => {
  const d = typeof date === 'string' ? new Date(`${date}T00:00:00Z`) : null;
  const day = d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : String(date);
  return `${day} ${String(time ?? '').replace(/^0/, '')}`.trim();
};

/**
 * Booking and vehicle writes shared by the admin and customer APIs.
 *
 * Vehicle status follows the rental lifecycle and is worked out here, never trusted from an app:
 * On Rent while a rental is active, Reserved on the days of a confirmed booking, otherwise Available.
 * Maintenance and Sold are set by staff (Sold only through the sale, and never with open bookings).
 * Overlapping confirmed or active bookings are refused by the database (bookings_no_overlap).
 */
/** What a customer hears when their booking waits for KeyGo to verify their documents (the app shows a "request sent" screen). */
export const DOCS_AWAITING_CUSTOMER = 'Your booking request is saved. KeyGo will check your documents and confirm your booking. We will let you know.';
/** What staff hear when they confirm a paid booking request before checking the payment. */
export const PAYMENT_NOT_VERIFIED = "Please verify the payment for this booking request first: open the customer's Documents page and press Verify payment.";

/**
 * A customer's booking request: the deposit and advance they paid (or say they paid by UPI) before KeyGo confirms.
 * verified: the money is known to have arrived (Razorpay, or staff checked the UPI transaction number).
 */
export interface BookingRequest {
  method: 'UPI' | 'Razorpay' | 'Test';
  ref: string;
  amount: number;
  deposit: number;
  advance: number;
  paidAt: string;
  verified: boolean;
  verifiedBy?: string;
  verifiedAt?: string;
  receipts?: string[];
}

export const requestOf = (details: unknown): BookingRequest | null => {
  const r = obj(obj(details).request);
  return typeof r.method === 'string' ? (r as unknown as BookingRequest) : null;
};

@Injectable()
export class BookingsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Vehicles');
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly commission?: CommissionService,
    @Optional() private readonly marketing?: MarketingService,
  ) {}

  /** Give older cars a fleet code, then keep statuses right as days pass (a booking's pickup day arriving). */
  async onModuleInit() {
    try {
      await this.assignMissingCodes();
      await this.refreshAllStatuses();
    } catch (e) {
      this.log.warn(`Start-up vehicle check failed: ${(e as Error).message}`);
    }
    this.timer = setInterval(() => void this.refreshAllStatuses().catch(() => undefined), 15 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Status from the bookings, unless staff set Maintenance or Sold. */
  async refreshVehicleStatus(vehicleId: string) {
    const v = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { status: true } });
    if (!v || v.status === 'SOLD' || v.status === 'MAINTENANCE') return;
    const open = (await this.listBookings({ vehicleId, status: { in: ['CONFIRMED', 'ACTIVE'] } })) as Json[];
    const today = todayIst();
    const status = open.some((b) => b.status === 'Active')
      ? 'ON_RENT'
      : open.some((b) => b.status === 'Confirmed' && String(b.pickupDate) <= today && String(b.returnDate) >= today)
        ? 'RESERVED'
        : 'AVAILABLE';
    if (status !== v.status) {
      await this.prisma.vehicle.update({ where: { id: vehicleId }, data: { status } });
      this.realtime?.notifyAll('vehicles');
    }
  }

  async refreshAllStatuses() {
    const ids = await this.prisma.vehicle.findMany({ where: { status: { notIn: ['SOLD', 'MAINTENANCE'] } }, select: { id: true } });
    for (const { id } of ids) await this.refreshVehicleStatus(id);
  }

  /** Bookings that still need the car: active, or confirmed and not yet returned. */
  async openBookings(vehicleId: string) {
    const today = todayIst();
    return ((await this.listBookings({ vehicleId, status: { in: ['CONFIRMED', 'ACTIVE'] } })) as Json[]).filter((b) => b.status === 'Active' || String(b.returnDate) >= today);
  }

  private async nextCodeNumber() {
    const rows = await this.prisma.vehicle.findMany({ select: { details: true } });
    return rows.reduce((m, r) => Math.max(m, codeNumber((r.details as Json | null)?.code)), 0) + 1;
  }

  private async assignMissingCodes() {
    const rows = await this.prisma.vehicle.findMany({ orderBy: { createdAt: 'asc' }, select: { id: true, details: true } });
    let next = rows.reduce((m, r) => Math.max(m, codeNumber((r.details as Json | null)?.code)), 0) + 1;
    for (const r of rows) {
      const details = (r.details && typeof r.details === 'object' ? r.details : {}) as Json;
      if (codeNumber(details.code)) continue;
      await this.prisma.vehicle.update({ where: { id: r.id }, data: { details: { ...details, code: vehicleCode(next++) } as Prisma.InputJsonValue } });
    }
  }

  /** The Owner's pricing rules (Settings → Rental pricing), with defaults for anything not set. */
  async pricing(): Promise<PricingRules> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: SETTING_PRICING } });
    return pricingRules(row?.value);
  }

  /** The Owner's booking rules (Settings → Bookings): quote validity and the pickup reminder. */
  async bookingRules(): Promise<BookingRules> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: SETTING_BOOKING_RULES } });
    return bookingRules(row?.value);
  }

  /**
   * Creates a quotation with the next booking ID of the day (KG26112301, KG26112302, …). The IDs are given out one
   * at a time under a database lock, so two staff (or a customer and staff) never get the same number.
   */
  async createBooking(body: Json, opts: { byCustomer?: boolean } = {}) {
    const rules = await this.bookingRules();
    const now = new Date();
    const data = bookingFromApi({ ...body, status: body.status ?? 'Quoted' });
    if (data.status !== 'QUOTED' && data.status !== 'PENDING') throw new BadRequestException('A new booking starts as a quotation. Confirm it next.');
    const vehicle = await this.prisma.vehicle.findUnique({ where: { id: data.vehicleId }, select: { status: true } });
    if (!vehicle) throw new NotFoundException('Vehicle not found.');
    if (vehicle.status === 'SOLD' || vehicle.status === 'MAINTENANCE') throw new BadRequestException('This car is not available for booking.');
    await this.checkBookingPolicies({ customerId: data.customerId, pickupAt: data.pickupAt as Date, purpose: String(data.purpose), byCustomer: !!opts.byCustomer });
    // A customer or partner code: typed for this booking, or the one the customer signed up with
    const referral = this.commission ? await this.commission.forNewBooking(body.referralCode, data.customerId) : {};
    // The advance this car asks for (Settings → Rental pricing), kept with the booking so later rule changes don't move it
    const pricing = await this.pricing();
    const carRates = this.ratesFor(await this.vehicleWithRates(data.vehicleId), pricing);
    const details: Json = { ...obj(data.details), ...referral, quoteValidUntil: quoteValidUntil(now, rules).toISOString(), advancePercent: carRates?.advancePercent ?? pricing.advancePercent };
    delete details.request;
    delete details.referralCode;
    delete details.offerCode;
    delete details.usePoints;
    // An offer or voucher code, or loyalty points: the server re-prices the booking
    const priced = this.marketing
      ? await this.marketing.priceForNewBooking({
          vehicleId: data.vehicleId,
          days: Number(data.days) || 1,
          term: termEnum.fromDb(data.term) as Term,
          manualDiscount: Math.max(0, Number(body.manualDiscount) || 0),
          customerId: data.customerId,
          offerCode: body.offerCode,
          usePoints: body.usePoints,
        })
      : null;
    if (priced) {
      const q = priced.quote;
      Object.assign(data, { baseRatePaise: Math.round(q.ratePerDay * 100), subtotalPaise: Math.round(q.subtotal * 100), discountPaise: Math.round((q.manualDiscount + q.termDiscount) * 100), taxPaise: Math.round(q.tax * 100), totalPaise: Math.round(q.total * 100) });
      Object.assign(details, priced.details, { manualDiscount: priced.manualDiscount });
    }
    const prefix = bookingIdPrefix(now);
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${BOOKING_ID_LOCK}::bigint)::text AS locked`;
      const used = await tx.booking.findMany({ where: { id: { startsWith: prefix } }, select: { id: true } });
      const id = nextBookingId(prefix, used.map((u) => u.id));
      return tx.booking.create({
        data: { ...data, id, details: details as Prisma.InputJsonValue, reminderAt: reminderDueAt(data.pickupAt as Date, rules), reminderSent: false },
      });
    });
    if (priced && this.marketing) await this.marketing.onBookingCreated(saved.id, saved.customerId, priced.details);
    return bookingToApi(saved);
  }

  /**
   * Confirmed or active bookings of a car that overlap the given pickup and return times (date and time). A rental
   * still out after its return time keeps the car until it comes back.
   */
  async findClashes(vehicleId: string, pickupAt: Date, returnAt: Date, exceptBookingId?: string) {
    const rows = await this.prisma.booking.findMany({
      where: { vehicleId, ...(exceptBookingId ? { id: { not: exceptBookingId } } : {}), status: { in: ['CONFIRMED', 'ACTIVE'] }, pickupAt: { lt: returnAt } },
      orderBy: { pickupAt: 'asc' },
    });
    const now = wallNow();
    return rows.filter((b) => {
      const end = b.status === 'ACTIVE' && b.returnAt < now ? new Date(now.getTime() + 60_000) : b.returnAt;
      return end > pickupAt;
    });
  }

  /** Refuses a booking that would hold a car already booked at those times, naming the booking in the way. */
  private async checkClashes(id: string, vehicleId: string, pickupAt: Date, returnAt: Date) {
    const [clash] = await this.findClashes(vehicleId, pickupAt, returnAt, id);
    if (!clash) return;
    const c = bookingToApi(clash);
    throw new ConflictException(
      `This car is already booked at that time: ${c.id} (${c.customerName}) from ${shortWhen(c.pickupDate, c.pickupTime)} to ${shortWhen(c.returnDate, c.returnTime)}. Choose other dates or times, or another car.`
    );
  }

  /** Confirms a quotation (the clash check runs in saveBooking). An expired quotation must be renewed first. */
  /**
   * Confirms a quotation (the clash check runs in saveBooking). An expired quotation must be renewed first.
   * markPaid: also mark the deposit as paid (staff confirming after collecting it; a real online payment). Customers
   * confirming without a real payment (test mode) stay Unpaid, so KeyGo collects at pickup.
   */
  async confirmQuote(id: string, opts: { byCustomer?: boolean; markPaid?: boolean } = {}) {
    const b = await this.checkConfirmable(id, opts);
    // A paid booking request confirms only once its payment is verified (Verify payment, or Razorpay)
    const request = requestOf(b.details);
    if (request && !request.verified) throw new BadRequestException(PAYMENT_NOT_VERIFIED);
    // Confirming never claims a payment: payment status changes only when money is really recorded (receipts)
    const markPaid = opts.markPaid ?? false;
    const saved = await this.patchBooking(id, { status: 'Confirmed', ...(markPaid && b.paymentStatus === 'UNPAID' ? { paymentStatus: 'Deposit paid' } : {}) });
    // The car is now booked: any customer's temporary hold on it for these times ends (their next step is told)
    const ended = await this.prisma.vehicleHold.deleteMany({ where: { vehicleId: b.vehicleId, pickupAt: { lt: b.returnAt }, returnAt: { gt: b.pickupAt } } });
    if (ended.count) this.log.log(`Booking ${id} confirmed: ${ended.count} temporary hold(s) on ${b.vehicleId} ended`);
    // Level 12: the booking confirmation message (set by MessagesService; a failed message never undoes the confirmation)
    if (this.onConfirmed) await this.onConfirmed(id).catch((e: Error) => this.log.warn(`Confirmation message for ${id} failed: ${e.message}`));
    return saved;
  }

  /** Called after a booking is confirmed (MessagesService sends the confirmation by app, WhatsApp and SMS). */
  onConfirmed?: (bookingId: string) => Promise<unknown>;

  /**
   * Everything confirming would check, without changing anything: still a quotation, not expired, the booking
   * policies, the documents (customers) and that the car is still free. Used before taking a payment, so money is
   * never taken for a booking that cannot be confirmed.
   */
  async checkConfirmable(id: string, opts: { byCustomer?: boolean; skipVerifiedDocuments?: boolean } = {}) {
    const b = await this.getBooking(id);
    const paidRequest = !!requestOf(b.details);
    if (b.status !== 'QUOTED' && b.status !== 'PENDING') throw new BadRequestException('Only a quotation can be confirmed.');
    await this.checkBookingPolicies({ customerId: b.customerId, pickupAt: b.pickupAt, purpose: b.purpose, byCustomer: false });
    if (opts.byCustomer) await this.checkCustomerDocuments(b.customerId);
    const until = obj(b.details).quoteValidUntil;
    // A booking request the customer has already paid for never expires while KeyGo checks it
    if (!paidRequest && typeof until === 'string' && new Date(until) < new Date()) {
      const when = new Date(until).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      throw new BadRequestException(`Quotation ${id} expired on ${when}. Renew it to confirm.`);
    }
    // Customers get a private message here; staff get the one naming the booking in the way (from saveBooking)
    if (opts.byCustomer) {
      const block = await this.customerBlock(b.vehicleId, b.pickupAt, b.returnAt, b.customerId, id);
      if (block === 'held') throw new ConflictException(CAR_HELD);
      if (block) throw new ConflictException(CAR_TAKEN_FOR_CUSTOMER);
    } else {
      // Staff may go ahead over a customer's temporary hold (it ends), but not over another customer's paid request
      const [paid] = await this.paidRequestsOverlapping(b.vehicleId, b.pickupAt, b.returnAt, id);
      if (paid) {
        throw new ConflictException(
          `${paid.customerName} has paid a booking request for this car at that time (${paid.id}). Decline that request first, or choose another car or dates.`
        );
      }
    }
    // Last: verified documents (so an expired quote or a taken car is reported first, not "request saved")
    if (!opts.skipVerifiedDocuments) await this.checkVerifiedDocuments(b.customerId, !!opts.byCustomer);
    return b;
  }

  // ---------------------------------------------------------------- one car, one customer (holds and requests)

  /**
   * Runs fn while holding the car lock, so deciding who gets a car (holds, booking requests, confirming) happens one
   * at a time across all servers. fn must not take the car lock again.
   */
  async underCarLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(${CAR_LOCK}::bigint)::text AS locked`;
        return fn();
      },
      { maxWait: 30_000, timeout: 60_000 },
    );
  }

  /** Other bookings of this car with a paid booking request overlapping the times (they keep the car until decided). */
  async paidRequestsOverlapping(vehicleId: string, from: Date, to: Date, exceptBookingId?: string) {
    const rows = await this.prisma.booking.findMany({
      where: { vehicleId, status: { in: ['QUOTED', 'PENDING'] }, ...(exceptBookingId ? { id: { not: exceptBookingId } } : {}), pickupAt: { lt: to }, returnAt: { gt: from } },
    });
    return rows.filter((r) => requestOf(r.details));
  }

  /** Customers' temporary holds on this car overlapping the times that have not run out (except one customer's own). */
  async activeHolds(vehicleId: string, from: Date, to: Date, exceptCustomerId?: string | null) {
    return this.prisma.vehicleHold.findMany({
      where: { vehicleId, expiresAt: { gt: new Date() }, pickupAt: { lt: to }, returnAt: { gt: from }, ...(exceptCustomerId ? { customerId: { not: exceptCustomerId } } : {}) },
      orderBy: { expiresAt: 'desc' },
    });
  }

  /**
   * Why a customer cannot have this car for these times, or null when it is free for them: booked (confirmed or on
   * rent), requested (another booking request paid for), held (another customer is booking it right now).
   */
  async customerBlock(vehicleId: string, from: Date, to: Date, customerId: string | null, exceptBookingId?: string): Promise<'booked' | 'requested' | 'held' | null> {
    if ((await this.findClashes(vehicleId, from, to, exceptBookingId)).length) return 'booked';
    if ((await this.paidRequestsOverlapping(vehicleId, from, to, exceptBookingId)).length) return 'requested';
    if ((await this.activeHolds(vehicleId, from, to, customerId)).length) return 'held';
    return null;
  }

  /**
   * The cars a customer sees as one: the same model name and daily price, not sold or in maintenance. Each is its own
   * vehicle (own ID and number plate). The car asked for comes first.
   */
  async unitsLike(vehicleId: string): Promise<string[]> {
    const rules = await this.pricing();
    const all = (await this.prisma.vehicle.findMany({ include: { rates: true } })).map((v) => vehicleToApi(v, rules));
    const asked = all.find((v) => v.id === vehicleId);
    if (!asked) throw new NotFoundException('Vehicle not found.');
    const key = (v: Json) => `${String(v.name ?? '').trim().toLowerCase()}|${Number(v.pricePerDay) || 0}`;
    const usable = (v: Json) => v.status !== 'Sold' && v.status !== 'Maintenance';
    const same = all.filter((v) => key(v) === key(asked) && usable(v)).map((v) => String(v.id));
    return [...same.filter((id) => id === vehicleId), ...same.filter((id) => id !== vehicleId).sort()];
  }

  /**
   * After staff verify a customer's documents or face check: their booking requests whose payment is already verified
   * (paid by Razorpay, or no-payment test mode) confirm by themselves. Anything still missing simply leaves them waiting.
   */
  async confirmReadyRequests(customerId: string) {
    return this.underCarLock(() => this.confirmReadyRequestsLocked(customerId));
  }

  private async confirmReadyRequestsLocked(customerId: string) {
    const rows = await this.prisma.booking.findMany({ where: { customerId, status: { in: ['QUOTED', 'PENDING'] } } });
    for (const r of rows) {
      const request = requestOf(r.details);
      if (!request?.verified) continue;
      try {
        await this.confirmQuote(r.id, { markPaid: request.method !== 'Test' });
        this.log.log(`Booking request ${r.id} confirmed after its documents were verified`);
      } catch (e) {
        this.log.log(`Booking request ${r.id} still waiting: ${(e as Error).message}`);
      }
    }
    if (rows.length) this.realtime?.notifyStaff('bookings', 'vehicles');
  }

  /** Settings → Booking policies, read as numbers and switches (defaults when never saved). */
  async bookingPolicies() {
    const row = await this.prisma.appSetting.findUnique({ where: { key: 'settings.policies' } });
    const s = obj(row?.value);
    const n = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : fallback);
    const yes = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
    return {
      minDriverAge: n(s.minDriverAge, 21),
      minAdvanceHours: n(s.minAdvanceHours, 4),
      requireLicence: yes(s.requireLicence, true),
      requireAadhaar: yes(s.requireAadhaar, true),
      allowOutstation: yes(s.allowOutstation, true),
      requireFaceCheck: yes(s.requireFaceCheck, false),
      /** Late return: minutes allowed before it counts, and the fee for each hour (or part) after that. */
      lateGraceMinutes: Math.max(0, n(s.lateGraceMinutes, 30)),
      lateFeePerHour: Math.max(0, n(s.lateFeePerHour, 250)),
      /** Km included per rental day (0 = no limit) and the charge for each km over it. */
      kmLimitPerDay: Math.max(0, n(s.kmLimitPerDay, 250)),
      extraKmCharge: Math.max(0, n(s.extraKmCharge, 12)),
    };
  }

  /**
   * The booking policies a new booking must meet. Everyone: minimum driver age (from the date of birth on file) and
   * whether outstation trips are allowed. Customers booking in the app also need the minimum notice before pickup
   * (staff can still book a walk-in for right now).
   */
  async checkBookingPolicies(input: { customerId?: string | null; pickupAt: Date; purpose: string; byCustomer: boolean }) {
    const p = await this.bookingPolicies();
    if (!p.allowOutstation && input.purpose === 'OUTSTATION') throw new BadRequestException('Outstation trips are not offered right now. Choose another purpose.');
    if (input.byCustomer && p.minAdvanceHours > 0) {
      const earliest = new Date(wallNow().getTime() + p.minAdvanceHours * 3600_000);
      if (input.pickupAt < earliest) {
        throw new BadRequestException(`Please book at least ${p.minAdvanceHours} hour${p.minAdvanceHours === 1 ? '' : 's'} before pickup. Choose a later pickup time, or call KeyGo.`);
      }
    }
    if (input.customerId && p.minDriverAge > 0) {
      const c = await this.prisma.customer.findUnique({ where: { id: input.customerId }, select: { dob: true } });
      if (c?.dob) {
        const pick = input.pickupAt.toISOString().slice(0, 10);
        const dob = isoDate(c.dob);
        let age = Number(pick.slice(0, 4)) - Number(dob.slice(0, 4));
        if (pick.slice(5) < dob.slice(5)) age--;
        if (age < p.minDriverAge) throw new BadRequestException(`The driver must be at least ${p.minDriverAge} years old on the pickup day.`);
      }
    }
  }

  /** Before a customer confirms in the app: the licence and the ID card must be uploaded (and not rejected), if required. */
  private async checkCustomerDocuments(customerId: string | null) {
    if (!customerId) return;
    const p = await this.bookingPolicies();
    if (!p.requireLicence && !p.requireAadhaar) return;
    const docs = await this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: customerId }, select: { kind: true, status: true } });
    const ok = (kind: string) => docs.some((d) => d.kind === kind && d.status !== 'REJECTED');
    const missing = [p.requireLicence && !ok('dl_front') ? 'driving licence' : '', p.requireAadhaar && !ok('id_front') ? 'Aadhaar' : ''].filter(Boolean);
    if (missing.length) throw new BadRequestException(`Upload your ${missing.join(' and ')} before confirming (Profile → Identity Verification).`);
  }

  /**
   * Before staff confirm: the documents Settings → Booking policies requires (licence, ID card, face check) must be
   * verified by KeyGo, not only uploaded. A walk-in without a customer record has no documents, so it waits too.
   * Customers (app) get the same rule: their booking stays a request until KeyGo has checked the documents.
   */
  private async checkVerifiedDocuments(customerId: string | null, byCustomer = false) {
    const p = await this.bookingPolicies();
    if (!p.requireLicence && !p.requireAadhaar && !p.requireFaceCheck) return;
    const ask = 'Please verify all customer documents before confirming the booking.';
    if (!customerId) throw new BadRequestException(`${ask} Add this walk-in as a customer and verify their documents first.`);
    const docs = await this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: customerId }, select: { kind: true, status: true } });
    const verified = (kind: string) => docs.some((d) => d.kind === kind && d.status === 'VERIFIED');
    const customer = p.requireFaceCheck ? await this.prisma.customer.findUnique({ where: { id: customerId }, select: { faceVerification: true } }) : null;
    const missing = [
      p.requireLicence && !verified('dl_front') ? 'driving licence' : '',
      p.requireAadhaar && !verified('id_front') ? 'Aadhaar' : '',
      p.requireFaceCheck && customer?.faceVerification !== 'VERIFIED' ? 'face check' : '',
    ].filter(Boolean);
    if (!missing.length) return;
    if (byCustomer) throw new BadRequestException(DOCS_AWAITING_CUSTOMER);
    throw new BadRequestException(`${ask} Still to verify: ${missing.join(', ')}.`);
  }

  /** Bookings staff may still cancel or move: quotations and confirmed bookings whose rental has not started. */
  private notStarted(status: string) {
    return status === 'QUOTED' || status === 'PENDING' || status === 'CONFIRMED';
  }

  /** Staff cancel a quotation or a confirmed booking before pickup, giving a reason. The car is released. */
  async cancelByStaff(id: string, reason: unknown, by: string) {
    const b = await this.getBooking(id);
    if (!this.notStarted(b.status)) {
      throw new BadRequestException(
        b.status === 'ACTIVE' ? 'This rental has already started. Complete it (return the car) instead of cancelling.' : 'This booking is already closed.'
      );
    }
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < 3) throw new BadRequestException('Give a reason for cancelling (the customer sees it).');
    return this.patchBooking(id, { status: 'Cancelled', cancelReason: why.slice(0, 300), cancelledBy: by, cancelledOn: new Date().toISOString() });
  }

  /**
   * Staff move a booking that has not started to new pickup and return times. The price is worked out again for the
   * new length (same car, term and manual discount); the clash check, the driver rules and the reminder reset all run
   * in saveBooking.
   */
  async reschedule(id: string, body: Json, by: string) {
    const b = await this.getBooking(id);
    if (!this.notStarted(b.status)) throw new BadRequestException('Dates can only be changed before the rental starts.');
    const { pickupDate, returnDate } = body;
    const pickupTime = String(body.pickupTime ?? '');
    const returnTime = String(body.returnTime ?? '');
    if (!isIsoDate(pickupDate) || !isIsoDate(returnDate)) throw new BadRequestException('Choose valid pickup and return dates.');
    if (pickupDate < todayIst()) throw new BadRequestException('The pickup date cannot be in the past.');
    const days = Math.max(1, daysBetween(pickupDate, returnDate) || 1);
    if (returnDate <= pickupDate) throw new BadRequestException('The return date must be after the pickup date.');
    const current = bookingToApi(b);
    const vehicle = await this.vehicleWithRates(b.vehicleId);
    const rules = await this.pricing();
    const rates = this.ratesFor(vehicle, rules);
    if (!rates) throw new BadRequestException('This car has no price yet.');
    const term = (['Daily', 'Weekly', 'Monthly'].includes(String(current.term)) ? current.term : 'Daily') as Term;
    const manual = Math.max(0, Number(current.manualDiscount) || 0);
    const q = computeQuote(rates, days, term, manual, rules.taxRate);
    const was = `${current.pickupDate} ${current.pickupTime} → ${current.returnDate} ${current.returnTime}`;
    return this.patchBooking(id, {
      pickupDate,
      pickupTime,
      returnDate,
      returnTime,
      days,
      baseRatePerDay: q.ratePerDay,
      subtotal: q.subtotal,
      discount: q.manualDiscount + q.termDiscount,
      tax: q.tax,
      totalAmount: q.total,
      depositAmount: q.deposit,
      datesChanged: { on: new Date().toISOString(), by, was, wasTotal: current.totalAmount },
    });
  }

  /** Gives a quotation a fresh validity period (same price). */
  async renewQuote(id: string) {
    const b = await this.getBooking(id);
    if (b.status !== 'QUOTED' && b.status !== 'PENDING') throw new BadRequestException('Only a quotation can be renewed.');
    const rules = await this.bookingRules();
    const now = new Date();
    return this.setServerDetails(id, { quoteValidUntil: quoteValidUntil(now, rules).toISOString(), quoteRenewedAt: now.toISOString() });
  }

  /** Writes details only the server keeps (quote sent, reminder log) without touching the rest of the booking. */
  async setServerDetails(id: string, patch: Json, extra: Prisma.BookingUpdateInput = {}) {
    const b = await this.getBooking(id);
    const saved = await this.prisma.booking.update({ where: { id }, data: { ...extra, details: { ...obj(b.details), ...patch } as Prisma.InputJsonValue } });
    return bookingToApi(saved);
  }

  /** The prices a car is offered at under the given rules. */
  ratesFor(v: Awaited<ReturnType<BookingsService['vehicleWithRates']>>, rules: PricingRules) {
    return vehicleToApi(v, rules).rates as import('./pricing').Rates | undefined;
  }

  async vehicleWithRates(id: string) {
    const v = await this.prisma.vehicle.findUnique({ where: { id }, include: { rates: true } });
    if (!v) throw new NotFoundException('Vehicle not found.');
    return v;
  }

  async listVehicles(where: Prisma.VehicleWhereInput = {}) {
    const rows = await this.prisma.vehicle.findMany({ where, include: { rates: true }, orderBy: { createdAt: 'asc' } });
    const rules = await this.pricing();
    return rows.map((v) => vehicleToApi(v, rules));
  }

  /** Creates or replaces a vehicle; a changed price is stored as a new rate row dated today. */
  async saveVehicle(id: string, body: Json) {
    const existing = await this.prisma.vehicle.findUnique({ where: { id }, include: { rates: true } });
    const before = existing ? (vehicleToApi(existing) as Json) : null;

    // Number plate: checked and written in the standard form when it is new or changed
    if (!before || String(body.vehicleNumber ?? '').replace(/\s+/g, '').toUpperCase() !== String(before.vehicleNumber).replace(/\s+/g, '').toUpperCase()) {
      body = { ...body, vehicleNumber: normaliseRegistration(body.vehicleNumber) };
    }
    // The odometer only goes up
    if (before && Number(body.odometerKm ?? before.odometerKm) < Number(before.odometerKm)) {
      throw new BadRequestException(`The odometer cannot go down: it already reads ${Number(before.odometerKm).toLocaleString('en-IN')} km.`);
    }
    // Staff may set Maintenance or Sold; every other status follows the bookings
    const wanted = String(body.status ?? before?.status ?? 'Available');
    const open = existing ? await this.openBookings(id) : [];
    if (wanted === 'Sold' && before?.status !== 'Sold' && open.length) {
      throw new ConflictException(`This car has ${open.length} upcoming or active booking(s). Cancel or move them before selling it.`);
    }
    if (wanted === 'Maintenance' && before?.status !== 'Maintenance' && open.some((b) => b.status === 'Active')) {
      throw new ConflictException('This car is out on rent. Put it in maintenance after it is returned.');
    }
    body = { ...body, status: wanted === 'Sold' || wanted === 'Maintenance' ? wanted : (before && before.status !== 'Sold' && before.status !== 'Maintenance' ? before.status : 'Available') };
    // The FASTag balance is kept by the server (tolls and recharges); an app's copy of the car cannot change it
    if (before) {
      body = { ...body, fastagBalance: before.fastagBalance ?? 0, fastagLowAlerted: before.fastagLowAlerted, fastagBalanceLog: before.fastagBalanceLog };
    }
    // When the fuel level was really read belongs to the server: kept from the stored car, set now if staff change the level
    {
      const { fuelCheckedAt: _sentFuel, ...rest } = body;
      const keptFuel = (existing?.details as Json | null)?.fuelCheckedAt;
      const fuelChanged = !!before && body.fuelLevelPercent !== undefined && Number(body.fuelLevelPercent) !== Number(before.fuelLevelPercent);
      body = fuelChanged ? { ...rest, fuelCheckedAt: new Date().toISOString() } : typeof keptFuel === 'string' ? { ...rest, fuelCheckedAt: keptFuel } : rest;
    }
    // The QR document pass code belongs to the server (made and replaced only by its own route)
    {
      const { docsToken: _sent, ...rest } = body;
      const kept = (existing?.details as Json | null)?.docsToken;
      body = typeof kept === 'string' ? { ...rest, docsToken: kept } : rest;
    }
    // The fleet code is given by the server and never changes
    body = { ...body, code: before?.code ?? vehicleCode(await this.nextCodeNumber()) };

    const { data, rates } = vehicleFromApi(body, ratesToApi(existing ? currentRate(existing.rates) : undefined));
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.vehicle.upsert({ where: { id }, create: { ...data, id }, update: data });
        if (rates) {
          const validFrom = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
          const row = {
            dailyPaise: Math.round(rates.daily * 100),
            weeklyPaise: Math.round(rates.weekly * 100),
            monthlyPaise: Math.round(rates.monthly * 100),
            depositPaise: Math.round(rates.deposit * 100),
            driverPerDayPaise: Math.round(rates.driverPerDay * 100),
          };
          await tx.vehicleRate.upsert({
            where: { vehicleId_validFrom: { vehicleId: id, validFrom } },
            create: { ...row, vehicleId: id, validFrom },
            update: row,
          });
        }
      });
    } catch (e) {
      rethrowDbError(e, { registration_no: 'vehicle number' });
    }
    await this.refreshVehicleStatus(id);
    return vehicleToApi(await this.vehicleWithRates(id), await this.pricing());
  }

  async listBookings(where: Prisma.BookingWhereInput = {}) {
    const rows = await this.prisma.booking.findMany({ where, orderBy: { createdAt: 'desc' } });
    return rows.map(bookingToApi);
  }

  async getBooking(id: string) {
    const b = await this.prisma.booking.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Booking not found.');
    return b;
  }

  /** Creates or replaces a booking. Overlapping confirmed/active bookings are rejected with 409. */
  async saveBooking(id: string, bodyIn: Json) {
    const body = await this.keepExtensions(id, bodyIn);
    const data = bookingFromApi(body);
    await this.checkDriver(id, data);
    const previous = await this.prisma.booking.findUnique({
      where: { id },
      select: {
        vehicleId: true,
        status: true,
        pickupAt: true,
        returnAt: true,
        reminderSent: true,
        details: true,
        startOdometerKm: true,
        endOdometerKm: true,
        damageChargesPaise: true,
        fuelChargesPaise: true,
        tollChargesPaise: true,
        fineChargesPaise: true,
        completedAt: true,
      },
    });
    // Handing over (Active) and closing (Completed) happen only through the inspection and close steps on the server.
    // An older copy of a booking sent by an app keeps the server's status, readings and charges.
    if (previous?.status === 'ACTIVE' || previous?.status === 'COMPLETED') {
      if (data.status !== previous.status) data.status = previous.status;
      data.startOdometerKm = previous.startOdometerKm;
      data.endOdometerKm = previous.endOdometerKm;
      data.damageChargesPaise = previous.damageChargesPaise;
      data.fuelChargesPaise = previous.fuelChargesPaise;
      if (previous.status === 'COMPLETED') {
        data.tollChargesPaise = previous.tollChargesPaise;
        data.fineChargesPaise = previous.fineChargesPaise;
        data.completedAt = previous.completedAt;
      }
    }
    if (data.status === 'ACTIVE' && previous?.status !== 'ACTIVE') throw new BadRequestException('Hand over the car with the pickup inspection.');
    if (data.status === 'COMPLETED' && previous?.status !== 'COMPLETED') throw new BadRequestException('Only a rental in progress can be closed, after the return inspection.');
    const pickupAt = data.pickupAt as Date;
    const returnAt = data.returnAt as Date;
    // Date and time clash check before a booking starts holding the car (or moves while holding it)
    const holds = (st: unknown) => st === 'CONFIRMED' || st === 'ACTIVE';
    const moved =
      !previous ||
      !holds(previous.status) ||
      previous.vehicleId !== data.vehicleId ||
      previous.pickupAt.getTime() !== pickupAt.getTime() ||
      previous.returnAt.getTime() !== returnAt.getTime();
    if (holds(data.status) && moved) await this.checkClashes(id, data.vehicleId, pickupAt, returnAt);
    // The reminder belongs to the server: when it is due follows the pickup time, and "sent" resets if pickup moves
    const rules = await this.bookingRules();
    const pickupMoved = !previous || previous.pickupAt.getTime() !== pickupAt.getTime();
    data.reminderAt = reminderDueAt(pickupAt, rules);
    data.reminderSent = previous && !pickupMoved ? previous.reminderSent : false;
    const prevDetails = obj(previous?.details);
    const details = { ...obj(data.details) };
    for (const k of SERVER_DETAILS) {
      if (k in prevDetails) details[k] = prevDetails[k];
      else if (previous) delete details[k];
    }
    if (pickupMoved && previous) delete details.reminderLog;
    data.details = details as Prisma.InputJsonValue;
    try {
      const saved = await this.prisma.booking.upsert({ where: { id }, create: { ...data, id }, update: data });
      // A cancelled booking gives back the points and voucher it used
      if (previous && previous.status !== 'CANCELLED' && saved.status === 'CANCELLED' && this.marketing) await this.marketing.onBookingCancelled(id).catch(() => undefined);
      // The car (and the previous car, if the booking moved) follows the booking
      await this.refreshVehicleStatus(saved.vehicleId);
      if (previous && previous.vehicleId !== saved.vehicleId) await this.refreshVehicleStatus(previous.vehicleId);
      return bookingToApi(saved);
    } catch (e) {
      rethrowDbError(e);
    }
  }

  /**
   * A driver on a confirmed or active booking must be free for those dates, not on leave, and hold a licence
   * valid until the trip ends. Checked when the driver, the dates or the status change.
   */
  private async checkDriver(id: string, input: { pickupAt: Date | string; returnAt: Date | string; status?: unknown; details?: unknown }) {
    const data = { ...input, pickupAt: new Date(input.pickupAt), returnAt: new Date(input.returnAt) };
    const holds = (st: unknown) => st === 'CONFIRMED' || st === 'ACTIVE';
    const driverOf = (details: unknown) => (details && typeof details === 'object' ? ((details as Json).driverId as string | undefined) : undefined);
    const driverId = driverOf(data.details);
    if (!driverId || !holds(data.status)) return;
    const prev = await this.prisma.booking.findUnique({ where: { id }, select: { pickupAt: true, returnAt: true, status: true, details: true } });
    if (prev && holds(prev.status) && driverOf(prev.details) === driverId && prev.pickupAt.getTime() === data.pickupAt.getTime() && prev.returnAt.getTime() === data.returnAt.getTime()) return;

    const rec = await this.prisma.appRecord.findUnique({ where: { collection_id: { collection: 'drivers', id: driverId } } });
    if (!rec) throw new BadRequestException('The chosen driver does not exist.');
    const d = rec.data as Json;
    const name = String(d.name ?? 'This driver');
    const from = isoDate(data.pickupAt);
    const to = isoDate(data.returnAt);
    const expiry = d.licenseExpiry;
    if (isIsoDate(expiry) && expiry < to) throw new ConflictException(`${name}'s driving licence ${expiry < todayIst() ? 'has expired' : `expires on ${expiry}, before this trip ends`}. Choose another driver.`);
    const leave = (Array.isArray(d.leaves) ? (d.leaves as Json[]) : []).find((l) => isIsoDate(l.from) && isIsoDate(l.to) && (l.from as string) <= to && (l.to as string) >= from);
    if (leave) throw new ConflictException(`${name} is on leave from ${leave.from} to ${leave.to}. Choose another driver.`);
    const clash = await this.prisma.booking.findFirst({
      where: { id: { not: id }, status: { in: ['CONFIRMED', 'ACTIVE'] }, pickupAt: { lt: data.returnAt }, returnAt: { gt: data.pickupAt }, details: { path: ['driverId'], equals: driverId } },
      select: { id: true },
    });
    if (clash) throw new ConflictException(`${name} is already driving booking ${clash.id} at that time. Choose another driver.`);
  }

  /**
   * Extensions are changed only through their own routes. A screen saving an older copy of the booking (made
   * before an extension) must not undo it: keep the stored return time, money and extensions.
   */
  private async keepExtensions(id: string, body: Json): Promise<Json> {
    const prev = await this.prisma.booking.findUnique({ where: { id } });
    if (!prev) return body;
    const stored = bookingToApi(prev);
    const count = (b: Json) => (Array.isArray(b.extensions) ? b.extensions.length : 0);
    if (count(stored) <= count(body)) return body;
    const keep = ['returnDate', 'returnTime', 'days', 'subtotal', 'tax', 'totalAmount', 'extensions', 'extraHours', 'extensionCharges'];
    return { ...body, ...Object.fromEntries(keep.filter((k) => k in stored).map((k) => [k, stored[k]])) };
  }

  /** The next confirmed or active booking of a car that is still running or starts after the given time. */
  nextBookingOfVehicle(vehicleId: string, exceptBookingId: string, from: Date) {
    return this.prisma.booking.findFirst({
      where: { vehicleId, id: { not: exceptBookingId }, status: { in: ['CONFIRMED', 'ACTIVE'] }, returnAt: { gt: from } },
      orderBy: { pickupAt: 'asc' },
      select: { id: true, pickupAt: true },
    });
  }

  /** Applies changes to a stored booking (columns and display fields) and saves it through the same rules. */
  async patchBooking(id: string, patch: Json) {
    const current = bookingToApi(await this.getBooking(id));
    return this.saveBooking(id, { ...current, ...patch });
  }

  async setVehicleStatus(vehicleId: string, status: Prisma.VehicleUpdateInput['status']) {
    await this.prisma.vehicle.update({ where: { id: vehicleId }, data: { status } });
  }

  /** True when another confirmed or active booking still holds the vehicle. */
  async vehicleHeldElsewhere(vehicleId: string, exceptBookingId: string) {
    return (await this.prisma.booking.count({ where: { vehicleId, id: { not: exceptBookingId }, status: { in: ['CONFIRMED', 'ACTIVE'] } } })) > 0;
  }
}
