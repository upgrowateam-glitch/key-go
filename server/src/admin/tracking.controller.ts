import { Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can, CurrentUser, CustomerOnly, StaffOnly, type AuthPayload } from '../auth/auth.decorators';
import { can } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { TrackingService } from '../domain/tracking.service';

/** Level 8 in the admin portal: active rental tracking, one booking's tracking, odometer updates and utilization. */
@ApiTags('admin')
@ApiBearerAuth()
@StaffOnly()
@Controller('admin')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Get('tracking/active')
  @Can('tracking', 'view')
  @ApiOperation({ summary: 'Rentals on the road: real handover time, time used, km so far, lateness, return status and GPS' })
  active() {
    return this.tracking.active();
  }

  @Get('tracking/bookings/:id')
  @Can('bookings', 'view')
  @ApiOperation({ summary: 'Tracking for one booking, with the suggested late fee and extra-km charge' })
  booking(@Param('id') id: string) {
    return this.tracking.forBooking(id);
  }

  @Get('tracking/utilization')
  @ApiOperation({ summary: 'Real use of each car in a window (days = 7, 30, 90…, ending on end = YYYY-MM-DD, default today)' })
  utilization(@Query('days') days: string, @Query('end') end: string, @CurrentUser() me: AuthPayload) {
    if (!can(me.role, 'tracking', 'view') && !can(me.role, 'reports', 'view')) throw new ForbiddenException('You do not have access to tracking or reports.');
    return this.tracking.utilization(days, end);
  }

  @Post('bookings/:id/odometer')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Update the odometer during a rental (km so far is worked out from the pickup reading)' })
  odometer(@Param('id') id: string, @Body() body: { odometerKm?: unknown }, @CurrentUser() me: AuthPayload) {
    return this.tracking.updateOdometer(id, body?.odometerKm, me.name);
  }
}

/** Level 8 in the customer app: the customer's own rental times, km and return status. */
@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me')
export class CustomerTrackingController {
  constructor(
    private readonly tracking: TrackingService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('bookings/:id/tracking')
  @ApiOperation({ summary: 'Handover and return times, time used, km so far and the return status of your rental' })
  async booking(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const row = await this.prisma.booking.findUnique({ where: { id }, select: { customerId: true } });
    if (!row || row.customerId !== me.sub) throw new NotFoundException('Booking not found.');
    const info = await this.tracking.forBooking(id);
    // The customer does not need the device details (their own GPS view is under /gps)
    return { ...info, gps: info.gps ? { linked: info.gps.linked, connected: info.gps.connected } : undefined };
  }
}
