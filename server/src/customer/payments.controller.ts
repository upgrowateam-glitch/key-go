import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { CurrentUser, CustomerOnly, type AuthPayload } from '../auth/auth.decorators';
import { BookingsService } from '../domain/bookings.service';
import { PaymentsService } from '../domain/payments.service';

class CreateOrderDto {
  @IsOptional() @IsString() @MaxLength(40) method?: string;
}

class VerifyPaymentDto {
  @IsString() @MaxLength(120) orderId: string;
  @IsOptional() @IsString() @MaxLength(120) razorpayPaymentId?: string;
  @IsOptional() @IsString() @MaxLength(200) razorpaySignature?: string;
  @IsOptional() @IsString() @MaxLength(40) method?: string;
}

class UpiRequestDto {
  @IsString() @MaxLength(40) utr: string;
}

class CheckoutUrlDto {
  @IsString() @MaxLength(300) returnUrl: string;
  @IsOptional() @IsString() @MaxLength(40) method?: string;
}

const originOf = (req: Request) => {
  const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? 'localhost:4000').split(',')[0].trim();
  return `${proto}://${host}`;
};

@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly bookings: BookingsService,
  ) {}

  @Get('payments/config')
  @ApiOperation({ summary: 'Public Razorpay configuration (keyId and mode; secret is never exposed)' })
  config() {
    return this.payments.publicConfig();
  }

  @Get('payments')
  @ApiOperation({ summary: 'Transaction history and receipts for the signed-in customer' })
  async list(@CurrentUser() me: AuthPayload) {
    const mine = await this.bookings.listBookings({ customerId: me.sub });
    return this.payments.listForCustomer(me.sub, new Set(mine.map((b) => String(b.id))));
  }

  @Post('bookings/:id/payment/order')
  @ApiOperation({ summary: 'Create a Razorpay order for the booking amount currently due' })
  order(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Body() body: CreateOrderDto) {
    return this.payments.createOrder(me.sub, id, body?.method);
  }

  @Post('bookings/:id/payment/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify Razorpay payment signature, update booking status, and save payment receipt' })
  verify(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Body() body: VerifyPaymentDto) {
    return this.payments.verifyAndRecord(me.sub, id, body);
  }

  @Get('bookings/:id/payment/upi')
  @ApiOperation({ summary: "KeyGo's UPI ID, the amount (deposit + advance), a UPI app link and its QR code for a booking request" })
  upi(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    return this.payments.upiDetails(me.sub, id);
  }

  @Post('bookings/:id/payment/upi-request')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send the UPI transaction number after paying: the booking becomes a booking request that KeyGo checks' })
  upiRequest(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Body() body: UpiRequestDto) {
    return this.payments.submitUpiRequest(me.sub, id, body?.utr);
  }

  @Post('bookings/:id/payment/checkout-url')
  @ApiOperation({ summary: 'Create a signed Razorpay Checkout URL for mobile Expo WebBrowser flow' })
  checkoutUrl(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Body() body: CheckoutUrlDto, @Req() req: Request) {
    return this.payments.createCheckoutUrl(me.sub, id, body.returnUrl, originOf(req), body.method);
  }
}
