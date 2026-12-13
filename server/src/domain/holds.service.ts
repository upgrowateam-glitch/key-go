import { BadRequestException, ConflictException, GoneException, Injectable, Logger } from '@nestjs/common';
import type { VehicleHold } from '@prisma/client';
import { dateTime, isIsoDate, todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { BookingsService, CAR_HELD, CAR_TAKEN_FOR_CUSTOMER } from './bookings.service';

/** A hold lasts 10 minutes from the customer's last step, and never more than 30 minutes in all. */
export const HOLD_MINUTES = 10;
export const HOLD_MAX_MINUTES = 30;

const EXPIRED = 'Your reservation time ran out. Choose your dates again to reserve the car.';
const ENDED = 'Your reservation has ended: the car may have just been booked. Choose your dates again, or another car.';

export interface HoldInput {
  vehicleId: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  /** This exact car only (paying for a booking already made); otherwise any identical car may be given. */
  exact?: boolean;
}

export const holdToApi = (h: VehicleHold) => ({
  id: h.id,
  vehicleId: h.vehicleId,
  expiresAt: h.expiresAt.toISOString(),
  maxUntil: h.maxUntil.toISOString(),
  minutes: HOLD_MINUTES,
});

/**
 * Temporary holds, like choosing a seat: while a customer books, one car (one physical vehicle) is kept for them
 * for their dates, so no other customer can take it meanwhile. Identical cars (same model and daily price) are
 * given out one each. Every decision runs under the car lock, so two customers can never get the same car.
 */
@Injectable()
export class HoldsService {
  private readonly log = new Logger('Holds');

  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
  ) {}

  /** Reserves a free car like the one asked for, for the customer's dates (replacing their earlier hold). */
  async acquire(customerId: string, input: HoldInput) {
    if (!isIsoDate(input.pickupDate) || !isIsoDate(input.returnDate)) throw new BadRequestException('Choose valid pickup and return dates.');
    if (input.pickupDate < todayIst()) throw new BadRequestException('The pickup date cannot be in the past.');
    const from = dateTime(input.pickupDate, input.pickupTime);
    const to = dateTime(input.returnDate, input.returnTime);
    if (!from || !to || to <= from) throw new BadRequestException('The return time must be after the pickup time.');
    const vehicle = await this.bookings.vehicleWithRates(String(input.vehicleId ?? ''));
    if (vehicle.status === 'SOLD' || vehicle.status === 'MAINTENANCE') throw new BadRequestException('This car is not available for booking.');

    return this.bookings.underCarLock(async () => {
      const now = new Date();
      // tidy away holds that ran out a day ago
      await this.prisma.vehicleHold.deleteMany({ where: { maxUntil: { lt: new Date(now.getTime() - 24 * 3600_000) } } });
      const mine = await this.prisma.vehicleHold.findFirst({ where: { customerId, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' } });
      let units = input.exact ? [vehicle.id] : await this.bookings.unitsLike(vehicle.id);
      // Keep the car the customer already holds, if it is one of them
      if (mine && units.includes(mine.vehicleId)) units = [mine.vehicleId, ...units.filter((u) => u !== mine.vehicleId)];
      let held = false;
      for (const unit of units) {
        const block = await this.bookings.customerBlock(unit, from, to, customerId);
        if (block) {
          held = held || block === 'held';
          continue;
        }
        // The 30-minute limit counts from the first hold while the customer keeps one
        const maxUntil = mine ? mine.maxUntil : new Date(now.getTime() + HOLD_MAX_MINUTES * 60_000);
        const expiresAt = new Date(Math.min(now.getTime() + HOLD_MINUTES * 60_000, maxUntil.getTime()));
        await this.prisma.vehicleHold.deleteMany({ where: { customerId } });
        const hold = await this.prisma.vehicleHold.create({ data: { vehicleId: unit, customerId, pickupAt: from, returnAt: to, expiresAt, maxUntil } });
        return holdToApi(hold);
      }
      throw new ConflictException(held ? CAR_HELD : CAR_TAKEN_FOR_CUSTOMER);
    });
  }

  /** The customer moved to the next step: their hold runs for another 10 minutes (never past the 30-minute limit). */
  async refresh(customerId: string, holdId: string) {
    return this.bookings.underCarLock(async () => {
      const hold = await this.prisma.vehicleHold.findUnique({ where: { id: holdId } });
      if (!hold || hold.customerId !== customerId) throw new GoneException(ENDED);
      const now = new Date();
      if (hold.expiresAt <= now) {
        await this.prisma.vehicleHold.delete({ where: { id: holdId } });
        throw new GoneException(EXPIRED);
      }
      const expiresAt = new Date(Math.min(now.getTime() + HOLD_MINUTES * 60_000, hold.maxUntil.getTime()));
      return holdToApi(await this.prisma.vehicleHold.update({ where: { id: holdId }, data: { expiresAt } }));
    });
  }

  /** The customer went back, cancelled or left: the car is free again at once. */
  async release(customerId: string, holdId: string) {
    await this.prisma.vehicleHold.deleteMany({ where: { id: holdId, customerId } });
    return { released: true };
  }

  /** Staff view: customers holding this car for times overlapping the given ones (with their names). */
  async holdsFor(vehicleId: string, from: Date, to: Date, exceptCustomerId?: string | null) {
    const holds = await this.bookings.activeHolds(vehicleId, from, to, exceptCustomerId);
    if (!holds.length) return [];
    const people = await this.prisma.customer.findMany({ where: { id: { in: holds.map((h) => h.customerId) } }, select: { id: true, firstName: true, lastName: true } });
    return holds.map((h) => {
      const p = people.find((x) => x.id === h.customerId);
      return { customerId: h.customerId, customerName: p ? `${p.firstName} ${p.lastName}`.trim() : 'A customer', until: h.expiresAt.toISOString() };
    });
  }
}
