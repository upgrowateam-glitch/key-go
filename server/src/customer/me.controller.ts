import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentUser, CustomerOnly, type AuthPayload } from '../auth/auth.decorators';
import { dateTime, daysBetween, isIsoDate, todayIst } from '../common/dates';

/** What a customer is told when a car is taken: never another customer's booking or name. */
const CAR_TAKEN = 'Sorry, this car is already booked for these dates. Choose other dates or another car.';
import { rethrowDbError } from '../common/prisma-errors';
import { BookingsService, CAR_HELD } from '../domain/bookings.service';
import { DEFAULT_LOYALTY_TIERS, DEFAULT_PENALTIES, SETTING_LOYALTY_TIERS, SETTING_PENALTIES } from '../domain/defaults';
import { CUSTOMER_SELF_EDITABLE, bookingToApi, currentRate, customerFromApi, customerToApi, ratesToApi, type Json } from '../domain/mappers';
import { computeQuote, type Term } from '../domain/pricing';
import { StoreService } from '../domain/store.service';
import { PrismaService } from '../prisma/prisma.service';
import { normaliseLicence } from '../domain/licence';
import { actorOf } from '../identity/audit.service';
import { IdentityService } from '../identity/identity.service';
import { ExtensionsService } from '../domain/extensions.service';
import { PaymentsService } from '../domain/payments.service';
import { TraccarService } from '../gps/traccar.service';
import { InspectionsService } from '../domain/inspections.service';

class CreateBookingDto {
  /** Optional id chosen by the app, so it can show the booking before the server answers. */
  @IsOptional() @Matches(/^KG-[A-Z0-9]{4,12}$/) id?: string;
  @IsString() @MaxLength(40) vehicleId: string;
  @IsString() @MaxLength(160) pickupLocation: string;
  @IsString() pickupDate: string;
  @IsString() @MaxLength(12) pickupTime: string;
  @IsString() returnDate: string;
  @IsString() @MaxLength(12) returnTime: string;
  @IsIn(['Daily', 'Weekly', 'Monthly']) term: Term;
  @IsIn(['Personal', 'Business', 'Outstation', 'Vacation']) purpose: string;
  /** A friend's or partner code for this booking (checked by the server). */
  @IsOptional() @IsString() @MaxLength(30) referralCode?: string;
  /** An offer code or one of the customer's gift vouchers. */
  @IsOptional() @IsString() @MaxLength(40) offerCode?: string;
  /** Use loyalty points on this booking (up to the limit in Settings). */
  @IsOptional() @IsBoolean() usePoints?: boolean;
  /** The customer's answer to "Where are you going, and what's the trip for?" (asked in the app; staff see it). */
  @IsOptional() @IsString() @MinLength(2, { message: 'Tell us where you are going.' }) @MaxLength(200, { message: 'Keep the trip details under 200 characters.' }) tripReason?: string;
  /** The customer's answer to "How many days will you be away?" */
  @IsOptional() @IsInt({ message: 'Enter the number of days.' }) @Min(1, { message: 'Enter at least 1 day.' }) @Max(90, { message: 'Enter 90 days or fewer.' }) tripDays?: number;
}

class ExtendDto {
  @IsOptional() @IsIn(['hours', 'days']) unit?: 'hours' | 'days';
  @IsOptional() @IsInt() @Min(1) @Max(60) amount?: number;
  /** Older app versions: whole days. */
  @IsOptional() @IsInt() @Min(1) @Max(60) extraDays?: number;
}



