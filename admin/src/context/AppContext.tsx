import React, { createContext, useContext, useEffect, useRef, useState, ReactNode, useCallback } from 'react';
import {
  Vehicle,
  Booking,
  Customer,
  Agreement,
  AgreementFine,
  InspectionRecord,
  FASTagLog,
  MaintenanceRecord,
  MaintenanceReminder,
  Driver,
  StaffPunch,
  AttendanceMark,
  CustomerCodeCommission,
  NotificationItem,
  NotificationChannelSetting,
  MessageLogEntry,
  AutomationRule,
  Campaign,
  LoyaltyRewardTier,
  FinanceEntry,
  RentalTerm,
  RentalPurpose,
  BookingClassification,
  Settlement,
} from '../types';
import { DEFAULT_AUTOMATIONS, DEFAULT_LOYALTY_TIERS, DEFAULT_NOTIFICATION_SETTINGS, newId } from '../config/defaults';
import { api } from '../lib/api';
import { computeQuote } from '../lib/pricing';
import { lifecycleStatus } from '../lib/vehicleStatus';
import { addDays, daysBetween } from '../lib/format';
import { serverDoc, type ServerDoc } from '../lib/serverState';
import { hasPendingListSaves, useSyncedList } from '../lib/syncedList';
import { TODAY } from '../lib/today';
import { useAdminToken, useRealtimeSync } from '../services/realtime';
import { addLedgerEntry, markFinesBilled } from '../services/finance';
import { addDutyRecord } from '../services/people';
import { loadWorkspace, type Workspace } from '../services/workspace';

export type UserRole = 'customer' | 'operations';

export interface BookingDraft {
  pickupLocation: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  vehicleType: string;
  term: RentalTerm;
  purpose: RentalPurpose;
  days: number;
}

/** Input for generating a quote (a booking in the "Quoted" state). */
export interface QuoteInput {
  vehicleId: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  pickupLocation: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  term: RentalTerm;
  purpose: RentalPurpose;
  classification: BookingClassification;
  discount?: number;
  driverId?: string;
  /** A customer code (KG1001…) or partner code for commission (checked by the server). */
  referralCode?: string;
}

export interface SignAgreementInput {
  signaturePath: string;
  signedBy: string;
  securityDeposit: number;
  discount: number;
  fines: AgreementFine[];
}

export type InspectionInput = Pick<InspectionRecord, 'inspectorName' | 'fuelPercent' | 'odometerKm' | 'damageMarks' | 'photoFileIds' | 'notes' | 'fuelShortfallCharge' | 'checklist'>;

export interface SettlementInput {
  fuelCharges: number;
  tollCharges: number;
  fineCharges: number;
  damageCharges: number;
}

interface ToastState {
  visible: boolean;
  message: string;
}

interface AppContextType {
  role: UserRole;
  setRole: (role: UserRole) => void;
  toast: ToastState;
  showToast: (msg: string) => void;
  /** Loads bookings, customers and records again from the server (after a change made by a server route). */
  refreshWorkspace: () => Promise<void>;
  hideToast: () => void;
  today: string;
  /** The signed-in customer in the customer portal (sample user). */
  currentCustomerId: string;

  // Fleet
  vehicles: Vehicle[];
  selectedCategory: string;
  setSelectedCategory: (cat: string) => void;
  updateVehicleStatus: (id: string, status: Vehicle['status']) => void;
  updateVehicle: (id: string, patch: Partial<Vehicle>) => void;
  showVehicleChange: (id: string, patch: Partial<Vehicle>) => void;
  addVehicle: (vehicle: Vehicle) => void;
  markVehicleSold: (id: string, sale: NonNullable<Vehicle['saleInfo']>) => void;

  // Bookings & rental lifecycle
  bookings: Booking[];
  bookingDraft: BookingDraft;
  setBookingDraft: React.Dispatch<React.SetStateAction<BookingDraft>>;
  /** Legacy one-step booking (kept for compatibility). Prefer createQuote + confirmBooking. */
  createBooking: (vehicle: Vehicle) => Promise<Booking | null>;
  /** Creates a quotation on the server, which gives the booking ID (KG + yymmdd + count of the day). Null if refused. */
  createQuote: (input: QuoteInput) => Promise<Booking | null>;
  /** Confirms a quotation on the server (date/time clash check, expiry). Null if refused (the reason is shown). */
  confirmBooking: (bookingId: string) => Promise<Booking | null>;
  /** Set when Confirm was refused because the customer's documents are not verified yet (shown as a pop-up). */
  confirmBlock: { message: string; customerId?: string } | null;
  closeConfirmBlock: () => void;
  /** Staff checked a booking request's UPI payment reached KeyGo: it is recorded in Billing and the booking confirms. */
  verifyRequestPayment: (bookingId: string) => Promise<Booking | null>;
  renewQuote: (bookingId: string) => Promise<Booking | null>;
  sendQuote: (bookingId: string) => Promise<Booking | null>;
  sendReminder: (bookingId: string) => Promise<Booking | null>;
  /** Cancels a quotation or a confirmed booking that has not started; the customer is told the reason. */
  cancelBooking: (bookingId: string, reason?: string) => Promise<Booking | null>;
  /** Moves a booking that has not started to new times; the server re-prices it and checks clashes. */
  rescheduleBooking: (bookingId: string, window: { pickupDate: string; pickupTime: string; returnDate: string; returnTime: string }) => Promise<Booking | null>;
  /** Signs on the server (AGR-<booking ID>); null when refused (the reason is shown). */
  signAgreement: (bookingId: string, input: SignAgreementInput) => Promise<Agreement | null>;
  /** Asks the customer to sign in the app (notification, and WhatsApp when linked). */
  askToSign: (bookingId: string) => Promise<void>;
  recordInspection: (bookingId: string, type: InspectionRecord['type'], input: InspectionInput) => Promise<InspectionRecord | null>;
  updateTripOdometer: (bookingId: string, odometerKm: number) => Promise<boolean>;
  completeRental: (bookingId: string, settlement: SettlementInput, fineIds?: string[]) => Promise<boolean>;
  /** Owner (or Fuel charge approval): confirm, change or waive the fuel shortage charge found at return. */
  reviewFuel: (bookingId: string, input: { decision: 'confirm' | 'change' | 'waive'; amount?: number; reason?: string }) => Promise<boolean>;
  toggleKeylessUnlock: (bookingId: string) => void;
  extendRental: (bookingId: string, extraDays: number) => void;
  showBooking: (b: Partial<Booking> & { id: string }) => void;

