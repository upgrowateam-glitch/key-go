// Domain types for the KeyGo admin portal, matching the records the KeyGo server returns;
// these shapes are intended to map 1:1 onto future backend API payloads.

/** Car type from the editable list in Settings → Master data, e.g. 'Hatchback' or 'SUV'. */
export type VehicleType = string;
export type CarKind = 'suv' | 'sedan' | 'sport' | 'ev';
export type VehicleStatus = 'Available' | 'Reserved' | 'On Rent' | 'Maintenance' | 'Sold';

export interface FuelEntry {
  id: string;
  date: string;
  litres: number; // kWh for electric vehicles
  cost: number;
  odometerKm: number;
  station: string;
}

/** Last known GPS fix (simulated — no live tracking in the UI phase). */
export interface GpsFix {
  lat: number;
  lng: number;
  area: string;
  speedKmh: number;
  ignitionOn: boolean;
  updatedAt: string;
}

export interface PhotoCredit {
  author: string;
  license: string;
  url: string;
}

/** Vehicle price list in rupees, from the server. */
export interface VehicleRates {
  daily: number;
  weekly: number;
  monthly: number;
  deposit: number;
  driverPerDay: number;
  /** Advance paid with the deposit to request a booking, % of the trip total. */
  advancePercent?: number;
}

export interface Vehicle {
  id: string;
  name: string;
  type: VehicleType;
  kind: CarKind;
  color: string;
  brand?: string;
  pricePerDay: number;
  seats: number;
  transmission: 'Auto' | 'Manual';
  fuel: string;
  badge?: string;
  status: VehicleStatus;
  vehicleNumber: string;
  purchaseCost: number;
  purchaseDate: string;
  loanDetails?: {
    bankName: string;
    accountNo: string;
    emiAmount: number;
    tenureMonths: number;
    paidMonths: number;
  };
  gpsDeviceId: string;
  gps: GpsFix;
  fastagId: string;
  fastagBalance: number;
  fastagProvider?: string;
  fastagWalletId?: string;
  fastagStatus?: 'Active' | 'Low Balance' | 'Blacklisted' | 'Inactive';
  fastagLowThreshold?: number;
  /** Mobile number linked to the tag (the bank sends toll SMS to it). */
  fastagMobile?: string;
  insuranceProvider: string;
  insurancePolicyNo: string;
  insuranceExpiry: string;
  pucCertificateNo: string;
  pucExpiry: string;
  odometerKm: number;
  fuelLevelPercent: number;
  /** When the fuel gauge was really read (pickup/return inspection); before that the level is only the 100% starting value. */
  fuelCheckedAt?: string;
  fuelHistory: FuelEntry[];
  /** Labels of photos on file (e.g. "Front", "Interior"); images are placeholders in the UI phase. */
  photoLabels: string[];
  photoUrl?: string;
  /** Name of the fleet photo shipped with the apps (public/images/fleet/<photoKey>.png). */
  photoKey?: string;
  /** Current price list; pricePerDay equals rates.daily. */
  rates?: VehicleRates;
  /** The car's own weekly, monthly or deposit price; missing ones follow the pricing rules. */
  customRates?: { weekly?: number; monthly?: number; deposit?: number; advancePercent?: number };
  /** Office the car belongs to (a name from Settings → Branches). */
  branch?: string;
  /** Readable fleet code given by the server, e.g. KG-V-0007. */
  code?: string;
  /** Uploaded photos by position (front, back, left, right, interior, dashboard) → stored file id. */
  photos?: Record<string, string>;
  /** Which photo customers see first (a key of `photos`). */
  mainPhoto?: string;
  /** Path of the main photo on the server (/public/vehicles/:id/photos/:fileId). */
  mainPhotoPath?: string;
  /** GPS company and the SIM in the device (the device id is `gpsDeviceId`). */
  gpsProvider?: string;
  gpsSim?: string;
  imageAsset?: any;
  /** Attribution for `imageAsset` (real photos are Creative Commons licensed and must be credited). */
  photoCredit?: PhotoCredit;
  /**
   * The catalog photo is an accurate car photo presented on the studio set rather than a real showroom
   * shot. Flagged so the asset can be replaced with a proper showroom photo later.
   */
  photoNeedsReplacement?: boolean;
  saleInfo?: {
    soldDate: string;
    salePrice: number;
    buyerName: string;
    buyerPhone?: string;
    notes?: string;
  };
}

