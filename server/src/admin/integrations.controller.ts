import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can } from '../auth/auth.decorators';
import { PaymentsService } from '../domain/payments.service';
import { StoreService } from '../domain/store.service';
import { TraccarService } from '../gps/traccar.service';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { SmsService } from '../messaging/sms.service';

@ApiTags('admin')
@ApiBearerAuth()
@Can('settings', 'view')
@Controller('admin/integrations')
export class IntegrationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly payments: PaymentsService,
    private readonly traccar: TraccarService,
    private readonly whatsapp: WhatsAppService,
    private readonly store: StoreService,
    private readonly sms: SmsService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Live status across API, PostgreSQL, Payment Gateway, GPS, FASTag, WhatsApp/SMS, Admin and Customer Apps' })
  async status() {
    let dbOk = true;
    let vehicleCount = 0;
    let bookingCount = 0;
    let customerCount = 0;
    let taggedVehicles = 0;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      [vehicleCount, bookingCount, customerCount, taggedVehicles] = await Promise.all([
        this.prisma.vehicle.count({ where: { status: { not: 'SOLD' } } }),
        this.prisma.booking.count(),
        this.prisma.customer.count(),
        this.prisma.vehicle.count({ where: { status: { not: 'SOLD' }, fastagId: { not: null } } }),
      ]);
    } catch {
      dbOk = false;
    }

    const payment = await this.payments.publicConfig();
    const wa = await this.whatsapp.state();

    let gps: { status: 'connected' | 'unconfigured' | 'error'; activeDevices: number; message: string };
    if (!this.traccar.configured) {
      gps = { status: 'unconfigured', activeDevices: 0, message: 'Traccar URL/credentials not set on server.' };
    } else {
      try {
        const pos = await this.traccar.positions();
        gps = { status: 'connected', activeDevices: pos.length, message: `${pos.length} device position(s) live in Traccar.` };
      } catch (e) {
        gps = { status: 'error', activeDevices: 0, message: (e as Error).message };
      }
    }

    // SMS is set up when the MSG91 key is on the server (Level 12)
    const smsConfigured = this.sms.configured;
    const manualTolls = await this.store.setting<unknown[]>('fastag.manual', []);

    return {
      checkedAt: new Date().toISOString(),
      api: {
        status: 'connected' as const,
        uptimeSec: Math.round(process.uptime()),
        env: this.config.get<string>('NODE_ENV') ?? 'development',
      },
      database: {
        status: dbOk ? ('connected' as const) : ('error' as const),
        vehicles: vehicleCount,
        bookings: bookingCount,
        customers: customerCount,
      },
      apps: {
        adminPortal: { status: 'connected' as const, transport: 'REST + WebSocket' },
        customerApp: { status: 'connected' as const, transport: 'REST + WebSocket + EAS OTA' },
      },
      paymentGateway: {
        gateway: payment.gateway,
        mode: payment.mode,
        status: payment.mode === 'razorpay' ? ('connected' as const) : ('test_mode' as const),
      },
      gpsProvider: gps,
      fastagProvider: {
        status: 'manual_ready' as const,
        taggedVehicles,
        manualEntries: Array.isArray(manualTolls) ? manualTolls.length : 0,
        message: 'Manual toll entries & balances active; automatic toll feeds require a compatible NETC / issuing bank API integration.',
      },
      messaging: {
        whatsappStatus: wa.status,
        whatsappPhone: wa.phone,
        smsStatus: smsConfigured ? ('configured' as const) : ('unconfigured' as const),
        smsProvider: 'MSG91',
      },
    };
  }
}
