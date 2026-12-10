import { RentalTerm, Vehicle } from '../types';
import { FALLBACK_DISCOUNT, ratesFor, TAX_RATE } from '../data/pricing';

/**
 * Rules that turn a vehicle's price list into a quote, as set by KeyGo in the admin portal (Settings → Rental
 * pricing). They arrive with the workspace (applyPricingRules); the server applies the same rules to every booking.
 */
export const PRICING_RULES = {
  taxRate: TAX_RATE,
  termDiscount: { Daily: 0, Weekly: 0.1, Monthly: 0.25 } as Record<RentalTerm, number>,
  minDays: { Daily: 1, Weekly: 7, Monthly: 30 } as Record<RentalTerm, number>,
};

/** Uses KeyGo's current rules (sent by the server). Unknown or missing values keep the previous ones. */
export function applyPricingRules(rules: { taxRate?: number; termDiscount?: Partial<Record<RentalTerm, number>>; minDays?: Partial<Record<RentalTerm, number>> } | undefined) {
  if (!rules) return;
  if (typeof rules.taxRate === 'number') PRICING_RULES.taxRate = rules.taxRate;
  Object.assign(PRICING_RULES.termDiscount, rules.termDiscount ?? {});
  Object.assign(PRICING_RULES.minDays, rules.minDays ?? {});
  FALLBACK_DISCOUNT.Weekly = PRICING_RULES.termDiscount.Weekly;
  FALLBACK_DISCOUNT.Monthly = PRICING_RULES.termDiscount.Monthly;
}

/** A term discount as a whole percentage, e.g. 0.09 → 9. */
export const discountPercent = (term: RentalTerm) => Math.round((PRICING_RULES.termDiscount[term] ?? 0) * 100);

/**
 * Settings → Booking policies, as sent by the server: km included per day (0 = unlimited), the charge for each km
 * over it, and the fuel charge for every 10% of the tank. Nothing is shown until the server has sent them.
 */
export const RENTAL_TERMS: { loaded: boolean; kmLimitPerDay: number; extraKmCharge: number; fuelPer10Percent: number } = {
  loaded: false,
  kmLimitPerDay: 0,
  extraKmCharge: 0,
  fuelPer10Percent: 0,
};

export function applyRentalTerms(t: { kmLimitPerDay?: number; extraKmCharge?: number; fuelPer10Percent?: number } | undefined) {
  if (!t) return;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  RENTAL_TERMS.kmLimitPerDay = num(t.kmLimitPerDay) ?? RENTAL_TERMS.kmLimitPerDay;
  RENTAL_TERMS.extraKmCharge = num(t.extraKmCharge) ?? RENTAL_TERMS.extraKmCharge;
  RENTAL_TERMS.fuelPer10Percent = num(t.fuelPer10Percent) ?? RENTAL_TERMS.fuelPer10Percent;
  RENTAL_TERMS.loaded = true;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** Short km headline: "Unlimited kilometres" or "250 km per day included" (empty until the server's rules arrive). */
export function kmHeadline(): string {
  if (!RENTAL_TERMS.loaded) return '';
  return RENTAL_TERMS.kmLimitPerDay > 0 ? `${RENTAL_TERMS.kmLimitPerDay.toLocaleString('en-IN')} km per day included` : 'Unlimited kilometres';
}

/** Full km rule with the extra-km charge, e.g. "250 km per day included, then ₹12 per extra km". */
export function kmRule(): string {
  if (!RENTAL_TERMS.loaded) return '';
  if (RENTAL_TERMS.kmLimitPerDay <= 0) return 'Unlimited kilometres, no mileage caps';
  return RENTAL_TERMS.extraKmCharge > 0 ? `${kmHeadline()}, then ${inr(RENTAL_TERMS.extraKmCharge)} per extra km` : kmHeadline();
}

/** The fuel rule customers see, from the same setting the return inspection uses. */
export function fuelRule(): string {
  if (!RENTAL_TERMS.loaded) return '';
  const base = 'Return the car with the same fuel level as at pickup (both are photographed).';
  return RENTAL_TERMS.fuelPer10Percent > 0 ? `${base} If it is lower, ${inr(RENTAL_TERMS.fuelPer10Percent)} for every 10% of the tank short, confirmed by KeyGo.` : base;
}

export interface Quote {
  days: number;
  ratePerDay: number;
  base: number;
  /** Saving from the weekly or monthly rate compared with paying the daily rate. */
  termDiscount: number;
  manualDiscount: number;
  subtotal: number;
  tax: number;
  total: number;
  deposit: number;
}

/** Days charged at the term's rate: the weekly rate covers 7 days, the monthly rate 30, prorated beyond that. */
export function computeQuote(vehicle: Pick<Vehicle, 'pricePerDay' | 'rates'>, days: number, term: RentalTerm, manualDiscount = 0): Quote {
  const rates = ratesFor(vehicle);
  const d = Math.max(1, Math.round(days));
  const base = rates.daily * d;
  const termAmount = term === 'Weekly' ? Math.round((rates.weekly / 7) * d) : term === 'Monthly' ? Math.round((rates.monthly / 30) * d) : base;
  const termDiscount = Math.max(0, base - termAmount);
  const discount = Math.min(Math.max(0, manualDiscount), base - termDiscount);
  const subtotal = base - termDiscount - discount;
  const tax = Math.round(subtotal * PRICING_RULES.taxRate);
  return {
    days: d,
    ratePerDay: rates.daily,
    base,
    termDiscount,
    manualDiscount: discount,
    subtotal,
    tax,
    total: subtotal + tax,
    deposit: rates.deposit,
  };
}

/** Suggests the rental term that matches a trip length. */
export function termForDays(days: number): RentalTerm {
  if (days >= PRICING_RULES.minDays.Monthly) return 'Monthly';
  if (days >= PRICING_RULES.minDays.Weekly) return 'Weekly';
  return 'Daily';
}