export type RentalTerm = 'Daily' | 'Weekly' | 'Monthly';
export type RentalPurpose = 'Personal' | 'Business' | 'Outstation' | 'Vacation';
export type BookingStatus = 'Quoted' | 'Pending' | 'Confirmed' | 'Active' | 'Completed' | 'Cancelled';
export type BookingClassification = 'Online' | 'Walk-in' | 'Corporate' | 'Repeat customer' | 'Referral';
export type PaymentStatus = 'Unpaid' | 'Deposit paid' | 'Paid' | 'Refunded';

export interface BookingExtension {
  id: string;
  unit: 'hours' | 'days';
  amount: number;
  fromReturnDate: string;
  fromReturnTime: string;
  toReturnDate: string;
  toReturnTime: string;
  extraRent: number;
  extraDriver: number;
  extraSubtotal: number;
  extraTax: number;
  extraTotal: number;
  status: 'Requested' | 'Approved' | 'Declined';
  requestedBy: string;
  requestedByRole?: string;
  requestedAt: string;
  decidedBy?: string;
  decidedAt?: string;
  declineReason?: string;
}

/** A booking request the customer has paid for; verified once the money is known to have reached KeyGo. */
export interface BookingRequest {
  method: 'UPI' | 'Razorpay' | 'Test';
  ref: string;
  amount: number;
  deposit: number;
  advance: number;
  paidAt: string;
  verified: boolean;
  verifiedBy?: string;
  verifiedAt?: string;
  receipts?: string[];
}

export interface Booking {
  id: string;
  customerId?: string;
  customerName: string;
  customerPhone: string;
  vehicleId: string;
  vehicleName: string;
  vehicleNumber: string;
  vehicleCategory: VehicleType;
  pickupLocation: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  days: number;
  term: RentalTerm;
  purpose: RentalPurpose;
  /** The customer's answers in the app's booking chat: where they are going (and why), and for how many days. */
  tripReason?: string;
  tripDays?: number;
  classification: BookingClassification;
  baseRatePerDay: number;
  /** Rental amount after term discount and manual discount, before tax. */
  subtotal: number;
  discount: number;
  tax: number;
  totalAmount: number;
  depositAmount: number;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  /** Reservation (booking creation) date. */
  createdAt: string;
  /** Date the pickup reminder is scheduled for (set by the server from Settings → Bookings, 2 days before by default). */
  reminderScheduledFor?: string;
  reminderSent?: boolean;
  /** When and how the pickup reminder went out (written by the server). */
  reminderLog?: { sentAt: string; by: string; channels: string[]; whatsappError?: string };
  /** A quotation can be confirmed until this moment (ISO); renew it after that. */
  quoteValidUntil?: string;
  /** Advance the customer pays with the deposit to request the booking (₹, from advancePercent of the total). */
  advanceAmount?: number;
  advancePercent?: number;
  /** A customer's booking request: what they paid (or say they paid by UPI) before KeyGo confirms. */
  request?: BookingRequest;
  quoteSentAt?: string;
  quoteSentBy?: string;
  quoteRenewedAt?: string;
  /** The manual discount given by staff (₹), kept so a date change can work the price out again. */
  manualDiscount?: number;
  /** Why and by whom the booking was cancelled (set by the server). */
  cancelReason?: string;
  cancelledBy?: string;
  cancelledOn?: string;
  /** The last change of dates: when, by whom, the old times and the old total. */
  datesChanged?: { on: string; by: string; was: string; wasTotal: number };
  keylessUnlocked?: boolean;
  driverId?: string;
  /** Extensions of the rental (hours or days), newest last. */
  extensions?: BookingExtension[];
  /** Hours added by approved hour extensions (days are added to days). */
  extraHours?: number;
  /** Total of approved extension charges (incl. tax), already in totalAmount. */
  extensionCharges?: number;
  agreementId?: string;
  pickupInspectionId?: string;
  returnInspectionId?: string;
  startOdometerKm?: number;
  endOdometerKm?: number;
  kmDriven?: number;
  /** Charges settled at return. */
  damageCharges?: number;
  fuelCharges?: number;
  tollCharges?: number;
  fineCharges?: number;
  completedAt?: string;
  /** Written by the server when the rental is closed: charges, what came from the deposit, refund and balance due. */
  settlement?: Settlement;
  /** Fuel shortage found at return, waiting for (or decided by) the Owner; only a decided amount is charged. */
  fuelReview?: FuelReview;
}

