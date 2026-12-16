import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can, CurrentUser, type AuthPayload } from '../auth/auth.decorators';
import { actorOf, AuditService } from '../identity/audit.service';
import { RouteHistoryService } from './route-history.service';

/** Where cars went (stored Traccar points drawn on real roads). Owner, Admin and Manager only by default. */
@ApiTags('admin')
@ApiBearerAuth()
@Can('routeHistory', 'view')
@Controller('admin')
export class RouteHistoryController {
  constructor(
    private readonly routes: RouteHistoryService,
    private readonly audit: AuditService,
  ) {}

  @Get('gps/route')
  @ApiOperation({ summary: 'One car between two times (at most 7 days): route on roads, trips, stops and replay points' })
  async vehicle(@CurrentUser() me: AuthPayload, @Query('vehicleId') vehicleId: string, @Query('from') from: string, @Query('to') to: string) {
    const result = await this.routes.vehicleRoute(vehicleId, from, to);
    await this.viewed(me, { type: 'vehicle', id: vehicleId, name: result.vehicle?.registrationNo }, { from, to });
    return result;
  }

  @Get('gps/route/all')
  @ApiOperation({ summary: 'Every car with a GPS device for one period of at most a day' })
  async all(@CurrentUser() me: AuthPayload, @Query('from') from: string, @Query('to') to: string) {
    const result = await this.routes.allCars(from, to);
    await this.viewed(me, { type: 'fleet', id: 'all', name: 'All cars' }, { from, to });
    return result;
  }

  @Get('bookings/:id/route')
  @ApiOperation({ summary: 'The route of a booking from handover to return (or now)' })
  async booking(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    const result = await this.routes.bookingRoute(id);
    await this.viewed(me, { type: 'booking', id, name: id }, { from: result.from, to: result.to });
    return result;
  }

  /** Looking at where a car went is noted in the activity log (location history is personal data of the renter). */
  private viewed(me: AuthPayload, subject: { type: string; id: string; name?: string }, detail: Record<string, unknown>) {
    return this.audit.log(actorOf(me), 'gps.route_viewed', subject, detail).catch(() => undefined);
  }
}
