import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { BookingsService } from './bookings.service';
import { bookingToApi, type Json } from './mappers';
import { StoreService } from './store.service';
import { TrackingService } from './tracking.service';
import { FINANCE_BOOK_KEY } from './finance-book';
import { FleetCareService } from './fleet-care.service';

export const SETTING_INSPECTION_RATES = 'inspections.rates';

export interface InspectionRates {
  /** Charged for every 10% of the tank the car comes back lower than it went out. */
  fuelPer10Percent: number;
  /** Suggested repair cost by severity (staff can change it for each mark). */
  damage: { Minor: number; Moderate: number; Major: number };
}

export const DEFAULT_INSPECTION_RATES: InspectionRates = { fuelPer10Percent: 300, damage: { Minor: 1500, Moderate: 5000, Major: 15000 } };

export const CAR_ZONES = [
  'Front bumper',
  'Bonnet',
  'Windshield',
  'Roof',
  'Rear glass',
  'Boot',
  'Rear bumper',
  'Left front door',
  'Left rear door',
  'Right front door',
  'Right rear door',
  'Left front wheel',
  'Right front wheel',
  'Left rear wheel',
  'Right rear wheel',
];
const KINDS = ['Scratch', 'Dent', 'Crack', 'Paint chip'];
const SEVERITIES = ['Minor', 'Moderate', 'Major'];
export const PHOTO_SLOTS = ['Front', 'Rear', 'Left side', 'Right side', 'Fuel gauge', 'Interior', 'Odometer', 'Boot', 'Tyres'];
/** The fuel gauge photo is the evidence for the pickup and return fuel levels (fuel shortage charges). */
export const REQUIRED_PHOTOS = ['Front', 'Rear', 'Left side', 'Right side', 'Fuel gauge'];

/** A fuel shortage charge found at return waits for the Owner (or whoever has "Fuel charge approval") to decide. */
export type FuelReviewStatus = 'pending' | 'confirmed' | 'changed' | 'waived';
export interface FuelReview {
  status: FuelReviewStatus;
  pickupPercent: number | null;
  returnPercent: number;
  /** Percentage points of the tank missing at return (0 when it came back the same or fuller). */
  shortage: number;
  /** The Admin setting used: charge for every 10% of the tank. */
  ratePer10Percent: number;
  suggested: number;
  /** What the inspector proposed (the suggestion unless they typed another amount). */
  proposed: number;
  proposedBy: string;
  proposedAt: string;
  /** Set once decided; the charge on the booking is this amount. */
  amount?: number;
  reason?: string;
  decidedBy?: string;
  decidedAt?: string;
  /** False when the pickup inspection has no fuel gauge photo (rentals handed over before photos were required). */
  pickupPhoto: boolean;
  returnPhoto: boolean;
}

type InspectionType = 'Pickup' | 'Return';
interface Mark {
  id: string;
  zone: string;
  kind: string;
  severity: string;
  estimatedCost: number;
  /** Return only: the same damage was already recorded at pickup, so it is not charged. */
  existing?: boolean;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const money = (n: unknown, max = 10_000_000) => {
  const x = Math.round(Number(n));
  return Number.isFinite(x) && x >= 0 && x <= max ? x : null;
};
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const clockNow = () => new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();

/**
 * Level 7 vehicle handover and inspection. The server saves both inspection reports (photos, existing damage, fuel,
 * odometer, checklist) and they cannot be changed afterwards. The pickup inspection hands the car over (the booking
 * becomes Active); the return inspection compares with the pickup and charges only new damage and missing fuel;
 * closing the rental takes the charges from the deposit first and records anything more as a balance the customer owes.
 */
@Injectable()
export class InspectionsService {
  private readonly root: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    private readonly jwt: JwtService,
    private readonly whatsapp: WhatsAppService,
    private readonly tracking: TrackingService,
    private readonly fleetCare: FleetCareService,
    config: ConfigService,
  ) {
    this.root = resolve(config.get<string>('FILE_STORAGE_DIR') || './storage');
  }