/** The signed-in customer's own data. Prices are always worked out here, never trusted from the app. */
@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me')
export class MeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    private readonly identity: IdentityService,
    private readonly extensions: ExtensionsService,
    private readonly payments: PaymentsService,
    private readonly traccar: TraccarService,
    private readonly inspections: InspectionsService,
  ) {}

  /** The customer's own documents (status only; staff names left out). */
  private docs(me: AuthPayload) {
    return this.prisma.identityDocument.findMany({ where: { ownerType: 'customer', ownerId: me.sub }, orderBy: { createdAt: 'asc' } });
  }

  private async ownBooking(me: AuthPayload, id: string) {
    const b = await this.bookings.getBooking(id);
    if (b.customerId !== me.sub) throw new NotFoundException('Booking not found.');
    return b;
  }

  private async profile(me: AuthPayload) {
    const c = await this.prisma.customer.findUnique({ where: { id: me.sub } });
    if (!c) throw new NotFoundException('Account not found.');
    return c;
  }

  @Get('workspace')
  @ApiOperation({ summary: 'Everything the customer app shows: profile, fleet, own bookings, agreements and notifications' })
  async workspace(@CurrentUser() me: AuthPayload) {
    const [customer, vehicles, bookings, loyaltyTiers, penalties] = await Promise.all([
      this.profile(me),
      // Cars without a daily price yet (e.g. just added or imported) are not shown to customers
      this.bookings.listVehicles({ status: { not: 'SOLD' }, rates: { some: { dailyPaise: { gt: 0 } } } }),
      this.bookings.listBookings({ customerId: me.sub }),
      this.store.setting(SETTING_LOYALTY_TIERS, DEFAULT_LOYALTY_TIERS),
      this.store.setting(SETTING_PENALTIES, DEFAULT_PENALTIES),
    ]);
    const ids = new Set(bookings.map((b) => b.id as string));
    const mine = (r: Json) => ids.has(r.bookingId as string);
    const [agreements, inspections, fastagLogs, notifications, payments, paymentGateway, promoOffersRaw] = await Promise.all([
      this.store.listWhere('agreements', mine),
      this.store.listWhere('inspections', mine),
      this.store.listWhere('fastagLogs', mine),
      this.store.listWhere('notifications', (n) => n.customerId === me.sub),
      this.payments.listForCustomer(me.sub, ids),
      this.payments.publicConfig(),
      this.store.setting('marketing.offers', [] as Json[]),
    ]);
    const promoOffers = Array.isArray(promoOffersRaw)
      ? promoOffersRaw.filter((o) => o && typeof o === 'object' && (o as Json).active !== false)
      : [];
    return {
      customer: customerToApi(customer, await this.docs(me), { forCustomer: true }),
      vehicles,
      bookings,
      agreements,
      inspections,
      fastagLogs,
      notifications,
      payments,
      paymentGateway,
      loyaltyTiers,
      promoOffers,
      // Rules and lists the app needs to price trips the same way as the server
      pricing: await this.bookings.pricing(),
      // Settings → Booking policies: km included per day (0 = unlimited), extra km and fuel charges, shown before booking
      rentalTerms: await this.rentalTerms(),
      standardFines: (penalties as Json[]).filter((p) => p.active !== false).map((p) => ({ id: p.id, label: p.label, amount: p.amount })),
    };
  }

  private async rentalTerms() {
    const [policies, rates] = await Promise.all([this.bookings.bookingPolicies(), this.inspections.rates()]);
    return { kmLimitPerDay: policies.kmLimitPerDay, extraKmCharge: policies.extraKmCharge, fuelPer10Percent: rates.fuelPer10Percent };
  }

  @Patch()
  @ApiOperation({ summary: 'Update own profile' })
  async updateProfile(@CurrentUser() me: AuthPayload, @Body() body: Json) {
    const before = await this.profile(me);
    const current = customerToApi(before);
    const allowed: Json = Object.fromEntries(Object.entries(body).filter(([k]) => (CUSTOMER_SELF_EDITABLE as readonly string[]).includes(k)));
    // Nickname (what the app calls them): kept in the profile details, short and trimmed
    // Offers on WhatsApp: only when the customer says yes (they can turn it off any time)
    if ('marketingOptIn' in allowed) allowed.marketingOptIn = allowed.marketingOptIn === true;
    if ('nickname' in allowed) {
      const nick = typeof allowed.nickname === 'string' ? allowed.nickname.trim().replace(/\s+/g, ' ') : '';
      if (nick.length > 30) throw new BadRequestException('Nickname can be at most 30 characters.');
      allowed.nickname = nick;
    }
    // A new licence number must be a valid Indian licence number
    const rawDl = typeof allowed.dlNumber === 'string' ? allowed.dlNumber.trim() : '';
    if (rawDl && rawDl.replace(/[^A-Z0-9]/gi, '').toUpperCase() !== (before.dlNumber ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase()) {
      const licence = normaliseLicence(rawDl);
      allowed.dlNumber = licence.number;
      if (!allowed.dlState) allowed.dlState = licence.state;
    }
    const data = customerFromApi({ ...current, ...allowed });
    // Verification states, tier, points and rating are managed by KeyGo staff
    for (const k of ['idCardStatus', 'faceVerification', 'loyaltyTier', 'loyaltyPoints', 'trustRating', 'customerCode', 'email', 'createdAt'] as const) delete data[k];
    try {
      const saved = await this.prisma.customer.update({ where: { id: me.sub }, data });
      if ((before.dlNumber ?? '') !== (saved.dlNumber ?? '') || (before.dlExpiry?.getTime() ?? 0) !== (saved.dlExpiry?.getTime() ?? 0)) {
        await this.identity.licenceChanged(me.sub, actorOf(me), { changedBy: 'customer', dlExpiry: saved.dlExpiry?.toISOString().slice(0, 10) });
      }
      return customerToApi(saved, await this.docs(me), { forCustomer: true });
    } catch (e) {
      rethrowDbError(e, { phone: 'phone number' });
    }
  }

  // ---------------------------------------------------------------- bookings

  @Post('bookings')
  @ApiOperation({ summary: 'Request a quote for a car and dates (status Quoted)' })
  async createBooking(@CurrentUser() me: AuthPayload, @Body() body: CreateBookingDto) {
    if (!isIsoDate(body.pickupDate) || !isIsoDate(body.returnDate)) throw new BadRequestException('Choose valid pickup and return dates.');
    if (body.pickupDate < todayIst()) throw new BadRequestException('The pickup date cannot be in the past.');
    const vehicle = await this.bookings.vehicleWithRates(body.vehicleId);
    if (vehicle.status === 'SOLD' || vehicle.status === 'MAINTENANCE') throw new BadRequestException('This car is not available for booking.');
    const rules = await this.bookings.pricing();
    const rates = this.bookings.ratesFor(vehicle, rules);
    if (!rates) throw new BadRequestException('This car has no price yet.');
    // Tell the customer now (not at payment) when the car is already booked then
    const from = dateTime(body.pickupDate, body.pickupTime);
    const to = dateTime(body.returnDate, body.returnTime);
    if (from && to) {
      const block = await this.bookings.customerBlock(vehicle.id, from, to, me.sub);
      if (block === 'held') throw new ConflictException(CAR_HELD);
      if (block) throw new ConflictException(CAR_TAKEN);
    }
    const customer = await this.profile(me);
    const days = Math.max(1, daysBetween(body.pickupDate, body.returnDate) || 1);
    const q = computeQuote(rates, days, body.term, 0, rules.taxRate);
    // The booking ID comes from the server (KG + yymmdd + count of the day); an ID sent by the app is ignored
    return this.bookings.createBooking({
      customerId: me.sub,
      customerName: `${customer.firstName} ${customer.lastName}`.trim(),
      customerPhone: customer.phone ?? '',
      vehicleId: vehicle.id,
      vehicleName: vehicle.name,
      vehicleNumber: vehicle.registrationNo,
      vehicleCategory: vehicle.type,
      pickupLocation: body.pickupLocation,
      pickupDate: body.pickupDate,
      pickupTime: body.pickupTime,
      returnDate: body.returnDate,
      returnTime: body.returnTime,
      days,
      term: body.term,
      purpose: body.purpose,
      classification: 'Online',
      referralCode: body.referralCode,
      offerCode: body.offerCode,
      usePoints: body.usePoints,
      tripReason: body.tripReason?.trim() || undefined,
      tripDays: body.tripDays,
      baseRatePerDay: q.ratePerDay,
      subtotal: q.subtotal,
      discount: q.manualDiscount + q.termDiscount,
      tax: q.tax,
      totalAmount: q.total,
      depositAmount: q.deposit,
      status: 'Quoted',
      paymentStatus: 'Unpaid',
      createdAt: todayIst(),
    }, { byCustomer: true });
  }

  @Post('bookings/:id/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm a quote after the deposit (409 if the car was booked meanwhile)' })
  async confirm(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const b = await this.ownBooking(me, id);
    if (b.status !== 'QUOTED' && b.status !== 'PENDING') throw new BadRequestException('Only a quote can be confirmed.');
    // With UPI or Razorpay set up, a booking is requested by paying the deposit and advance (never confirmed unpaid)
    if ((await this.payments.publicConfig()).mode !== 'test') throw new BadRequestException('Pay the deposit and advance to request this booking.');
    let saved;
    try {
      saved = await this.bookings.confirmQuote(id, { byCustomer: true });
    } catch (e) {
      // The staff message names the booking in the way; a customer only hears that the car is taken
      if (e instanceof ConflictException) throw new ConflictException(CAR_TAKEN);
      throw e;
    }
    const vehicle = await this.bookings.vehicleWithRates(b.vehicleId);
    await this.store.notify({ type: 'booking', title: 'New app booking', message: `${b.customerName} confirmed ${vehicle.name} (${id}) for ${saved?.pickupDate}.` });
    // The customer's confirmation (app, WhatsApp, SMS) is sent by the message service when the booking is confirmed
    return saved;
  }

  @Post('bookings/:id/pay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record a payment (used when gateway is in test mode; live Razorpay requires /payment/order + /payment/verify)' })
  async pay(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const order = await this.payments.createOrder(me.sub, id);
    if (order.mode === 'razorpay') {
      throw new BadRequestException('Complete online payment via Razorpay checkout.');
    }
    const result = await this.payments.verifyAndRecord(me.sub, id, { orderId: order.orderId });
    return result.booking;
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a quote or confirmed booking before pickup' })
  async cancel(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const b = await this.ownBooking(me, id);
    if (!['QUOTED', 'PENDING', 'CONFIRMED'].includes(b.status)) throw new BadRequestException('This booking can no longer be cancelled in the app. Please contact KeyGo.');
    const saved = await this.bookings.patchBooking(id, { status: 'Cancelled' });
    const vehicle = await this.bookings.vehicleWithRates(b.vehicleId);
    if (b.status === 'CONFIRMED') await this.store.notify({ type: 'booking', title: 'Booking cancelled', message: `${b.customerName} cancelled ${id} (${vehicle.name}).` });
    return saved;
  }

  @Get('bookings/:id/extend-quote')
  @ApiOperation({ summary: 'Price and availability of extending your rental by ?unit=hours|days&amount=n' })
  async extendQuote(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Query('unit') unit: string, @Query('amount') amount: string) {
    await this.ownBooking(me, id);
    return this.extensions.quote(id, unit, amount);
  }

  @Post('bookings/:id/extend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ask KeyGo to extend your rental by hours or days; the car is held while staff decide (409 if it is booked after you)' })
  async extend(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Body() body: ExtendDto) {
    await this.ownBooking(me, id);
    const unit = body.unit ?? 'days';
    const amount = body.amount ?? body.extraDays;
    return this.extensions.request(id, unit, amount, actorOf(me));
  }

  @Post('bookings/:id/keyless')
  @HttpCode(200)
  @ApiOperation({ summary: 'Lock or unlock the car with the digital key (vehicle integration pending)' })
  async keyless(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const b = await this.ownBooking(me, id);
    if (b.status !== 'ACTIVE' && b.status !== 'CONFIRMED') throw new BadRequestException('The digital key works only during your rental.');
    const current = bookingToApi(b);
    return this.bookings.patchBooking(id, { keylessUnlocked: !current.keylessUnlocked });
  }

  @Get('bookings/:id/gps')
  @ApiOperation({ summary: 'Live Traccar GPS position for an active rental belonging to the signed-in customer' })
  async bookingGps(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const b = await this.ownBooking(me, id);
    if (b.status !== 'ACTIVE') return { connected: false, position: null };
    if (!this.traccar.configured) return { connected: false, position: null };
    const vehicle = await this.bookings.vehicleWithRates(b.vehicleId);
    const deviceKey = (vehicle.gpsDeviceId ?? '').trim().toLowerCase();
    if (!deviceKey) return { connected: true, position: null };
    try {
      const all = await this.traccar.positions();
      const match = all.find((p) => p.deviceId.trim().toLowerCase() === deviceKey) ?? null;
      return { connected: true, position: match };
    } catch {
      return { connected: false, position: null };
    }
  }

  // ---------------------------------------------------------------- notifications

  @Post('notifications/:id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark one notification as read' })
  async read(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const n = await this.store.get('notifications', id);
    if (!n || n.customerId !== me.sub) throw new ForbiddenException();
    return this.store.patch('notifications', id, { unread: false });
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all own notifications as read' })
  async readAll(@CurrentUser() me: AuthPayload) {
    const mine = await this.store.listWhere('notifications', (n) => n.customerId === me.sub && n.unread === true);
    await Promise.all(mine.map((n) => this.store.patch('notifications', n.id as string, { unread: false })));
    return { updated: mine.length };
  }
}
