// Prices come from the KeyGo server: every vehicle carries its current price list (`rates`), set by staff
// in the admin portal. The server works out the final price of every booking with the same rules.

export interface VehicleRates {
  /** Rental for one day (₹). */
  daily: number;
  /** Rental for 7 days (₹). */
  weekly: number;
  /** Rental for 30 days (₹). */
  monthly: number;
  /** Refundable security deposit (₹). */
  deposit: number;
  /** Chauffeur charge per day for "With Driver" rentals (₹). */
  driverPerDay: number;
  /** Advance paid with the deposit when booking, % of the trip total (set by KeyGo per car). */
  advancePercent?: number;
}

/** GST applied to the rental amount. */
export const TAX_RATE = 0.18;

/** KeyGo's weekly/monthly discount, set from the server's pricing rules (used only for a car sent without rates). */
export const FALLBACK_DISCOUNT = { Weekly: 0, Monthly: 0 };

/**
 * The vehicle's price list as worked out by the server (its own prices, or the daily price less KeyGo's
 * weekly/monthly discount). A vehicle without one is priced from its daily rate with the usual discounts.
 */
export function ratesFor(vehicle: { pricePerDay: number; rates?: VehicleRates }): VehicleRates {
  return (
    vehicle.rates ?? {
      daily: vehicle.pricePerDay,
      weekly: Math.round(vehicle.pricePerDay * 7 * (1 - FALLBACK_DISCOUNT.Weekly)),
      monthly: Math.round(vehicle.pricePerDay * 30 * (1 - FALLBACK_DISCOUNT.Monthly)),
      deposit: 5000,
      driverPerDay: 800,
    }
  );
}