  // Customers
  customers: Customer[];
  addCustomer: (cust: Customer) => void;
  updateCustomer: (id: string, patch: Partial<Customer>) => void;
  showCustomer: (c: Customer) => void;

  // Agreements & Inspections
  agreements: Agreement[];
  inspections: InspectionRecord[];
  addInspection: (insp: InspectionRecord) => void;

  // FASTag & Maintenance
  fastagLogs: FASTagLog[];
  /** Level 9: tolls, billing, recharges and the balance are kept by the server. */
  billTollToCustomer: (logId: string) => Promise<FASTagLog | null>;
  recordToll: (input: { vehicleId: string; plazaName: string; amount: number; dateTime: string; bookingId?: string; companyTrip?: boolean }) => Promise<FASTagLog | null>;
  deleteToll: (logId: string) => Promise<boolean>;
  rechargeFastag: (vehicleId: string, amount: number, reference: string, date: string) => Promise<boolean>;
  correctFastagBalance: (vehicleId: string, balance: number, reason: string) => Promise<boolean>;
  addChargeAfterClose: (bookingId: string, amount: number, label: string) => Promise<boolean>;
  markDepositPaid: (bookingId: string) => void;
  maintenanceLogs: MaintenanceRecord[];
  addMaintenanceRecord: (rec: MaintenanceRecord) => void;
  maintenanceReminders: MaintenanceReminder[];
  completeReminder: (reminderId: string) => void;

  // Staff & Drivers
  drivers: Driver[];
  updateDriver: (id: string, patch: Partial<Driver>) => void;
  addDriver: (driver: Driver) => void;
  removeDriver: (id: string) => void;
  addStaff: (staff: StaffPunch) => void;
  updateStaff: (id: string, patch: Partial<StaffPunch>) => void;
  removeStaff: (id: string) => void;
  /** Links a driver to a booking (updates both the booking and the driver's assignments). */
  assignDriverToBooking: (bookingId: string, driverId: string) => void;
  staffPunches: StaffPunch[];
  /** Level 11: the server records the punch with its own clock (in when out, out when in). */
  toggleDutyPunch: (staffId: string) => Promise<boolean>;
  /** Marks or corrects a day of the current month, with a reason (kept in the day's history). */
  markStaffAttendance: (staffId: string, day: number, mark: AttendanceMark, reason?: string) => Promise<boolean>;

  // Business features
  commissions: CustomerCodeCommission[];
  updateCommission: (code: string, patch: Partial<CustomerCodeCommission>) => void;
  addCommission: (c: CustomerCodeCommission) => void;
  automations: AutomationRule[];
  toggleAutomation: (id: string) => void;
  campaigns: Campaign[];
  addCampaign: (c: Campaign) => void;
  updateCampaign: (id: string, patch: Partial<Campaign>) => void;
  loyaltyTiers: LoyaltyRewardTier[];

  // Finance
  financeEntries: FinanceEntry[];

  // Notifications
  notifications: NotificationItem[];
  markAllNotificationsRead: () => void;
  notificationSettings: NotificationChannelSetting[];
  toggleNotificationChannel: (type: NotificationChannelSetting['type'], channel: 'whatsapp' | 'sms') => void;
  /** Level 12: the server's delivery log (read-only; written by KeyGo when it sends WhatsApp/SMS). */
  messageLog: MessageLogEntry[];
}

const defaultDraft: BookingDraft = {
  pickupLocation: 'Bengaluru International Airport (BLR)',
  pickupDate: addDays(TODAY, 3),
  pickupTime: '10:00 AM',
  returnDate: addDays(TODAY, 6),
  returnTime: '06:00 PM',
  vehicleType: 'All',
  term: 'Daily',
  purpose: 'Personal',
  days: 3,
};

const AppContext = createContext<AppContextType | undefined>(undefined);

const nowLabel = () =>
  new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function parseClockMinutes(label: string): number | null {
  const m = label.trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  if (!m) return null;
  let hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ampm = m[3]?.toUpperCase();
  if (ampm === 'PM' && hh < 12) hh += 12;
  if (ampm === 'AM' && hh === 12) hh = 0;
  return hh * 60 + mm;
}

function elapsedShiftHours(inLabel: string, outLabel: string): number {
  const a = parseClockMinutes(inLabel);
  const b = parseClockMinutes(outLabel);
  if (a === null || b === null) return 0;
  const diff = b >= a ? b - a : 24 * 60 - a + b;
  return Math.round((diff / 60) * 10) / 10;
}

function setAttendanceDay(list: AttendanceMark[], day: number, mark: AttendanceMark): AttendanceMark[] {
  const idx = Math.max(0, day - 1);
  const next = list.slice();
  while (next.length <= idx) next.push('W');
  next[idx] = mark;
  return next;
}

const enc = encodeURIComponent;

/** Settings documents holding whole lists (edited in place rather than added to). */
const notificationSettingsDoc = serverDoc<NotificationChannelSetting[]>('notificationSettings', DEFAULT_NOTIFICATION_SETTINGS);
const automationsDoc = serverDoc<AutomationRule[]>('automations', DEFAULT_AUTOMATIONS);
const loyaltyTiersDoc = serverDoc<LoyaltyRewardTier[]>('loyaltyTiers', DEFAULT_LOYALTY_TIERS);

