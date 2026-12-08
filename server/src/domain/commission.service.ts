import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Booking } from '@prisma/client';
import { todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { pricingRules, SETTING_PRICING } from './catalog';
import { FINANCE_BOOK_KEY } from './finance-book';
import type { Json } from './mappers';
import { StoreService } from './store.service';

export const SETTING_COMMISSION_RULES = 'marketing.commissionRules';
const PARTNER_CODES = 'commissions';
const VEHICLE_RATES = 'marketing.customerVehicleRates';
const PAYOUTS = 'commissionPayouts';

/**
 * Which amount the percentage is applied to:
 * - net (agreed default): the rent after discounts, before GST (extensions included; never the deposit, tolls, fuel,
 *   fines or damage charges);
 * - discounted_net: the same (kept for older settings);
 * - gross: the rent including GST.
 */
export type CommissionBasis = 'net' | 'discounted_net' | 'gross';
export interface CommissionRules {
  basis: CommissionBasis;
  /** completed: when the rental is closed and its rent received (agreed default); confirmed_and_completed: from confirmation. */
  earnOn: 'completed' | 'confirmed_and_completed';
  defaultPercent: number;
}

export interface Referral {
  code: string;
  kind: 'customer' | 'partner';
  ownerName: string;
  ownerCustomerId?: string;
  /** How the code got on the booking: typed for this booking, or from the customer's sign-up referral. */
  source: 'booking' | 'sign-up';
}

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const normalise = (code: unknown) => (typeof code === 'string' ? code.trim().toUpperCase().replace(/\s+/g, '') : '');
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/**
 * Level 11 customer codes and commission on the server. A code is a customer's own code (KG1001…) or a partner code
 * (e.g. CORP-ACME). It can be given at sign-up (the customer is then "referred by" it) or on a booking. The commission
 * is worked out here from Settings: percentage (per partner code, per customer and car, or the default) × the agreed
 * amount, once the rental is closed and its rent received; payouts are recorded once in Billing as Commission.
 */
@Injectable()
export class CommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
  ) {}

  async rules(): Promise<CommissionRules> {
    const r = obj(await this.store.setting<Json>(SETTING_COMMISSION_RULES, {}));
    const basis = ['net', 'discounted_net', 'gross'].includes(String(r.basis)) ? (r.basis as CommissionBasis) : 'net';
    const pct = Number(r.defaultPercent);
    return { basis, earnOn: r.earnOn === 'confirmed_and_completed' ? 'confirmed_and_completed' : 'completed', defaultPercent: Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : 5 };
  }

  /** The owner of a code: a partner code (Marketing → Customer commission) or a customer's own code. */
  async lookup(codeIn: unknown) {
    const code = normalise(codeIn);
    if (!code) return null;
    const partner = (await this.store.list(PARTNER_CODES)).find((c) => normalise(c.code) === code);
    if (partner) return { code, kind: 'partner' as const, ownerName: String(partner.ownerName ?? code), active: partner.active !== false, partner };
    const customer = await this.prisma.customer.findUnique({ where: { customerCode: code }, select: { id: true, firstName: true, lastName: true } });
    if (customer) return { code, kind: 'customer' as const, ownerName: `${customer.firstName} ${customer.lastName}`.trim(), ownerCustomerId: customer.id, active: true };
    return null;
  }

  /** Checks a code someone typed (at sign-up or on a booking). Throws a clear message when it cannot be used. */
  async validate(codeIn: unknown, forCustomerId?: string | null): Promise<Omit<Referral, 'source'> | null> {
    if (codeIn === undefined || codeIn === null || codeIn === '') return null;
    const found = await this.lookup(codeIn);
    if (!found) throw new BadRequestException(`Code ${normalise(codeIn)} was not found. Check it and try again.`);
    if (!found.active) throw new BadRequestException(`Code ${found.code} is no longer active.`);
    if (found.kind === 'customer' && forCustomerId && found.ownerCustomerId === forCustomerId) throw new BadRequestException("You can't use your own code.");
    return { code: found.code, kind: found.kind, ownerName: found.ownerName, ownerCustomerId: found.kind === 'customer' ? found.ownerCustomerId : undefined };
  }

  /**
   * The referral for a new booking: the code typed for it, otherwise the code the customer signed up with.
   * Returns the booking details to store (or nothing).
   */
  async forNewBooking(codeIn: unknown, customerId?: string | null): Promise<Json> {
    const typed = await this.validate(codeIn, customerId);
    if (typed) return { referral: { ...typed, source: 'booking' } satisfies Referral };
    if (!customerId) return {};
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { details: true } });
    const signedUpWith = obj(c?.details).referredBy;
    if (!signedUpWith) return {};
    const ref = await this.validate(signedUpWith, customerId).catch(() => null);
    return ref ? { referral: { ...ref, source: 'sign-up' } satisfies Referral } : {};
  }

  // ---------------------------------------------------------------- what is earned

  private async taxRate() {
    const rules = pricingRules(await this.store.setting<unknown>(SETTING_PRICING, null));
    return Number(rules.taxRate) || 0.18;
  }

  /** The percentage for a booking: the partner code's own, a customer-and-car agreement, or the default. */
  private percentFor(ref: Referral, vehicleId: string, partners: Json[], vehicleRates: Json[], rules: CommissionRules) {
    if (ref.kind === 'partner') {
      const p = partners.find((x) => normalise(x.code) === ref.code);
      const cars = Array.isArray(p?.vehicleIds) ? (p!.vehicleIds as string[]) : [];
      if (cars.length && !cars.includes(vehicleId)) return { percent: 0, note: 'Car not covered by this code' };
      const pct = Number(p?.commissionPercent);
      return { percent: Number.isFinite(pct) && pct >= 0 ? pct : rules.defaultPercent, note: '' };
    }
    const agreed = vehicleRates.find((r) => r.customerId === ref.ownerCustomerId && r.vehicleId === vehicleId);
    const pct = Number(agreed?.percent);
    return agreed && Number.isFinite(pct) ? { percent: pct, note: 'Agreed rate for this car' } : { percent: rules.defaultPercent, note: '' };
  }

  /** Every booking with a code, with its commission and where it stands. */
  async list() {
    const [rules, taxRate, partners, vehicleRatesRaw, book] = await Promise.all([
      this.rules(),
      this.taxRate(),
      this.store.list(PARTNER_CODES),
      this.store.setting<Json[]>(VEHICLE_RATES, []),
      this.store.setting<Json>(FINANCE_BOOK_KEY, {}),
    ]);
    const vehicleRates = Array.isArray(vehicleRatesRaw) ? vehicleRatesRaw : [];
    const payments = ((obj(book).payments as Json[]) ?? []).filter((p) => p.status === 'Received');
    const rows = await this.prisma.booking.findMany({ orderBy: { createdAt: 'desc' } });
    return {
      rules,
      rows: rows
        .filter((b) => obj(obj(b.details).referral).code)
        .map((b) => this.row(b, rules, taxRate, partners, vehicleRates, payments)),
    };
  }

  private row(b: Booking, rules: CommissionRules, taxRate: number, partners: Json[], vehicleRates: Json[], payments: Json[]) {
    const d = obj(b.details);
    const ref = obj(d.referral) as unknown as Referral;
    const total = b.totalPaise / 100;
    const net = Math.round(total / (1 + taxRate));
    const base = rules.basis === 'gross' ? Math.round(total) : net;
    const { percent, note } = this.percentFor(ref, b.vehicleId, partners, vehicleRates, rules);
    const commission = Math.round((base * percent) / 100);
    const rentReceived = payments.filter((p) => p.bookingId === b.id && p.stage !== 'deposit' && p.stage !== 'charges').reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const rentPaid = rentReceived >= total || b.paymentStatus === 'PAID' || b.paymentStatus === 'REFUNDED';
    const paid = obj(d.commissionPaid);
    let state: 'Paid' | 'Earned' | 'Waiting for rent' | 'Not closed yet' | 'Cancelled' | 'No commission';
    if (paid.ref) state = 'Paid';
    else if (b.status === 'CANCELLED') state = 'Cancelled';
    else if (commission <= 0) state = 'No commission';
    else if (rules.earnOn === 'confirmed_and_completed') state = ['CONFIRMED', 'ACTIVE', 'COMPLETED'].includes(b.status) ? 'Earned' : 'Not closed yet';
    else state = b.status !== 'COMPLETED' ? 'Not closed yet' : rentPaid ? 'Earned' : 'Waiting for rent';
    return {
      bookingId: b.id,
      code: ref.code,
      kind: ref.kind,
      ownerName: ref.ownerName,
      ownerCustomerId: ref.ownerCustomerId,
      source: ref.source,
      customerName: b.customerName,
      customerId: b.customerId ?? undefined,
      vehicleId: b.vehicleId,
      vehicleName: String(d.vehicleName ?? ''),
      status: b.status,
      completedAt: b.completedAt ? b.completedAt.toISOString().slice(0, 10) : undefined,
      rentTotal: total,
      base,
      percent,
      note,
      commission,
      state,
      paidRef: paid.ref ? String(paid.ref) : undefined,
    };
  }

  /** Pays every earned, unpaid commission of one code: one payout, recorded once in Billing as Commission. */
  async pay(codeIn: unknown, body: Json, by: string) {
    const code = normalise(codeIn);
    const method = typeof body.method === 'string' && body.method.trim() ? body.method.trim().slice(0, 30) : 'Bank transfer';
    const reference = typeof body.reference === 'string' ? body.reference.trim().slice(0, 60) : '';
    if (reference.length < 4) throw new BadRequestException('Enter the payment reference (UPI, bank or cash receipt number).');
    const { rows } = await this.list();
    const earned = rows.filter((r) => r.code === code && r.state === 'Earned');
    if (!earned.length) throw new NotFoundException(`Nothing earned and unpaid for ${code}.`);
    const amount = earned.reduce((s, r) => s + r.commission, 0);
    const id = `CPO-${Date.now().toString(36).toUpperCase()}`;
    const date = todayIst();
    for (const r of earned) {
      const b = await this.prisma.booking.findUnique({ where: { id: r.bookingId } });
      if (b) await this.prisma.booking.update({ where: { id: r.bookingId }, data: { details: { ...obj(b.details), commissionPaid: { ref: id, at: new Date().toISOString(), by } } } });
    }
    const payout = await this.store.put(PAYOUTS, id, { code, ownerName: earned[0].ownerName, bookings: earned.map((r) => r.bookingId), amount, method, reference, date, by });
    await this.store.withLock(FINANCE_BOOK_KEY, async () => {
      const bookDoc = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
      const entry = { id: `LED-${id}`, date, category: 'Commission', direction: 'out', amount, reference: `${code} · ${earned[0].ownerName} · ${earned.length} booking(s) · ${reference}`, session: true };
      await this.store.saveSetting(FINANCE_BOOK_KEY, { ...bookDoc, ledgerExtras: [entry, ...((bookDoc.ledgerExtras as Json[]) ?? [])] }, by);
    });
    const ownerId = earned[0].ownerCustomerId;
    if (ownerId) await this.store.notify({ type: 'booking', customerId: ownerId, title: 'Referral commission paid', message: `KeyGo paid you ${inr(amount)} commission for ${earned.length} rental(s) booked with your code ${code}. Ref ${reference}.` });
    return { payout, amount, bookings: earned.length };
  }
}
