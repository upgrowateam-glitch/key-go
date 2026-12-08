import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can, CurrentUser, CustomerOnly, type AuthPayload } from '../auth/auth.decorators';
import { MarketingService } from '../domain/marketing.service';
import type { Json } from '../domain/mappers';
import { StoreService } from '../domain/store.service';
import { PrismaService } from '../prisma/prisma.service';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Level 11 marketing in the admin portal: segments, follow-ups, campaigns, automation, points and vouchers. */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/marketing')
export class MarketingController {
  constructor(
    private readonly marketing: MarketingService,
    private readonly store: StoreService,
  ) {}

  @Get('customers')
  @Can('marketing', 'view')
  @ApiOperation({ summary: 'Every customer: New / Repeat / Loyal / Inactive, rentals, last rental, points, tier, WhatsApp consent' })
  customers() {
    return this.marketing.customers();
  }

  @Get('follow-ups')
  @Can('marketing', 'view')
  @ApiOperation({ summary: 'Follow-ups for staff (feedback after a rental, win-back for inactive customers)' })
  async followUps() {
    return (await this.store.list('followUps')).sort((a, b) => String(a.due).localeCompare(String(b.due)));
  }

  @Post('follow-ups/:id/done')
  @HttpCode(200)
  @Can('marketing', 'edit')
  @ApiOperation({ summary: 'Mark a follow-up done (with an optional note)' })
  done(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.marketing.completeFollowUp(id, body?.note, me.name);
  }

  @Get('campaigns')
  @Can('marketing', 'view')
  @ApiOperation({ summary: 'Campaigns sent, with how many got an app notification and how many WhatsApp messages were queued' })
  campaigns() {
    return this.store.list('campaignRuns');
  }

  @Post('campaigns/send')
  @Can('marketing', 'edit')
  @ApiOperation({ summary: 'Send a campaign to a segment (app notification to all; WhatsApp only to customers who agreed, within the daily limit)' })
  send(@Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.marketing.sendCampaign(body ?? {}, me.name);
  }

  @Post('automation/run')
  @HttpCode(200)
  @Can('marketing', 'edit')
  @ApiOperation({ summary: 'Run the automation now (points, tiers, gift vouchers, referral rewards, follow-ups, win-back); it also runs every 6 hours' })
  run() {
    return this.marketing.runAutomation();
  }

  @Post('message')
  @Can('marketing', 'edit')
  @ApiOperation({ summary: 'A one-off message to a customer (follow-up): app notification, and WhatsApp only if they agreed' })
  async message(@Body() body: Json) {
    const title = str(body?.title).slice(0, 80) || 'A message from KeyGo';
    const text = str(body?.message).slice(0, 600);
    if (text.length < 5) throw new BadRequestException('Write the message.');
    return this.marketing.message(str(body?.customerId), title, text);
  }

  @Get('whatsapp-queue')
  @Can('marketing', 'view')
  @ApiOperation({ summary: 'Marketing WhatsApp messages waiting, sent today and the daily limit' })
  queue() {
    return this.marketing.queueStatus();
  }

  @Get('points')
  @Can('marketing', 'view')
  @ApiOperation({ summary: 'Recent points history for all customers (earned, used, rewards and changes by hand)' })
  async ledgerAll() {
    return (await this.store.list('pointsLedger')).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500);
  }

  @Get('points/:customerId')
  @Can('marketing', 'view')
  @ApiOperation({ summary: "A customer's points history" })
  async ledger(@Param('customerId') customerId: string) {
    return (await this.store.listWhere('pointsLedger', (l) => l.customerId === customerId)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }

  @Post('points')
  @HttpCode(200)
  @Can('marketing', 'edit')
  @ApiOperation({ summary: 'Add or remove points by hand, with a reason (kept in the history)' })
  async adjust(@Body() body: Json, @CurrentUser() me: AuthPayload) {
    const points = Math.round(Number(body?.points));
    const reason = str(body?.reason).slice(0, 200);
    if (!Number.isFinite(points) || points === 0 || Math.abs(points) > 1_000_000) throw new BadRequestException('Enter the points to add or remove.');
    if (reason.length < 3) throw new BadRequestException('Give a reason.');
    const balance = await this.marketing.adjustPoints(str(body?.customerId), points, reason, undefined, me.name);
    return { balance };
  }

  @Get('vouchers')
  @Can('marketing', 'view')
  @ApiOperation({ summary: 'Gift vouchers issued (automatic and by hand) and whether they were used' })
  vouchers() {
    return this.store.list('vouchers');
  }

  @Post('vouchers')
  @Can('marketing', 'edit')
  @ApiOperation({ summary: 'Give a customer a gift voucher (₹ off their next rental); they get a message' })
  voucher(@Body() body: Json, @CurrentUser() me: AuthPayload) {
    const title = str(body?.title).slice(0, 80) || 'A gift from KeyGo';
    const days = Math.round(Number(body?.validDays)) || 90;
    return this.marketing.issueVoucher(str(body?.customerId), Math.round(Number(body?.amount)), title, Math.min(3650, Math.max(1, days)), me.name);
  }
}

/** The customer's own rewards: points, tier, vouchers and points history. */
@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me')
export class CustomerRewardsController {
  constructor(
    private readonly marketing: MarketingService,
    private readonly store: StoreService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('rewards')
  @ApiOperation({ summary: 'Your points, tier, how much a point is worth, your unused vouchers and your points history' })
  async rewards(@CurrentUser() me: AuthPayload) {
    const [c, rules, vouchers, ledger] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: me.sub }, select: { loyaltyPoints: true, loyaltyTier: true, customerCode: true, details: true } }),
      this.marketing.rules(),
      this.store.listWhere('vouchers', (v) => v.customerId === me.sub),
      this.store.listWhere('pointsLedger', (l) => l.customerId === me.sub),
    ]);
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    return {
      points: c?.loyaltyPoints ?? 0,
      tier: c?.loyaltyTier ?? 'BRONZE',
      code: c?.customerCode ?? '',
      pointValue: rules.pointValue,
      maxRedeemPercent: rules.maxRedeemPercent,
      referralRewardPoints: rules.referralRewardPoints,
      whatsappOptIn: ((c?.details as Json) ?? {}).marketingOptIn === true,
      vouchers: vouchers.filter((v) => !v.usedOn && String(v.validUntil) >= today).map((v) => ({ code: v.code, amount: v.amount, title: v.title, validUntil: v.validUntil })),
      history: ledger.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 20).map((l) => ({ points: l.points, reason: l.reason, at: l.at })),
    };
  }

  @Post('price-check')
  @HttpCode(200)
  @ApiOperation({ summary: 'What an offer or voucher code and points would take off this trip (nothing is saved)' })
  async priceCheck(@CurrentUser() me: AuthPayload, @Body() body: Json) {
    const days = Math.max(1, Math.round(Number(body?.days)) || 1);
    const priced = await this.marketing.priceForNewBooking({ vehicleId: str(body?.vehicleId), days, term: (str(body?.term) || 'Daily') as 'Daily', manualDiscount: 0, customerId: me.sub, offerCode: body?.offerCode, usePoints: body?.usePoints });
    if (!priced) return { applied: false };
    return { applied: true, total: priced.quote.total, subtotal: priced.quote.subtotal, tax: priced.quote.tax, ...priced.details };
  }
}
