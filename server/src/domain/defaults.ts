/**
 * Starting business settings, used until staff change them in the admin portal. These are configuration,
 * not sample records: the admin portal saves its own version into app_settings once edited.
 */

export const SETTING_LOYALTY_TIERS = 'loyaltyTiers';
export const SETTING_PENALTIES = 'agreements.penalties';

export const DEFAULT_LOYALTY_TIERS = [
  { id: 'LT-1', tier: 'Bronze', minTrips: 1, reward: 'Welcome kit & 200 points' },
  { id: 'LT-2', tier: 'Silver', minTrips: 3, reward: 'Free weekend upgrade voucher' },
  { id: 'LT-3', tier: 'Gold', minTrips: 5, reward: 'Complimentary chauffeur for 1 day' },
  { id: 'LT-4', tier: 'VIP', minTrips: 10, reward: '15% off every rental + airport delivery' },
];

/** Charges listed on every rental agreement. */
export const DEFAULT_PENALTIES = [
  { id: 'f1', label: 'Late return (per hour)', amount: 500, basis: 'Per hour', active: true },
  { id: 'f2', label: 'Smoking / deep cleaning', amount: 2000, basis: 'Flat', active: true },
  { id: 'f3', label: 'Lost key or key fob', amount: 5000, basis: 'Flat', active: true },
  { id: 'f4', label: 'Traffic challan admin fee (plus actual fine)', amount: 250, basis: 'Actual + fee', active: true },
];

export const SETTING_TERMS = 'agreements.terms';

/** Starting terms and conditions (staff edit them in Rental Agreements → Terms, or Settings → Terms). */
export const DEFAULT_TERMS = {
  version: 1,
  clauses: [
    { id: 'tc-1', category: 'Returns', title: 'Return condition', body: 'The vehicle must be returned at the agreed date, time and location with the same fuel/charge level as at pickup.', required: true, active: true },
    { id: 'tc-2', category: 'Charges', title: 'FASTag tolls', body: 'FASTag toll charges incurred during the rental are billed to the customer and may be deducted from the security deposit.', required: false, active: true },
    { id: 'tc-3', category: 'Liability', title: 'Traffic violations', body: 'The customer is responsible for traffic violations and challans during the rental period.', required: true, active: true },
    { id: 'tc-4', category: 'Usage', title: 'Permitted use', body: 'The vehicle must not be used for racing, towing, commercial ride-hailing or driven by anyone not listed on this agreement.', required: true, active: true },
    { id: 'tc-5', category: 'Liability', title: 'Damage assessment', body: 'Damage beyond the pickup inspection record is assessed at return and charged as per the inspection report.', required: true, active: true },
    { id: 'tc-6', category: 'Charges', title: 'Deposit refund', body: 'The security deposit is refunded within 48 hours of return after deducting applicable charges.', required: false, active: true },
    { id: 'tc-7', category: 'Usage', title: 'Lawful driving', body: 'Speed limits and all applicable laws of India must be followed at all times.', required: false, active: true },
    { id: 'tc-8', category: 'Liability', title: 'Insurance and damage', body: 'The vehicle is insured. The customer is responsible for any damage during the rental, as per this rental agreement.', required: true, active: true },
  ],
};
