import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can, CurrentUser, CustomerOnly, type AuthPayload } from '../auth/auth.decorators';
import { CommissionService } from '../domain/commission.service';
import type { Json } from '../domain/mappers';
import { StaffTimeService } from '../domain/staff-time.service';

/** Level 11 in the admin portal: staff duty punches, attendance, payroll; customer and partner code commission. */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
export class StaffCommissionController {
  constructor(
    private readonly staff: StaffTimeService,
    private readonly commission: CommissionService,
  ) {}

  @Post('staff/:id/punch')
  @HttpCode(200)
  @Can('people', 'edit')
  @ApiOperation({ summary: "Duty punch-in or punch-out (whichever is next), with the server's India time" })
  punch(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    return this.staff.punch(id, me.name);
  }

  @Post('staff/:id/attendance')
  @HttpCode(200)
  @Can('people', 'edit')
  @ApiOperation({ summary: 'Mark or correct a day (P, H, A, L, W) with a reason' })
  correct(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.staff.correct(id, body ?? {}, me.name);
  }

  @Get('staff/attendance')
  @Can('people', 'view')
  @ApiOperation({ summary: "Everyone's attendance for a month (month=YYYY-MM): marks, late days, hours, overtime" })
  attendance(@Query('month') month: string) {
    return this.staff.month(month);
  }

  @Get('staff/payroll')
  @Can('people', 'view')
  @ApiOperation({ summary: 'Salary for a month: base + allowance + overtime pay − deductions, and whether it is paid' })
  payroll(@Query('month') month: string) {
    return this.staff.payroll(month);
  }

  @Post('staff/:id/pay')
  @Can('people', 'edit')
  @ApiOperation({ summary: "Record a month's salary as paid (once) and post it to Billing" })
  pay(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.staff.pay(id, body?.month, me.name);
  }

  @Get('commission')
  @Can('marketing', 'view')
  @ApiOperation({ summary: 'Every booking with a customer or partner code, its commission and whether it is earned or paid' })
  list() {
    return this.commission.list();
  }

  @Get('codes/:code')
  @Can('bookings', 'view')
  @ApiOperation({ summary: 'Check a customer or partner code (who owns it, active or not)' })
  async code(@Param('code') code: string) {
    const found = await this.commission.lookup(code);
    return found ? { code: found.code, kind: found.kind, ownerName: found.ownerName, active: found.active } : { code, found: false };
  }

  @Post('commission/:code/pay')
  @Can('finance', 'edit')
  @ApiOperation({ summary: "Pay a code's earned commission (one payout, recorded once in Billing as Commission)" })
  payCommission(@Param('code') code: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.commission.pay(code, body ?? {}, me.name);
  }
}

/** Checking a code before signing up or booking (the customer app shows who it belongs to). */
@ApiTags('customer')
@Controller()
export class PublicCodesController {
  constructor(private readonly commission: CommissionService) {}

  @Get('public/codes/:code')
  @ApiOperation({ summary: 'Is this referral or partner code valid? (first name of the owner only)' })
  async check(@Param('code') code: string) {
    const found = await this.commission.lookup(code);
    if (!found || !found.active) return { valid: false };
    return { valid: true, code: found.code, from: found.ownerName.split(' ')[0] };
  }
}

/** The customer's own referrals (people who signed up or booked with their code). */
@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me')
export class CustomerCodesController {
  constructor(private readonly commission: CommissionService) {}

  @Get('referrals')
  @ApiOperation({ summary: 'Rentals booked with your code and the commission on them' })
  async mine(@CurrentUser() me: AuthPayload) {
    const { rows } = await this.commission.list();
    return rows.filter((r) => r.ownerCustomerId === me.sub).map((r) => ({ bookingId: r.bookingId, friend: String(r.customerName).split(' ')[0], state: r.state, commission: r.commission }));
  }
}
