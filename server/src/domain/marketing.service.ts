import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { pricingRules, SETTING_PRICING } from './catalog';
import { DEFAULT_LOYALTY_TIERS, SETTING_LOYALTY_TIERS } from './defaults';
import { FINANCE_BOOK_KEY } from './finance-book';
import { vehicleToApi, type Json } from './mappers';
import { computeQuote, type Rates, type Term } from './pricing';
import { StoreService } from './store.service';

export const SETTING_AUTOMATION = 'marketing.automation';
const OFFERS_KEY = 'marketing.offers';
const QUEUE_KEY = 'marketing.waQueue';
const WA_LOG_KEY = 'marketing.waLog';
const VOUCHERS = 'vouchers';
const LEDGER = 'pointsLedger';
const FOLLOW_UPS = 'followUps';
const CAMPAIGN_RUNS = 'campaignRuns';
const DAY = 86_400_000;

export interface AutomationRules {
  /** Points earned for every ₹100 of rent received. */
  pointsPerHundred: number;
  /** Rupees one point is worth when used on a booking. */
  pointValue: number;
  /** Points can pay at most this share of the rent (before GST). */
  maxRedeemPercent: number;
  /** Points the referrer gets when the friend's first rental is closed and paid. */
  referralRewardPoints: number;
  /** Rental counts that earn a gift voucher, e.g. 3, 5, 10. */
  giftMilestones: number[];
  giftVoucherAmount: number;
  giftVoucherValidDays: number;
  /** A follow-up for staff the day after a rental is closed (thank you and feedback). */
  feedbackFollowUp: boolean;
  /** Days without a rental before a win-back follow-up and message. */
  winBackDays: number;
  winBackEnabled: boolean;
  /** Offer code mentioned in win-back messages (optional). */
  winBackOfferCode: string;
  /** Marketing WhatsApp messages per day at most (only to customers who agreed). */
  whatsappDailyLimit: number;
}

export const DEFAULT_AUTOMATION: AutomationRules = {
  pointsPerHundred: 1,
  pointValue: 1,
  maxRedeemPercent: 20,
  referralRewardPoints: 200,
  giftMilestones: [3, 5, 10],
  giftVoucherAmount: 500,
  giftVoucherValidDays: 90,
  feedbackFollowUp: true,
  winBackDays: 60,
  winBackEnabled: true,
  winBackOfferCode: '',
  whatsappDailyLimit: 50,
};

export type Segment = 'New' | 'Repeat' | 'Loyal' | 'Inactive';
const SEGMENTS: (Segment | 'All')[] = ['All', 'New', 'Repeat', 'Loyal', 'Inactive'];

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const norm = (v: unknown) => str(v).toUpperCase().replace(/\s+/g, '');
const num = (v: unknown, fallback: number, max = 1_000_000) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
};
/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st */
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const TIER_DB: Record<string, 'BRONZE' | 'SILVER' | 'GOLD' | 'VIP'> = { Bronze: 'BRONZE', Silver: 'SILVER', Gold: 'GOLD', VIP: 'VIP' };

/**
 * Level 11 marketing and automation on the server: who is new, repeat, loyal or inactive; offer codes and personal
 * vouchers applied to a booking's price; loyalty points earned on paid rentals and usable on bookings; gift vouchers
 * at rental milestones; referral rewards; a follow-up list for staff; campaigns that really send (app notifications to
 * everyone in a segment, WhatsApp only to customers who agreed, through a queue with a daily limit).
 */