export interface FuelReview {
  status: 'pending' | 'confirmed' | 'changed' | 'waived';
  pickupPercent: number | null;
  returnPercent: number;
  shortage: number;
  ratePer10Percent: number;
  suggested: number;
  proposed: number;
  proposedBy: string;
  proposedAt: string;
  amount?: number;
  reason?: string;
  decidedBy?: string;
  decidedAt?: string;
  pickupPhoto: boolean;
  returnPhoto: boolean;
}

export interface Settlement {
  fuel: number;
  toll: number;
  fine: number;
  damage: number;
  total: number;
  /** The deposit actually received (receipts), which is what can cover charges or be refunded. */
  deposit: number;
  /** The deposit the booking asked for. */
  depositPlanned?: number;
  /** True when the booking asked for a deposit but no deposit receipt was recorded. */
  noDepositReceipt?: boolean;
  fromDeposit: number;
  refund: number;
  /** Charges above the deposit that the customer still owes (paid at the counter as "Return charges"). */
  balanceDue: number;
  /** Tolls and fines that came in after closing (already included in balanceDue). */
  lateTolls?: number;
  lateFines?: number;
  by: string;
  on: string;
}

export type VerificationStatus = 'Verified' | 'Pending' | 'Not uploaded' | 'Rejected';

export interface CustomerDocument {
  id: string;
  name: string; // e.g. "Driving licence (front)"
  kind: 'ID card' | 'Driving licence' | 'Address proof' | 'Photo' | 'Other';
  status: VerificationStatus;
  uploadedAt?: string;
}

export interface Customer {
  id: string;
  /** Full display name — kept in sync with firstName + lastName. */
  name: string;
  firstName: string;
  lastName: string;
  dob: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  aadhaarNo: string;
  idCardStatus: VerificationStatus;
  faceVerification: VerificationStatus;
  photoCaptured: boolean;
  dlNumber: string;
  dlState: string;
  dlExpiry: string;
  careOfName: string;
  careOfRelation: string;
  careOfPhone: string;
  /** Extra profile details (asked on the booking form; editable here). */
  fatherName?: string;
  bloodGroup?: string;
  altPhone?: string;
  presentAddress?: string;
  pinCode?: string;
  category?: '' | 'Regional' | 'Abroad';
  customerCode: string; // Commission referral code
  documents: CustomerDocument[];
  customerSince: string;
  loyaltyTier: 'Bronze' | 'Silver' | 'Gold' | 'VIP';
  loyaltyPoints: number;
  avatarBg: string;
  trustRating: number;
  /** Real documents on file (from the server; never the files themselves). */
  identityDocs?: IdentityDoc[];
  /** Licence document status (front and back). */
  dlStatus?: VerificationStatus;
  dlExpired?: boolean;
  /** Overall: ID and licence verified, licence valid, face matched. */
  kycStatus?: KycStatus;
  /** What is still needed before the customer is Verified. */
  kycMissing?: string[];
}

export type KycStatus = 'Verified' | 'Pending' | 'Rejected' | 'Not verified';

/** An identity document on file for a customer or driver. */
export interface IdentityDoc {
  id: string;
  kind: string;
  label: string;
  status: VerificationStatus;
  uploadedAt: string;
  rejectReason?: string;
  mimeType?: string;
  uploadedBy?: string;
  /** staff, staff-phone or customer-link */
  uploadedVia?: string;
  reviewedBy?: string;
  reviewedAt?: string;
}

export interface AgreementFine {
  id: string;
  label: string;
  amount: number;
}

