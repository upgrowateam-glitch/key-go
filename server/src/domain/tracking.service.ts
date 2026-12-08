import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Booking } from '@prisma/client';
import { isIsoDate, todayIst } from '../common/dates';
import { TraccarService, type GpsPosition } from '../gps/traccar.service';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { wallNow } from './booking-rules';
import { BookingsService } from './bookings.service';
import { bookingToApi, type Json } from './mappers';
import { StoreService } from './store.service';

const CHECK_EVERY_MS = 15 * 60 * 1000;
const HOUR = 3_600_000;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
/** A real time (ISO) as KeyGo's wall-clock India time, the way booking times are stored. */
const toWall = (iso: unknown) => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t + 330 * 60000) : null;
};
const round1 = (n: number) => Math.round(n * 10) / 10;
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
/** "2 days 5 h", "7 h", "35 min" */
export const hoursLabel = (h: number) => {
  if (h < 1) return `${Math.max(0, Math.round(h * 60))} min`;
  const d = Math.floor(h / 24);
  const rest = Math.round(h - d * 24);
  return d ? `${d} day${d === 1 ? '' : 's'}${rest ? ` ${rest} h` : ''}` : `${Math.round(h)} h`;
};
const wallLabel = (d: Date) => {
  const day = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' }).toUpperCase();
  return `${day}, ${time}`;
};

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
type Policies = Awaited<ReturnType<BookingsService['bookingPolicies']>>;

/**
 * Level 8 rental tracking, worked out on the server: real handover and return times (from the inspections), time
 * used, km so far (GPS device or odometer update), allowed and extra km, lateness and the late fee, the return status,
 * a once-only overdue alert, and fleet utilization from real use.
 */