@Injectable()
export class MarketingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Marketing');
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly whatsapp: WhatsAppService,
  ) {}

  onModuleInit() {
    this.timers.push(setInterval(() => void this.runAutomation().catch((e) => this.log.warn((e as Error).message)), 6 * 60 * 60 * 1000));
    this.timers.push(setInterval(() => void this.drainQueue().catch(() => undefined), 2 * 60 * 1000));
    setTimeout(() => void this.runAutomation().catch(() => undefined), 90_000).unref?.();
  }

  onModuleDestroy() {
    this.timers.forEach((t) => clearInterval(t));
  }

  async rules(): Promise<AutomationRules> {
    const r = obj(await this.store.setting<Json>(SETTING_AUTOMATION, {}));
    const d = DEFAULT_AUTOMATION;
    const milestones = Array.isArray(r.giftMilestones) ? (r.giftMilestones as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 1000) : d.giftMilestones;
    return {
      pointsPerHundred: num(r.pointsPerHundred, d.pointsPerHundred, 100),
      pointValue: num(r.pointValue, d.pointValue, 100),
      maxRedeemPercent: num(r.maxRedeemPercent, d.maxRedeemPercent, 100),
      referralRewardPoints: num(r.referralRewardPoints, d.referralRewardPoints, 100_000),
      giftMilestones: milestones.length ? [...new Set(milestones)].sort((a, b) => a - b) : d.giftMilestones,
      giftVoucherAmount: num(r.giftVoucherAmount, d.giftVoucherAmount, 100_000),
      giftVoucherValidDays: num(r.giftVoucherValidDays, d.giftVoucherValidDays, 3650) || d.giftVoucherValidDays,
      feedbackFollowUp: r.feedbackFollowUp !== false,
      winBackDays: num(r.winBackDays, d.winBackDays, 3650) || d.winBackDays,
      winBackEnabled: r.winBackEnabled !== false,
      winBackOfferCode: norm(r.winBackOfferCode),
      whatsappDailyLimit: num(r.whatsappDailyLimit, d.whatsappDailyLimit, 1000),
    };
  }

  // ---------------------------------------------------------------- who the customers are

  private async rentalFacts() {
    const rows = await this.prisma.booking.findMany({ where: { status: 'COMPLETED', customerId: { not: null } }, select: { customerId: true, completedAt: true, returnAt: true } });
    const facts = new Map<string, { completed: number; last: string }>();
    for (const r of rows) {
      const f = facts.get(r.customerId!) ?? { completed: 0, last: '' };
      f.completed++;
      const d = (r.completedAt ?? r.returnAt).toISOString().slice(0, 10);
      if (d > f.last) f.last = d;
      facts.set(r.customerId!, f);
    }
    return facts;
  }

  segmentOf(completed: number, last: string, today = todayIst()): Segment {
    if (completed > 0 && last && Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`) > 90 * DAY) return 'Inactive';
    if (completed >= 5) return 'Loyal';
    if (completed >= 2) return 'Repeat';
    return 'New';
  }

  /** Every customer with their segment, rentals, last rental, points, tier and WhatsApp consent. */
  async customers() {
    const [customers, facts] = await Promise.all([
      this.prisma.customer.findMany({ select: { id: true, firstName: true, lastName: true, phone: true, loyaltyPoints: true, loyaltyTier: true, customerCode: true, details: true, createdAt: true } }),
      this.rentalFacts(),
    ]);
    return customers.map((c) => {
      const f = facts.get(c.id) ?? { completed: 0, last: '' };
      const d = obj(c.details);
      return {
        customerId: c.id,
        name: `${c.firstName} ${c.lastName}`.trim(),
        phone: c.phone ?? '',
        code: c.customerCode ?? '',
        completed: f.completed,
        lastRental: f.last || null,
        segment: this.segmentOf(f.completed, f.last),
        points: c.loyaltyPoints,
        tier: c.loyaltyTier,
        whatsappOptIn: d.marketingOptIn === true,
        referredBy: d.referredBy ? String(d.referredBy) : undefined,
        referredOn: d.referredOn ? String(d.referredOn).slice(0, 10) : undefined,
        referralRewarded: d.referralRewarded === true,
      };
    });
  }

  // ---------------------------------------------------------------- points

  /** Adds or removes points, with a ledger line; never below zero. */
  async adjustPoints(customerId: string, delta: number, reason: string, ref?: string, by = 'KeyGo (automatic)') {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { loyaltyPoints: true } });
    if (!c) throw new NotFoundException('Customer not found.');
    const next = Math.max(0, c.loyaltyPoints + Math.round(delta));
    await this.prisma.customer.update({ where: { id: customerId }, data: { loyaltyPoints: next } });
    const id = `PTS-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1000)}`;
    await this.store.put(LEDGER, id, { customerId, points: next - c.loyaltyPoints, balance: next, reason, ref, by, at: new Date().toISOString() });
    return next;
  }

  /** The tier from completed rentals (Settings → loyalty tiers: minimum trips per tier). */
  async refreshTier(customerId: string) {
    const raw = await this.store.setting<Json[]>(SETTING_LOYALTY_TIERS, DEFAULT_LOYALTY_TIERS as unknown as Json[]);
    const tiers = (Array.isArray(raw) ? raw : (DEFAULT_LOYALTY_TIERS as unknown as Json[])).map((t) => ({ tier: String(t.tier), min: Number(t.minTrips) || 0 })).filter((t) => TIER_DB[t.tier]);
    const completed = await this.prisma.booking.count({ where: { customerId, status: 'COMPLETED' } });
    const best = tiers.filter((t) => completed >= t.min).sort((a, b) => b.min - a.min)[0];
    const tier = TIER_DB[best?.tier ?? 'Bronze'] ?? 'BRONZE';
    await this.prisma.customer.update({ where: { id: customerId }, data: { loyaltyTier: tier } });
    return tier;
  }

  // ---------------------------------------------------------------- offers and vouchers on a booking

  private async offers(): Promise<Json[]> {
    const raw = await this.store.setting<Json[]>(OFFERS_KEY, []);
    return Array.isArray(raw) ? raw : [];
  }

  /** What a code is worth for this customer and trip (an offer code or one of their vouchers). Throws when it cannot be used. */
  private async discountFor(codeIn: unknown, customerId: string | null | undefined, days: number, preTax: number) {
    const code = norm(codeIn);
    const today = todayIst();
    const voucher = (await this.store.list(VOUCHERS)).find((v) => norm(v.code) === code);
    if (voucher) {
      if (voucher.customerId !== customerId) throw new BadRequestException('This voucher belongs to another customer.');
      if (voucher.usedOn) throw new BadRequestException('This voucher was already used.');
      if (String(voucher.validUntil) < today) throw new BadRequestException('This voucher has expired.');
      return { code, kind: 'voucher' as const, voucherId: String(voucher.id), discount: Math.min(preTax, Math.round(Number(voucher.amount) || 0)), title: String(voucher.title ?? 'Gift voucher') };
    }
    const offer = (await this.offers()).find((o) => norm(o.code) === code);
    if (!offer) throw new BadRequestException(`Code ${code} is not a valid offer.`);
    if (offer.active === false) throw new BadRequestException('This offer has ended.');
    if (offer.validUntil && String(offer.validUntil) < today) throw new BadRequestException('This offer has expired.');
    if (Number(offer.minDays) > days) throw new BadRequestException(`This offer needs a rental of at least ${offer.minDays} days.`);
    if (customerId) {
      const facts = (await this.rentalFacts()).get(customerId) ?? { completed: 0, last: '' };

      const tier = (await this.prisma.customer.findUnique({ where: { id: customerId }, select: { loyaltyTier: true } }))?.loyaltyTier;
      const audience = String(offer.audience ?? 'All customers');
      if (audience === 'New customers' && facts.completed > 0) throw new BadRequestException('This offer is for new customers.');
      if (audience === 'Repeat customers' && facts.completed < 2) throw new BadRequestException('This offer is for repeat customers.');
      if (audience === 'VIP' && tier !== 'VIP' && tier !== 'GOLD') throw new BadRequestException('This offer is for Gold and VIP customers.');
      const used = await this.prisma.booking.count({ where: { customerId, status: { not: 'CANCELLED' }, details: { path: ['offer', 'code'], equals: code } } });
      if (used) throw new BadRequestException('You already used this offer.');
    } else if (String(offer.audience ?? 'All customers') !== 'All customers') {
      throw new BadRequestException('This offer is for registered customers only.');
    }
    const pct = num(offer.discountPercent, 0, 100);
    return { code, kind: 'offer' as const, discount: Math.round((preTax * pct) / 100), title: String(offer.title ?? code), percent: pct };
  }

  /**
   * Re-prices a new booking when an offer or voucher code or points are used (the server's price, not the app's).
   * Returns null when nothing is used.
   */
  async priceForNewBooking(input: { vehicleId: string; days: number; term: Term; manualDiscount: number; customerId?: string | null; offerCode?: unknown; usePoints?: unknown }) {
    const wantsPoints = input.usePoints === true || input.usePoints === 'true';
    if (!str(input.offerCode) && !wantsPoints) return null;
    const v = await this.prisma.vehicle.findUnique({ where: { id: input.vehicleId }, include: { rates: true } });
    if (!v) throw new NotFoundException('Vehicle not found.');
    const pricing = pricingRules(await this.store.setting<unknown>(SETTING_PRICING, null));
    const rates = vehicleToApi(v, pricing).rates as Rates | undefined;
    if (!rates) throw new BadRequestException('This car has no price yet.');
    const term = (['Daily', 'Weekly', 'Monthly'].includes(input.term) ? input.term : 'Daily') as Term;
    const base = computeQuote(rates, input.days, term, input.manualDiscount, pricing.taxRate);
    let preTax = base.subtotal;
    const details: Json = {};
    let extra = 0;
    if (str(input.offerCode)) {
      const d = await this.discountFor(input.offerCode, input.customerId, base.days, preTax);
      details.offer = { code: d.code, kind: d.kind, discount: d.discount, title: d.title, ...(d.kind === 'voucher' ? { voucherId: d.voucherId } : { percent: d.percent }) };
      extra += d.discount;
      preTax -= d.discount;
    }
    if (wantsPoints) {
      if (!input.customerId) throw new BadRequestException('Points belong to a registered customer.');
      const rules = await this.rules();
      const c = await this.prisma.customer.findUnique({ where: { id: input.customerId }, select: { loyaltyPoints: true } });
      const maxValue = Math.floor((preTax * rules.maxRedeemPercent) / 100);
      const points = Math.min(c?.loyaltyPoints ?? 0, rules.pointValue > 0 ? Math.floor(maxValue / rules.pointValue) : 0);
      if (points <= 0) throw new BadRequestException('No points to use on this booking.');
      const value = points * rules.pointValue;
      details.pointsUsed = { points, value };
      extra += value;
    }
    const q = computeQuote(rates, input.days, term, input.manualDiscount + extra, pricing.taxRate);
    return { quote: q, details, manualDiscount: input.manualDiscount };
  }

  /** After the booking is saved: take the points and mark the voucher as used. */
  async onBookingCreated(bookingId: string, customerId: string | null | undefined, details: Json) {
    const used = obj(details.pointsUsed);
    if (customerId && Number(used.points) > 0) await this.adjustPoints(customerId, -Number(used.points), `Used on booking ${bookingId}`, bookingId);
    const offer = obj(details.offer);
    if (offer.kind === 'voucher' && offer.voucherId) await this.store.patch(VOUCHERS, String(offer.voucherId), { usedOn: bookingId, usedAt: new Date().toISOString() });
  }

  /** A cancelled booking gives back its points and voucher (once). */
  async onBookingCancelled(bookingId: string) {
    const b = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!b) return;
    const d = obj(b.details);
    if (d.marketingReleased) return;
    const used = obj(d.pointsUsed);
    if (b.customerId && Number(used.points) > 0) await this.adjustPoints(b.customerId, Number(used.points), `Booking ${bookingId} cancelled`, bookingId);
    const offer = obj(d.offer);
    if (offer.kind === 'voucher' && offer.voucherId) await this.store.patch(VOUCHERS, String(offer.voucherId), { usedOn: null, usedAt: null });
    await this.prisma.booking.update({ where: { id: bookingId }, data: { details: { ...d, marketingReleased: true } as Prisma.InputJsonValue } });
  }

  // ---------------------------------------------------------------- vouchers, messages, follow-ups

  async issueVoucher(customerId: string, amount: number, title: string, validDays: number, by = 'KeyGo (automatic)') {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { firstName: true, customerCode: true } });
    if (!c) throw new NotFoundException('Customer not found.');
    if (!(amount > 0)) throw new BadRequestException('Enter the voucher amount.');
    const code = `GIFT-${(c.customerCode ?? 'KG').replace(/[^A-Z0-9]/gi, '')}-${Date.now().toString(36).toUpperCase().slice(-4)}`;
    const validUntil = addDays(todayIst(), validDays);
    const v = await this.store.put(VOUCHERS, code, { code, customerId, amount: Math.round(amount), title, validUntil, issuedBy: by, issuedAt: new Date().toISOString() });
    await this.message(customerId, 'A gift from KeyGo', `${title}: ${inr(amount)} off your next rental with code ${code} (valid until ${validUntil}). Enter it when you book.`);
    return v;
  }

  /** App notification always; WhatsApp only when the customer agreed (queued, within the daily limit). */
  async message(customerId: string, title: string, text: string, campaignId?: string) {
    await this.store.notify({ type: 'system', customerId, title, message: text });
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { phone: true, firstName: true, details: true } });
    if (c?.phone && obj(c.details).marketingOptIn === true) {
      await this.store.withLock(QUEUE_KEY, async () => {
        const q = ((await this.store.setting<Json[]>(QUEUE_KEY, [])) ?? []) as Json[];
        await this.store.saveSetting(QUEUE_KEY, [...q, { to: c.phone, text: `Hi ${c.firstName}, ${text} (Reply STOP to stop offers.)`, customerId, campaignId, at: new Date().toISOString() }].slice(-2000), 'marketing');
      });
      return { whatsappQueued: true };
    }
    return { whatsappQueued: false };
  }

  /** Sends queued WhatsApp messages a few at a time, never more than the daily limit. */
  async drainQueue() {
    const rules = await this.rules();
    const today = todayIst();
    return this.store.withLock(QUEUE_KEY, async () => {
      const q = ((await this.store.setting<Json[]>(QUEUE_KEY, [])) ?? []) as Json[];
      if (!q.length) return { sent: 0, left: 0 };
      const logDoc = obj(await this.store.setting<Json>(WA_LOG_KEY, {}));
      const sentToday = logDoc.date === today ? Number(logDoc.sent) || 0 : 0;
      const room = Math.max(0, rules.whatsappDailyLimit - sentToday);
      let sent = 0;
      let failed = 0;
      const rest = q.slice();
      while (rest.length && sent < Math.min(3, room)) {
        const m = rest.shift()!;
        try {
          await this.whatsapp.sendText(String(m.to), String(m.text));
          sent++;
        } catch {
          failed++;
          if (failed > 2) break; // WhatsApp not linked: stop for now, keep the rest
          rest.push(m);
          break;
        }
      }
      await this.store.saveSetting(QUEUE_KEY, rest, 'marketing');
      await this.store.saveSetting(WA_LOG_KEY, { date: today, sent: sentToday + sent }, 'marketing');
      return { sent, left: rest.length };
    });
  }

  async queueStatus() {
    const rules = await this.rules();
    const q = ((await this.store.setting<Json[]>(QUEUE_KEY, [])) ?? []) as Json[];
    const logDoc = obj(await this.store.setting<Json>(WA_LOG_KEY, {}));
    return { waiting: q.length, sentToday: logDoc.date === todayIst() ? Number(logDoc.sent) || 0 : 0, dailyLimit: rules.whatsappDailyLimit };
  }

  private async followUp(id: string, data: Json) {
    if (await this.store.get(FOLLOW_UPS, id)) return false;
    await this.store.put(FOLLOW_UPS, id, { ...data, createdAt: new Date().toISOString(), done: false });
    return true;
  }

  async completeFollowUp(id: string, note: unknown, by: string) {
    const f = await this.store.get(FOLLOW_UPS, id);
    if (!f) throw new NotFoundException('Follow-up not found.');
    return this.store.patch(FOLLOW_UPS, id, { done: true, doneBy: by, doneAt: new Date().toISOString(), note: str(note).slice(0, 300) || undefined });
  }

  // ---------------------------------------------------------------- the automation

  /**
   * Runs every 6 hours (and on demand): for each closed and paid rental not yet handled, points, tier, gift voucher at
   * milestones, referral reward and the feedback follow-up; then win-back follow-ups and messages for inactive customers.
   */
  async runAutomation() {
    const rules = await this.rules();
    const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
    const payments = ((book.payments as Json[]) ?? []).filter((p) => p.status === 'Received');
    const done = { points: 0, vouchers: 0, referrals: 0, followUps: 0, winBacks: 0 };
    const rows = await this.prisma.booking.findMany({ where: { status: 'COMPLETED', customerId: { not: null } }, orderBy: { completedAt: 'asc' } });
    for (const b of rows) {
      const d = obj(b.details);
      if (d.marketingDone) continue;
      const total = b.totalPaise / 100;
      const rentReceived = payments.filter((p) => p.bookingId === b.id && p.stage !== 'deposit' && p.stage !== 'charges').reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const paid = rentReceived >= total || b.paymentStatus === 'PAID' || b.paymentStatus === 'REFUNDED';
      if (!paid) continue;
      const customerId = b.customerId!;
      const points = Math.floor(((rentReceived || total) / 100) * rules.pointsPerHundred);
      if (points > 0) {
        await this.adjustPoints(customerId, points, `Rental ${b.id}`, b.id);
        done.points += points;
      }
      await this.refreshTier(customerId);
      const completed = await this.prisma.booking.count({ where: { customerId, status: 'COMPLETED' } });
      if (rules.giftMilestones.includes(completed) && rules.giftVoucherAmount > 0) {
        await this.issueVoucher(customerId, rules.giftVoucherAmount, `Thank you for your ${ordinal(completed)} rental`, rules.giftVoucherValidDays);
        done.vouchers++;
      }
      // Referral reward: the friend's first closed and paid rental earns the referrer points (customer codes only)
      const cust = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { details: true, firstName: true } });
      const cd = obj(cust?.details);
      if (cd.referredBy && !cd.referralRewarded && rules.referralRewardPoints > 0) {
        const referrer = await this.prisma.customer.findUnique({ where: { customerCode: String(cd.referredBy) }, select: { id: true } });
        if (referrer && referrer.id !== customerId) {
          await this.adjustPoints(referrer.id, rules.referralRewardPoints, `Referral: ${cust?.firstName ?? 'a friend'}'s first rental`, b.id);
          await this.message(referrer.id, 'Referral reward', `${cust?.firstName ?? 'Your friend'} completed their first KeyGo rental with your code. You earned ${rules.referralRewardPoints} points.`);
          done.referrals++;
        }
        await this.prisma.customer.update({ where: { id: customerId }, data: { details: { ...cd, referralRewarded: true } as Prisma.InputJsonValue } });
      }
      if (rules.feedbackFollowUp && (await this.followUp(`FU-FB-${b.id}`, { kind: 'Feedback', customerId, customerName: b.customerName, phone: b.customerPhone, bookingId: b.id, due: addDays((b.completedAt ?? b.returnAt).toISOString().slice(0, 10), 1), task: `Thank ${b.customerName.split(' ')[0]} and ask how the rental went` }))) done.followUps++;
      await this.prisma.booking.update({ where: { id: b.id }, data: { details: { ...d, marketingDone: { at: new Date().toISOString(), points } } as Prisma.InputJsonValue } });
    }
    if (rules.winBackEnabled) {
      const today = todayIst();
      for (const c of await this.customers()) {
        if (!c.lastRental || c.completed === 0) continue;
        const since = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${c.lastRental}T00:00:00Z`)) / DAY;
        if (since < rules.winBackDays) continue;
        if (await this.followUp(`FU-WB-${c.customerId}-${c.lastRental}`, { kind: 'Win-back', customerId: c.customerId, customerName: c.name, phone: c.phone, due: today, task: `No rental since ${c.lastRental}: call ${c.name.split(' ')[0]}` })) {
          await this.message(c.customerId, 'We miss you at KeyGo', `It's been a while since your last rental.${rules.winBackOfferCode ? ` Use code ${rules.winBackOfferCode} on your next booking.` : ' Book your next trip in the app.'}`);
          done.winBacks++;
        }
      }
    }
    if (done.points || done.vouchers || done.referrals || done.winBacks) this.log.log(`Automation: ${JSON.stringify(done)}`);
    return done;
  }

  // ---------------------------------------------------------------- campaigns

  /** Sends a campaign to a segment: app notification to everyone in it, WhatsApp to those who agreed (queued). */
  async sendCampaign(body: Json, by: string) {
    const segment = String(body.segment ?? 'All') as Segment | 'All';
    const title = str(body.title).slice(0, 80);
    const text = str(body.message).slice(0, 600);
    if (!SEGMENTS.includes(segment)) throw new BadRequestException('Choose who it goes to.');
    if (title.length < 3) throw new BadRequestException('Give the campaign a title.');
    if (text.length < 10) throw new BadRequestException('Write the message (at least 10 characters).');
    const offerCode = norm(body.offerCode);
    if (offerCode && !(await this.offers()).some((o) => norm(o.code) === offerCode && o.active !== false)) throw new BadRequestException(`Offer ${offerCode} is not active.`);
    const audience = (await this.customers()).filter((c) => segment === 'All' || c.segment === segment);
    const id = `CMP-${Date.now().toString(36).toUpperCase()}`;
    let whatsapp = 0;
    for (const c of audience) {
      const r = await this.message(c.customerId, title, `${text}${offerCode ? ` Use code ${offerCode} when you book.` : ''}`, id);
      if (r.whatsappQueued) whatsapp++;
    }
    const run = await this.store.put(CAMPAIGN_RUNS, id, { title, message: text, segment, offerCode: offerCode || undefined, appSent: audience.length, whatsappQueued: whatsapp, by, at: new Date().toISOString() });
    return run;
  }
}