  async rates(): Promise<InspectionRates> {
    const r = obj(await this.store.setting<Json>(SETTING_INSPECTION_RATES, {}));
    const d = obj(r.damage);
    const pick = (v: unknown, fallback: number) => money(v, 1_000_000) ?? fallback;
    return {
      fuelPer10Percent: pick(r.fuelPer10Percent, DEFAULT_INSPECTION_RATES.fuelPer10Percent),
      damage: {
        Minor: pick(d.Minor, DEFAULT_INSPECTION_RATES.damage.Minor),
        Moderate: pick(d.Moderate, DEFAULT_INSPECTION_RATES.damage.Moderate),
        Major: pick(d.Major, DEFAULT_INSPECTION_RATES.damage.Major),
      },
    };
  }

  /** Suggested fuel charge for a drop in tank level (percentage points). */
  fuelCharge(dropPercent: number, rates: InspectionRates) {
    return dropPercent > 0 ? Math.round((dropPercent / 10) * rates.fuelPer10Percent) : 0;
  }

  // ---------------------------------------------------------------- reading the form

  private readMarks(input: unknown, prefix: string): Mark[] {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input) || input.length > 60) throw new BadRequestException('Damage marks are not valid.');
    return input.map((raw, i) => {
      const m = obj(raw);
      const zone = str(m.zone);
      const kind = str(m.kind);
      const severity = str(m.severity);
      const cost = money(m.estimatedCost, 2_000_000);
      if (!CAR_ZONES.includes(zone) || !KINDS.includes(kind) || !SEVERITIES.includes(severity)) throw new BadRequestException('A damage mark has an unknown panel, type or severity.');
      if (cost === null) throw new BadRequestException(`Enter a repair cost for the ${zone} ${kind.toLowerCase()}.`);
      return { id: `${prefix}-D${i + 1}`, zone, kind, severity, estimatedCost: cost };
    });
  }

  private readChecklist(input: unknown) {
    const c = obj(input);
    const entries = Object.entries(c).filter(([k]) => k.length > 0 && k.length <= 120).slice(0, 30);
    return Object.fromEntries(entries.map(([k, v]) => [k, v === true]));
  }

  /** Photos must be files uploaded to KeyGo (front, rear and both sides at least). */
  private async readPhotos(input: unknown) {
    const p = obj(input);
    const photos: Record<string, string> = {};
    for (const slot of PHOTO_SLOTS) {
      const id = str(p[slot]);
      if (id) photos[slot] = id;
    }
    const missing = REQUIRED_PHOTOS.filter((s) => !photos[s]);
    if (missing.length) throw new BadRequestException(`Take the ${missing.join(', ').toLowerCase()} photo${missing.length > 1 ? 's' : ''}.`);
    const ids = Object.values(photos);
    const files = await this.prisma.storedFile.findMany({ where: { id: { in: ids } }, select: { id: true, category: true, encrypted: true, mimeType: true } });
    const ok = new Set(files.filter((f) => f.category !== 'identity' && !f.encrypted && f.mimeType.startsWith('image/')).map((f) => f.id));
    const bad = Object.entries(photos).filter(([, id]) => !ok.has(id));
    if (bad.length) throw new BadRequestException(`The ${bad.map(([s]) => s.toLowerCase()).join(', ')} photo did not upload. Take it again.`);
    return photos;
  }

  private readReadings(input: Json) {
    const odometerKm = Math.round(Number(input.odometerKm));
    if (!Number.isFinite(odometerKm) || odometerKm <= 0 || odometerKm > 3_000_000) throw new BadRequestException('Enter the odometer reading.');
    const fuelPercent = Math.round(Number(input.fuelPercent));
    if (!Number.isFinite(fuelPercent) || fuelPercent < 0 || fuelPercent > 100) throw new BadRequestException('Choose the fuel level.');
    return { odometerKm, fuelPercent };
  }

  // ---------------------------------------------------------------- pickup and return

  /** Saves the pickup or return inspection. Once saved it is locked. */
  async record(bookingId: string, typeIn: unknown, inputIn: unknown, by: { name: string }) {
    const type: InspectionType = typeIn === 'Return' ? 'Return' : typeIn === 'Pickup' ? 'Pickup' : (() => {
      throw new BadRequestException('Say whether this is the pickup or the return inspection.');
    })();
    const input = obj(inputIn);
    const row = await this.bookings.getBooking(bookingId);
    const b = bookingToApi(row);
    const id = `INSP-${bookingId}-${type === 'Pickup' ? 'P' : 'R'}`;
    const doneId = type === 'Pickup' ? b.pickupInspectionId : b.returnInspectionId;
    if (doneId || (await this.isLocked(id))) throw new BadRequestException(`The ${type.toLowerCase()} inspection for ${bookingId} is already saved.`);

    if (type === 'Pickup') {
      if (row.status !== 'CONFIRMED') {
        throw new BadRequestException(row.status === 'ACTIVE' ? 'This car is already handed over.' : 'Only a confirmed booking can be handed over. Confirm the booking first.');
      }
      if (!b.agreementId) throw new BadRequestException('Sign the rental agreement before handing over the car.');
      // No handover of a car whose insurance or PUC has expired or runs out during the rental
      await this.fleetCare.assertRoadLegal(row.vehicleId, row.returnAt);
    } else if (row.status !== 'ACTIVE') {
      throw new BadRequestException(row.status === 'COMPLETED' ? 'This rental is already closed.' : 'The car has not been handed over yet. Do the pickup inspection first.');
    }

    const inspectorName = str(input.inspectorName).slice(0, 80) || by.name;
    if (inspectorName.length < 2) throw new BadRequestException('Enter the inspector name.');
    const { odometerKm, fuelPercent } = this.readReadings(input);
    const photoFileIds = await this.readPhotos(input.photoFileIds);
    let marks = this.readMarks(input.damageMarks, id);
    const checklist = this.readChecklist(input.checklist);
    const notes = str(input.notes).slice(0, 1000) || undefined;
    const vehicle = await this.prisma.vehicle.findUnique({ where: { id: row.vehicleId }, select: { odometerKm: true, name: true } });

    let extra: Json = {};
    let fuelReview: FuelReview | undefined;
    if (type === 'Pickup') {
      if (vehicle && odometerKm < vehicle.odometerKm) {
        throw new BadRequestException(`The odometer cannot be lower than the car's last reading (${vehicle.odometerKm.toLocaleString('en-IN')} km). Check the reading, or correct the car's odometer in Fleet.`);
      }
    } else {
      const pickup = b.pickupInspectionId ? await this.store.get('inspections', String(b.pickupInspectionId)) : null;
      const start = row.startOdometerKm ?? (pickup ? Number(pickup.odometerKm) : undefined);
      if (start !== undefined && odometerKm < start) throw new BadRequestException(`The odometer must be at least ${start.toLocaleString('en-IN')} km (the pickup reading).`);
      // Damage already recorded at pickup is not charged again: each pickup mark covers one return mark on the same panel of the same type
      const earlier = ((pickup?.damageMarks as Json[]) ?? []).map((m) => `${m.zone}|${m.kind}`);
      marks = marks.map((m) => {
        const at = earlier.indexOf(`${m.zone}|${m.kind}`);
        if (at < 0) return m;
        earlier.splice(at, 1);
        return { ...m, existing: true };
      });
      const rates = await this.rates();
      const pickupFuel = pickup ? Number(pickup.fuelPercent) : undefined;
      const fuelDrop = pickupFuel !== undefined && Number.isFinite(pickupFuel) ? Math.max(0, pickupFuel - fuelPercent) : 0;
      const suggestedFuelCharge = this.fuelCharge(fuelDrop, rates);
      const typed = input.fuelShortfallCharge === undefined || input.fuelShortfallCharge === null || input.fuelShortfallCharge === '' ? null : money(input.fuelShortfallCharge, 200_000);
      if (typed === null && input.fuelShortfallCharge !== undefined && input.fuelShortfallCharge !== null && input.fuelShortfallCharge !== '') {
        throw new BadRequestException('Enter a valid fuel charge.');
      }
      const proposed = typed ?? suggestedFuelCharge;
      extra = {
        pickupInspectionId: pickup?.id,
        kmDriven: start !== undefined ? odometerKm - start : undefined,
        fuelDrop,
        suggestedFuelCharge,
        fuelShortfallCharge: proposed,
      };
      // A fuel charge is never final at return: it waits for the Owner's confirmation (see reviewFuel)
      if (proposed > 0) {
        fuelReview = {
          status: 'pending',
          pickupPercent: pickupFuel !== undefined && Number.isFinite(pickupFuel) ? pickupFuel : null,
          returnPercent: fuelPercent,
          shortage: fuelDrop,
          ratePer10Percent: rates.fuelPer10Percent,
          suggested: suggestedFuelCharge,
          proposed,
          proposedBy: inspectorName,
          proposedAt: new Date().toISOString(),
          pickupPhoto: !!obj(pickup?.photoFileIds)['Fuel gauge'],
          returnPhoto: !!photoFileIds['Fuel gauge'],
        };
      }
    }

    const newCost = marks.filter((m) => !m.existing).reduce((s, m) => s + m.estimatedCost, 0);
    const record: Json = {
      bookingId,
      customerId: row.customerId ?? undefined,
      vehicleId: row.vehicleId,
      vehicleName: b.vehicleName ?? vehicle?.name,
      vehicleNumber: b.vehicleNumber ?? '',
      customerName: b.customerName,
      type,
      inspectorName,
      fuelPercent,
      odometerKm,
      damageMarks: marks,
      damagesMarked: marks.map((m) => `${m.zone} — ${m.kind} (${m.severity})${m.existing ? ' · already at pickup' : ''}`),
      photosCaptured: Object.keys(photoFileIds),
      photoFileIds,
      checklist,
      notes,
      // Damage found at pickup is recorded but never charged; at return only new damage counts
      estimatedDamageCost: type === 'Return' ? newCost : 0,
      ...extra,
      date: `${todayIst()} ${clockNow()}`,
      recordedAt: new Date().toISOString(),
      recordedBy: by.name,
      locked: true,
    };
    const saved = await this.store.put('inspections', id, record);

    let booking: Json;
    if (type === 'Pickup') {
      // The GPS distance counter at handover, so km so far can be read from the device during the rental
      const gpsStartKm = await this.tracking.gpsTotalKm(row.vehicleId).catch(() => null);
      booking = await this.bookings.setServerDetails(bookingId, { pickupInspectionId: id, kmDriven: 0, ...(gpsStartKm != null ? { gpsStartKm } : {}) }, { status: 'ACTIVE', startOdometerKm: odometerKm });
    } else {
      booking = await this.bookings.setServerDetails(
        bookingId,
        { returnInspectionId: id, kmDriven: Number(extra.kmDriven ?? 0), ...(fuelReview ? { fuelReview } : {}) },
        // The fuel charge stays at 0 until it is confirmed
        { endOdometerKm: odometerKm, damageChargesPaise: newCost * 100, fuelChargesPaise: 0 },
      );
    }
    // The fuel gauge was really read now (until then a car shows "Not checked" instead of the 100% starting value)
    const car = await this.prisma.vehicle.findUnique({ where: { id: row.vehicleId }, select: { details: true } });
    const carDetails = car?.details && typeof car.details === 'object' && !Array.isArray(car.details) ? (car.details as Json) : {};
    await this.prisma.vehicle.update({
      where: { id: row.vehicleId },
      data: { odometerKm, fuelLevelPercent: fuelPercent, details: { ...carDetails, fuelCheckedAt: new Date().toISOString() } as Prisma.InputJsonValue },
    });
    await this.bookings.refreshVehicleStatus(row.vehicleId);

    if (row.customerId) {
      await this.store.notify({
        type: 'booking',
        customerId: row.customerId,
        title: type === 'Pickup' ? 'Car handed over' : 'Return inspection done',
        message:
          type === 'Pickup'
            ? `Your ${b.vehicleName} is handed over. Pickup report ${id}: ${odometerKm.toLocaleString('en-IN')} km, fuel ${fuelPercent}%${marks.length ? `, ${marks.length} existing mark(s) noted` : ''}. Have a safe trip!`
            : `Return report ${id}: ${Number(extra.kmDriven ?? 0).toLocaleString('en-IN')} km driven, fuel ${fuelPercent}%. ${newCost ? `New damage: ${inr(newCost)}.` : 'No new damage.'}${fuelReview ? ` Fuel was ${fuelReview.pickupPercent ?? '?'}% at pickup and ${fuelPercent}% at return; KeyGo will confirm any fuel charge.` : ''}`,
      });
    }
    await this.store.notify({ type: 'booking', title: `${type} inspection saved`, message: `${id} · ${b.customerName} · ${b.vehicleName} · by ${inspectorName}` });
    if (type === 'Pickup' && b.customerPhone) {
      const first = String(b.customerName ?? '').split(' ')[0] || 'there';
      this.whatsapp
        .sendText(String(b.customerPhone), `Hi ${first}, your KeyGo ${b.vehicleName} is handed over (booking ${bookingId}). Odometer ${odometerKm.toLocaleString('en-IN')} km, fuel ${fuelPercent}%. The full pickup report is in the KeyGo app. Have a safe trip!`)
        .catch(() => undefined);
    }
    return { inspection: saved, booking, customerId: row.customerId ?? undefined };
  }

  // ---------------------------------------------------------------- fuel charge approval

  /**
   * The Owner (or whoever has "Fuel charge approval") decides a fuel shortage charge found at return: confirm the
   * proposed amount, change it (reason required) or waive it (reason required). Decided once; it cannot be redone.
   */
  async reviewFuel(bookingId: string, inputIn: unknown, by: { name: string }) {
    const input = obj(inputIn);
    const decision = str(input.decision);
    if (!['confirm', 'change', 'waive'].includes(decision)) throw new BadRequestException('Choose confirm, change or waive.');
    const row = await this.bookings.getBooking(bookingId);
    const b = bookingToApi(row);
    const review = b.fuelReview && typeof b.fuelReview === 'object' ? (b.fuelReview as unknown as FuelReview) : null;
    if (!review) throw new BadRequestException('There is no fuel charge to review on this booking.');
    if (review.status !== 'pending') throw new BadRequestException('This fuel charge has already been decided.');
    if (row.status !== 'ACTIVE') throw new BadRequestException('This rental is already closed.');

    const reason = str(input.reason).slice(0, 300);
    let amount = review.proposed;
    if (decision === 'change') {
      const typed = money(input.amount, 200_000);
      if (typed === null) throw new BadRequestException('Enter a valid fuel charge.');
      amount = typed;
    } else if (decision === 'waive') {
      amount = 0;
    }
    if (decision !== 'confirm' && reason.length < 3) throw new BadRequestException('Give a reason for changing or waiving the fuel charge.');

    const decided: FuelReview = {
      ...review,
      status: decision === 'confirm' ? 'confirmed' : decision === 'change' ? 'changed' : 'waived',
      amount,
      ...(reason ? { reason } : {}),
      decidedBy: by.name,
      decidedAt: new Date().toISOString(),
    };
    // Only one decision: the update applies only while the review is still pending
    const details = { ...obj(row.details), fuelReview: decided } as unknown as Prisma.InputJsonValue;
    const done = await this.prisma.booking.updateMany({
      where: { id: bookingId, status: 'ACTIVE', details: { path: ['fuelReview', 'status'], equals: 'pending' } },
      data: { details, fuelChargesPaise: amount * 100 },
    });
    if (done.count !== 1) throw new BadRequestException('This fuel charge has already been decided.');

    if (row.customerId) {
      await this.store.notify({
        type: 'booking',
        customerId: row.customerId,
        title: 'Fuel charge',
        message: amount > 0
          ? `Booking ${bookingId}: fuel was ${review.pickupPercent ?? '?'}% at pickup and ${review.returnPercent}% at return. Fuel shortage charge: ${inr(amount)}.`
          : `Booking ${bookingId}: no fuel charge for this rental.`,
      });
    }
    await this.store.notify({ type: 'booking', title: 'Fuel charge decided', message: `${bookingId} · ${decided.status} · ${inr(amount)} · by ${by.name}` });
    return { booking: bookingToApi(await this.bookings.getBooking(bookingId)) };
  }

  // ---------------------------------------------------------------- closing the rental

  /**
   * Closes a returned rental. Charges come from the return inspection (staff may adjust them and add tolls and
   * fines); they are taken from the security deposit first, the rest of the deposit is refunded, and anything above
   * the deposit is recorded as a balance the customer still owes.
   */
  async complete(bookingId: string, inputIn: unknown, by: { name: string }) {
    const input = obj(inputIn);
    const row = await this.bookings.getBooking(bookingId);
    const b = bookingToApi(row);
    if (row.status === 'COMPLETED') throw new BadRequestException('This rental is already closed.');
    if (row.status !== 'ACTIVE') throw new BadRequestException('Only a rental in progress can be closed.');
    if (!b.returnInspectionId) throw new BadRequestException('Complete the return inspection before closing this rental.');
    const review = b.fuelReview && typeof b.fuelReview === 'object' ? (b.fuelReview as unknown as FuelReview) : null;
    if (review?.status === 'pending') throw new BadRequestException('The fuel charge must be confirmed first (Fuel charge approval).');

    const read = (key: string, fallback: number, label: string) => {
      if (input[key] === undefined || input[key] === null || input[key] === '') return fallback;
      const v = money(input[key], 5_000_000);
      if (v === null) throw new BadRequestException(`Enter a valid ${label} amount.`);
      return v;
    };
    // A reviewed fuel charge is final: only the confirmed amount is used, whatever the closing form sends
    const fuel = review ? Math.round(Number(review.amount) || 0) : read('fuelCharges', Number(b.fuelCharges) || 0, 'fuel');
    const toll = read('tollCharges', Number(b.tollCharges) || 0, 'toll');
    const fine = read('fineCharges', Number(b.fineCharges) || 0, 'fine');
    const damage = read('damageCharges', Number(b.damageCharges) || 0, 'damage');
    const total = fuel + toll + fine + damage;
    // Only the deposit the customer actually paid (receipts) can cover charges or be refunded
    const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
    const receipts = ((book.payments as Json[]) ?? []).filter((p) => p.bookingId === bookingId && p.status === 'Received');
    const sumOf = (stages: (string | undefined)[]) => receipts.filter((p) => stages.includes(p.stage as string | undefined)).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const depositPlanned = Math.max(0, Math.round(Number(b.depositAmount) || 0));
    const deposit = Math.round(sumOf(['deposit']));
    const rentReceived = sumOf(['balance', undefined]);
    const fromDeposit = Math.min(deposit, total);
    const settlement = {
      fuel,
      toll,
      fine,
      damage,
      total,
      deposit,
      depositPlanned,
      noDepositReceipt: deposit === 0 && depositPlanned > 0,
      fromDeposit,
      refund: deposit - fromDeposit,
      balanceDue: total - fromDeposit,
      by: by.name,
      on: new Date().toISOString(),
    };
    // "Paid" only when the rent was really received; otherwise the booking keeps its status and shows under To collect
    const rentPaid = rentReceived >= (Number(b.totalAmount) || 0);
    const paymentStatus = rentPaid && settlement.balanceDue === 0 ? (settlement.refund > 0 ? 'REFUNDED' : 'PAID') : row.paymentStatus;
    const booking = await this.bookings.setServerDetails(
      bookingId,
      { settlement, keylessUnlocked: false },
      {
        status: 'COMPLETED',
        completedAt: new Date(`${todayIst()}T00:00:00.000Z`),
        fuelChargesPaise: fuel * 100,
        tollChargesPaise: toll * 100,
        fineChargesPaise: fine * 100,
        damageChargesPaise: damage * 100,
        paymentStatus,
      },
    );
    if (b.agreementId) await this.store.patch('agreements', String(b.agreementId), { status: 'Closed' });
    await this.bookings.refreshVehicleStatus(row.vehicleId);
    await this.postClosingMoney(bookingId, b, settlement);
    // Tolls on this rental are now billed (in the settlement)
    for (const l of await this.store.listWhere('fastagLogs', (x) => x.bookingId === bookingId && !x.billedToCustomer)) {
      await this.store.patch('fastagLogs', String(l.id), { billedToCustomer: true, billedAs: 'closing', billedBy: by.name, billedAt: new Date().toISOString() });
    }

    const summary = [
      total ? `Charges ${inr(total)}${deposit ? ` (${inr(fromDeposit)} taken from your deposit)` : ''}.` : 'No extra charges.',
      settlement.refund ? `Deposit refund ${inr(settlement.refund)}.` : '',
      settlement.balanceDue ? `Balance to pay ${inr(settlement.balanceDue)} at the KeyGo counter.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (row.customerId) await this.store.notify({ type: 'booking', customerId: row.customerId, title: 'Rental closed', message: `Thank you for driving with KeyGo! Booking ${bookingId}: ${summary}` });
    if (settlement.balanceDue) await this.store.notify({ type: 'alert', title: 'Balance due after return', message: `${bookingId} · ${b.customerName} owes ${inr(settlement.balanceDue)} (charges above the deposit).` });
    if (b.customerPhone) {
      const first = String(b.customerName ?? '').split(' ')[0] || 'there';
      this.whatsapp.sendText(String(b.customerPhone), `Hi ${first}, thank you for driving with KeyGo! Booking ${bookingId} is closed. ${summary}`).catch(() => undefined);
    }
    return { booking, settlement, customerId: row.customerId ?? undefined };
  }

  /**
   * The money side of closing, written once into the finance book (under its lock):
   * - charges paid from the deposit become income (tolls as "Toll recovery", the rest as "Fine collection"), marked
   *   as taken from the deposit so the deposits held go down by the same amount;
   * - the rest of the deposit becomes a refund to pay.
   * Rent is not booked here: it is income when it is received (its receipt), and anything unpaid shows under To collect.
   */
  private async postClosingMoney(bookingId: string, b: Json, s: { toll: number; fromDeposit: number; refund: number }) {
    await this.store.withLock(FINANCE_BOOK_KEY, async () => {
      const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
      const extras = ((book.ledgerExtras as Json[]) ?? []).slice();
      const refunds = ((book.refunds as Json[]) ?? []).slice();
      if (extras.some((e) => e.closeOf === bookingId)) return; // already posted
      const date = todayIst();
      const stamp = `${Date.now().toString(36).toUpperCase()}`;
      const tollPart = Math.min(s.toll, s.fromDeposit);
      const otherPart = s.fromDeposit - tollPart;
      const entry = (category: string, amount: number, n: number) => ({
        id: `LED-${stamp}${n}`,
        date,
        category,
        direction: 'in',
        amount,
        vehicleId: String(b.vehicleId ?? ''),
        reference: `${bookingId} · ${category === 'Toll recovery' ? 'tolls' : 'return charges'} from the deposit`,
        bookingId,
        depositApplied: true,
        closeOf: bookingId,
        session: true,
      });
      const fresh: Json[] = [];
      if (otherPart > 0) fresh.push(entry('Fine collection', otherPart, 1));
      if (tollPart > 0) fresh.push(entry('Toll recovery', tollPart, 2));
      const nextRefunds = s.refund > 0 && !refunds.some((r) => r.bookingId === bookingId && r.fromClosing)
        ? [{ id: `RFD-${stamp}`, bookingId, customerName: b.customerName, amount: s.refund, withheld: s.fromDeposit, reason: s.fromDeposit > 0 ? 'Security deposit settlement after return charges' : 'Full security deposit refund', date, status: 'Pending', fromClosing: true }, ...refunds]
        : refunds;
      await this.store.saveSetting(FINANCE_BOOK_KEY, { ...book, ledgerExtras: [...fresh, ...extras], refunds: nextRefunds }, 'rental-close');
    });
  }

  /** Keeps a saved inspection from being changed by a later save from the admin portal. */
  async protectLocked(id: string, body: Json): Promise<Json | null> {
    const before = await this.store.get('inspections', id);
    return before?.locked ? before : body.locked ? null : body;
  }

  async isLocked(id: string) {
    return !!(await this.store.get('inspections', id))?.locked;
  }

  /** True when a saved inspection report uses this photo. */
  async photoInUse(fileId: string) {
    const rows = await this.prisma.$queryRaw<{ n: number }[]>`SELECT 1 AS n FROM app_records WHERE collection = 'inspections' AND data->>'locked' = 'true' AND data::text LIKE ${`%${fileId}%`} LIMIT 1`;
    return rows.length > 0;
  }

  // ---------------------------------------------------------------- the customer's view

  private async ownInspection(id: string, customerId: string) {
    const insp = await this.store.get('inspections', id);
    if (!insp) throw new NotFoundException('Inspection report not found.');
    const row = insp.bookingId ? await this.prisma.booking.findUnique({ where: { id: String(insp.bookingId) }, select: { customerId: true } }) : null;
    if ((row?.customerId ?? insp.customerId) !== customerId) throw new ForbiddenException();
    return insp;
  }

  /** 15-minute links to the photos of the customer's own inspection report. */
  async photoLinks(id: string, customerId: string, apiOrigin: string) {
    const insp = await this.ownInspection(id, customerId);
    const photos = obj(insp.photoFileIds);
    const out: Record<string, string> = {};
    for (const [slot, fileId] of Object.entries(photos)) {
      const token = await this.jwt.signAsync({ purpose: 'inspection-photo', fileId: String(fileId), inspectionId: id }, { expiresIn: '15m' });
      out[slot] = `${apiOrigin}/public/inspection-photo/${encodeURIComponent(token)}`;
    }
    return { photos: out, expiresInMinutes: 15 };
  }

  async photoFromToken(token: string) {
    let payload: { purpose?: string; fileId?: string; inspectionId?: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new ForbiddenException('This link has expired. Open the report from the app again.');
    }
    if (payload.purpose !== 'inspection-photo' || !payload.fileId || !payload.inspectionId) throw new ForbiddenException();
    const insp = await this.store.get('inspections', payload.inspectionId);
    if (!insp || !Object.values(obj(insp.photoFileIds)).includes(payload.fileId)) throw new NotFoundException('Photo not found.');
    return this.photoFile(payload.fileId);
  }

  /** A stored inspection photo on disk (never an identity document). */
  async photoFile(fileId: string) {
    const file = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    const full = file && join(this.root, file.path);
    if (!file || !full || !existsSync(full) || file.category === 'identity' || file.encrypted) throw new NotFoundException('Photo not found.');
    return { path: full, mimeType: file.mimeType };
  }

  async checkCustomerInspection(id: string, customerId: string) {
    await this.ownInspection(id, customerId);
  }

  async getInspection(id: string) {
    const insp = await this.store.get('inspections', id);
    if (!insp) throw new NotFoundException('Inspection report not found.');
    return insp;
  }
}
