import { Body, Controller, Get, Header, Headers, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { Json } from '../domain/mappers';
import { PaymentsService } from '../domain/payments.service';

const originOf = (req: Request) => {
  const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? 'localhost:4000').split(',')[0].trim();
  return `${proto}://${host}`;
};

@ApiTags('public')
@Controller('public')
export class PublicPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('razorpay/checkout')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @ApiOperation({ summary: 'KeyGo hosted Razorpay Checkout page for mobile web browser flow' })
  checkout(@Query('token') token: string, @Req() req: Request) {
    return this.payments.renderCheckoutHtml(token ?? '', originOf(req));
  }

  @Post('razorpay/complete')
  @HttpCode(200)
  @ApiOperation({ summary: 'Completes a hosted mobile checkout session after server signature verification' })
  complete(@Body() body: { token?: string; razorpay_payment_id?: string; razorpay_signature?: string }) {
    return this.payments.completeHostedCheckout(body ?? {});
  }

  @Post('webhooks/razorpay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Razorpay webhook receiver (payment.captured / order.paid)' })
  webhook(@Headers('x-razorpay-signature') sig: string | undefined, @Body() body: Json, @Req() req: Request & { rawBody?: Buffer }) {
    return this.payments.handleWebhook(sig, body ?? {}, req.rawBody);
  }
}
