import { Controller, Get, Optional } from '@nestjs/common';
import { existsSync } from 'fs';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Can } from '../auth/auth.decorators';
import { PaymentsService } from '../domain/payments.service';
import { StoreService } from '../domain/store.service';
import { TraccarService } from '../gps/traccar.service';
import { OsrmService } from '../gps/osrm.service';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { SmsService } from '../messaging/sms.service';
import { MessagesService } from '../messaging/messages.service';
import { FINANCE_BOOK_KEY } from '../domain/finance-book';
import { RealtimeService } from '../realtime/realtime.service';
import type { Json } from '../domain/mappers';

const key = (v: unknown) => String(v ?? '').trim().toUpperCase();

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
    private readonly messages: MessagesService,
    private readonly osrm: OsrmService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Live status across API, PostgreSQL, Payment Gateway, GPS, FASTag, WhatsApp/SMS, Admin and Customer Apps' })
  async status() {
    let dbOk = true;
    let vehicleCount = 0;
    let bookingCount = 0;
    let customerCount = 0;
    let taggedVehicles = 0;
    let sizeMb: number | null = null;
    let cars: { id: string; registrationNo: string; gpsDeviceId: string | null; fastagId: string | null; details: unknown }[] = [];
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      [vehicleCount, bookingCount, customerCount, taggedVehicles, cars] = await Promise.all([
        this.prisma.vehicle.count({ where: { status: { not: 'SOLD' } } }),
        this.prisma.booking.count(),
        this.prisma.customer.count(),
        this.prisma.vehicle.count({ where: { status: { not: 'SOLD' }, fastagId: { not: null } } }),
        this.prisma.vehicle.findMany({ where: { status: { not: 'SOLD' } }, select: { id: true, registrationNo: true, gpsDeviceId: true, fastagId: true, details: true } }),
      ]);
      const size = await this.prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`;
      sizeMb = Math.round(Number(size[0]?.size ?? 0) / 1024 / 1024);
    } catch {
      dbOk = false;
    }

    const payment = await this.payments.publicConfig();
    const wa = await this.whatsapp.state();

    // GPS: which cars have a device linked, and which of those reported in the last 15 minutes
    const linkedCars = cars.filter((c) => c.gpsDeviceId);
    const gpsUrls = { web: this.config.get<string>('GPS_DOMAIN') || null, ingest: this.config.get<string>('GPS_INGEST_DOMAIN') || null };
    let gps: { status: 'connected' | 'unconfigured' | 'error'; activeDevices: number; devices: number; linkedCars: number; reportingNow: number; unlinkedDevices: number; message: string; urls: typeof gpsUrls };
    if (!this.traccar.configured) {
      gps = { status: 'unconfigured', activeDevices: 0, devices: 0, linkedCars: linkedCars.length, reportingNow: 0, unlinkedDevices: 0, message: 'The GPS server login (TRACCAR_EMAIL / TRACCAR_PASSWORD) is not set on the server.', urls: gpsUrls };
    } else {
      try {
        const pos = await this.traccar.positions();
        const fresh = (at: string | null) => !!at && Date.now() - Date.parse(at) < 15 * 60_000;
        const byDevice = new Map(pos.map((p) => [key(p.deviceId), p]));
        const linked = new Set(linkedCars.map((c) => key(c.gpsDeviceId)));
        const reportingNow = linkedCars.filter((c) => fresh(byDevice.get(key(c.gpsDeviceId))?.at ?? null)).length;
        const unlinkedDevices = pos.filter((p) => !linked.has(key(p.deviceId))).length;
        gps = {
          status: 'connected',
          activeDevices: pos.filter((p) => fresh(p.at)).length,
          devices: pos.length,
          linkedCars: linkedCars.length,
          reportingNow,
          unlinkedDevices,
          message: linkedCars.length
            ? `${reportingNow} of ${linkedCars.length} linked car(s) reported in the last 15 minutes${unlinkedDevices ? ` · ${unlinkedDevices} device(s) in the GPS server not linked to a car` : ''}.`
            : pos.length
              ? `${pos.length} device(s) in the GPS server, none linked to a car yet (set "GPS device ID" on the car).`
              : 'GPS server running; no devices added yet.',
          urls: gpsUrls,
        };
      } catch (e) {
        gps = { status: 'error', activeDevices: 0, devices: 0, linkedCars: linkedCars.length, reportingNow: 0, unlinkedDevices: 0, message: (e as Error).message, urls: gpsUrls };
      }
    }

    // Route history: KeyGo's own road-snapping server (OSRM) and map file
    const roads = !this.osrm.configured ? 'not set up' : (await this.osrm.healthy()) ? 'running' : 'not answering';
    const mapFile = this.config.get<string>('MAP_TILES_FILE') ? (existsSync(this.config.get<string>('MAP_TILES_FILE')!) ? 'on server' : 'file missing') : 'not set up';
    const routeHistory = { roadSnapping: roads, ownMap: mapFile };

    // FASTag: tolls come from the bank statement upload (and single entries); balances are kept by the server
    const tolls = await this.store.list('fastagLogs');
    const month = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
    const lastImport = tolls.filter((t) => t.source === 'statement').map((t) => String(t.recordedAt ?? '')).sort().pop() ?? null;
    const lowBalance = cars.filter((c) => c.fastagId && ((c.details as Json | null)?.fastagStatus === 'Low Balance')).length;

    // Payments: the last online payment received
    const book = ((await this.store.setting<Json>(FINANCE_BOOK_KEY, {})) ?? {}) as Json;
    const online = ((book.payments as Json[]) ?? []).filter((p) => p.gateway === 'Razorpay' && p.status === 'Received').map((p) => String(p.date ?? '')).sort();

    // Messages: what went out (and failed) in the last 24 hours, and SMS templates filled in
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
    const recent = (await this.messages.deliveries(2000)).filter((d) => String(d.at ?? '') >= dayAgo);
    const rules = await this.messages.rules();
    const smsOn = Object.values(rules).filter((r) => r.sms);
    const liveNow = this.realtime?.online() ?? { staff: 0, customers: 0 };

    // SMS is set up when the MSG91 key is on the server (Level 12)
    const smsConfigured = this.sms.configured;

    return {
      checkedAt: new Date().toISOString(),
      routeHistory,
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
        sizeMb,
      },
      apps: {
        adminPortal: { status: 'connected' as const, transport: 'REST + WebSocket', online: liveNow.staff },
        customerApp: { status: 'connected' as const, transport: 'REST + WebSocket + EAS OTA', online: liveNow.customers },
      },
      paymentGateway: {
        gateway: payment.gateway,
        mode: payment.mode,
        status: payment.mode === 'razorpay' ? ('connected' as const) : ('test_mode' as const),
        lastOnlinePayment: online.pop() ?? null,
      },
      gpsProvider: gps,
      fastagProvider: {
        status: 'manual_ready' as const,
        taggedVehicles,
        manualEntries: tolls.length,
        tollsThisMonth: tolls.filter((t) => String(t.dateTime ?? '').startsWith(month)).length,
        lastStatementImport: lastImport,
        lowBalance,
        message: "Tolls come from the bank's FASTag statement (upload under FASTag → Toll Transactions). A live toll feed needs a fleet API agreement with the issuing bank.",
      },
      messaging: {
        whatsappStatus: wa.status,
        whatsappPhone: wa.phone,
        smsStatus: smsConfigured ? ('configured' as const) : ('unconfigured' as const),
        smsProvider: 'MSG91',
        smsTemplates: { on: smsOn.length, withTemplateId: smsOn.filter((r) => r.smsTemplateId).length },
        last24h: {
          sent: recent.filter((d) => d.status === 'Sent').length,
          failed: recent.filter((d) => d.status === 'Failed').length,
          skipped: recent.filter((d) => d.status === 'Skipped').length,
        },
      },
    };
  }
}