export interface Agreement {
  id: string;
  bookingId: string;
  customerName: string;
  vehicleNumber: string;
  signedDate: string;
  status: 'Active' | 'Draft' | 'Closed';
  depositTermsAccepted: boolean;
  signaturePreview: string; // Display text
  /** SVG path data captured from the signature pad. */
  signaturePath?: string;
  rentalAmount: number;
  securityDeposit: number;
  discount: number;
  fines: AgreementFine[];
  /** Set by the server when signed: who, when, how and from where. */
  signature?: { signedBy: string; signedAt: string; via: 'staff' | 'app'; staffName?: string; ip?: string; device?: string };
  /** The terms and their version exactly as signed. */
  terms?: { version: number; clauses: { id: string; title: string; body: string }[] };
  /** SHA-256 fingerprint of what was signed. */
  documentHash?: string;
  customerId?: string;
  vehicleName?: string;
}

export const CAR_ZONES = [
  'Front bumper',
  'Bonnet',
  'Windshield',
  'Roof',
  'Rear glass',
  'Boot',
  'Rear bumper',
  'Left front door',
  'Left rear door',
  'Right front door',
  'Right rear door',
  'Left front wheel',
  'Right front wheel',
  'Left rear wheel',
  'Right rear wheel',
] as const;
export type CarZone = (typeof CAR_ZONES)[number];

export interface DamageMark {
  id: string;
  zone: CarZone;
  kind: 'Scratch' | 'Dent' | 'Crack' | 'Paint chip';
  severity: 'Minor' | 'Moderate' | 'Major';
  estimatedCost: number;
  /** Return only: the same damage was recorded at pickup, so it is not charged. */
  existing?: boolean;
}

export interface InspectionRecord {
  id: string;
  bookingId: string;
  vehicleNumber: string;
  type: 'Pickup' | 'Return';
  inspectorName: string;
  fuelPercent: number;
  odometerKm: number;
  /** Human-readable damage summary (derived from damageMarks). */
  damagesMarked: string[];
  damageMarks: DamageMark[];
  /** Photo angles captured. */
  photosCaptured: string[];
  /** Uploaded file IDs in `/admin/files/:id`, keyed by slot name (e.g. Front, Rear). */
  photoFileIds?: Record<string, string>;
  /** Suggested fuel shortfall charge (₹) recorded during return inspection. */
  fuelShortfallCharge?: number;
  notes?: string;
  /** Return: cost of the new damage only (marks already there at pickup are not charged). */
  estimatedDamageCost: number;
  date: string;
  /** Saved by the server; locked reports cannot be changed. */
  locked?: boolean;
  checklist?: Record<string, boolean>;
  recordedBy?: string;
  customerId?: string;
  kmDriven?: number;
  fuelDrop?: number;
  suggestedFuelCharge?: number;
  pickupInspectionId?: string;
}

export interface FASTagLog {
  id: string;
  vehicleNumber: string;
  plazaName: string;
  amount: number;
  dateTime: string;
  balanceRemaining: number;
  bookingId?: string;
  customerName?: string;
  billedToCustomer: boolean;
}

export interface MaintenanceRecord {
  id: string;
  vehicleId: string;
  vehicleName: string;
  vehicleNumber: string;
  serviceType: string;
  category: MaintenanceReminderType;
  cost: number;
  vendorName: string;
  date: string;
  status: 'Scheduled' | 'In Progress' | 'Completed';
  nextServiceKm: number;
  /** Odometer when the work was done (reminders count the next one from here). */
  odometerKm?: number;
}

export type MaintenanceReminderType =
  | 'Oil change'
  | 'Brake pad'
  | 'Service'
  | 'Insurance renewal'
  | 'Emission renewal';

export interface MaintenanceReminder {
  id: string;
  vehicleId: string;
  type: MaintenanceReminderType;
  dueDate: string;
  dueKm?: number;
  status: 'Overdue' | 'Due soon' | 'Scheduled' | 'Done';
}

export interface DriverAssignment {
  id: string;
  bookingId: string;
  vehicleNumber: string;
  date: string;
  status: 'Upcoming' | 'In progress' | 'Completed';
}