@Injectable()
export class TrackingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Tracking');
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    private readonly traccar: TraccarService,
    private readonly whatsapp: WhatsAppService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.alertOverdue().catch((e) => this.log.warn((e as Error).message)), CHECK_EVERY_MS);
    setTimeout(() => void this.alertOverdue().catch(() => undefined), 45_000).unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async gpsByVehicle(): Promise<{ connected: boolean; byVehicle: Map<string, GpsPosition>; linked: Set<string> }> {
    const vehicles = await this.prisma.vehicle.findMany({ select: { id: true, gpsDeviceId: true } });
    const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
    const linked = new Set(vehicles.filter((v) => key(v.gpsDeviceId)).map((v) => v.id));
    if (!this.traccar.configured) return { connected: false, byVehicle: new Map(), linked };
    try {
      const positions = await this.traccar.positions();
      const byDevice = new Map(positions.map((p) => [key(p.deviceId), p]));
      const byVehicle = new Map(vehicles.filter((v) => byDevice.has(key(v.gpsDeviceId))).map((v) => [v.id, byDevice.get(key(v.gpsDeviceId))!]));
      return { connected: true, byVehicle, linked };
    } catch {
      return { connected: false, byVehicle: new Map(), linked };
    }
  }

  /** The GPS distance counter of a car right now (km), when its device reports one. */
  async gpsTotalKm(vehicleId: string): Promise<number | null> {
    const { byVehicle } = await this.gpsByVehicle();
    return byVehicle.get(vehicleId)?.totalKm ?? null;
  }

  /** Tracking facts for one booking. */
  info(row: Booking, inspections: Map<string, Json>, policies: Policies, gps?: { position?: GpsPosition; linked: boolean; connected: boolean }) {
    const b = bookingToApi(row);
    const d = obj(row.details);
    const pickupInsp = d.pickupInspectionId ? inspections.get(String(d.pickupInspectionId)) : undefined;
    const returnInsp = d.returnInspectionId ? inspections.get(String(d.returnInspectionId)) : undefined;
    const now = wallNow();
    const started = row.status === 'ACTIVE' || row.status === 'COMPLETED';
    // Real handover and return times come from the inspections (older rentals fall back to the planned times)
    const startedAt = toWall(pickupInsp?.recordedAt) ?? (started ? row.pickupAt : null);
    const returnedAt = toWall(returnInsp?.recordedAt) ?? (row.status === 'COMPLETED' ? row.returnAt : null);
    const bookedHours = (row.returnAt.getTime() - row.pickupAt.getTime()) / HOUR;
    const usedUntil = returnedAt ?? (row.status === 'ACTIVE' ? now : null);
    const usedHours = startedAt && usedUntil ? Math.max(0, (usedUntil.getTime() - startedAt.getTime()) / HOUR) : 0;
    const lateRef = returnedAt ?? (row.status === 'ACTIVE' ? now : null);
    const lateMinutes = lateRef ? Math.max(0, Math.round((lateRef.getTime() - row.returnAt.getTime()) / 60000)) : 0;
    // Each hour (or part of one) after the grace period is charged
    const lateHoursCharged = lateMinutes > policies.lateGraceMinutes ? Math.ceil((lateMinutes - policies.lateGraceMinutes) / 60) : 0;
    const lateFee = lateHoursCharged * policies.lateFeePerHour;

    // Km: from the return inspection when returned, else the GPS distance since handover, else the last odometer update
    const gpsStartKm = Number(d.gpsStartKm);
    const gpsNowKm = gps?.position?.totalKm ?? null;
    let kmSoFar: number | null = null;
    let kmSource: 'return inspection' | 'gps' | 'odometer update' | 'pickup' | 'none' = 'none';
    if (row.startOdometerKm != null && row.endOdometerKm != null) {
      kmSoFar = row.endOdometerKm - row.startOdometerKm;
      kmSource = 'return inspection';
    } else if (row.status === 'ACTIVE' && Number.isFinite(gpsStartKm) && gpsNowKm != null && gpsNowKm >= gpsStartKm) {
      kmSoFar = round1(gpsNowKm - gpsStartKm);
      kmSource = 'gps';
    } else if (row.status === 'ACTIVE' && d.odometerUpdate) {
      kmSoFar = Number(d.kmDriven) || 0;
      kmSource = 'odometer update';
    } else if (row.status === 'ACTIVE') {
      kmSoFar = Number(d.kmDriven) || 0;
      kmSource = 'pickup';
    }
    const kmAllowed = policies.kmLimitPerDay > 0 ? policies.kmLimitPerDay * Math.max(1, row.days) : null;
    const extraKm = kmAllowed != null && kmSoFar != null ? Math.max(0, Math.round(kmSoFar - kmAllowed)) : 0;
    const extraKmCharge = extraKm * policies.extraKmCharge;

    let status: { label: string; tone: Tone };
    const lateText = lateMinutes >= 60 ? hoursLabel(lateMinutes / 60) : `${lateMinutes} min`;
    if (row.status === 'COMPLETED') status = lateMinutes > policies.lateGraceMinutes ? { label: `Returned late by ${lateText} · closed`, tone: 'warning' } : { label: 'Returned on time · closed', tone: 'success' };
    else if (row.status === 'ACTIVE' && returnedAt) status = lateMinutes > policies.lateGraceMinutes ? { label: `Returned late by ${lateText} · to settle`, tone: 'warning' } : { label: 'Returned on time · to settle', tone: 'info' };
    else if (row.status === 'ACTIVE' && lateMinutes > 0) status = { label: `Overdue ${lateText}`, tone: 'danger' };
    else if (row.status === 'ACTIVE' && row.returnAt.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) status = { label: `Due today · ${b.returnTime}`, tone: 'warning' };
    else if (row.status === 'ACTIVE') status = { label: 'Out on trip', tone: 'info' };
    else if (row.status === 'CONFIRMED') status = row.pickupAt < now ? { label: 'Pickup time passed · not handed over', tone: 'warning' } : { label: 'Not picked up yet', tone: 'neutral' };
    else status = { label: String(b.status), tone: 'neutral' };

    return {
      bookingId: row.id,
      vehicleId: row.vehicleId,
      status: b.status,
      plannedStart: `${b.pickupDate} ${b.pickupTime}`,
      plannedEnd: `${b.returnDate} ${b.returnTime}`,
      startedAt: startedAt ? wallLabel(startedAt) : null,
      returnedAt: returnedAt ? wallLabel(returnedAt) : null,
      bookedHours: round1(bookedHours),
      bookedLabel: hoursLabel(bookedHours),
      usedHours: round1(usedHours),
      usedLabel: hoursLabel(usedHours),
      hoursLeft: row.status === 'ACTIVE' && !returnedAt ? round1((row.returnAt.getTime() - now.getTime()) / HOUR) : null,
      progress: bookedHours > 0 ? Math.min(1.5, usedHours / bookedHours) : 0,
      lateMinutes,
      lateHoursCharged,
      lateFee,
      graceMinutes: policies.lateGraceMinutes,
      lateFeePerHour: policies.lateFeePerHour,
      kmSoFar,
      kmSource,
      kmAllowed,
      extraKm,
      extraKmCharge,
      extraKmRate: policies.extraKmCharge,
      returnStatus: status,
      overdueAlertedAt: obj(d.overdueAlert).at ?? null,
      gps: gps ? { linked: gps.linked, connected: gps.connected, position: gps.position ?? null } : undefined,
    };
  }

  private async inspectionsMap() {
    return new Map((await this.store.list('inspections')).map((i) => [String(i.id), i]));
  }

  /** Every rental on the road (and returned but not yet settled), with live tracking. */
  async active() {
    const rows = await this.prisma.booking.findMany({ where: { status: 'ACTIVE' }, orderBy: { returnAt: 'asc' } });
    const [inspections, policies, gps] = await Promise.all([this.inspectionsMap(), this.bookings.bookingPolicies(), this.gpsByVehicle()]);
    return {
      gpsConnected: gps.connected,
      rentals: rows.map((r) => this.info(r, inspections, policies, { position: gps.byVehicle.get(r.vehicleId), linked: gps.linked.has(r.vehicleId), connected: gps.connected })),
    };
  }

  /** Tracking for one booking (any status). */
  async forBooking(id: string) {
    const row = await this.bookings.getBooking(id);
    const [inspections, policies, gps] = await Promise.all([this.inspectionsMap(), this.bookings.bookingPolicies(), this.gpsByVehicle()]);
    return this.info(row, inspections, policies, { position: gps.byVehicle.get(row.vehicleId), linked: gps.linked.has(row.vehicleId), connected: gps.connected });
  }

  /** Staff read the odometer during a rental: km so far is worked out here and the car's reading is updated. */
  async updateOdometer(id: string, odometerIn: unknown, by: string) {
    const row = await this.bookings.getBooking(id);
    if (row.status !== 'ACTIVE') throw new BadRequestException('The odometer can be updated only while the car is out on rent.');
    if (obj(row.details).returnInspectionId) throw new BadRequestException('The car is already returned. The return inspection has the final reading.');
    const odometerKm = Math.round(Number(odometerIn));
    const start = row.startOdometerKm ?? 0;
    if (!Number.isFinite(odometerKm) || odometerKm <= 0 || odometerKm > 3_000_000) throw new BadRequestException('Enter the odometer reading.');
    if (odometerKm < start) throw new BadRequestException(`The odometer must be at least ${start.toLocaleString('en-IN')} km (the pickup reading).`);
    const booking = await this.bookings.setServerDetails(id, { kmDriven: odometerKm - start, odometerUpdate: { odometerKm, by, at: new Date().toISOString() } });
    await this.prisma.vehicle.update({ where: { id: row.vehicleId }, data: { odometerKm } });
    return { booking, customerId: row.customerId ?? undefined };
  }

  /**
   * Once a rental is past its return time plus the grace minutes, staff get an alert and the customer an app
   * notification and WhatsApp message, once for each return time (an extension gives a new return time).
   */
  async alertOverdue() {
    const policies = await this.bookings.bookingPolicies();
    const now = wallNow();
    const due = await this.prisma.booking.findMany({ where: { status: 'ACTIVE', returnAt: { lt: new Date(now.getTime() - policies.lateGraceMinutes * 60000) } } });
    let sent = 0;
    for (const row of due) {
      const d = obj(row.details);
      if (d.returnInspectionId) continue;
      const forTime = row.returnAt.toISOString();
      if (obj(d.overdueAlert).for === forTime) continue;
      const b = bookingToApi(row);
      const lateH = hoursLabel((now.getTime() - row.returnAt.getTime()) / HOUR);
      const fee = policies.lateFeePerHour ? ` A late fee of ${inr(policies.lateFeePerHour)} per hour applies after the first ${policies.lateGraceMinutes} minutes.` : '';
      await this.store.notify({ type: 'alert', title: 'Rental overdue', message: `${row.id} · ${row.customerName} · ${b.vehicleName ?? ''} was due back ${b.returnDate} ${b.returnTime} (${lateH} late).` });
      let whatsapp = false;
      if (row.customerId) {
        await this.store.notify({ type: 'booking', customerId: row.customerId, title: 'Your rental is overdue', message: `Booking ${row.id} was due back on ${b.returnDate} at ${b.returnTime}. Please return the car or ask KeyGo to extend.${fee}` });
      }
      if (row.customerPhone) {
        const first = String(row.customerName ?? '').split(' ')[0] || 'there';
        try {
          await this.whatsapp.sendText(row.customerPhone, `Hi ${first}, your KeyGo rental ${row.id} was due back on ${b.returnDate} at ${b.returnTime}. Please return the car or contact us to extend.${fee}`);
          whatsapp = true;
        } catch {
          // WhatsApp not linked: the app notification still went out
        }
      }
      await this.bookings.setServerDetails(row.id, { overdueAlert: { for: forTime, at: new Date().toISOString(), whatsapp } });
      sent++;
    }
    return { checked: due.length, sent };
  }

  // ---------------------------------------------------------------- utilization

  /**
   * How much each car was really used in a window ending on `end` (default today): hours from handover to return
   * (or until now while on rent), hours booked but never handed over, trips, km and rental income.
   */
  async utilization(daysIn: unknown, endIn?: unknown) {
    const days = [7, 30, 90, 365].includes(Number(daysIn)) ? Number(daysIn) : Math.min(366, Math.max(1, Math.round(Number(daysIn)) || 30));
    const end = isIsoDate(endIn) ? String(endIn) : todayIst();
    const now = wallNow();
    const endOfDay = new Date(`${end}T00:00:00.000Z`);
    endOfDay.setUTCDate(endOfDay.getUTCDate() + 1);
    const windowEnd = endOfDay < now ? endOfDay : now;
    const windowStart = new Date(`${end}T00:00:00.000Z`);
    windowStart.setUTCDate(windowStart.getUTCDate() - (days - 1));
    const [vehicles, rows, inspections] = await Promise.all([
      this.prisma.vehicle.findMany({ where: { status: { not: 'SOLD' } }, select: { id: true, name: true, registrationNo: true, status: true, createdAt: true } }),
      this.prisma.booking.findMany({ where: { status: { in: ['CONFIRMED', 'ACTIVE', 'COMPLETED'] }, pickupAt: { lt: windowEnd } } }),
      this.inspectionsMap(),
    ]);
    const overlap = (a: Date | null, b: Date | null, from: Date) => (a && b ? Math.max(0, (Math.min(b.getTime(), windowEnd.getTime()) - Math.max(a.getTime(), from.getTime())) / HOUR) : 0);
    const out = vehicles.map((v) => {
      // A car added during the window is measured from when it joined the fleet
      const joined = new Date(v.createdAt.getTime() + 330 * 60000);
      const from = joined > windowStart ? joined : windowStart;
      const windowHours = Math.max(1, (windowEnd.getTime() - from.getTime()) / HOUR);
      let usedHours = 0;
      let idleHours = 0;
      let trips = 0;
      let km = 0;
      let income = 0;
      for (const r of rows.filter((x) => x.vehicleId === v.id)) {
        const d = obj(r.details);
        const p = d.pickupInspectionId ? inspections.get(String(d.pickupInspectionId)) : undefined;
        const q = d.returnInspectionId ? inspections.get(String(d.returnInspectionId)) : undefined;
        if (r.status === 'CONFIRMED') {
          // Booked but the car was never handed over: held, not used
          if (r.pickupAt < now) idleHours += overlap(r.pickupAt, r.returnAt < now ? r.returnAt : now, from);
          continue;
        }
        const start = toWall(p?.recordedAt) ?? r.pickupAt;
        const stop = toWall(q?.recordedAt) ?? (r.status === 'COMPLETED' ? r.returnAt : now);
        const h = overlap(start, stop, from);
        if (h <= 0) continue;
        usedHours += h;
        trips++;
        if (r.status === 'COMPLETED' && stop >= from && stop <= windowEnd) {
          if (r.startOdometerKm != null && r.endOdometerKm != null) km += Math.max(0, r.endOdometerKm - r.startOdometerKm);
          income += r.totalPaise / 100;
        } else if (r.status === 'ACTIVE') {
          km += Number(d.kmDriven) || 0;
        }
      }
      return {
        vehicleId: v.id,
        name: v.name,
        vehicleNumber: v.registrationNo,
        status: v.status,
        windowHours: round1(windowHours),
        usedHours: round1(usedHours),
        usedDays: round1(usedHours / 24),
        idleBookedHours: round1(idleHours),
        pct: Math.min(100, Math.round((usedHours / windowHours) * 100)),
        trips,
        km,
        income: Math.round(income),
      };
    });
    out.sort((a, b) => b.pct - a.pct);
    const fleetAvg = out.length ? Math.round(out.reduce((s, r) => s + r.pct, 0) / out.length) : 0;
    return {
      days,
      windowStart: windowStart.toISOString().slice(0, 10),
      windowEnd: end,
      fleetAvg,
      totals: { usedHours: round1(out.reduce((s, r) => s + r.usedHours, 0)), trips: out.reduce((s, r) => s + r.trips, 0), km: out.reduce((s, r) => s + r.km, 0), income: out.reduce((s, r) => s + r.income, 0) },
      rows: out,
    };
  }
}
