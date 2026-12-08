import { BadRequestException, Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can, CurrentUser, type AuthPayload } from '../auth/auth.decorators';
import type { Json } from '../domain/mappers';
import { fillBlanks, KIND_META, MESSAGE_KINDS, MessagesService, type MessageKind } from './messages.service';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const kindOf = (v: unknown): MessageKind => {
  const k = str(v) as MessageKind;
  if (!MESSAGE_KINDS.includes(k)) throw new BadRequestException('Unknown message.');
  return k;
};

/** Level 12: message settings, the delivery log, test messages and "send now" (Notifications in the admin portal). */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/messages')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get('settings')
  @Can('notifications', 'view')
  @ApiOperation({ summary: 'Every message: on/off, channels (app, WhatsApp, SMS), wording, timing; and whether WhatsApp and SMS are set up' })
  async settings() {
    return { rules: await this.messages.rules(), kinds: MESSAGE_KINDS.map((k) => ({ kind: k, ...KIND_META[k] })), status: this.messages.status() };
  }

  @Put('settings')
  @Can('notifications', 'edit')
  @ApiOperation({ summary: 'Save message settings (only the known fields are kept; numbers are kept within limits)' })
  async save(@Body() body: Json, @CurrentUser() me: AuthPayload) {
    const rules = await this.messages.saveRules(body?.rules && typeof body.rules === 'object' ? (body.rules as Json) : (body ?? {}), me.name);
    return { rules, kinds: MESSAGE_KINDS.map((k) => ({ kind: k, ...KIND_META[k] })), status: this.messages.status() };
  }

  @Get('deliveries')
  @Can('notifications', 'view')
  @ApiOperation({ summary: 'The delivery log: every WhatsApp and SMS KeyGo tried to send (sent, failed with the reason, or skipped)' })
  deliveries() {
    return this.messages.deliveries();
  }

  @Post('test')
  @HttpCode(200)
  @Can('notifications', 'edit')
  @ApiOperation({ summary: 'Send one message with sample values to a phone number, on its WhatsApp and SMS channels: { kind, phone }' })
  test(@Body() body: Json) {
    return this.messages.test(kindOf(body?.kind), str(body?.phone));
  }

  @Post('send')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Send a booking message now (confirmation, return, overdue, payment, balance due): { kind, bookingId }' })
  send(@Body() body: Json) {
    const bookingId = str(body?.bookingId);
    if (!bookingId) throw new BadRequestException('Which booking?');
    return this.messages.sendNow(kindOf(body?.kind), bookingId);
  }

  @Post('custom')
  @HttpCode(200)
  @Can('customers', 'edit')
  @ApiOperation({ summary: 'A message typed by staff to one customer: { customerId, title, message }' })
  custom(@Body() body: Json) {
    const message = str(body?.message).slice(0, 1000);
    if (message.length < 2) throw new BadRequestException('Write the message.');
    return this.messages.custom(str(body?.customerId), str(body?.title).slice(0, 80) || 'A message from KeyGo', message);
  }

  @Post('run')
  @HttpCode(200)
  @Can('notifications', 'edit')
  @ApiOperation({ summary: 'Check now for return, payment, balance-due and EMI reminders that are due' })
  run() {
    return this.messages.runDue();
  }

  @Get('daily-summary')
  @Can('notifications', 'view')
  @ApiOperation({ summary: "The daily summary's figures for a day (?date=YYYY-MM-DD, default today) and its wording" })
  async summary(@Query('date') date?: string) {
    const { date: day, vars } = await this.messages.summaryVars(date);
    const rule = (await this.messages.rules()).daily_summary;
    return { date: day, vars, text: fillBlanks(rule.text, vars) };
  }

  @Post('daily-summary')
  @HttpCode(200)
  @Can('notifications', 'edit')
  @ApiOperation({ summary: "Send today's summary to KeyGo's phone now" })
  sendSummary() {
    return this.messages.sendDailySummary(true);
  }
}
