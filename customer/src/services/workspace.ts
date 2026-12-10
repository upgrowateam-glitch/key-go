import { FLEET_PHOTOS } from '../data/fleetPhotos';
import { applyPricingRules, applyRentalTerms } from '../lib/pricing';
import { api, API_URL } from '../lib/api';
import type {
  Agreement,
  AgreementFine,
  Booking,
  Customer,
  CustomerPayment,
  FASTagLog,
  InspectionRecord,
  LoyaltyRewardTier,
  NotificationItem,
  PaymentGatewayConfig,
  PromoOffer,
  Vehicle,
} from '../types';

export interface Workspace {
  customer: Customer;
  vehicles: Vehicle[];
  bookings: Booking[];
  agreements: Agreement[];
  inspections: InspectionRecord[];
  fastagLogs: FASTagLog[];
  notifications: NotificationItem[];
  payments?: CustomerPayment[];
  paymentGateway?: PaymentGatewayConfig;
  loyaltyTiers: LoyaltyRewardTier[];
  promoOffers?: PromoOffer[];
  /** Charges listed on every agreement, as set by KeyGo. */
  standardFines: AgreementFine[];
  /** Pricing rules from Settings → Rental pricing (GST, term discounts, minimum days). */
  pricing?: { taxRate: number; termDiscount: Record<string, number>; minDays: Record<string, number> };
  /** Settings → Booking policies: km included per day (0 = unlimited), extra km charge, fuel charge per 10%. */
  rentalTerms?: { kmLimitPerDay: number; extraKmCharge: number; fuelPer10Percent: number };
}

/** The car's own main photo uploaded by KeyGo, else the standard picture shipped with the app. */
export const withPhoto = (v: Vehicle): Vehicle =>
  v.mainPhotoPath ? { ...v, imageAsset: { uri: `${API_URL}${v.mainPhotoPath}` } } : v.photoKey && FLEET_PHOTOS[v.photoKey] ? { ...v, imageAsset: FLEET_PHOTOS[v.photoKey] } : v;

/** Everything the app shows for the signed-in customer, loaded from the KeyGo server. */
export async function loadWorkspace(): Promise<Workspace> {
  const data = await api<Workspace>('/me/workspace');
  applyPricingRules(data.pricing as Parameters<typeof applyPricingRules>[0]);
  applyRentalTerms(data.rentalTerms);
  return { ...data, vehicles: data.vehicles.map(withPhoto) };
}
