import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can, CurrentUser, type AuthPayload } from '../auth/auth.decorators';
import { FleetCareService } from '../domain/fleet-care.service';
import type { Json } from '../domain/mappers';
import { StoreService } from '../domain/store.service';

/** Level 9 in the admin portal: what each car needs (maintenance and renewals), FASTag balance, tolls and recharges. */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
export class FleetCareController {
  constructor(
    private readonly care: FleetCareService,
    private readonly store: StoreService,
  ) {}

  @Get('maintenance/due')
  @Can('maintenance', 'view')
  @ApiOperation({ summary: 'Oil change, brake pads, service, insurance and PUC for every car: due km/date and stage' })
  due() {
    return this.care.dueList();
  }

  @Post('maintenance/check')
  @HttpCode(200)
  @Can('maintenance', 'edit')
  @ApiOperation({ summary: 'Run the reminder check now (it also runs by itself every 6 hours)' })
  check() {
    return this.care.checkReminders();
  }

  @Post('fastag/tolls')
  @Can('fastag', 'edit')
  @ApiOperation({ summary: 'Record a toll: linked to the rental the car was on, balance reduced, added to the balance due if that rental is closed' })
  toll(@Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.care.recordToll(body ?? {}, me.name);
  }

  @Post('fastag/tolls/:id/bill')
  @HttpCode(200)
  @Can('fastag', 'edit')
  @ApiOperation({ summary: "Bill a toll to the customer (the rental's toll charges, or the balance due if it is closed)" })
  bill(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    return this.care.billToll(id, me.name);
  }

  @Delete('fastag/tolls/:id')
  @Can('fastag', 'edit')
  @ApiOperation({ summary: 'Remove a wrong toll entry (not once billed); the amount goes back on the balance' })
  remove(@Param('id') id: string) {
    return this.care.deleteToll(id);
  }

  @Post('fastag/vehicles/:id/recharge')
  @Can('fastag', 'edit')
  @ApiOperation({ summary: "Record a recharge done in the bank's FASTag app (amount and bank reference)" })
  recharge(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.care.recordRecharge(id, body ?? {}, me.name);
  }

  @Post('fastag/vehicles/:id/balance')
  @HttpCode(200)
  @Can('fastag', 'edit')
  @ApiOperation({ summary: 'Set the balance to what the bank shows (opening balance or correction), with a reason' })
  balance(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.care.correctBalance(id, body ?? {}, me.name);
  }

  @Post('bookings/:id/charges-after-close')
  @HttpCode(200)
  @Can('finance', 'edit')
  @ApiOperation({ summary: "Add a fine (e.g. a traffic challan) that came in after a rental was closed to the booking's balance due" })
  afterClose(@Param('id') id: string, @Body() body: Json) {
    const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : 'A fine';
    return this.care.addAfterClose(id, body?.amount, 'fine', `${label} of ₹${Math.round(Number(body?.amount) || 0).toLocaleString('en-IN')}`);
  }

  @Post('fastag/statement/preview')
  @HttpCode(200)
  @Can('fastag', 'edit')
  @ApiOperation({ summary: 'Check the rows of a bank FASTag statement: car, rental, new / already recorded / problem (nothing is saved)' })
  statementPreview(@Body() body: Json) {
    return this.care.previewStatement(body?.rows);
  }

  @Post('fastag/statement/import')
  @HttpCode(200)
  @Can('fastag', 'edit')
  @ApiOperation({ summary: 'Save the new rows of a bank FASTag statement (tolls linked to rentals, recharges on the balance); duplicates are skipped' })
  statementImport(@Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.care.importStatement(body?.rows, me.name);
  }

  @Get('fastag/recharges')
  @Can('fastag', 'view')
  @ApiOperation({ summary: 'Recorded FASTag recharges, newest first' })
  recharges() {
    return this.store.list('fastagRecharges');
  }
}