/** A list stored as one settings document: saved whole after each change, put back if the save fails. */
function useDocList<T>(doc: ServerDoc<T[]>, onError: (message: string) => void) {
  const [items, setItems] = useState<T[]>(doc.get);
  const ref = useRef(items);
  const setLocal = useCallback((next: T[]) => {
    ref.current = next;
    setItems(next);
  }, []);
  const set = useCallback(
    (update: T[] | ((prev: T[]) => T[])) => {
      const prev = ref.current;
      const next = typeof update === 'function' ? (update as (p: T[]) => T[])(prev) : update;
      ref.current = next;
      setItems(next);
      doc.set(next).catch((e: Error) => {
        ref.current = prev;
        setItems(prev);
        onError(e.message);
      });
    },
    [doc, onError]
  );
  return [items, set, setLocal] as const;
}

export const AppProvider: React.FC<{ children: ReactNode; seed: Workspace }> = ({ children, seed }) => {
  const [role, setRoleState] = useState<UserRole>('operations');
  const [toast, setToast] = useState<ToastState>({ visible: false, message: '' });
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ visible: true, message });
    toastTimer.current = setTimeout(() => setToast({ visible: false, message: '' }), 3200);
  }, []);
  const onSaveError = useCallback((message: string) => showToast(`Not saved: ${message}`), [showToast]);

  /** A list of records saved one by one to /admin/records/<collection>. */
  const recordSync = <T,>(collection: string, keyOf: (item: T) => string = (item) => (item as { id: string }).id) => ({
    keyOf,
    save: (item: T) => api(`/admin/records/${collection}/${enc(keyOf(item))}`, { method: 'PUT', body: item }),
    remove: (key: string) => api(`/admin/records/${collection}/${enc(key)}`, { method: 'DELETE' }),
    onError: onSaveError,
  });
  const records = <T,>(collection: string) => (seed.records[collection] ?? []) as T[];

  const [vehicles, setVehicles, vehiclesRef, setVehiclesLocal] = useSyncedList<Vehicle>(seed.vehicles, {
    keyOf: (v) => v.id,
    save: ({ imageAsset: _photo, ...v }) => api(`/admin/vehicles/${enc(v.id)}`, { method: 'PUT', body: v }),
    onError: onSaveError,
  });
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  // bookingsRef: latest bookings, including ones created earlier in the same event handler (e.g. quote → confirm)
  const [bookings, setBookings, bookingsRef, setBookingsLocal] = useSyncedList<Booking>(seed.bookings, {
    keyOf: (b) => b.id,
    save: (b) => api(`/admin/bookings/${enc(b.id)}`, { method: 'PUT', body: b }),
    onError: onSaveError,
  });
  const [bookingDraft, setBookingDraft] = useState<BookingDraft>(defaultDraft);

  const [customers, setCustomers, customersRef, setCustomersLocal] = useSyncedList<Customer>(seed.customers, {
    keyOf: (c) => c.id,
    save: (c) => api(`/admin/customers/${enc(c.id)}`, { method: 'PUT', body: c }),
    onError: onSaveError,
  });
  const [agreements, setAgreements, agreementsRef, setAgreementsLocal] = useSyncedList<Agreement>(records('agreements'), recordSync('agreements'));
  const [inspections, setInspections, inspectionsRef, setInspectionsLocal] = useSyncedList<InspectionRecord>(records('inspections'), recordSync('inspections'));
  const [staffPunches, setStaffPunches, staffPunchesRef, setStaffPunchesLocal] = useSyncedList<StaffPunch>(records('staffPunches'), recordSync('staffPunches'));
  const [fastagLogs, setFastagLogs, fastagLogsRef, setFastagLogsLocal] = useSyncedList<FASTagLog>(records('fastagLogs'), recordSync('fastagLogs'));
  const [maintenanceLogs, setMaintenanceLogs, , setMaintenanceLogsLocal] = useSyncedList<MaintenanceRecord>(records('maintenanceLogs'), recordSync('maintenanceLogs'));
  const [maintenanceReminders, setMaintenanceReminders, , setMaintenanceRemindersLocal] = useSyncedList<MaintenanceReminder>(records('maintenanceReminders'), recordSync('maintenanceReminders'));
  const [drivers, setDrivers, , setDriversLocal] = useSyncedList<Driver>(records('drivers'), recordSync('drivers'));
  const [commissions, setCommissions, , setCommissionsLocal] = useSyncedList<CustomerCodeCommission>(records('commissions'), recordSync<CustomerCodeCommission>('commissions', (c) => c.code));
  const [campaigns, setCampaigns, , setCampaignsLocal] = useSyncedList<Campaign>(records('campaigns'), recordSync('campaigns'));
  const [financeEntries, setFinanceEntries, , setFinanceEntriesLocal] = useSyncedList<FinanceEntry>(records('financeEntries'), recordSync('financeEntries'));
  const [notifications, setNotifications, , setNotificationsLocal] = useSyncedList<NotificationItem>(records('notifications'), recordSync('notifications'));
  const [messageLog, , , setMessageLogLocal] = useSyncedList<MessageLogEntry>(records('messageLog'), recordSync('messageLog'));
  const [automations, setAutomations, setAutomationsLocal] = useDocList(automationsDoc, onSaveError);
  const [notificationSettings, setNotificationSettings, setNotificationSettingsLocal] = useDocList(notificationSettingsDoc, onSaveError);
  const [loyaltyTiers, , setLoyaltyTiersLocal] = useDocList(loyaltyTiersDoc, onSaveError);

  const refreshInFlight = useRef<Promise<void> | null>(null);
  const pendingRetry = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshWorkspace = useCallback(async () => {
    if (hasPendingListSaves()) {
      if (!pendingRetry.current) {
        pendingRetry.current = setTimeout(() => {
          pendingRetry.current = null;
          void refreshWorkspace();
        }, 250);
      }
      return;
    }
    if (refreshInFlight.current) return refreshInFlight.current;
    const task = (async () => {
      try {
        const ws = await loadWorkspace();
        // Skip applying if another local edit started while the fetch was in flight.
        if (hasPendingListSaves()) return;
        const rec = <T,>(collection: string) => (ws.records[collection] ?? []) as T[];
        setVehiclesLocal(ws.vehicles);
        setBookingsLocal(ws.bookings);
        setCustomersLocal(ws.customers);
        setAgreementsLocal(rec<Agreement>('agreements'));
        setInspectionsLocal(rec<InspectionRecord>('inspections'));
        setStaffPunchesLocal(rec<StaffPunch>('staffPunches'));
        setFastagLogsLocal(rec<FASTagLog>('fastagLogs'));
        setMaintenanceLogsLocal(rec<MaintenanceRecord>('maintenanceLogs'));
        setMaintenanceRemindersLocal(rec<MaintenanceReminder>('maintenanceReminders'));
        setDriversLocal(rec<Driver>('drivers'));
        setCommissionsLocal(rec<CustomerCodeCommission>('commissions'));
        setCampaignsLocal(rec<Campaign>('campaigns'));
        setFinanceEntriesLocal(rec<FinanceEntry>('financeEntries'));
        setNotificationsLocal(rec<NotificationItem>('notifications'));
        setMessageLogLocal(rec<MessageLogEntry>('messageLog'));
        setAutomationsLocal(automationsDoc.get());
        setNotificationSettingsLocal(notificationSettingsDoc.get());
        setLoyaltyTiersLocal(loyaltyTiersDoc.get());
      } catch {
        // Silent background sync: ignore transient network errors
      } finally {
        refreshInFlight.current = null;
      }
    })();
    refreshInFlight.current = task;
    return task;
  }, [
    setAgreementsLocal,
    setAutomationsLocal,
    setBookingsLocal,
    setCampaignsLocal,
    setCommissionsLocal,
    setCustomersLocal,
    setDriversLocal,
    setFastagLogsLocal,
    setFinanceEntriesLocal,
    setInspectionsLocal,
    setLoyaltyTiersLocal,
    setMaintenanceLogsLocal,
    setMaintenanceRemindersLocal,
    setMessageLogLocal,
    setNotificationSettingsLocal,
    setNotificationsLocal,
    setStaffPunchesLocal,
    setVehiclesLocal,
  ]);

  const token = useAdminToken();
  useRealtimeSync(token, () => {
    void refreshWorkspace();
  });

  useEffect(
    () => () => {
      if (pendingRetry.current) clearTimeout(pendingRetry.current);
    },
    [],
  );

  const hideToast = () => setToast({ visible: false, message: '' });

  const setRole = (newRole: UserRole) => {
    setRoleState(newRole);
    showToast(`Switched to ${newRole === 'customer' ? 'Customer view' : 'Admin & staff view'}`);
  };

  /** Shows the server's copy of a booking after an extension (already saved there; not saved again). */
  const showBooking = (b: Partial<Booking> & { id: string }) => {
    const keys = ['returnDate', 'returnTime', 'days', 'subtotal', 'tax', 'totalAmount', 'extensions', 'extraHours', 'extensionCharges'] as const;
    const pick = Object.fromEntries(keys.filter((k) => k in b).map((k) => [k, b[k]])) as Partial<Booking>;
    setBookingsLocal(bookingsRef.current.map((x) => (x.id === b.id ? { ...x, ...pick } : x)));
  };

  const patchBooking = (id: string, patch: Partial<Booking>) =>
    setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));

  const setVehicleStatusSilently = (id: string, status: Vehicle['status']) =>
    setVehicles((prev) => prev.map((v) => (v.id === id ? { ...v, status } : v)));

  /** After a booking changes, the car's status follows the bookings (the server applies the same rule). */
  const followBookings = (vehicleId: string) => {
    const v = vehiclesRef.current.find((x) => x.id === vehicleId);
    if (!v) return;
    const next = lifecycleStatus(v.status, vehicleId, bookingsRef.current, TODAY);
    if (next !== v.status) setVehicleStatusSilently(vehicleId, next);
  };

  // ---------- Fleet ----------
  const updateVehicleStatus = (id: string, status: Vehicle['status']) => {
    setVehicleStatusSilently(id, status);
    showToast(`Vehicle status updated to ${status}`);
  };

  const updateVehicle = (id: string, patch: Partial<Vehicle>) =>
    setVehicles((prev) => prev.map((v) => (v.id === id ? { ...v, ...patch } : v)));

  /** Shows a change the server already made (photos uploaded from a phone) without saving the car again. */
  const showVehicleChange = (id: string, patch: Partial<Vehicle>) =>
    setVehiclesLocal(vehiclesRef.current.map((v) => (v.id === id ? { ...v, ...patch } : v)));

  const addVehicle = (newVehicle: Vehicle) => {
    setVehicles((prev) => [newVehicle, ...prev]);
    showToast(`${newVehicle.name} added to fleet`);
  };

  const markVehicleSold = (id: string, sale: NonNullable<Vehicle['saleInfo']>) => {
    setVehicles((prev) => prev.map((v) => (v.id === id ? { ...v, status: 'Sold', saleInfo: sale } : v)));
    showToast('Vehicle marked as sold');
  };

  // ---------- Booking lifecycle ----------
  /** Puts the server's copy of a booking on screen (not saved again). */
  const takeServerBooking = (saved: Booking) => {
    const exists = bookingsRef.current.some((b) => b.id === saved.id);
    const next = exists ? bookingsRef.current.map((b) => (b.id === saved.id ? { ...b, ...saved } : b)) : [saved, ...bookingsRef.current];
    bookingsRef.current = next;
    setBookingsLocal(next);
  };

  /** A booking action on the server (confirm, renew, send…); shows the server's reason when it refuses. */
  const bookingAction = async (bookingId: string, path: string, done: (b: Booking) => string, body?: unknown): Promise<Booking | null> => {
    try {
      const saved = await api<Booking>(`/admin/bookings/${enc(bookingId)}/${path}`, { method: 'POST', body });
      takeServerBooking(saved);
      showToast(done(saved));
      return saved;
    } catch (e) {
      showToast((e as Error).message);
      return null;
    }
  };

  const createQuote = async (input: QuoteInput): Promise<Booking | null> => {
    const vehicle = vehicles.find((v) => v.id === input.vehicleId) ?? vehicles[0];
    const customer = customers.find((c) => c.id === input.customerId);
    const days = Math.max(1, daysBetween(input.pickupDate, input.returnDate) || 1);
    const q = computeQuote(vehicle, days, input.term, input.discount ?? 0);
    const booking: Omit<Booking, 'id'> = {
      customerId: customer?.id,
      customerName: customer?.name ?? input.customerName ?? 'Walk-in customer',
      customerPhone: customer?.phone ?? input.customerPhone ?? '',
      vehicleId: vehicle.id,
      vehicleName: vehicle.name,
      vehicleNumber: vehicle.vehicleNumber,
      vehicleCategory: vehicle.type,
      pickupLocation: input.pickupLocation,
      pickupDate: input.pickupDate,
      pickupTime: input.pickupTime,
      returnDate: input.returnDate,
      returnTime: input.returnTime,
      days,
      term: input.term,
      purpose: input.purpose,
      classification: input.classification,
      baseRatePerDay: vehicle.pricePerDay,
      subtotal: q.subtotal,
      discount: q.manualDiscount + q.termDiscount,
      tax: q.tax,
      totalAmount: q.total,
      depositAmount: q.deposit,
      status: 'Quoted',
      paymentStatus: 'Unpaid',
      createdAt: TODAY,
      reminderSent: false,
      driverId: input.driverId,
      manualDiscount: input.discount ?? 0,
    };
    try {
      const saved = await api<Booking>('/admin/bookings', { method: 'POST', body: { ...booking, referralCode: input.referralCode || undefined } });
      takeServerBooking({ ...booking, ...saved });
      showToast(`Quotation ${saved.id} created`);
      return saved;
    } catch (e) {
      showToast(`Not saved: ${(e as Error).message}`);
      return null;
    }
  };

  const [confirmBlock, setConfirmBlock] = useState<{ message: string; customerId?: string } | null>(null);
  const closeConfirmBlock = () => setConfirmBlock(null);
  const confirmBooking = async (bookingId: string) => {
    let saved: Booking | null = null;
    try {
      saved = await api<Booking>(`/admin/bookings/${enc(bookingId)}/confirm`, { method: 'POST' });
      takeServerBooking(saved);
      showToast(`Booking ${saved.id} confirmed · pickup reminder on ${saved.reminderScheduledFor ?? 'its day'}`);
    } catch (e) {
      const message = (e as Error).message;
      // Documents not verified yet: a pop-up (with a way to the customer's documents) instead of a passing toast
      if (message.startsWith('Please verify all customer documents') || message.startsWith('Please verify the payment')) {
        setConfirmBlock({ message, customerId: bookingsRef.current.find((x) => x.id === bookingId)?.customerId });
      } else showToast(message);
      return null;
    }
    if (saved) followBookings(saved.vehicleId);
    return saved;
  };

  const verifyRequestPayment = async (bookingId: string) => {
    try {
      const res = await api<{ booking: Booking; receipts: string[] }>(`/admin/bookings/${enc(bookingId)}/verify-payment`, { method: 'POST' });
      takeServerBooking(res.booking);
      showToast(`Payment recorded in Billing${res.receipts.length ? ` (${res.receipts.join(', ')})` : ''} · booking ${res.booking.id} confirmed`);
      followBookings(res.booking.vehicleId);
      return res.booking;
    } catch (e) {
      showToast((e as Error).message);
      return null;
    }
  };

  const renewQuote = (bookingId: string) => bookingAction(bookingId, 'renew-quote', (b) => `Quotation ${b.id} renewed`);
  const sendQuote = (bookingId: string) => bookingAction(bookingId, 'send-quote', (b) => `Quotation ${b.id} sent by WhatsApp`);
  const sendReminder = (bookingId: string) =>
    bookingAction(bookingId, 'reminder', (b) => `Pickup reminder sent (${b.reminderLog?.channels?.length ? b.reminderLog.channels.join(' + ') : 'not delivered'})`);

  const cancelBooking = async (bookingId: string, reason?: string) => {
    const before = bookingsRef.current.find((x) => x.id === bookingId);
    const why = reason?.trim() || (before?.request ? 'Booking request declined' : before?.status === 'Quoted' || before?.status === 'Pending' ? 'Quotation cancelled' : '');
    const saved = await bookingAction(bookingId, 'cancel', (b) => `Booking ${b.id} cancelled`, { reason: why });
    if (saved) followBookings(saved.vehicleId);
    return saved;
  };

  const rescheduleBooking = async (bookingId: string, window: { pickupDate: string; pickupTime: string; returnDate: string; returnTime: string }) => {
    const saved = await bookingAction(bookingId, 'reschedule', (b) => `${b.id} moved to ${b.pickupDate} ${b.pickupTime} → ${b.returnDate} ${b.returnTime}`, window);
    if (saved) followBookings(saved.vehicleId);
    return saved;
  };

  const createBooking = async (vehicle: Vehicle): Promise<Booking | null> => {
    const quote = await createQuote({
      vehicleId: vehicle.id,
      pickupLocation: bookingDraft.pickupLocation || 'City Center',
      pickupDate: bookingDraft.pickupDate,
      pickupTime: bookingDraft.pickupTime,
      returnDate: bookingDraft.returnDate,
      returnTime: bookingDraft.returnTime,
      term: bookingDraft.term,
      purpose: bookingDraft.purpose,
      classification: 'Online',
    });
    if (!quote) return null;
    return (await confirmBooking(quote.id)) ?? quote;
  };

  const signAgreement = async (bookingId: string, input: SignAgreementInput): Promise<Agreement | null> => {
    try {
      const res = await api<{ agreement: Agreement; booking: Booking }>(`/admin/bookings/${enc(bookingId)}/agreement`, { method: 'POST', body: input });
      setAgreementsLocal([res.agreement, ...agreementsRef.current.filter((a) => a.id !== res.agreement.id)]);
      takeServerBooking(res.booking);
      showToast(`Agreement ${res.agreement.id} signed`);
      return res.agreement;
    } catch (e) {
      showToast((e as Error).message);
      return null;
    }
  };

  const askToSign = async (bookingId: string) => {
    try {
      const r = await api<{ whatsapp: boolean; whatsappError?: string }>(`/admin/bookings/${enc(bookingId)}/agreement/ask`, { method: 'POST' });
      showToast(r.whatsapp ? 'Asked to sign: app notification and WhatsApp sent' : 'Asked to sign in the app (WhatsApp not linked)');
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  /** Saves the pickup or return inspection on the server (it checks, locks the report and hands over or receives the car). */
  const recordInspection = async (bookingId: string, type: InspectionRecord['type'], input: InspectionInput): Promise<InspectionRecord | null> => {
    try {
      const res = await api<{ inspection: InspectionRecord; booking: Booking }>(`/admin/bookings/${enc(bookingId)}/inspection`, { method: 'POST', body: { ...input, type } });
      setInspectionsLocal([res.inspection, ...inspectionsRef.current.filter((i) => i.id !== res.inspection.id)]);
      takeServerBooking(res.booking);
      const v = vehiclesRef.current.find((x) => x.id === res.booking.vehicleId);
      if (v) setVehiclesLocal(vehiclesRef.current.map((x) => (x.id === v.id ? { ...x, odometerKm: input.odometerKm, fuelLevelPercent: input.fuelPercent, fuelCheckedAt: new Date().toISOString(), status: type === 'Pickup' ? 'On Rent' : x.status } : x)));
      showToast(type === 'Pickup' ? 'Pickup inspection saved · car handed over' : 'Return inspection saved · ready to settle');
      return res.inspection;
    } catch (e) {
      showToast((e as Error).message);
      return null;
    }
  };

  /** Odometer reading during a rental: the server checks it, works out km so far and updates the car. */
  const updateTripOdometer = async (bookingId: string, odometerKm: number): Promise<boolean> => {
    try {
      const res = await api<{ booking: Booking }>(`/admin/bookings/${enc(bookingId)}/odometer`, { method: 'POST', body: { odometerKm } });
      takeServerBooking(res.booking);
      setVehiclesLocal(vehiclesRef.current.map((v) => (v.id === res.booking.vehicleId ? { ...v, odometerKm } : v)));
      showToast(`Odometer updated · ${(res.booking.kmDriven ?? 0).toLocaleString('en-IN')} km so far`);
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  /**
   * Closes the rental on the server (it takes the charges from the deposit first and records any balance due), then
   * books the income, the deposit refund and the tolls here.
   */
  const reviewFuel = async (bookingId: string, input: { decision: 'confirm' | 'change' | 'waive'; amount?: number; reason?: string }): Promise<boolean> => {
    try {
      const res = await api<{ booking: Booking }>(`/admin/bookings/${enc(bookingId)}/fuel-review`, { method: 'POST', body: input });
      takeServerBooking(res.booking);
      showToast(input.decision === 'waive' ? 'Fuel charge waived' : 'Fuel charge confirmed');
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  const completeRental = async (bookingId: string, s: SettlementInput, fineIds?: string[]): Promise<boolean> => {
    const b = bookingsRef.current.find((x) => x.id === bookingId);
    if (!b) return false;
    let st: Settlement;
    try {
      const res = await api<{ booking: Booking; settlement: Settlement }>(`/admin/bookings/${enc(bookingId)}/complete`, { method: 'POST', body: s });
      takeServerBooking(res.booking);
      st = res.settlement;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
    followBookings(b.vehicleId);
    setAgreementsLocal(agreementsRef.current.map((a) => (a.bookingId === bookingId ? { ...a, status: 'Closed' } : a)));
    // The server wrote the money side (charges from the deposit, the refund to pay) and billed the tolls.
    // Rent is income when its receipt is recorded, so nothing is booked here. Fines on this rental are now billed.
    if (fineIds?.length) await markFinesBilled(fineIds).catch(() => undefined);
    setFastagLogsLocal(fastagLogsRef.current.map((l) => (l.bookingId === bookingId ? { ...l, billedToCustomer: true } : l)));
    const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
    showToast(
      st.noDepositReceipt && st.total > 0
        ? `Rental closed · no deposit receipt was recorded, so ${inr(st.balanceDue)} is due from the customer`
        : st.balanceDue > 0
          ? `Rental closed · ${inr(st.balanceDue)} still due from the customer`
          : st.total > 0
            ? `Rental closed · ${inr(st.total)} taken from the deposit${st.refund ? `, ${inr(st.refund)} to refund` : ''}`
            : st.refund > 0
              ? `Rental closed · ${inr(st.refund)} deposit to refund`
              : 'Rental closed'
    );
    return true;
  };

  const toggleKeylessUnlock = (bookingId: string) => {
    const b = bookings.find((x) => x.id === bookingId);
    if (!b) return;
    const next = !b.keylessUnlocked;
    patchBooking(bookingId, { keylessUnlocked: next });
    showToast(next ? 'Car unlocked · digital key active (simulated)' : 'Car locked (simulated)');
  };

  const extendRental = (bookingId: string, extraDays: number) => {
    const b = bookings.find((x) => x.id === bookingId);
    if (!b) return;
    const days = b.days + extraDays;
    const vehicle = vehicles.find((v) => v.id === b.vehicleId) ?? vehicles[0];
    const q = computeQuote(vehicle, days, b.term, 0);
    patchBooking(bookingId, {
      days,
      returnDate: addDays(b.returnDate, extraDays),
      subtotal: q.subtotal,
      tax: q.tax,
      totalAmount: q.total,
    });
    showToast(`Extension requested · new return ${addDays(b.returnDate, extraDays)}`);
  };

  // ---------- Customers ----------
  const addCustomer = (cust: Customer) => {
    setCustomers((prev) => [cust, ...prev]);
    showToast(`Customer ${cust.name} added`);
  };

  /** Shows the server's copy of a customer (after document checks) without saving it again. */
  const showCustomer = (c: Customer) => setCustomersLocal(customersRef.current.map((x) => (x.id === c.id ? { ...x, ...c } : x)));

  const updateCustomer = (id: string, patch: Partial<Customer>) =>
    setCustomers((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const next = { ...c, ...patch };
        next.name = `${next.firstName} ${next.lastName}`.trim();
        return next;
      })
    );

  const addInspection = (insp: InspectionRecord) => {
    setInspections((prev) => [insp, ...prev]);
    showToast(`Inspection report ${insp.id} saved`);
  };

  // ---------- FASTag & maintenance ----------
  /** The server keeps each car's FASTag balance; show its new value here. */
  const setFastagBalanceLocal = (vehicleId: string, balance: number) => {
    setVehiclesLocal(
      vehiclesRef.current.map((x) => {
        if (x.id !== vehicleId) return x;
        const threshold = x.fastagLowThreshold ?? 500;
        const fastagStatus = x.fastagStatus === 'Blacklisted' || x.fastagStatus === 'Inactive' ? x.fastagStatus : balance < threshold ? 'Low Balance' : 'Active';
        return { ...x, fastagBalance: balance, fastagStatus };
      })
    );
  };
  const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

  /** Bills a toll on the server: added to the rental's toll charges, or to the balance due if the rental is closed. */
  const billTollToCustomer = async (logId: string): Promise<FASTagLog | null> => {
    try {
      const res = await api<{ toll: FASTagLog; booking: Booking; how: string }>(`/admin/fastag/tolls/${enc(logId)}/bill`, { method: 'POST' });
      if (fastagLogsRef.current.some((l) => l.id === logId)) setFastagLogsLocal(fastagLogsRef.current.map((l) => (l.id === logId ? res.toll : l)));
      takeServerBooking(res.booking);
      showToast(res.how === 'balance due' ? `Toll added to ${res.booking.id}'s balance due · customer told` : `Toll added to ${res.booking.id}'s toll charges`);
      return res.toll;
    } catch (e) {
      showToast((e as Error).message);
      return null;
    }
  };

  /** Records a toll on the server (it finds the rental, lowers the balance, bills a closed rental's balance due). */
  const recordToll = async (input: { vehicleId: string; plazaName: string; amount: number; dateTime: string; bookingId?: string; companyTrip?: boolean }): Promise<FASTagLog | null> => {
    try {
      const res = await api<{ toll: FASTagLog; balance: number; booking: Booking | null }>('/admin/fastag/tolls', { method: 'POST', body: input });
      setFastagLogsLocal([res.toll, ...fastagLogsRef.current.filter((l) => l.id !== res.toll.id)]);
      setFastagBalanceLocal(input.vehicleId, res.balance);
      if (res.booking) takeServerBooking(res.booking);
      showToast(
        res.toll.bookingId
          ? `Toll saved on ${res.toll.bookingId}${res.toll.billedToCustomer ? ' · added to the balance due (rental already closed)' : ''} · balance ${inr(res.balance)}`
          : `Toll saved as a company trip · balance ${inr(res.balance)}`
      );
      return res.toll;
    } catch (e) {
      showToast((e as Error).message);
      return null;
    }
  };

  const deleteToll = async (logId: string): Promise<boolean> => {
    const target = fastagLogsRef.current.find((l) => l.id === logId);
    try {
      await api(`/admin/fastag/tolls/${enc(logId)}`, { method: 'DELETE' });
      setFastagLogsLocal(fastagLogsRef.current.filter((l) => l.id !== logId));
      const v = vehiclesRef.current.find((x) => x.vehicleNumber === target?.vehicleNumber);
      if (v && target) setFastagBalanceLocal(v.id, v.fastagBalance + target.amount);
      showToast('Toll removed · amount put back on the balance');
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  /** Records a recharge done in the bank's FASTag app (KeyGo does not take the money). */
  const rechargeFastag = async (vehicleId: string, amount: number, reference: string, date: string): Promise<boolean> => {
    try {
      const res = await api<{ balance: number }>(`/admin/fastag/vehicles/${enc(vehicleId)}/recharge`, { method: 'POST', body: { amount, reference, date } });
      setFastagBalanceLocal(vehicleId, res.balance);
      showToast(`Recharge of ${inr(amount)} recorded · balance ${inr(res.balance)} · logged in Billing`);
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  /** After a deposit receipt is recorded, the booking shows "Deposit paid" (also in the customer's app). */
  const markDepositPaid = (bookingId: string) => {
    const b = bookingsRef.current.find((x) => x.id === bookingId);
    if (b && b.paymentStatus === 'Unpaid') patchBooking(bookingId, { paymentStatus: 'Deposit paid' });
  };

  /** A fine (e.g. a traffic challan) that came in after a rental was closed: the server adds it to the balance due. */
  const addChargeAfterClose = async (bookingId: string, amount: number, label: string): Promise<boolean> => {
    try {
      const res = await api<{ booking: Booking }>(`/admin/bookings/${enc(bookingId)}/charges-after-close`, { method: 'POST', body: { amount, label } });
      takeServerBooking(res.booking);
      showToast(`${label} added to ${bookingId}'s balance due · customer told`);
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  /** Sets the balance to what the bank shows (opening balance or a correction). */
  const correctFastagBalance = async (vehicleId: string, balance: number, reason: string): Promise<boolean> => {
    try {
      const res = await api<{ balance: number }>(`/admin/fastag/vehicles/${enc(vehicleId)}/balance`, { method: 'POST', body: { balance, reason } });
      setFastagBalanceLocal(vehicleId, res.balance);
      showToast(`Balance set to ${inr(res.balance)}`);
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  const addMaintenanceRecord = (rec: MaintenanceRecord) => {
    setMaintenanceLogs((prev) => [rec, ...prev]);
    setFinanceEntries((prev) => [
      { id: newId('FIN'), date: rec.date, category: 'Maintenance', direction: 'out', amount: rec.cost, vehicleId: rec.vehicleId, reference: rec.id },
      ...prev,
    ]);
    showToast('Maintenance record added');
  };

  const completeReminder = (reminderId: string) => {
    setMaintenanceReminders((prev) => prev.map((r) => (r.id === reminderId ? { ...r, status: 'Done' } : r)));
    showToast('Reminder marked as done');
  };

  // ---------- Staff & drivers ----------
  const addDriver = (driver: Driver) => setDrivers((prev) => [driver, ...prev]);
  const removeDriver = (id: string) => setDrivers((prev) => prev.filter((d) => d.id !== id));
  const addStaff = (staff: StaffPunch) => setStaffPunches((prev) => [staff, ...prev]);
  const updateStaff = (id: string, patch: Partial<StaffPunch>) => setStaffPunches((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const removeStaff = (id: string) => setStaffPunches((prev) => prev.filter((x) => x.id !== id));
  const updateDriver = (id: string, patch: Partial<Driver>) =>
    setDrivers((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));

  const assignDriverToBooking = (bookingId: string, driverId: string) => {
    const b = bookings.find((x) => x.id === bookingId);
    const d = drivers.find((x) => x.id === driverId);
    if (!b || !d) return;
    patchBooking(bookingId, { driverId });
    updateDriver(driverId, {
      assignments: [
        ...d.assignments,
        {
          id: newId('AS'),
          bookingId,
          vehicleNumber: b.vehicleNumber,
          date: b.pickupDate,
          status: b.status === 'Active' ? 'In progress' : 'Upcoming',
        },
      ],
      assignedVehicle: b.vehicleNumber,
      // Only an already-active rental puts the driver on a trip; upcoming ones keep the current duty status
      dutyStatus: b.status === 'Active' ? 'On Trip' : d.dutyStatus,
    });
    showToast(`${d.name} assigned to ${bookingId}`);
  };

  const takeStaff = (saved: StaffPunch) => setStaffPunchesLocal(staffPunchesRef.current.map((x) => (x.id === saved.id ? saved : x)));

  const toggleDutyPunch = async (staffId: string): Promise<boolean> => {
    try {
      const res = await api<{ staff: StaffPunch; action: 'in' | 'out'; day: { inLabel?: string; outLabel?: string; hours?: number; late?: boolean; lateMinutes?: number; overtime?: number } }>(`/admin/staff/${enc(staffId)}/punch`, { method: 'POST' });
      takeStaff(res.staff);
      showToast(
        res.action === 'in'
          ? `${res.staff.staffName} punched in at ${res.day.inLabel}${res.day.late ? ` · ${res.day.lateMinutes} min late` : ''}`
          : `${res.staff.staffName} punched out at ${res.day.outLabel} · ${res.day.hours} h${res.day.overtime ? ` (${res.day.overtime} h overtime)` : ''}`
      );
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  const markStaffAttendance = async (staffId: string, day: number, mark: AttendanceMark, reason = 'Marked in Attendance'): Promise<boolean> => {
    const date = `${TODAY.slice(0, 8)}${String(day).padStart(2, '0')}`;
    try {
      const res = await api<{ staff: StaffPunch }>(`/admin/staff/${enc(staffId)}/attendance`, { method: 'POST', body: { date, mark, reason } });
      takeStaff(res.staff);
      return true;
    } catch (e) {
      showToast((e as Error).message);
      return false;
    }
  };

  // ---------- Business features ----------
  const updateCommission = (code: string, patch: Partial<CustomerCodeCommission>) =>
    setCommissions((prev) => prev.map((c) => (c.code === code ? { ...c, ...patch } : c)));

  const addCommission = (c: CustomerCodeCommission) => {
    setCommissions((prev) => [c, ...prev]);
    showToast(`Customer code ${c.code} created`);
  };

  const toggleAutomation = (id: string) =>
    setAutomations((prev) => prev.map((a) => (a.id === id ? { ...a, enabled: !a.enabled } : a)));

  const addCampaign = (c: Campaign) => {
    setCampaigns((prev) => [c, ...prev]);
    showToast(`Campaign "${c.name}" saved`);
  };

  const updateCampaign = (id: string, patch: Partial<Campaign>) =>
    setCampaigns((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  // ---------- Notifications ----------
  const markAllNotificationsRead = () =>
    setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));

  const toggleNotificationChannel = (type: NotificationChannelSetting['type'], channel: 'whatsapp' | 'sms') =>
    setNotificationSettings((prev) => prev.map((s) => (s.type === type ? { ...s, [channel]: !s[channel] } : s)));

  return (
    <AppContext.Provider
      value={{
        role,
        setRole,
        toast,
        showToast,
        refreshWorkspace,
        hideToast,
        today: TODAY,
        currentCustomerId: '',
        vehicles,
        selectedCategory,
        setSelectedCategory,
        updateVehicleStatus,
        updateVehicle,
        showVehicleChange,
        addVehicle,
        markVehicleSold,
        bookings,
        bookingDraft,
        setBookingDraft,
        createBooking,
        createQuote,
        renewQuote,
        sendQuote,
        sendReminder,
        confirmBooking,
        confirmBlock,
        closeConfirmBlock,
        verifyRequestPayment,
        cancelBooking,
        rescheduleBooking,
        signAgreement,
        askToSign,
        recordInspection,
        updateTripOdometer,
        completeRental,
        reviewFuel,
        toggleKeylessUnlock,
        extendRental,
        showBooking,
        customers,
        addCustomer,
        updateCustomer,
        showCustomer,
        agreements,
        inspections,
        addInspection,
        fastagLogs,
        billTollToCustomer,
        recordToll,
        deleteToll,
        correctFastagBalance,
        addChargeAfterClose,
        markDepositPaid,
        rechargeFastag,
        maintenanceLogs,
        addMaintenanceRecord,
        maintenanceReminders,
        completeReminder,
        drivers,
        updateDriver,
        addDriver,
        removeDriver,
        addStaff,
        updateStaff,
        removeStaff,
        assignDriverToBooking,
        staffPunches,
        toggleDutyPunch,
        markStaffAttendance,
        commissions,
        updateCommission,
        addCommission,
        automations,
        toggleAutomation,
        campaigns,
        addCampaign,
        updateCampaign,
        loyaltyTiers,
        financeEntries,
        notifications,
        markAllNotificationsRead,
        notificationSettings,
        toggleNotificationChannel,
        messageLog,
      }}>
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
