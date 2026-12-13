import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BadRequestException } from '@nestjs/common';
import { Can, CurrentUser, type AuthPayload } from '../auth/auth.decorators';
import { BookingsService } from '../domain/bookings.service';
import { PaymentsService } from '../domain/payments.service';
import { HoldsService } from '../domain/holds.service';
import { RemindersService } from '../domain/reminders.service';
import { StoreService } from '../domain/store.service';
import { bookingToApi, type Json } from '../domain/mappers';
import { dateTime } from '../common/dates';

/**
 * Level 5 booking flow in the admin portal: create a quotation (the server gives the booking ID), check a car's
 * availability for exact dates and times, confirm (with the clash check), renew or send a quotation, and send the
 * pickup reminder now.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/bookings')
export class BookingFlowController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly reminders: RemindersService,
    private readonly store: StoreService,
    private readonly payments: PaymentsService,
    private readonly holds: HoldsService
  ) {}

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Cancel a quotation or a confirmed booking before pickup: { reason } (the customer is told)' })
  async cancel(@Param('id') id: string, @Body() body: { reason?: unknown }, @CurrentUser() me: AuthPayload) {
    const saved = await this.bookings.cancelByStaff(id, body?.reason, me.name);
    if (saved?.customerId) {
      await this.store.notify({
        type: 'booking',
        customerId: String(saved.customerId),
        title: 'Booking cancelled',
        message: `Your booking ${id} (${saved.vehicleName ?? 'car'}, ${saved.pickupDate}) was cancelled by KeyGo: ${saved.cancelReason}`,
      });
    }
    await this.store.notify({ type: 'booking', title: 'Booking cancelled by staff', message: `${id} · ${saved?.customerName} · by ${me.name}: ${saved?.cancelReason}` });
    // A paid booking request: the customer's money must go back
    const request = saved?.request as { amount?: number; method?: string; ref?: string } | undefined;
    if (request && Number(request.amount) > 0) {
      await this.store.notify({
        type: 'alert',
        title: 'Refund the booking request',
        message: `${id} was cancelled after ${saved?.customerName} paid ₹${Number(request.amount).toLocaleString('en-IN')} (${request.method} ${request.ref}). Refund it in Billing → Transactions & Payments.`,
      });
    }
    return saved;
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Change the pickup and return times of a booking that has not started (re-priced; 409 on a clash)' })
  async reschedule(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    const saved = await this.bookings.reschedule(id, body ?? {}, me.name);
    if (saved?.customerId) {
      await this.store.notify({
        type: 'booking',
        customerId: String(saved.customerId),
        title: 'Booking dates changed',
        message: `Your booking ${id} is now from ${saved.pickupDate} ${saved.pickupTime} to ${saved.returnDate} ${saved.returnTime}. New total ₹${Number(saved.totalAmount).toLocaleString('en-IN')}.`,
      });
    }
    return saved;
  }

  @Post()
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Create a quotation; the server gives the booking ID (KG + yymmdd + count of the day)' })
  create(@Body() body: Json) {
    return this.bookings.createBooking({ ...(body ?? {}), id: undefined, status: 'Quoted' });
  }

  @Get('availability')
  @Can('bookings', 'view')
  @ApiOperation({ summary: 'Bookings that hold a car between ?vehicleId&pickupDate&pickupTime&returnDate&returnTime (empty = free)' })
  async availability(
    @Query('vehicleId') vehicleId: string,
    @Query('pickupDate') pickupDate: string,
    @Query('pickupTime') pickupTime: string,
    @Query('returnDate') returnDate: string,
    @Query('returnTime') returnTime: string,
    @Query('except') except?: string
  ) {
    const from = dateTime(pickupDate, pickupTime);
    const to = dateTime(returnDate, returnTime);
    if (!vehicleId || !from || !to || to <= from) throw new BadRequestException('Give a car and valid pickup and return dates and times.');
    const clashes = await this.bookings.findClashes(vehicleId, from, to, except);
    // Customers temporarily holding the car do not block staff; they are shown as a warning
    const owner = except ? (await this.bookings.getBooking(except).catch(() => null))?.customerId : null;
    const holds = await this.holds.holdsFor(vehicleId, from, to, owner);
    return { available: clashes.length === 0, clashes: clashes.map(bookingToApi), holds };
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Confirm a quotation (409 with the clashing booking when the car is taken at those times)' })
  confirm(@Param('id') id: string) {
    // One at a time with customers taking the car; a customer's temporary hold on it ends
    return this.bookings.underCarLock(() => this.bookings.confirmQuote(id));
  }

  @Get(':id/holds')
  @Can('bookings', 'view')
  @ApiOperation({ summary: "Other customers temporarily holding this booking's car for overlapping times (a warning for staff)" })
  async holdsOn(@Param('id') id: string) {
    const b = await this.bookings.getBooking(id);
    return this.holds.holdsFor(b.vehicleId, b.pickupAt, b.returnAt, b.customerId);
  }

  @Post(':id/verify-payment')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: "Staff checked a booking request's UPI payment reached KeyGo: record it in Billing and confirm the booking" })
  verifyPayment(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    return this.payments.verifyRequestPayment(id, me.name);
  }

  @Post(':id/renew-quote')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Give a quotation a fresh validity period (same price)' })
  renew(@Param('id') id: string) {
    return this.bookings.renewQuote(id);
  }

  @Post(':id/send-quote')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: "Send the quotation to the customer's WhatsApp from KeyGo's linked number" })
  sendQuote(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    return this.reminders.sendQuote(id, me.name);
  }

  @Post(':id/reminder')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Send the pickup reminder now (in the app, and by WhatsApp when linked)' })
  remind(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    return this.reminders.sendReminder(id, me.name);
  }
}