export interface DriverLeave {
  id: string;
  from: string;
  to: string;
  note?: string;
}

export interface Driver {
  id: string;
  name: string;
  phone: string;
  licenseNo: string;
  licenseState: string;
  licenseExpiry: string;
  dutyStatus: 'On Duty' | 'Off Duty' | 'On Trip';
  /** Leave and days off; a driver on leave cannot be assigned for those dates. */
  leaves?: DriverLeave[];
  assignedVehicle?: string;
  rating: number;
  joinedOn: string;
  monthlySalary: number;
  /** Configurable commission % on chauffeur trips. */
  commissionPercent: number;
  tripsThisMonth: number;
  tripRevenueThisMonth: number;
  documents: CustomerDocument[];
  assignments: DriverAssignment[];
  avatarBg: string;
}

/** P = present, A = absent, L = leave, H = half day, W = weekly off */
export type AttendanceMark = 'P' | 'A' | 'L' | 'H' | 'W';

export interface StaffPunch {
  id: string;
  /** Set when this person has a sign-in account (Settings → Users & Roles); name, role and phone follow the account. */
  userId?: string;
  staffName: string;
  role: string;
  phone: string;
  shift: string; // e.g. "09:00 – 18:00"
  punchIn: string;
  punchOut?: string;
  hoursWorked: number;
  hoursThisMonth: number;
  overtimeHours: number;
  baseSalary: number;
  tripAllowance: number;
  deductions: number;
  netPayable: number;
  /** Overtime pay per hour for this person (empty = the default in Attendance rules). */
  otRatePerHour?: number;
  status: 'Punched In' | 'Punched Out';
  /** Attendance for the current month, day 1 first. */
  attendance: AttendanceMark[];
}

export interface CustomerCodeCommission {
  code: string;
  ownerName: string;
  /** Configurable percentage. How it is applied is pending business clarification. */
  commissionPercent: number;
  totalBookings: number;
  totalRevenueGenerated: number;
  commissionEarned: number;
  vehicleIds: string[];
  active: boolean;
}

export type FinanceCategory =
  | 'Rental income'
  | 'Fine collection'
  | 'Toll recovery'
  | 'Security deposit'
  | 'Deposit refund'
  | 'Maintenance'
  | 'Loan EMI'
  | 'Fuel'
  | 'Toll'
  | 'Salary'
  | 'Commission';

export interface FinanceEntry {
  id: string;
  date: string;
  category: FinanceCategory;
  direction: 'in' | 'out';
  amount: number;
  vehicleId?: string;
  reference: string;
}

export type NotificationType =
  | 'booking'
  | 'return'
  | 'insurance'
  | 'emission'
  | 'service'
  | 'emi'
  | 'alert'
  | 'system';

export interface NotificationItem {
  id: string;
  title: string;
  message: string;
  time: string;
  type: NotificationType;
  unread: boolean;
  /** Set for customer-facing notifications; admin/staff notifications leave it empty. */
  customerId?: string;
}

export interface NotificationChannelSetting {
  type: Exclude<NotificationType, 'alert' | 'system'>;
  label: string;
  description: string;
  leadTime: string; // e.g. "2 days before pickup"
  whatsapp: boolean;
  sms: boolean;
}

export interface MessageLogEntry {
  id: string;
  channel: 'WhatsApp' | 'SMS';
  type: NotificationChannelSetting['type'];
  recipient: string;
  preview: string;
  status: 'Queued' | 'Sent' | 'Delivered' | 'Read' | 'Failed';
  time: string;
}

export interface AutomationRule {
  id: string;
  name: string;
  description: string;
  trigger: string;
  enabled: boolean;
  lastRun?: string;
}

export interface Campaign {
  id: string;
  name: string;
  channel: 'WhatsApp' | 'SMS' | 'Email';
  audience: string;
  status: 'Draft' | 'Scheduled' | 'Running' | 'Completed';
  scheduledFor: string;
  sent: number;
  opened: number;
  conversions: number;
}

export interface LoyaltyRewardTier {
  id: string;
  tier: Customer['loyaltyTier'];
  minTrips: number;
  reward: string;
}
