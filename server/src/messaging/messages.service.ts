import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { BookingsService } from '../domain/bookings.service';
import { StoreService } from '../domain/store.service';
import { FINANCE_BOOK_KEY } from '../domain/finance-book';
import { wallNow } from '../domain/booking-rules';
import { bookingToApi, type Json } from '../domain/mappers';
import { SmsService } from './sms.service';

/** Message settings (Notifications → Message settings): wording, channels and timing for each message. */
export const MESSAGES_SETTING = 'notifications.messages';
const LOG = 'messageLog';
const EMI_LOG = 'notifications.emiLog';
const SUMMARY_LOG = 'notifications.dailySummaryLog';
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const INCOME = ['Rental income', 'Fine collection', 'Toll recovery'];
const EXPENSES = ['Maintenance', 'Loan EMI', 'Fuel', 'Toll', 'Salary', 'Commission', 'Other'];
const CHECK_EVERY_MS = 5 * 60 * 1000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export const MESSAGE_KINDS = ['booking_confirmed', 'booking_request', 'pickup_reminder', 'return_reminder', 'overdue', 'payment_due', 'balance_due', 'emi_due', 'fleet_alerts', 'daily_summary', 'custom'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export interface MessageRule {
  /** Sent automatically (staff can still send by hand when off). */
  enabled: boolean;
  app: boolean;
  whatsapp: boolean;
  sms: boolean;
  /** The approved MSG91 (DLT) template ID for the SMS version of this message. */
  smsTemplateId: string;
  /** Wording with blanks such as {name}, {booking}, {car}. */
  text: string;
  /** Return reminder: hours before the return time. */
  hoursBefore?: number;
  /** Payment reminder and EMI: days before pickup / the due date. */
  daysBefore?: number;
  /** Balance due: days between reminders, and how many at most. */
  everyDays?: number;
  maxTimes?: number;
  /** Daily summary: the time it is sent each day (24-hour, India time), e.g. "21:00". */
  at?: string;
}

interface KindMeta {
  label: string;
  description: string;
  audience: 'customer' | 'staff';
  /** Notification type used in the apps. */
  type: string;
  title: string;
  blanks: string[];
}

export const KIND_META: Record<MessageKind, KindMeta> = {
  booking_confirmed: { label: 'Booking confirmation', description: 'When a booking is confirmed (in the app or by staff)', audience: 'customer', type: 'booking', title: 'Booking confirmed', blanks: ['name', 'booking', 'car', 'pickup', 'return', 'amount', 'paid'] },
  booking_request: { label: 'New booking request (to KeyGo)', description: "To KeyGo's phone (Settings → Company) the moment a customer sends a booking request", audience: 'staff', type: 'booking', title: 'New booking request', blanks: ['booking', 'customer', 'phone', 'car', 'pickup', 'return', 'paid'] },
  pickup_reminder: { label: 'Pickup reminder', description: 'Before pickup (days and time are set in Settings → Bookings)', audience: 'customer', type: 'booking', title: 'Pickup reminder', blanks: ['name', 'booking', 'car', 'pickup', 'location'] },
  return_reminder: { label: 'Return reminder', description: 'Hours before the return time of an active rental', audience: 'customer', type: 'return', title: 'Return reminder', blanks: ['name', 'booking', 'car', 'return'] },
  overdue: { label: 'Overdue reminder', description: 'Once the return time plus the grace minutes has passed', audience: 'customer', type: 'alert', title: 'Your rental is overdue', blanks: ['name', 'booking', 'car', 'return', 'lateFee'] },
  payment_due: { label: 'Payment reminder (before pickup)', description: 'Rent not fully paid, days before pickup', audience: 'customer', type: 'booking', title: 'Payment reminder', blanks: ['name', 'booking', 'car', 'pickup', 'amount'] },
  balance_due: { label: 'Balance due after return', description: 'Charges above the deposit still unpaid after the rental closed', audience: 'customer', type: 'booking', title: 'Balance due', blanks: ['name', 'booking', 'amount'] },
  emi_due: { label: 'Loan EMI reminder', description: "To KeyGo's phone, days before each car's EMI due date", audience: 'staff', type: 'emi', title: 'Loan EMI due', blanks: ['car', 'bank', 'amount', 'date'] },
  fleet_alerts: { label: 'Insurance, PUC and service alerts', description: "Daily list to KeyGo's phone (each alert is also in the portal)", audience: 'staff', type: 'alert', title: 'Fleet reminders', blanks: ['alerts'] },
  daily_summary: { label: 'Daily summary', description: "Once a day at the set time, to KeyGo's phone: the day's bookings, pickups, returns, money and alerts", audience: 'staff', type: 'system', title: 'Daily summary', blanks: ['date', 'bookings', 'pickups', 'returns', 'overdue', 'received', 'deposits', 'expenses', 'toCollect', 'alerts'] },
  custom: { label: 'Messages typed by staff', description: 'Follow-ups and messages sent by hand from the portal', audience: 'customer', type: 'system', title: 'A message from KeyGo', blanks: ['name', 'message'] },
};

export const DEFAULT_MESSAGES: Record<MessageKind, MessageRule> = {
  booking_confirmed: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: 'Hi {name}, your booking has been confirmed! KeyGo booking {booking}: {car}, pickup {pickup}, return {return}. Total {amount}. The amount you have paid is {paid}. Thank you for booking with us.' },
  // app off: the admin portal already shows its own alert for every request
  booking_request: { enabled: true, app: false, whatsapp: true, sms: false, smsTemplateId: '', text: 'New KeyGo booking request {booking} from {customer} ({phone}): {car}, pickup {pickup}, return {return}. {paid} Please review and approve it in the admin portal → Bookings → Booking Requests.' },
  pickup_reminder: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: 'Hi {name}, a reminder from KeyGo: your {car} pickup is on {pickup}{location}. Booking {booking}. Please bring your driving licence and Aadhaar.' },
  return_reminder: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: 'Hi {name}, your KeyGo rental {booking} ({car}) is due back on {return}. Need more time? Ask KeyGo to extend.', hoursBefore: 3 },
  overdue: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: 'Hi {name}, your KeyGo rental {booking} was due back on {return}. Please return the car or contact us to extend.{lateFee}' },
  payment_due: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: 'Hi {name}, {amount} is still to pay for booking {booking} ({car}, pickup {pickup}). Pay in the KeyGo app or at the counter.', daysBefore: 1 },
  balance_due: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: 'Hi {name}, {amount} is still due for booking {booking} (charges after the return). Please pay at the KeyGo counter.', everyDays: 3, maxTimes: 3 },
  emi_due: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: 'KeyGo: loan EMI {amount} for {car} ({bank}) is due on {date}.', daysBefore: 3 },
  fleet_alerts: { enabled: true, app: false, whatsapp: true, sms: false, smsTemplateId: '', text: 'KeyGo fleet reminders:\n{alerts}' },
  daily_summary: {
    enabled: true,
    app: true,
    whatsapp: true,
    sms: false,
    smsTemplateId: '',
    text: 'KeyGo summary for {date}\nNew bookings: {bookings}\nPickups: {pickups}\nReturns: {returns}\nOverdue now: {overdue}\nMoney received: {received} (deposits {deposits}, kept apart)\nExpenses: {expenses}\nStill to collect: {toCollect}\nAlerts: {alerts}',
    at: '21:00',
  },
  custom: { enabled: true, app: true, whatsapp: true, sms: false, smsTemplateId: '', text: '{message}' },
};

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const whole = (v: unknown, d: number, min: number, max: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const inr = (n: unknown) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
const dayLabel = (iso: unknown) => {
  const d = typeof iso === 'string' ? new Date(`${iso}T00:00:00Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : str(iso);
};
const when = (date: unknown, time: unknown) => `${dayLabel(date)} at ${str(time).replace(/^0/, '')}`;
const timeLabel = () => {
  const w = wallNow();
  const h = w.getUTCHours();
  return `${w.toISOString().slice(0, 10)} ${String(h % 12 || 12).padStart(2, '0')}:${String(w.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
export const fillBlanks = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));

export interface DeliverInput {
  kind: MessageKind;
  vars: Record<string, string>;
  customerId?: string | null;
  /** Customer phone (staff messages go to the company phone from Settings → Company). */
  phone?: string | null;
  ref?: string;
  title?: string;
  /** Sent by a person (goes out even when the automatic message is switched off). */
  manual?: boolean;
  /** Turn a channel off for this one message (e.g. the pickup reminder's own WhatsApp switch). */
  without?: ('app' | 'whatsapp' | 'sms')[];
  /** This message's text in place of the saved one (blanks are still filled in). */
  text?: string;
}

export interface DeliverResult {
  sent: boolean;
  channels: string[];
  failed: { channel: string; reason: string }[];
  text: string;
}

/**
 * Level 12: every message KeyGo sends goes through here — in the app, on WhatsApp (KeyGo's linked number) and by SMS
 * (MSG91) — using the wording and channels in Message settings, and each WhatsApp/SMS attempt is written to the
 * delivery log (sent, failed with the reason, or skipped). It also sends the scheduled reminders: return, payment
 * before pickup, balance due after return and loan EMIs.
 */
@Injectable()
export class MessagesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Messages');
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  /** Set by the maintenance service: how many insurance, PUC and service items are due soon or overdue. */
  fleetAlertCount?: () => Promise<number>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    private readonly whatsapp: WhatsAppService,
    private readonly sms: SmsService
  ) {}

  onModuleInit() {
    this.bookings.onConfirmed = (id) => this.bookingConfirmed(id);
    this.timer = setInterval(() => void this.runDue(), CHECK_EVERY_MS);
    setTimeout(() => void this.runDue(), 60_000).unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- settings

  async rules(): Promise<Record<MessageKind, MessageRule>> {
    const saved = obj(await this.store.setting<Json>(MESSAGES_SETTING, {}));
    const out = {} as Record<MessageKind, MessageRule>;
    for (const k of MESSAGE_KINDS) {
      const d = DEFAULT_MESSAGES[k];
      const s = obj(saved[k]);
      const r: MessageRule = {
        enabled: bool(s.enabled, d.enabled),
        app: bool(s.app, d.app),
        whatsapp: bool(s.whatsapp, d.whatsapp),
        sms: bool(s.sms, d.sms),
        smsTemplateId: str(s.smsTemplateId ?? d.smsTemplateId).trim().slice(0, 64),
        text: str(s.text).trim() ? str(s.text).slice(0, 1000) : d.text,
      };
      if (d.hoursBefore !== undefined) r.hoursBefore = whole(s.hoursBefore, d.hoursBefore, 1, 72);
      if (d.daysBefore !== undefined) r.daysBefore = whole(s.daysBefore, d.daysBefore, 0, 30);
      if (d.everyDays !== undefined) r.everyDays = whole(s.everyDays, d.everyDays, 1, 30);
      if (d.maxTimes !== undefined) r.maxTimes = whole(s.maxTimes, d.maxTimes, 0, 10);
      if (d.at !== undefined) r.at = HHMM.test(str(s.at).trim()) ? str(s.at).trim() : d.at;
      out[k] = r;
    }
    return out;
  }

  async saveRules(input: Json, by: string) {
    const current = await this.rules();
    const next: Json = {};
    for (const k of MESSAGE_KINDS) next[k] = { ...current[k], ...obj(input[k]) } as unknown as Json;
    await this.store.saveSetting(MESSAGES_SETTING, next, by);
    return this.rules();
  }

  status() {
    return { sms: this.sms.status(), whatsapp: { connected: this.whatsapp.connected } };
  }

  private async companyPhone() {
    return str(obj(await this.store.setting<Json>('settings.company', {})).phone);
  }

  // ---------------------------------------------------------------- sending

  async deliver(input: DeliverInput): Promise<DeliverResult> {
    const rule = (await this.rules())[input.kind];
    const meta = KIND_META[input.kind];
    const text = fillBlanks(input.text ?? rule.text, input.vars);
    const result: DeliverResult = { sent: false, channels: [], failed: [], text };
    if (!rule.enabled && !input.manual) return result;
    const off = new Set(input.without ?? []);
    const title = input.title ?? meta.title;
    const staff = meta.audience === 'staff';
    const phone = staff ? await this.companyPhone() : str(input.phone);

    if (rule.app && !off.has('app') && (staff || input.customerId)) {
      await this.store.notify({ type: meta.type, title, message: text, ...(staff ? {} : { customerId: String(input.customerId) }) });
      result.channels.push('app');
    }
    const attempt = async (channel: 'WhatsApp' | 'SMS', send: () => Promise<unknown>) => {
      if (!phone) {
        await this.writeLog({ channel, kind: input.kind, recipient: staff ? 'KeyGo phone (not set in Settings → Company)' : 'No phone number', text, title, ref: input.ref, status: 'Skipped', reason: 'No phone number' });
        result.failed.push({ channel, reason: 'No phone number' });
        return;
      }
      try {
        await send();
        await this.writeLog({ channel, kind: input.kind, recipient: phone, text, title, ref: input.ref, status: 'Sent' });
        result.channels.push(channel === 'WhatsApp' ? 'whatsapp' : 'sms');
      } catch (e) {
        const reason = (e as Error).message;
        await this.writeLog({ channel, kind: input.kind, recipient: phone, text, title, ref: input.ref, status: 'Failed', reason });
        result.failed.push({ channel, reason });
      }
    };
    if (rule.whatsapp && !off.has('whatsapp')) await attempt('WhatsApp', () => this.whatsapp.sendText(phone, text));
    if (rule.sms && !off.has('sms')) await attempt('SMS', () => this.sms.send(phone, rule.smsTemplateId, { ...input.vars, message: text.slice(0, 300) }));
    result.sent = result.channels.length > 0;
    return result;
  }

  private async writeLog(e: { channel: string; kind: MessageKind; recipient: string; text: string; title: string; ref?: string; status: 'Sent' | 'Failed' | 'Skipped'; reason?: string }) {
    const id = `MSG-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1000)}`;
    try {
      await this.store.put(LOG, id, {
        channel: e.channel,
        type: KIND_META[e.kind].type,
        kind: e.kind,
        label: KIND_META[e.kind].label,
        title: e.title,
        recipient: e.recipient,
        preview: e.text,
        status: e.status,
        ...(e.reason ? { reason: e.reason } : {}),
        ...(e.ref ? { ref: e.ref } : {}),
        time: timeLabel(),
        at: new Date().toISOString(),
      });
    } catch (err) {
      this.log.warn(`Could not write the delivery log: ${(err as Error).message}`);
    }
  }

  /** Values for the blanks of a booking's messages. */
  async bookingVars(row: { id: string; vehicleId: string } & Record<string, unknown>) {
    const b = bookingToApi(row as never);
    const v = await this.prisma.vehicle.findUnique({ where: { id: row.vehicleId }, select: { name: true, registrationNo: true } });
    return {
      b,
      vars: {
        name: str(b.customerName).split(' ')[0] || 'there',
        booking: str(b.id),
        car: v ? `${v.name}${v.registrationNo ? ` (${v.registrationNo})` : ''}` : 'car',
        pickup: when(b.pickupDate, b.pickupTime),
        return: when(b.returnDate, b.returnTime),
        location: b.pickupLocation ? ` at ${str(b.pickupLocation)}` : '',
        amount: inr(b.totalAmount),
      } as Record<string, string>,
    };
  }

  /** Tells KeyGo's phone at once that a customer sent a booking request (paidNote: "Paid ₹5,472 by UPI, transaction …"). */
  async bookingRequest(bookingId: string, paidNote: string) {
    const row = await this.bookings.getBooking(bookingId);
    const { b, vars } = await this.bookingVars(row);
    return this.deliver({ kind: 'booking_request', vars: { ...vars, customer: str(b.customerName) || 'A customer', phone: str(b.customerPhone) || 'no phone', paid: paidNote }, ref: bookingId });
  }

  /** Money actually received for a booking (deposit and rent receipts in Billing; refunds and test payments are not money). */
  private async paidFor(bookingId: string) {
    const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
    const payments = Array.isArray(book.payments) ? (book.payments as Json[]) : [];
    return payments.filter((p) => p.bookingId === bookingId && p.status === 'Received').reduce((s, p) => s + (Number(p.amount) || 0), 0);
  }

  /** The booking confirmation (customer), with the amount they have paid so far. */
  async bookingConfirmed(bookingId: string) {
    const row = await this.bookings.getBooking(bookingId);
    const { b, vars } = await this.bookingVars(row);
    vars.paid = inr(await this.paidFor(bookingId));
    // A confirmation text saved before {paid} existed still tells the customer what they paid
    const rule = (await this.rules()).booking_confirmed;
    const text = rule.text.includes('{paid}') ? undefined : `${rule.text.trim()} The amount you have paid is {paid}. Thank you for booking with us.`;
    return this.deliver({ kind: 'booking_confirmed', vars, customerId: row.customerId, phone: str(b.customerPhone), ref: bookingId, ...(text ? { text } : {}) });
  }

  /** A message typed by staff to one customer (app, and WhatsApp/SMS as set for "Messages typed by staff"). */
  async custom(customerId: string, title: string, message: string, ref?: string) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { firstName: true, phone: true } });
    if (!c) throw new BadRequestException('Customer not found.');
    return this.deliver({ kind: 'custom', vars: { name: c.firstName ?? 'there', message }, customerId, phone: c.phone, title, ref, manual: true });
  }

  /** "Send now" from the Reminders page for one booking. */
  async sendNow(kind: MessageKind, bookingId: string) {
    if (!['booking_confirmed', 'return_reminder', 'overdue', 'payment_due', 'balance_due'].includes(kind)) throw new BadRequestException('This message cannot be sent for a booking.');
    const row = await this.bookings.getBooking(bookingId);
    const { b, vars } = await this.bookingVars(row);
    const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
    const receipts = ((book.payments as Json[]) ?? []).filter((p) => p.bookingId === bookingId && p.status === 'Received');
    if (kind === 'payment_due') vars.amount = inr(Math.max(0, Number(b.totalAmount) - this.rentReceived(receipts)));
    if (kind === 'balance_due') vars.amount = inr(this.chargesOutstanding(b, receipts));
    if (kind === 'overdue') vars.lateFee = await this.lateFeeText();
    const res = await this.deliver({ kind, vars, customerId: row.customerId, phone: str(b.customerPhone), ref: bookingId, manual: true });
    if (!res.sent && res.failed.length === 0) throw new BadRequestException('No channel is switched on for this message (Message settings).');
    return res;
  }

  /** A test of one message with sample values, to a phone number, on its WhatsApp and SMS channels. */
  async test(kind: MessageKind, phone: string) {
    if (!MESSAGE_KINDS.includes(kind)) throw new BadRequestException('Unknown message.');
    if (str(phone).replace(/\D/g, '').length < 10) throw new BadRequestException('Enter the phone number to send the test to.');
    const rule = (await this.rules())[kind];
    const vars: Record<string, string> = { name: 'Rahul', customer: 'Rahul Sharma', phone: '+91 98765 43210', paid: 'Paid ₹6,416 by UPI (transaction 412345678901).', booking: 'KG-TEST-001', car: 'Innova (KA 01 AB 1234)', pickup: when('2026-12-20', '10:00 AM'), return: when('2026-12-23', '10:00 AM'), location: ' at Indiranagar', amount: '₹7,080', lateFee: '', bank: 'HDFC Bank', date: dayLabel('2026-12-05'), alerts: 'Innova: insurance due in 7 days', bookings: '3', pickups: '2', returns: '1', overdue: '0', received: '₹12,400', deposits: '₹5,000', expenses: '₹1,850', toCollect: '₹3,200', message: 'This is a test message from KeyGo.' };
    const text = `[Test] ${fillBlanks(rule.text, vars)}`;
    const out: { channel: string; status: string; reason?: string }[] = [];
    if (rule.whatsapp) {
      try {
        await this.whatsapp.sendText(phone, text);
        out.push({ channel: 'WhatsApp', status: 'Sent' });
        await this.writeLog({ channel: 'WhatsApp', kind, recipient: phone, text, title: 'Test', ref: 'test', status: 'Sent' });
      } catch (e) {
        out.push({ channel: 'WhatsApp', status: 'Failed', reason: (e as Error).message });
        await this.writeLog({ channel: 'WhatsApp', kind, recipient: phone, text, title: 'Test', ref: 'test', status: 'Failed', reason: (e as Error).message });
      }
    }
    if (rule.sms) {
      try {
        await this.sms.send(phone, rule.smsTemplateId, { ...vars, message: text.slice(0, 300) });
        out.push({ channel: 'SMS', status: 'Sent' });
        await this.writeLog({ channel: 'SMS', kind, recipient: phone, text, title: 'Test', ref: 'test', status: 'Sent' });
      } catch (e) {
        out.push({ channel: 'SMS', status: 'Failed', reason: (e as Error).message });
        await this.writeLog({ channel: 'SMS', kind, recipient: phone, text, title: 'Test', ref: 'test', status: 'Failed', reason: (e as Error).message });
      }
    }
    if (!out.length) throw new BadRequestException('Switch on WhatsApp or SMS for this message first.');
    return { text, results: out };
  }

  async deliveries(limit = 500) {
    return (await this.store.list(LOG)).sort((a, b) => str(b.at).localeCompare(str(a.at))).slice(0, limit);
  }

  // ---------------------------------------------------------------- daily summary

  /** The day's figures for the owner: bookings, pickups, returns, overdue, money in and out, and alerts (India time). */
  async summaryVars(dateIn?: string) {
    const today = wallNow().toISOString().slice(0, 10);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(str(dateIn)) ? str(dateIn) : today;
    // Booking times are kept as India wall-clock; "created" is a real instant (India midnight = 18:30 UTC the day before)
    const wallStart = new Date(`${date}T00:00:00.000Z`);
    const wallEnd = new Date(wallStart.getTime() + DAY);
    const realStart = new Date(wallStart.getTime() - 5.5 * HOUR);
    const realEnd = new Date(realStart.getTime() + DAY);
    const live = { notIn: ['QUOTED', 'CANCELLED'] as ('QUOTED' | 'CANCELLED')[] };
    const [created, pickups, returns, overdue] = await Promise.all([
      this.prisma.booking.count({ where: { createdAt: { gte: realStart, lt: realEnd }, status: live } }),
      this.prisma.booking.count({ where: { pickupAt: { gte: wallStart, lt: wallEnd }, status: { in: ['CONFIRMED', 'ACTIVE', 'COMPLETED'] } } }),
      this.prisma.booking.count({ where: { returnAt: { gte: wallStart, lt: wallEnd }, status: { in: ['ACTIVE', 'COMPLETED'] } } }),
      this.prisma.booking.count({ where: { status: 'ACTIVE', returnAt: { lt: wallNow() } } }),
    ]);
    const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
    const ledger = [...((book.ledgerExtras as Json[]) ?? []), ...(await this.store.list('financeEntries'))].filter((e) => str(e.date).slice(0, 10) === date);
    const sum = (match: (e: Json) => boolean) => ledger.filter(match).reduce((t, e) => t + (Number(e.amount) || 0), 0);
    const received = sum((e) => INCOME.includes(str(e.category)) || (e.category === 'Other' && e.direction === 'in'));
    const deposits = sum((e) => e.category === 'Security deposit');
    const expenses = sum((e) => EXPENSES.includes(str(e.category)) && e.direction !== 'in');
    // Still to collect: rent not received on confirmed/active/closed rentals, and charges above the deposit
    const payments = ((book.payments as Json[]) ?? []).filter((p) => p.status === 'Received');
    const open = await this.prisma.booking.findMany({ where: { status: { in: ['CONFIRMED', 'ACTIVE', 'COMPLETED'] } } });
    let toCollect = 0;
    for (const row of open) {
      const b = bookingToApi(row as never) as Json;
      const receipts = payments.filter((p) => p.bookingId === row.id);
      const total = Number(b.totalAmount) || 0;
      // Same rule as Billing: marked paid counts as the full rent, plus any receipts
      const rentPaid = (b.paymentStatus === 'Paid' || b.paymentStatus === 'Refunded' ? total : 0) + this.rentReceived(receipts);
      toCollect += Math.max(0, total - rentPaid) + this.chargesOutstanding(b, receipts);
    }
    const alertCount = this.fleetAlertCount ? await this.fleetAlertCount().catch(() => 0) : 0;
    return {
      date,
      vars: {
        date: dayLabel(date),
        bookings: String(created),
        pickups: String(pickups),
        returns: String(returns),
        overdue: String(overdue),
        received: inr(received),
        deposits: inr(deposits),
        expenses: inr(expenses),
        toCollect: inr(toCollect),
        alerts: alertCount ? `${alertCount} insurance/PUC/service item${alertCount === 1 ? '' : 's'} due (see Maintenance)` : 'none',
      } as Record<string, string>,
    };
  }

  /** Sends the daily summary now (by hand from Message settings, or at the set time). */
  async sendDailySummary(manual = true) {
    const { date, vars } = await this.summaryVars();
    const res = await this.deliver({ kind: 'daily_summary', vars, ref: `summary-${date}`, title: `Daily summary · ${vars.date}`, manual });
    if (manual && !res.sent && res.failed.length === 0) throw new BadRequestException('No channel is switched on for the daily summary (Message settings).');
    await this.store.saveSetting(SUMMARY_LOG, { date, at: new Date().toISOString(), channels: res.channels }, manual ? 'staff' : 'KeyGo (automatic)');
    return { ...res, vars };
  }

  // ---------------------------------------------------------------- scheduled reminders

  private rentReceived(receipts: Json[]) {
    return receipts.filter((p) => p.stage !== 'deposit' && p.stage !== 'charges').reduce((s, p) => s + (Number(p.amount) || 0), 0);
  }

  private chargesOutstanding(b: Json, receipts: Json[]) {
    const due = Number(obj(b.settlement).balanceDue) || 0;
    const paid = receipts.filter((p) => p.stage === 'charges').reduce((s, p) => s + (Number(p.amount) || 0), 0);
    return Math.max(0, due - paid);
  }

  private async lateFeeText() {
    const p = await this.bookings.bookingPolicies();
    return p.lateFeePerHour ? ` A late fee of ${inr(p.lateFeePerHour)} per hour applies after the first ${p.lateGraceMinutes} minutes.` : '';
  }

  async runDue() {
    if (this.running) return { returns: 0, payments: 0, balances: 0, emis: 0, summary: 0 };
    this.running = true;
    const done = { returns: 0, payments: 0, balances: 0, emis: 0, summary: 0 };
    try {
      const rules = await this.rules();
      const now = wallNow();
      const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
      const payments = ((book.payments as Json[]) ?? []).filter((p) => p.status === 'Received');
      const receiptsOf = (id: string) => payments.filter((p) => p.bookingId === id);

      // Return reminder: hours before the return time, once for each return time
      if (rules.return_reminder.enabled) {
        const hours = rules.return_reminder.hoursBefore ?? 3;
        const rows = await this.prisma.booking.findMany({ where: { status: 'ACTIVE', returnAt: { gt: now, lte: new Date(now.getTime() + hours * HOUR) } } });
        for (const row of rows) {
          const d = obj(row.details);
          const forTime = row.returnAt.toISOString();
          if (d.returnInspectionId || obj(d.returnReminder).for === forTime) continue;
          const { b, vars } = await this.bookingVars(row);
          const r = await this.deliver({ kind: 'return_reminder', vars, customerId: row.customerId, phone: str(b.customerPhone), ref: row.id });
          await this.bookings.setServerDetails(row.id, { returnReminder: { for: forTime, at: new Date().toISOString(), channels: r.channels } });
          done.returns++;
        }
      }

      // Payment reminder: confirmed, rent not fully received, pickup within the set days (once per pickup time)
      if (rules.payment_due.enabled) {
        const days = rules.payment_due.daysBefore ?? 1;
        const rows = await this.prisma.booking.findMany({ where: { status: 'CONFIRMED', pickupAt: { gt: now, lte: new Date(now.getTime() + Math.max(days, 0) * DAY + DAY / 2) } } });
        for (const row of rows) {
          const d = obj(row.details);
          const forTime = row.pickupAt.toISOString();
          if (obj(d.paymentReminder).for === forTime) continue;
          if (row.pickupAt.getTime() - now.getTime() > days * DAY) continue;
          const { b, vars } = await this.bookingVars(row);
          const owed = Math.max(0, Number(b.totalAmount) - this.rentReceived(receiptsOf(row.id)));
          if (owed <= 0) continue;
          vars.amount = inr(owed);
          const r = await this.deliver({ kind: 'payment_due', vars, customerId: row.customerId, phone: str(b.customerPhone), ref: row.id });
          await this.bookings.setServerDetails(row.id, { paymentReminder: { for: forTime, at: new Date().toISOString(), amount: owed, channels: r.channels } });
          done.payments++;
        }
      }

      // Balance due after return: every few days while unpaid, up to the set number of times
      if (rules.balance_due.enabled && (rules.balance_due.maxTimes ?? 0) > 0) {
        const every = (rules.balance_due.everyDays ?? 3) * DAY;
        const rows = await this.prisma.booking.findMany({ where: { status: 'COMPLETED', details: { path: ['settlement', 'balanceDue'], gt: 0 } } });
        for (const row of rows) {
          const d = obj(row.details);
          const br = obj(d.balanceReminder);
          const count = Number(br.count) || 0;
          if (count >= (rules.balance_due.maxTimes ?? 3)) continue;
          const last = Date.parse(str(br.last) || str(obj(d.settlement).on)) || 0;
          if (Date.now() - last < every) continue;
          const { b, vars } = await this.bookingVars(row);
          const owed = this.chargesOutstanding(b, receiptsOf(row.id));
          if (owed <= 0) continue;
          vars.amount = inr(owed);
          await this.deliver({ kind: 'balance_due', vars, customerId: row.customerId, phone: str(b.customerPhone), ref: row.id });
          await this.bookings.setServerDetails(row.id, { balanceReminder: { count: count + 1, last: new Date().toISOString(), amount: owed } });
          done.balances++;
        }
      }

      // Loan EMI: days before each car's due date, once per due date
      if (rules.emi_due.enabled) {
        done.emis = await this.emiReminders(rules.emi_due.daysBefore ?? 3, book);
      }

      // Daily summary: once a day, at or after the set time
      if (rules.daily_summary.enabled) {
        const today = now.toISOString().slice(0, 10);
        const hhmm = now.toISOString().slice(11, 16);
        const last = obj(await this.store.setting<Json>(SUMMARY_LOG, {}));
        if (hhmm >= (rules.daily_summary.at ?? '21:00') && last.date !== today) {
          await this.sendDailySummary(false);
          done.summary = 1;
        }
      }
    } catch (e) {
      this.log.warn(`Scheduled messages failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
    if (done.returns || done.payments || done.balances || done.emis || done.summary) this.log.log(`Reminders sent: ${JSON.stringify(done)}`);
    return done;
  }

  private async emiReminders(daysBefore: number, book: Json) {
    const terms = (book.loanTerms as Json[]) ?? [];
    const sentLog = obj(await this.store.setting<Json>(EMI_LOG, {}));
    const today = wallNow().toISOString().slice(0, 10);
    const nextMonthFirst = (() => {
      const w = wallNow();
      const d = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth() + 1, 1));
      return d.toISOString().slice(0, 10);
    })();
    const cars = await this.prisma.vehicle.findMany({ where: { status: { not: 'SOLD' } }, select: { id: true, name: true, registrationNo: true, details: true } });
    let sent = 0;
    for (const v of cars) {
      const loan = obj(obj(v.details).loanDetails);
      if (!Object.keys(loan).length || !(Number(loan.emiAmount) > 0)) continue;
      if ((Number(loan.paidMonths) || 0) >= (Number(loan.tenureMonths) || 0)) continue;
      const due = str(terms.find((t) => t.vehicleId === v.id)?.nextDue) || nextMonthFirst;
      const daysLeft = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
      if (daysLeft > daysBefore) continue;
      if (sentLog[v.id] === due) continue;
      await this.deliver({ kind: 'emi_due', vars: { car: `${v.name} (${v.registrationNo})`, bank: str(loan.bankName) || 'the bank', amount: inr(loan.emiAmount), date: dayLabel(due) }, ref: v.id, title: `Loan EMI due ${daysLeft < 0 ? '(overdue)' : ''}`.trim() });
      sentLog[v.id] = due;
      sent++;
    }
    if (sent) await this.store.saveSetting(EMI_LOG, sentLog, 'KeyGo (automatic)');
    return sent;
  }
}
