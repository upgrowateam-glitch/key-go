import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { BookingsService } from '../domain/bookings.service';
import { DEFAULT_LOYALTY_TIERS, SETTING_LOYALTY_TIERS } from '../domain/defaults';
import { StoreService } from '../domain/store.service';
import { masterLists, SETTING_MASTER } from '../domain/catalog';
import { PaymentsService } from '../domain/payments.service';

/** Temporary 24/7 roadside number until KeyGo enters one in Settings → Company profile. */
const DEFAULT_ROADSIDE_PHONE = '+91 98475 27321';

/** Data anyone may see before signing in. */
@ApiTags('public')
@Controller('public')
export class PublicController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly store: StoreService,
    private readonly payments: PaymentsService,
  ) {}

  @Get('vehicles')
  @ApiOperation({ summary: 'The rentable fleet with prices' })
  vehicles() {
    // Cars without a daily price yet (e.g. just added or imported) are not shown to customers
    return this.bookings.listVehicles({ status: { not: 'SOLD' }, rates: { some: { dailyPaise: { gt: 0 } } } });
  }

  @Get('catalog')
  @ApiOperation({ summary: 'Pricing rules and the car type, category and fuel lists' })
  async catalog() {
    const [pricing, lists] = await Promise.all([this.bookings.pricing(), this.store.setting(SETTING_MASTER, null)]);
    return { pricing, lists: masterLists(lists) };
  }

  @Get('contact')
  @ApiOperation({ summary: 'How customers reach KeyGo (from the company profile in admin Settings)' })
  async contact() {
    const c = await this.store.setting<Record<string, unknown>>('settings.company', {});
    const text = (k: string) => (typeof c[k] === 'string' ? (c[k] as string) : '');
    const onlinePayments = (await this.payments.publicConfig()).mode === 'razorpay';
    // Where customers collect their car: the active branches from Settings → Branches (name, city, address, map link)
    const saved = await this.store.setting<unknown>('settings.branches', []);
    const branches = (Array.isArray(saved) ? saved : [])
      .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object' && (b as Record<string, unknown>).active !== false)
      .map((b) => {
        const t = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
        return { id: t('id'), name: t('name'), city: t('city'), address: t('address'), phone: t('phone'), mapsUrl: /^https:\/\//i.test(t('mapsUrl')) ? t('mapsUrl') : '' };
      })
      .filter((b) => b.name);
    return {
      name: text('name') || 'KeyGo',
      phone: text('phone'),
      email: text('email'),
      address: text('address'),
      supportHours: text('supportHours'),
      website: text('website'),
      roadsidePhone: text('roadsidePhone') || DEFAULT_ROADSIDE_PHONE,
      onlinePayments,
      branches,
    };
  }

  @Get('loyalty-tiers')
  @ApiOperation({ summary: 'Loyalty programme tiers' })
  loyaltyTiers() {
    return this.store.setting(SETTING_LOYALTY_TIERS, DEFAULT_LOYALTY_TIERS);
  }
}
