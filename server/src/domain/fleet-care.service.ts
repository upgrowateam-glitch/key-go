import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma, Vehicle } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { isIsoDate, isoDate, todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { MessagesService } from '../messaging/messages.service';
import { wallNow } from './booking-rules';
import { BookingsService } from './bookings.service';
import { plain, readRow, type StatementRow, type StatementRowIn } from './fastag-statement';
import { bookingToApi, type Json } from './mappers';
import { StoreService } from './store.service';

export const SETTING_MAINTENANCE_INTERVALS = 'maintenance.intervals';
const ALERT_LOG_KEY = 'maintenance.alertLog';
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const DAY = 86_400_000;

export interface MaintenanceIntervals {
  oilChangeKm: number;
  oilChangeMonths: number;
  brakePadKm: number;
  serviceKm: number;
  serviceMonths: number;
  /** Warn this many km / days before a service is due. */
  warnKm: number;
  warnDays: number;
}

export const DEFAULT_MAINTENANCE_INTERVALS: MaintenanceIntervals = { oilChangeKm: 5000, oilChangeMonths: 6, brakePadKm: 15000, serviceKm: 10000, serviceMonths: 12, warnKm: 500, warnDays: 15 };

type Kind = 'Oil change' | 'Brake pad' | 'Service' | 'Insurance' | 'PUC';
type Stage = 'ok' | 'soon' | 'overdue' | 'unknown';
export interface DueItem {
  vehicleId: string;
  vehicleName: string;
  vehicleNumber: string;
  kind: Kind;
  stage: Stage;
  /** Short reason, e.g. "Due at 35,000 km (420 km left)" or "Expires 12 Jan 2027 (5 days)". */
  label: string;
  dueKm?: number;
  kmLeft?: number;
  dueDate?: string;
  daysLeft?: number;
  lastDone?: { date: string; km?: number };
}

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const km = (n: number) => `${Math.round(n).toLocaleString('en-IN')} km`;
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const addMonths = (iso: string, months: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
};
const daysUntil = (iso: string, today: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
const positive = (v: unknown, fallback: number, max = 1_000_000) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
};
/** "2026-12-08 08:30 AM" → wall-clock Date (as booking times are stored). */
const wallAt = (dateTime: string) => {
  const m = /^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(dateTime.trim());
  if (!m) return null;
  let h = Number(m[2]) % 12;
  if (m[4].toUpperCase() === 'PM') h += 12;
  return new Date(`${m[1]}T${String(h).padStart(2, '0')}:${m[3]}:00.000Z`);
};

/**
 * Level 9 maintenance and FASTag on the server: when each car's oil change, brake pads, service, insurance and PUC are
 * due (from Settings → Maintenance intervals and the service log), a daily check that alerts staff (and KeyGo's
 * WhatsApp) once per stage, the insurance/PUC check before handover, and the FASTag balance, tolls and recharges.
 */
@Injectable()
export class FleetCareService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('FleetCare');
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    private readonly whatsapp: WhatsAppService,
    private readonly messages: MessagesService,
  ) {}

  onModuleInit() {
    // The daily summary counts what is due soon or overdue
    this.messages.fleetAlertCount = async () => (await this.dueList()).items.filter((i) => this.alertStage(i)).length;
    this.timer = setInterval(() => void this.checkReminders().catch((e) => this.log.warn((e as Error).message)), CHECK_EVERY_MS);
    setTimeout(() => void this.checkReminders().catch(() => undefined), 60_000).unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async intervals(): Promise<MaintenanceIntervals> {
    const s = obj(await this.store.setting<Json>(SETTING_MAINTENANCE_INTERVALS, {}));
    const d = DEFAULT_MAINTENANCE_INTERVALS;
    return {
      oilChangeKm: positive(s.oilChangeKm, d.oilChangeKm),
      oilChangeMonths: positive(s.oilChangeMonths, d.oilChangeMonths, 120),
      brakePadKm: positive(s.brakePadKm, d.brakePadKm),
      serviceKm: positive(s.serviceKm, d.serviceKm),
      serviceMonths: positive(s.serviceMonths, d.serviceMonths, 120),
      warnKm: positive(s.warnKm, d.warnKm, 100_000),
      warnDays: positive(s.warnDays, d.warnDays, 365),
    };
  }

  // ---------------------------------------------------------------- what is due

  /** Everything each car needs, worked out from the service log, the odometer and the insurance and PUC dates. */
  async dueList(): Promise<{ intervals: MaintenanceIntervals; items: DueItem[] }> {
    const [vehicles, logs, intervals] = await Promise.all([
      this.prisma.vehicle.findMany({ where: { status: { not: 'SOLD' } }, orderBy: { name: 'asc' } }),
      this.store.list('maintenanceLogs'),
      this.intervals(),
    ]);
    const today = todayIst();
    const items: DueItem[] = [];
    for (const v of vehicles) {
      const base = { vehicleId: v.id, vehicleName: v.name, vehicleNumber: v.registrationNo };
      const done = logs.filter((l) => l.vehicleId === v.id && l.status !== 'Scheduled' && l.status !== 'In Progress');
      const service = (kind: 'Oil change' | 'Brake pad' | 'Service', everyKm: number, everyMonths: number) => {
        // The last time it was done: the newest log of that kind (a general service also counts as an oil change)
        const last = done
          .filter((l) => l.category === kind || (kind === 'Oil change' && l.category === 'Service'))
          .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
        if (!last) {
          items.push({ ...base, kind, stage: 'unknown', label: `No ${kind.toLowerCase()} logged yet: log the last one to start reminders` });
          return;
        }
        const lastKm = Number(last.odometerKm);
        const dueKm = Number.isFinite(lastKm) && lastKm > 0 && everyKm ? lastKm + everyKm : Number(last.nextServiceKm) > 0 ? Number(last.nextServiceKm) : undefined;
        const dueDate = everyMonths && isIsoDate(last.date) ? addMonths(String(last.date), everyMonths) : undefined;
        const kmLeft = dueKm !== undefined ? dueKm - v.odometerKm : undefined;
        const daysLeft = dueDate ? daysUntil(dueDate, today) : undefined;
        const over = (kmLeft !== undefined && kmLeft <= 0) || (daysLeft !== undefined && daysLeft < 0);
        const soon = (kmLeft !== undefined && kmLeft <= intervals.warnKm) || (daysLeft !== undefined && daysLeft <= intervals.warnDays);
        const parts = [
          dueKm !== undefined ? `${km(dueKm)} (${kmLeft! <= 0 ? `${km(-kmLeft!)} over` : `${km(kmLeft!)} left`})` : '',
          dueDate ? `${dayLabel(dueDate)} (${daysLeft! < 0 ? `${-daysLeft!} days late` : `${daysLeft} days`})` : '',
        ].filter(Boolean);
        items.push({
          ...base,
          kind,
          stage: over ? 'overdue' : soon ? 'soon' : 'ok',
          label: `Due at ${parts.join(' or ')}, whichever comes first`,
          dueKm,
          kmLeft,
          dueDate,
          daysLeft,
          lastDone: { date: String(last.date), km: Number.isFinite(lastKm) && lastKm > 0 ? lastKm : undefined },
        });
      };
      service('Oil change', intervals.oilChangeKm, intervals.oilChangeMonths);
      service('Brake pad', intervals.brakePadKm, 0);
      service('Service', intervals.serviceKm, intervals.serviceMonths);
      for (const [kind, date] of [
        ['Insurance', v.insuranceExpiry],
        ['PUC', v.pucExpiry],
      ] as const) {
        if (!date) {
          items.push({ ...base, kind, stage: 'unknown', label: `No ${kind === 'PUC' ? 'PUC' : 'insurance'} expiry date saved` });
          continue;
        }
        const due = isoDate(date);
        const left = daysUntil(due, today);
        items.push({
          ...base,
          kind,
          stage: left < 0 ? 'overdue' : left <= 30 ? 'soon' : 'ok',
          label: left < 0 ? `Expired on ${dayLabel(due)}` : `Expires ${dayLabel(due)} (${left === 0 ? 'today' : `${left} day${left === 1 ? '' : 's'}`})`,
          dueDate: due,
          daysLeft: left,
        });
      }
    }
    return { intervals, items };
  }

  /** The stage an alert is sent for: services when due soon / overdue; insurance and PUC at 30, 15, 7, 1 days and expired. */
  private alertStage(i: DueItem): string | null {
    if (i.stage === 'unknown' || i.stage === 'ok') return null;
    if (i.kind === 'Insurance' || i.kind === 'PUC') {
      const d = i.daysLeft ?? 0;
      return d < 0 ? 'expired' : d <= 1 ? '1d' : d <= 7 ? '7d' : d <= 15 ? '15d' : '30d';
    }
    return i.stage;
  }

  /** Daily check: one alert per car, item and stage (a new due date or km starts again). */
  async checkReminders() {
    const { items } = await this.dueList();
    const sentLog = obj(await this.store.setting<Json>(ALERT_LOG_KEY, {}));
    const fresh: DueItem[] = [];
    for (const i of items) {
      const stage = this.alertStage(i);
      if (!stage) continue;
      const key = `${i.vehicleId}|${i.kind}`;
      const mark = `${stage}|${i.dueDate ?? ''}|${i.dueKm ?? ''}`;
      if (sentLog[key] === mark) continue;
      sentLog[key] = mark;
      fresh.push(i);
      const what = i.kind === 'Insurance' ? 'Insurance renewal' : i.kind === 'PUC' ? 'PUC renewal' : i.kind;
      await this.store.notify({ type: 'alert', title: `${what} ${i.stage === 'overdue' ? 'overdue' : 'due soon'}`, message: `${i.vehicleName} · ${i.vehicleNumber}: ${i.label}.` });
    }
    let whatsapp = false;
    if (fresh.length) {
      // Level 12: to KeyGo's phone by WhatsApp/SMS as set in Message settings, and written to the delivery log
      const lines = fresh.slice(0, 12).map((i) => `• ${i.vehicleNumber} ${i.kind}: ${i.label}`);
      const alerts = `${lines.join('\n')}${fresh.length > 12 ? `\n…and ${fresh.length - 12} more in Maintenance.` : ''}`;
      const res = await this.messages.deliver({ kind: 'fleet_alerts', vars: { alerts }, title: `Fleet reminders (${fresh.length})` });
      whatsapp = res.channels.includes('whatsapp');
    }
    if (fresh.length) await this.store.saveSetting(ALERT_LOG_KEY, sentLog, 'maintenance-check');
    return { checked: items.length, alerted: fresh.length, whatsapp };
  }

  // ---------------------------------------------------------------- insurance and PUC before handover

  /** Refuses to hand over a car whose insurance or PUC has expired or runs out before the rental ends. */
  async assertRoadLegal(vehicleId: string, returnAt: Date) {
    const v = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { insuranceExpiry: true, pucExpiry: true, name: true } });
    if (!v) return;
    const end = returnAt.toISOString().slice(0, 10);
    const problems = [
      v.insuranceExpiry && isoDate(v.insuranceExpiry) < end ? `insurance ${isoDate(v.insuranceExpiry) < todayIst() ? 'expired' : 'expires'} on ${dayLabel(isoDate(v.insuranceExpiry))}` : '',
      v.pucExpiry && isoDate(v.pucExpiry) < end ? `PUC ${isoDate(v.pucExpiry) < todayIst() ? 'expired' : 'expires'} on ${dayLabel(isoDate(v.pucExpiry))}` : '',
    ].filter(Boolean);
    if (problems.length) {
      throw new BadRequestException(`${v.name} can't be handed over: its ${problems.join(' and ')}, before this rental ends. Renew it and update the date in Maintenance → Renewal reminders.`);
    }
  }

  // ---------------------------------------------------------------- FASTag

  private async vehicle(id: string) {
    const v = await this.prisma.vehicle.findUnique({ where: { id } });
    if (!v) throw new NotFoundException('Vehicle not found.');
    return v;
  }

  /** Balance and status of a car's tag (status Blacklisted / Inactive is set by staff; Low Balance follows the balance). */
  private fastagState(v: Vehicle, balance: number) {
    const d = obj(v.details);
    const threshold = positive(d.fastagLowThreshold, 500);
    const manual = d.fastagStatus === 'Blacklisted' || d.fastagStatus === 'Inactive' ? d.fastagStatus : null;
    return { threshold, status: manual ?? (!v.fastagId ? 'Inactive' : balance < threshold ? 'Low Balance' : 'Active') };
  }

  /** Changes a car's FASTag balance (under a lock per car); alerts staff once when it drops below the low-balance level. */
  private async moveBalance(vehicleId: string, delta: number, extra: Json = {}) {
    return this.store.withLock(`fastag:${vehicleId}`, async () => {
      const v = await this.vehicle(vehicleId);
      const d = obj(v.details);
      const before = Number(d.fastagBalance) || 0;
      const balance = Math.max(0, Math.round(before + delta));
      const { threshold, status } = this.fastagState(v, balance);
      const crossedLow = balance < threshold && !d.fastagLowAlerted;
      const details = { ...d, ...extra, fastagBalance: balance, fastagStatus: status, fastagLowAlerted: balance < threshold ? true : false };
      await this.prisma.vehicle.update({ where: { id: vehicleId }, data: { details: details as Prisma.InputJsonValue } });
      if (crossedLow && v.fastagId) {
        await this.store.notify({ type: 'alert', title: 'FASTag balance low', message: `${v.name} · ${v.registrationNo}: ${inr(balance)} left (low level ${inr(threshold)}). Recharge in your bank's FASTag app, then record it in FASTag.` });
      }
      return { balance, status, vehicle: v };
    });
  }

  /** The rental the car was on at a moment (handover to return, or until now while still out). */
  private async rentalAt(vehicleId: string, at: Date) {
    const rows = await this.prisma.booking.findMany({ where: { vehicleId, status: { in: ['ACTIVE', 'COMPLETED'] }, pickupAt: { lte: new Date(at.getTime() + DAY) } }, orderBy: { pickupAt: 'desc' }, take: 20 });
    const inspections = new Map((await this.store.list('inspections')).map((i) => [String(i.id), i]));
    const wall = (iso: unknown) => (typeof iso === 'string' && Number.isFinite(Date.parse(iso)) ? new Date(Date.parse(iso) + 330 * 60000) : null);
    for (const r of rows) {
      const d = obj(r.details);
      const start = wall(inspections.get(String(d.pickupInspectionId))?.recordedAt) ?? r.pickupAt;
      const end = wall(inspections.get(String(d.returnInspectionId))?.recordedAt) ?? (r.status === 'ACTIVE' ? wallNow() : r.returnAt);
      if (at >= start && at <= end) return r;
    }
    return null;
  }

  /**
   * Records a toll. It is linked to the rental the car was on at that time (or to the booking staff chose), the car's
   * FASTag balance goes down, and a toll on a rental that is already closed goes onto that booking's balance due.
   */
  async recordToll(body: Json, by: string) {
    const vehicleId = str(body.vehicleId);
    const plazaName = str(body.plazaName).slice(0, 120);
    const amount = Math.round(Number(body.amount));
    const dateTime = str(body.dateTime).toUpperCase();
    if (!vehicleId) throw new BadRequestException('Choose the vehicle.');
    if (plazaName.length < 3) throw new BadRequestException('Enter the toll plaza.');
    if (!Number.isFinite(amount) || amount <= 0 || amount > 50_000) throw new BadRequestException('Enter the toll amount.');
    const at = wallAt(dateTime);
    if (!at) throw new BadRequestException('Enter the date and time, like 2026-12-08 08:30 AM.');
    if (at > new Date(wallNow().getTime() + 5 * 60000)) throw new BadRequestException('The toll time cannot be in the future.');
    const v = await this.vehicle(vehicleId);
    let booking = body.bookingId ? await this.prisma.booking.findUnique({ where: { id: str(body.bookingId) } }) : await this.rentalAt(vehicleId, at);
    if (booking && booking.vehicleId !== vehicleId) throw new BadRequestException('That booking is for another car.');
    if (body.companyTrip === true) booking = null;
    const id = `FT-${Date.now().toString(36).toUpperCase()}${randomBytes(2).toString('hex').toUpperCase()}`;
    const { balance } = await this.moveBalance(vehicleId, -amount);
    const b = booking ? bookingToApi(booking) : null;
    const record: Json = {
      vehicleId,
      vehicleNumber: v.registrationNo,
      plazaName,
      amount,
      dateTime,
      balanceRemaining: balance,
      bookingId: booking?.id,
      customerId: booking?.customerId ?? undefined,
      customerName: booking?.customerName,
      billedToCustomer: false,
      linkedBy: body.bookingId ? 'staff' : booking ? 'auto' : undefined,
      recordedBy: by,
      recordedAt: new Date().toISOString(),
      server: true,
      ...(str(body.statementRef) ? { statementRef: str(body.statementRef).slice(0, 60), source: 'statement' } : {}),
    };
    let saved = await this.store.put('fastagLogs', id, record);
    // A toll that arrives after the rental was closed is added to what the customer still owes
    if (booking?.status === 'COMPLETED') saved = (await this.billToll(id, by)).toll;
    return { toll: saved, balance, booking: b, customerId: booking?.customerId ?? undefined };
  }

  /**
   * Bills a toll to the customer: on a rental still open it is added to the booking's toll charges (settled at
   * closing); on a closed rental it goes onto the balance due, and the customer is told.
   */
  async billToll(id: string, by: string) {
    const fromRecords = await this.store.get('fastagLogs', id);
    const manualDoc = fromRecords ? null : ((await this.store.setting<Json[]>('fastag.manual', [])) ?? []);
    const toll = fromRecords ?? manualDoc?.find((l) => l.id === id) ?? null;
    if (!toll) throw new NotFoundException('Toll not found.');
    if (toll.billedToCustomer) throw new BadRequestException('This toll is already billed to the customer.');
    if (!toll.bookingId) throw new BadRequestException('This toll is a company trip (no rental). Link it to a booking first.');
    const row = await this.bookings.getBooking(String(toll.bookingId));
    const amount = Number(toll.amount) || 0;
    let how: 'toll charges' | 'balance due';
    if (row.status === 'COMPLETED') {
      await this.addAfterClose(row.id, amount, 'toll', `A toll of ${inr(amount)} at ${toll.plazaName} (${toll.dateTime})`);
      how = 'balance due';
    } else if (row.status === 'ACTIVE') {
      await this.bookings.setServerDetails(row.id, {}, { tollChargesPaise: (row.tollChargesPaise ?? 0) + amount * 100 });
      how = 'toll charges';
    } else {
      throw new BadRequestException('Only tolls on a rental in progress or closed can be billed.');
    }
    const patch = { billedToCustomer: true, billedAs: how, billedBy: by, billedAt: new Date().toISOString() };
    let saved: Json;
    if (fromRecords) saved = (await this.store.patch('fastagLogs', id, patch))!;
    else {
      const next = manualDoc!.map((l) => (l.id === id ? { ...l, ...patch } : l));
      await this.store.saveSetting('fastag.manual', next, by);
      saved = next.find((l) => l.id === id)!;
    }
    return { toll: saved, booking: bookingToApi(await this.bookings.getBooking(row.id)), customerId: row.customerId ?? undefined, how };
  }

  /**
   * Adds a toll or a fine that came in after a rental was closed to what the customer still owes (the booking's
   * balance due), and tells the customer. It is paid at the counter as "Return charges".
   */
  async addAfterClose(bookingId: string, amountIn: unknown, kind: 'toll' | 'fine', what: string) {
    const amount = Math.round(Number(amountIn));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) throw new BadRequestException('Enter the amount.');
    const row = await this.bookings.getBooking(bookingId);
    if (row.status !== 'COMPLETED') throw new BadRequestException('Only a closed rental can get charges added afterwards.');
    const s = obj(obj(row.details).settlement);
    const add = (k: string) => (Number(s[k]) || 0) + amount;
    const settlement =
      kind === 'toll'
        ? { ...s, lateTolls: add('lateTolls'), toll: add('toll'), total: add('total'), balanceDue: add('balanceDue') }
        : { ...s, lateFines: add('lateFines'), fine: add('fine'), total: add('total'), balanceDue: add('balanceDue') };
    const booking = await this.bookings.setServerDetails(
      row.id,
      { settlement },
      kind === 'toll' ? { tollChargesPaise: (row.tollChargesPaise ?? 0) + amount * 100 } : { fineChargesPaise: (row.fineChargesPaise ?? 0) + amount * 100 },
    );
    if (row.customerId) {
      await this.store.notify({
        type: 'booking',
        customerId: row.customerId,
        title: kind === 'toll' ? 'Toll added to your booking' : 'Fine added to your booking',
        message: `${what} during booking ${row.id} came in after the rental was closed. Please pay it at the KeyGo counter.`,
      });
    }
    return { booking, customerId: row.customerId ?? undefined };
  }

  /** Removes a wrong toll entry and puts the amount back on the car's balance (not once it is billed). */
  async deleteToll(id: string) {
    const toll = await this.store.get('fastagLogs', id);
    if (!toll) throw new NotFoundException('Toll not found.');
    if (toll.billedToCustomer) throw new BadRequestException('This toll is already billed to the customer and cannot be removed.');
    if (toll.vehicleId) await this.moveBalance(String(toll.vehicleId), Number(toll.amount) || 0);
    await this.store.remove('fastagLogs', id);
    return { ok: true };
  }

  /** Records a recharge done in the bank's FASTag app or website (KeyGo does not take the money itself). */
  async recordRecharge(vehicleId: string, body: Json, by: string) {
    const amount = Math.round(Number(body.amount));
    const reference = str(body.reference).slice(0, 60);
    const date = isIsoDate(body.date) ? String(body.date) : todayIst();
    if (!Number.isFinite(amount) || amount < 100 || amount > 100_000) throw new BadRequestException('Enter a recharge amount from ₹100 to ₹1,00,000.');
    if (reference.length < 4) throw new BadRequestException("Enter the bank's reference number for the recharge.");
    if (date > todayIst()) throw new BadRequestException('The recharge date cannot be in the future.');
    const recharges = await this.store.list('fastagRecharges');
    if (recharges.some((r) => r.vehicleId === vehicleId && String(r.reference).toUpperCase() === reference.toUpperCase())) {
      throw new BadRequestException('This recharge reference is already recorded for this car.');
    }
    const { balance, vehicle } = await this.moveBalance(vehicleId, amount);
    const id = `FTR-${Date.now().toString(36).toUpperCase()}`;
    const recharge = await this.store.put('fastagRecharges', id, { vehicleId, vehicleNumber: vehicle.registrationNo, amount, reference, date, balanceAfter: balance, recordedBy: by, recordedAt: new Date().toISOString() });
    // Money paid into the tag is a toll expense for the business
    await this.store.put('financeEntries', `FIN-${id}`, { date, category: 'Toll', direction: 'out', amount, vehicleId, reference: `FASTag recharge ${reference}` });
    return { recharge, balance };
  }

  /** Sets the balance to what the bank shows (for a first setup or a correction), with a reason. */
  async correctBalance(vehicleId: string, body: Json, by: string) {
    const target = Math.round(Number(body.balance));
    const reason = str(body.reason).slice(0, 200);
    if (!Number.isFinite(target) || target < 0 || target > 1_000_000) throw new BadRequestException('Enter the balance shown by the bank.');
    if (reason.length < 3) throw new BadRequestException('Give a reason (for example "opening balance from the bank app").');
    const v = await this.vehicle(vehicleId);
    const before = Number(obj(v.details).fastagBalance) || 0;
    const { balance } = await this.moveBalance(vehicleId, target - before, {
      fastagBalanceLog: [...((obj(v.details).fastagBalanceLog as Json[] | undefined) ?? []).slice(-19), { from: before, to: target, reason, by, at: new Date().toISOString() }],
    });
    return { balance };
  }

  // ---------------------------------------------------------------- bank statement upload (Level 12)

  /**
   * Checks the rows of a bank FASTag statement before anything is saved: which car each row is for (tag ID, car number,
   * or a car number inside the description), which rental the car was on, and whether it is already recorded
   * (same bank reference, or the same car, time and amount), so a statement can be uploaded more than once safely.
   */
  async previewStatement(rowsIn: unknown) {
    const input = Array.isArray(rowsIn) ? (rowsIn as StatementRowIn[]) : [];
    if (!input.length) throw new BadRequestException('The statement has no rows.');
    if (input.length > 3000) throw new BadRequestException('Upload at most 3,000 rows at a time (split the statement by month).');
    const [cars, tolls, recharges] = await Promise.all([
      this.prisma.vehicle.findMany({ where: { status: { not: 'SOLD' } }, select: { id: true, name: true, registrationNo: true, fastagId: true } }),
      this.store.list('fastagLogs'),
      this.store.list('fastagRecharges'),
    ]);
    const byTag = new Map(cars.filter((c) => c.fastagId).map((c) => [plain(c.fastagId), c]));
    const byPlate = new Map(cars.map((c) => [plain(c.registrationNo), c]));
    const tollRefs = new Set(tolls.map((t) => plain(t.statementRef)).filter(Boolean));
    const tollKeys = new Set(tolls.map((t) => `${t.vehicleId}|${String(t.dateTime).toUpperCase()}|${Math.round(Number(t.amount))}`));
    const rechargeRefs = new Set(recharges.map((r) => `${r.vehicleId}|${plain(r.reference)}`));
    const seen = new Set<string>();
    const now = new Date(wallNow().getTime() + 5 * 60000);
    const rows: (Json & { line: number; status: 'new' | 'duplicate' | 'problem' | 'skip'; kind?: StatementRow['kind'] })[] = [];
    for (let i = 0; i < input.length; i++) {
      const r = readRow(input[i] ?? {});
      if ('error' in r) {
        rows.push({ line: i + 1, status: 'problem' as const, reason: r.error });
        continue;
      }
      const car = (r.tag && byTag.get(r.tag)) || (r.vehicle && byPlate.get(r.vehicle)) || (r.text ? cars.find((c) => plain(c.registrationNo).length >= 6 && r.text.includes(plain(c.registrationNo))) : undefined);
      const base = { line: i + 1, kind: r.kind, ref: r.ref, dateTime: r.dateTime, date: r.date, plaza: r.plaza, amount: r.amount, vehicleId: car?.id, vehicleNumber: car?.registrationNo, vehicleName: car?.name };
      const out = (status: 'new' | 'duplicate' | 'problem' | 'skip', reason?: string, extra: Json = {}) => rows.push({ ...base, status, ...(reason ? { reason } : {}), ...extra });
      if (!car) {
        out('problem', r.tag || r.vehicle ? `No car with ${r.tag ? `tag ${r.tag}` : `number ${r.vehicle}`} in the fleet` : 'Car not found (choose the tag ID or vehicle number column)');
        continue;
      }
      if (r.at > now) {
        out('problem', 'The date is in the future');
        continue;
      }
      if (r.reversal) {
        out('skip', 'Refund or reversal from the bank: check it and correct the balance by hand if needed');
        continue;
      }
      const fileKey = `${r.kind}|${car.id}|${r.ref ? plain(r.ref) : `${r.dateTime}|${r.amount}`}`;
      if (seen.has(fileKey)) {
        out('duplicate', 'Twice in this file');
        continue;
      }
      seen.add(fileKey);
      if (r.kind === 'toll') {
        if (r.amount > 50_000) {
          out('problem', 'Toll amount looks wrong (over ₹50,000)');
          continue;
        }
        if ((r.ref && tollRefs.has(plain(r.ref))) || tollKeys.has(`${car.id}|${r.dateTime}|${Math.round(r.amount)}`)) {
          out('duplicate', 'Already recorded');
          continue;
        }
        const rental = await this.rentalAt(car.id, r.at);
        out('new', undefined, rental ? { bookingId: rental.id, customerName: rental.customerName, rentalClosed: rental.status === 'COMPLETED' } : { companyTrip: true });
      } else {
        if (!r.ref || r.ref.length < 4) {
          out('problem', 'A recharge needs the bank reference (choose the reference column)');
          continue;
        }
        if (r.amount < 100) {
          out('skip', 'Credit under ₹100: not a recharge (cashback or a small refund?)');
          continue;
        }
        if (rechargeRefs.has(`${car.id}|${plain(r.ref)}`)) {
          out('duplicate', 'Recharge already recorded');
          continue;
        }
        out('new');
      }
    }
    const count = (st: string, kind?: string) => rows.filter((x) => x.status === st && (!kind || ('kind' in x && x.kind === kind))).length;
    return {
      rows,
      totals: { rows: rows.length, newTolls: count('new', 'toll'), newRecharges: count('new', 'recharge'), duplicates: count('duplicate'), problems: count('problem'), skipped: count('skip') },
    };
  }

  /** Saves the new rows of a statement (checked again here), oldest first: tolls on their rentals, recharges on the balance. */
  async importStatement(rowsIn: unknown, by: string) {
    return this.store.withLock('fastag:statement', async () => {
      const preview = await this.previewStatement(rowsIn);
      const fresh = (preview.rows.filter((r) => r.status === 'new') as unknown as (Json & { kind: StatementRow['kind']; dateTime: string; date: string })[]).sort((a, b) => String(a.date + a.dateTime).localeCompare(String(b.date + b.dateTime)));
      let tolls = 0;
      let recharges = 0;
      let billed = 0;
      const failed: { line: number; reason: string }[] = [];
      for (const r of fresh) {
        try {
          if (r.kind === 'toll') {
            const res = await this.recordToll({ vehicleId: r.vehicleId, plazaName: str(r.plaza).length >= 3 ? r.plaza : 'Toll (bank statement)', amount: r.amount, dateTime: r.dateTime, statementRef: r.ref }, by);
            tolls++;
            if (res.toll && (res.toll as Json).billedToCustomer) billed++;
          } else {
            await this.recordRecharge(String(r.vehicleId), { amount: r.amount, reference: r.ref, date: r.date }, by);
            recharges++;
          }
        } catch (e) {
          failed.push({ line: Number(r.line), reason: (e as Error).message });
        }
      }
      return { tolls, recharges, billedToClosedRentals: billed, duplicates: preview.totals.duplicates, problems: preview.totals.problems, skipped: preview.totals.skipped, failed };
    });
  }
}
