import { BadRequestException, ConflictException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { addDays, dateTime, daysBetween, isIsoDate, parseClock, todayIst } from '../common/dates';
import { BookingsService } from './bookings.service';
import { StoreService } from './store.service';
import { adultProblem, customerFromApi, normaliseEmail, type Json } from './mappers';
import { phoneProblem, storedPhone } from './phone';
import { computeQuote, type Rates, type Term } from './pricing';
import { wallNow } from './booking-rules';

/** Collection of booking form links and the requests customers send through them. */
const FORMS = 'bookingForms';
const LINK_DAYS = 7;
const MAX_TRIP_DAYS = 90;
const PURPOSES = ['Personal', 'Business', 'Outstation', 'Vacation'] as const;

export type FormStatus = 'Open' | 'Submitted' | 'Accepted' | 'Declined' | 'Cancelled' | 'Expired';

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
  /** The car the customer chose; empty when they asked KeyGo to suggest one. */
  vehicleId?: string;
  vehicleName?: string;
  withDriver: boolean;
  purpose: string;
  tripReason: string;
  hasLicence: 'Yes' | 'No';
  notes?: string;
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

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
  ) {}

  // ---------------------------------------------------------------- staff

  async create(input: { name?: unknown; phone?: unknown }, by: string, site: string) {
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
      status: 'Open',
      createdAt: now.toISOString(),
      createdBy: by,
      expiresAt: new Date(now.getTime() + LINK_DAYS * 86_400_000).toISOString(),
      prefill: { name, phone: phoneRaw ? storedPhone(phoneRaw) : '' },
    });
  }

  async list() {
    return (await this.store.list(FORMS)).map((f) => this.withStatus(f));
  }

  async cancel(id: string, by: string) {
    const f = await this.mustGet(id);
    if (f.status !== 'Open') throw new BadRequestException('Only a link that is still waiting for the customer can be cancelled.');
    return this.withStatus((await this.store.patch(FORMS, id, { status: 'Cancelled', decidedAt: new Date().toISOString(), decidedBy: by }))!);
  }

  async decline(id: string, reason: unknown, by: string) {
    const f = await this.mustGet(id);
    if (f.status !== 'Submitted') throw new BadRequestException('Only a submitted request can be declined.');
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
    if (f.status !== 'Submitted') throw new BadRequestException('Only a submitted request can be accepted.');
    const a = f.answers as FormAnswers;
    const vehicleId = text(input.vehicleId, 40) || a.vehicleId || '';
    if (!vehicleId) throw new BadRequestException('Choose the car for this booking.');
    const free = await this.freeCars(a.pickupDate, a.pickupTime, a.returnDate, a.returnTime);
    const car = free.find((c) => c.id === vehicleId);
    if (!car) throw new ConflictException('That car is no longer free on these dates. Choose another car.');

    const customer = await this.findOrAddCustomer(a);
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
      customerNotes: a.notes || undefined,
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
      customerAdded: customer.added,
      assignedVehicleId: vehicle.id,
      assignedVehicleName: vehicle.name,
    });
    return { form: this.withStatus(saved!), bookingId: booking.id, customerId: customer.id, customerAdded: customer.added };
  }

  // ---------------------------------------------------------------- customer (the link is the only permission)

  async describe(token: string) {
    const f = await this.openForm(token);
    const [company, branches, policies] = await Promise.all([
      this.store.setting<Json>('settings.company', {}),
      this.store.setting<unknown>('settings.branches', []),
      this.bookings.bookingPolicies(),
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

  async submit(token: string, body: Json) {
    const f = await this.openForm(token);
    const a = await this.checkAnswers(body);
    if (a.vehicleId) {
      const free = await this.freeCars(a.pickupDate, a.pickupTime, a.returnDate, a.returnTime);
      const car = free.find((c) => c.id === a.vehicleId);
      if (!car) throw new ConflictException('Sorry, that car was just booked for these dates. Choose another car, or let KeyGo suggest one.');
      a.vehicleName = car.name;
    }
    const saved = await this.store.patch(FORMS, f.id as string, { status: 'Submitted', submittedAt: new Date().toISOString(), answers: a as unknown as Json });
    await this.store.notify({
      type: 'booking',
      title: 'New booking form request',
      message: `${a.name} asked for ${a.vehicleName ?? 'a car (KeyGo to suggest)'} from ${a.pickupDate} to ${a.returnDate}. Open Bookings → Booking Forms to accept or decline.`,
    });
    return { status: saved?.status, ref: f.id };
  }

  // ---------------------------------------------------------------- helpers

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
  private async openForm(token: string) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 64) throw new NotFoundException('This link is not valid. Ask KeyGo for a new one.');
    const row = await this.prisma.appRecord.findFirst({ where: { collection: FORMS, data: { path: ['token'], equals: token } } });
    if (!row) throw new NotFoundException('This link is not valid. Ask KeyGo for a new one.');
    const f = this.withStatus({ ...(row.data as Json), id: row.id });
    if (f.status === 'Expired') throw new GoneException('This link has expired. Ask KeyGo to send you a new one.');
    if (f.status === 'Cancelled') throw new GoneException('This link was cancelled. Ask KeyGo to send you a new one.');
    if (f.status !== 'Open') throw new GoneException('This form has already been sent. KeyGo will contact you on WhatsApp.');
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
    const branch = text(body.branch, 160);
    if (!branch) throw new BadRequestException('Choose the pickup branch.');
    const purpose = text(body.purpose, 80);
    if (!purpose) throw new BadRequestException('Tell us the purpose of the rental.');
    const tripReason = text(body.tripReason, 200);
    if (tripReason.length < 2) throw new BadRequestException('Tell us where you are going.');
    const hasLicence = body.hasLicence === 'Yes' ? 'Yes' : body.hasLicence === 'No' ? 'No' : null;
    if (!hasLicence) throw new BadRequestException('Tell us if you have a valid driving licence.');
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
      vehicleId: text(body.vehicleId, 40) || undefined,
      withDriver: body.withDriver === true,
      purpose,
      tripReason,
      hasLicence,
      notes: text(body.notes, 500) || undefined,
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
    const free: { id: string; name: string; type: string; seats: number; transmission: string; fuel: string; photo?: string; pricePerDay: number; driverPerDay: number; estimate: number; term: Term }[] = [];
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
        pricePerDay: rates.daily,
        driverPerDay: rates.driverPerDay,
        estimate: computeQuote(rates, days, term, 0, rules.taxRate).total,
        term,
      });
    }
    return free.sort((x, y) => x.pricePerDay - y.pricePerDay);
  }

  /** The customer with this phone number, or a new customer record from the form (no app sign-in). */
  private async findOrAddCustomer(a: FormAnswers) {
    const national = a.phone.startsWith('+91') ? a.phone.slice(3) : undefined;
    const existing = await this.prisma.customer.findFirst({ where: { phone: { in: [a.phone, ...(national ? [national] : [])] } } });
    if (existing) return { ...existing, added: false };
    const [firstName, ...rest] = a.name.split(/\s+/);
    const data = customerFromApi({ firstName, lastName: rest.join(' '), phone: a.phone, email: a.email, dob: a.dob, addedFrom: 'Booking form' });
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
