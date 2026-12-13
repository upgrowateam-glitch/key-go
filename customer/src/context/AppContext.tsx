import React, { createContext, useCallback, useContext, useRef, useState, ReactNode } from 'react';
import { Linking } from 'react-native';
import {
  Vehicle,
  Booking,
  Customer,
  CustomerPayment,
  Agreement,
  AgreementFine,
  InspectionRecord,
  FASTagLog,
  NotificationItem,
  LoyaltyRewardTier,
  PromoOffer,
  PaymentGatewayConfig,
  RentalTerm,
  RentalPurpose,
  BookingClassification,
} from '../types';
import { api } from '../lib/api';
import { startOnlinePayment, type OnlinePaymentResult } from '../lib/razorpay';
import { computeQuote } from '../lib/pricing';
import { addDays, daysBetween } from '../lib/format';
import { TODAY } from '../lib/today';
import { useAuth } from '../services/auth';
import { useRealtimeSync } from '../services/realtime';
import { loadWorkspace, type Workspace } from '../services/workspace';

export interface BookingDraft {
  pickupLocation: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  vehicleType: string;
  term: RentalTerm;
  purpose: RentalPurpose;
  /** Answers to the trip chat on the booking screen (both required before the quote). */
  tripReason: string;
  tripDays: number;
  days: number;
}

/** Input for generating a quote (a booking in the "Quoted" state). */
export interface QuoteInput {
  vehicleId: string;
  customerId?: string;
  pickupLocation: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  term: RentalTerm;
  purpose: RentalPurpose;
  classification: BookingClassification;
  /** A friend's or partner code for this booking (the server checks it). */
  referralCode?: string;
  /** An offer code or one of the customer's gift vouchers (the server prices it). */
  offerCode?: string;
  /** Use loyalty points on this booking (the server works out how many). */
  usePoints?: boolean;
  tripReason?: string;
  tripDays?: number;
}

export interface SignAgreementInput {
  signaturePath: string;
  signedBy: string;
}

interface ToastState {
  visible: boolean;
  message: string;
}

interface AppContextType {
  toast: ToastState;
  showToast: (msg: string) => void;
  hideToast: () => void;
  today: string;
  /** The signed-in customer. */
  currentCustomerId: string;

  // Fleet
  vehicles: Vehicle[];
  selectedCategory: string;
  setSelectedCategory: (cat: string) => void;

  // Bookings
  bookings: Booking[];
  bookingDraft: BookingDraft;
  setBookingDraft: React.Dispatch<React.SetStateAction<BookingDraft>>;
  /** Shows the quote at once; onRefused runs if the server turns it down (its reason is shown). */
  createQuote: (input: QuoteInput, onRefused?: () => void) => Booking;
  /** The server's booking ID for a booking made in this session (quotes show a temporary number until the server answers). */
  resolveBookingId: (id: string) => string;
  /** Confirms on the server; resolves true when the server accepted it (otherwise its reason is shown). */
  confirmBooking: (bookingId: string) => Promise<boolean>;
  cancelBooking: (bookingId: string) => void;
  /** Records a payment (test-mode fallback): the deposit confirms a quote, the balance settles a confirmed booking. */
  payBooking: (bookingId: string) => void;
  /** Starts Razorpay online payment (or Test Mode when server keys aren't set), records receipt, and updates booking. */
  payBookingOnline: (bookingId: string, methodHint?: string) => Promise<OnlinePaymentResult>;
  /** After paying KeyGo's UPI ID: sends the 12-digit transaction number; the booking becomes a request KeyGo checks. */
  sendUpiPayment: (bookingId: string, utr: string) => Promise<Booking>;
  payments: CustomerPayment[];
  paymentGateway: PaymentGatewayConfig;
  /** Signs on the server (AGR-<booking ID>); null when refused (the reason is shown). */
  signAgreement: (bookingId: string, input: SignAgreementInput) => Promise<Agreement | null>;
  /** Opens a signed agreement or a payment receipt as a PDF (works on the phone). */
  openPdf: (kind: 'agreement' | 'receipt' | 'inspection', id: string) => Promise<void>;
  toggleKeylessUnlock: (bookingId: string) => void;
  /** Shows the server's copy of a booking after an extension request. */
  showBooking: (b: Booking) => void;

  // Account
  customers: Customer[];
  updateCustomer: (id: string, patch: Partial<Customer>) => void;
  /** Reloads all customer data (fleet, bookings, profile, notifications) from the server. */
  refreshWorkspace: (opts?: { notify?: boolean; silent?: boolean }) => Promise<void>;
  refreshing: boolean;
  /** Fetches your profile again (document statuses change on the server). */
  refreshMe: () => Promise<void>;
  addCustomer: (customer: Customer) => void;
  loyaltyTiers: LoyaltyRewardTier[];
  promoOffers: PromoOffer[];

  // Rental records
  agreements: Agreement[];
  /** Charges listed on every agreement, as set by KeyGo. */
  standardFines: AgreementFine[];
  inspections: InspectionRecord[];
  fastagLogs: FASTagLog[];

  // Notifications
  notifications: NotificationItem[];
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
}

const defaultDraft: BookingDraft = {
  pickupLocation: '',
  pickupDate: addDays(TODAY, 3),
  pickupTime: '10:00 AM',
  returnDate: addDays(TODAY, 6),
  returnTime: '06:00 PM',
  vehicleType: 'All',
  term: 'Daily',
  purpose: 'Personal',
  tripReason: '',
  tripDays: 0,
  days: 3,
};

const AppContext = createContext<AppContextType | undefined>(undefined);

/** Booking or agreement number chosen in the app, e.g. "KG-LQ3X9A2B7", accepted by the server as the record's id. */
const newNumber = (prefix: string) => `${prefix}-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1296).toString(36).toUpperCase().padStart(2, '0')}`;

/** State that changes immediately on screen and is replaced by the server's answer (or undone if it refuses). */
function useServerList<T>(initial: T[]) {
  const [items, setItems] = useState<T[]>(initial);
  const ref = useRef(items);
  const set = useCallback((update: T[] | ((prev: T[]) => T[])) => {
    const next = typeof update === 'function' ? (update as (p: T[]) => T[])(ref.current) : update;
    ref.current = next;
    setItems(next);
  }, []);
  return [items, set, ref] as const;
}

/**
 * The signed-in customer's data, loaded from the KeyGo server. Every action changes the screen at once and is
 * then sent to the server, which works out prices and checks availability. If the server refuses (for example
 * the car was just booked by someone else), the change is undone and the reason is shown.
 */
export const AppProvider: React.FC<{ children: ReactNode; seed: Workspace }> = ({ children, seed }) => {
  const customerId = seed.customer.id;
  const [toast, setToast] = useState<ToastState>({ visible: false, message: '' });
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [vehicles, setVehicles, vehiclesRef] = useServerList<Vehicle>(seed.vehicles);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [bookings, setBookings, bookingsRef] = useServerList<Booking>(seed.bookings);
  const [bookingDraft, setBookingDraft] = useState<BookingDraft>(defaultDraft);
  const [customers, setCustomers, customersRef] = useServerList<Customer>([seed.customer]);
  const [agreements, setAgreements] = useServerList<Agreement>(seed.agreements);
  const [inspections, setInspections] = useServerList<InspectionRecord>(seed.inspections);
  const [fastagLogs, setFastagLogs] = useServerList<FASTagLog>(seed.fastagLogs);
  const [notifications, setNotifications] = useServerList<NotificationItem>(seed.notifications);
  const [payments, setPayments] = useServerList<CustomerPayment>(seed.payments ?? []);
  const [paymentGateway, setPaymentGateway] = useState<PaymentGatewayConfig>(seed.paymentGateway ?? { gateway: 'Razorpay', mode: 'test', keyId: null });
  const [loyaltyTiers, setLoyaltyTiers] = useServerList<LoyaltyRewardTier>(seed.loyaltyTiers);
  const [promoOffers, setPromoOffers] = useServerList<PromoOffer>(seed.promoOffers ?? []);
  const [standardFines, setStandardFines] = useServerList<AgreementFine>(seed.standardFines);
  const [refreshing, setRefreshing] = useState(false);
  const refreshPromise = useRef<Promise<void> | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ visible: true, message });
    toastTimer.current = setTimeout(() => setToast({ visible: false, message: '' }), 3200);
  }, []);

  const hideToast = () => setToast({ visible: false, message: '' });

  // Server calls for one booking run one after another (a quote must exist before it is confirmed)
  const queues = useRef(new Map<string, Promise<unknown>>());
  /** Temporary quote number → the booking ID the server gave it. */
  const serverIds = useRef(new Map<string, string>());
  const resolveBookingId = (id: string) => serverIds.current.get(id) ?? id;
  const enqueue = <T,>(key: string, task: () => Promise<T>): Promise<T> => {
    const next = (queues.current.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
    queues.current.set(key, next);
    return next;
  };

  const findBooking = (id: string) => bookingsRef.current.find((b) => b.id === resolveBookingId(id) || b.id === id);
  const patchBooking = (id: string, patch: Partial<Booking>) =>
    setBookings((prev) => prev.map((b) => (b.id === resolveBookingId(id) || b.id === id ? { ...b, ...patch } : b)));
  const putBooking = (id: string, saved: Booking) => setBookings((prev) => prev.map((b) => (b.id === resolveBookingId(id) || b.id === id ? saved : b)));
  const vehicleStatus = (id: string) => vehiclesRef.current.find((v) => v.id === id)?.status;
  const setVehicleStatus = (id: string, status: Vehicle['status'] | undefined) => {
    if (status) setVehicles((prev) => prev.map((v) => (v.id === id ? { ...v, status } : v)));
  };

  /** Sends a booking action; on success the server's booking replaces the local one, on failure `undo` runs. */
  const sendBookingAction = (bookingId: string, path: string, body: unknown, undo: () => void): Promise<boolean> =>
    // runs after the quote itself was saved (same queue), so the server's ID is known by then
    enqueue(bookingId, () => api<Booking>(`/me/bookings/${encodeURIComponent(resolveBookingId(bookingId))}${path}`, { method: 'POST', body }))
      .then((saved) => {
        putBooking(bookingId, saved);
        return true;
      })
      .catch((e: Error) => {
        undo();
        showToast(e.message);
        return false;
      });

  // ---------- Bookings ----------
  const createQuote = (input: QuoteInput, onRefused?: () => void): Booking => {
    const vehicle = vehiclesRef.current.find((v) => v.id === input.vehicleId) ?? vehiclesRef.current[0];
    const customer = customersRef.current[0];
    const days = Math.max(1, daysBetween(input.pickupDate, input.returnDate) || 1);
    const q = computeQuote(vehicle, days, input.term, 0);
    const booking: Booking = {
      id: newNumber('KG'),
      customerId,
      customerName: customer?.name ?? '',
      customerPhone: customer?.phone ?? '',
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
      tripReason: input.tripReason || undefined,
      tripDays: input.tripDays || undefined,
      classification: input.classification,
      baseRatePerDay: q.ratePerDay,
      subtotal: q.subtotal,
      discount: q.manualDiscount + q.termDiscount,
      tax: q.tax,
      totalAmount: q.total,
      depositAmount: q.deposit,
      status: 'Quoted',
      paymentStatus: 'Unpaid',
      createdAt: TODAY,
      reminderScheduledFor: addDays(input.pickupDate, -2),
      reminderSent: false,
    };
    setBookings((prev) => [booking, ...prev]);
    enqueue(booking.id, () =>
      api<Booking>('/me/bookings', {
        method: 'POST',
        body: {
          id: booking.id,
          vehicleId: booking.vehicleId,
          pickupLocation: booking.pickupLocation,
          pickupDate: booking.pickupDate,
          pickupTime: booking.pickupTime,
          returnDate: booking.returnDate,
          returnTime: booking.returnTime,
          term: booking.term,
          purpose: booking.purpose,
          referralCode: input.referralCode || undefined,
          offerCode: input.offerCode || undefined,
          usePoints: input.usePoints || undefined,
          tripReason: input.tripReason || undefined,
          tripDays: input.tripDays || undefined,
        },
      })
    )
      .then((saved) => {
        putBooking(booking.id, saved);
        serverIds.current.set(booking.id, saved.id);
      })
      .catch((e: Error) => {
        setBookings((prev) => prev.filter((b) => b.id !== booking.id));
        showToast(e.message);
        onRefused?.();
      });
    showToast('Quote generated');
    return booking;
  };

  const confirmBooking = async (bookingId: string): Promise<boolean> => {
    const b = findBooking(bookingId);
    if (!b) return false;
    const previousStatus = vehicleStatus(b.vehicleId);
    patchBooking(bookingId, {
      status: 'Confirmed',
      paymentStatus: b.paymentStatus === 'Unpaid' ? 'Deposit paid' : b.paymentStatus,
      reminderScheduledFor: addDays(b.pickupDate, -2),
    });
    // Like the server: a confirmed booking holds the car only from its pickup day
    if (previousStatus === 'Available' && b.pickupDate <= TODAY) setVehicleStatus(b.vehicleId, 'Reserved');
    const ok = await sendBookingAction(bookingId, '/confirm', undefined, () => {
      putBooking(bookingId, b);
      setVehicleStatus(b.vehicleId, previousStatus);
    });
    if (ok) showToast(`Booking ${resolveBookingId(bookingId)} confirmed · reminder scheduled`);
    return ok;
  };

  const cancelBooking = (bookingId: string) => {
    const b = findBooking(bookingId);
    if (!b) return;
    const previousStatus = vehicleStatus(b.vehicleId);
    patchBooking(bookingId, { status: 'Cancelled' });
    const stillHeld = bookingsRef.current.some((x) => x.id !== bookingId && x.vehicleId === b.vehicleId && (x.status === 'Confirmed' || x.status === 'Active'));
    if (!stillHeld && previousStatus === 'Reserved') setVehicleStatus(b.vehicleId, 'Available');
    sendBookingAction(bookingId, '/cancel', undefined, () => {
      putBooking(bookingId, b);
      setVehicleStatus(b.vehicleId, previousStatus);
    });
    showToast(`Booking ${bookingId} cancelled`);
  };

  const payBooking = (bookingId: string) => {
    const b = findBooking(bookingId);
    if (!b) return;
    if (b.paymentStatus === 'Unpaid') {
      void confirmBooking(bookingId);
      return;
    }
    patchBooking(bookingId, { paymentStatus: 'Paid' });
    sendBookingAction(bookingId, '/pay', undefined, () => putBooking(bookingId, b));
  };

  const payBookingOnline = async (bookingId: string, methodHint?: string): Promise<OnlinePaymentResult> => {
    // resolved when the queued step runs: a quote made a moment ago has its server ID by then
    const result = await enqueue(bookingId, () => startOnlinePayment(resolveBookingId(bookingId), methodHint));
    if (result.cancelled) return result;
    if (result.booking) putBooking(bookingId, result.booking);
    if (result.payment) {
      setPayments((prev) => [result.payment!, ...prev.filter((p) => p.id !== result.payment!.id)]);
    }
    await refreshWorkspace({ silent: true });
    // Paid, but KeyGo still has to verify the documents before it confirms (the phone checkout returns no booking)
    const now = result.booking ?? findBooking(bookingId);
    return { ...result, waiting: result.waiting ?? (now ? now.status !== 'Confirmed' : false) };
  };

  const sendUpiPayment = async (bookingId: string, utr: string) => {
    const saved = await api<Booking>(`/me/bookings/${encodeURIComponent(resolveBookingId(bookingId))}/payment/upi-request`, { method: 'POST', body: { utr } });
    putBooking(bookingId, saved);
    await refreshWorkspace({ silent: true });
    return saved;
  };

  const signAgreement = async (bookingId: string, input: SignAgreementInput): Promise<Agreement | null> => {
    try {
      const res = await enqueue(bookingId, () =>
        api<{ agreement: Agreement; booking: Booking }>(`/me/bookings/${encodeURIComponent(resolveBookingId(bookingId))}/agreement`, {
          method: 'POST',
          body: { signaturePath: input.signaturePath, signedBy: input.signedBy },
        })
      );
      setAgreements((prev) => [res.agreement, ...prev.filter((a) => a.id !== res.agreement.id)]);
      putBooking(bookingId, res.booking);
      showToast(`Agreement ${res.agreement.id} signed`);
      return res.agreement;
    } catch (e) {
      showToast((e as Error).message);
      return null;
    }
  };

  const openPdf = async (kind: 'agreement' | 'receipt' | 'inspection', id: string) => {
    try {
      const folder = kind === 'agreement' ? 'agreements' : kind === 'inspection' ? 'inspections' : 'payments';
      const { url } = await api<{ url: string }>(`/me/${folder}/${encodeURIComponent(id)}/pdf-link`, { method: 'POST' });
      await Linking.openURL(url);
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const toggleKeylessUnlock = (bookingId: string) => {
    const b = findBooking(bookingId);
    if (!b) return;
    const next = !b.keylessUnlocked;
    patchBooking(bookingId, { keylessUnlocked: next });
    sendBookingAction(bookingId, '/keyless', undefined, () => putBooking(bookingId, b));
    showToast(next ? 'Car unlocked · digital key active' : 'Car locked');
  };

  const showBooking = (saved: Booking) => {
    const keys = ['returnDate', 'returnTime', 'days', 'subtotal', 'tax', 'totalAmount', 'extensions', 'extraHours', 'extensionCharges'] as const;
    const pick = Object.fromEntries(keys.filter((k) => k in saved).map((k) => [k, saved[k]])) as Partial<Booking>;
    patchBooking(saved.id, pick);
  };

  // ---------- Account ----------
  const updateCustomer = (id: string, patch: Partial<Customer>) => {
    const before = customersRef.current.find((c) => c.id === id);
    if (!before) return;
    setCustomers((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const next = { ...c, ...patch };
        next.name = `${next.firstName} ${next.lastName}`.trim();
        return next;
      })
    );
    enqueue('me', () => api<Customer>('/me', { method: 'PATCH', body: patch }))
      .then((saved) => setCustomers((prev) => prev.map((c) => (c.id === id ? saved : c))))
      .catch((e: Error) => {
        setCustomers((prev) => prev.map((c) => (c.id === id ? before : c)));
        showToast(e.message);
      });
  };

  const refreshMe = async () => {
    const ws = await api<{ customer: Customer }>('/me/workspace');
    setCustomers((prev) => prev.map((c) => (c.id === ws.customer.id ? { ...c, ...ws.customer } : c)));
  };

  const refreshWorkspace = useCallback(
    async (opts?: { notify?: boolean; silent?: boolean }) => {
      if (!customerId) return;
      if (refreshPromise.current) return refreshPromise.current;
      if (!opts?.silent) setRefreshing(true);
      const task = (async () => {
        try {
          const ws = await loadWorkspace();
          setCustomers([ws.customer]);
          setVehicles(ws.vehicles);
          setBookings(ws.bookings);
          setAgreements(ws.agreements);
          setInspections(ws.inspections);
          setFastagLogs(ws.fastagLogs);
          setNotifications(ws.notifications);
          if (ws.payments) setPayments(ws.payments);
          if (ws.paymentGateway) setPaymentGateway(ws.paymentGateway);
          setLoyaltyTiers(ws.loyaltyTiers);
          if (ws.promoOffers) setPromoOffers(ws.promoOffers);
          setStandardFines(ws.standardFines);
          if (opts?.notify) showToast('Updated');
        } catch (e) {
          if (!opts?.silent) showToast((e as Error).message || 'Could not refresh');
        } finally {
          refreshPromise.current = null;
          if (!opts?.silent) setRefreshing(false);
        }
      })();
      refreshPromise.current = task;
      return task;
    },
    [
      customerId,
      setAgreements,
      setBookings,
      setCustomers,
      setFastagLogs,
      setInspections,
      setLoyaltyTiers,
      setNotifications,
      setPayments,
      setPromoOffers,
      setStandardFines,
      setVehicles,
      showToast,
    ]
  );

  const { token } = useAuth();
  useRealtimeSync(customerId ? token : null, () => {
    void refreshWorkspace({ silent: true });
  });

  const addCustomer = (customer: Customer) =>
    setCustomers((prev) => (prev.some((c) => c.id === customer.id) ? prev : [customer, ...prev]));

  // ---------- Notifications ----------
  const markNotificationRead = (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, unread: false } : n)));
    api(`/me/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }).catch(() => undefined);
  };

  const markAllNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => (n.customerId === customerId ? { ...n, unread: false } : n)));
    api('/me/notifications/read-all', { method: 'POST' }).catch(() => undefined);
  };

  return (
    <AppContext.Provider
      value={{
        toast,
        showToast,
        hideToast,
        today: TODAY,
        currentCustomerId: customerId,
        vehicles,
        selectedCategory,
        setSelectedCategory,
        bookings,
        bookingDraft,
        setBookingDraft,
        createQuote,
        resolveBookingId,
        confirmBooking,
        cancelBooking,
        payBooking,
        payBookingOnline,
        payments,
        paymentGateway,
        sendUpiPayment,
        signAgreement,
        openPdf,
        toggleKeylessUnlock,
        showBooking,
        customers,
        refreshWorkspace,
        refreshing,
        refreshMe,
        updateCustomer,
        addCustomer,
        loyaltyTiers,
        promoOffers,
        agreements,
        standardFines,
        inspections,
        fastagLogs,
        notifications,
        markNotificationRead,
        markAllNotificationsRead,
      }}>
      {children}
    </AppContext.Provider>
  );
};

/** Before sign-in: no customer data, only toasts and dates for the sign-in screens. */
export const SignedOutProvider: React.FC<{ children: ReactNode }> = ({ children }) => (
  <AppProvider
    seed={{
      customer: { id: '', name: '', firstName: '', lastName: '', dob: '', phone: '', email: '', address: '', city: '', aadhaarNo: '', idCardStatus: 'Not uploaded', faceVerification: 'Not uploaded', photoCaptured: false, dlNumber: '', dlState: '', dlExpiry: '', careOfName: '', careOfRelation: '', careOfPhone: '', customerCode: '', documents: [], customerSince: TODAY, loyaltyTier: 'Bronze', loyaltyPoints: 0, avatarBg: '#DCE8DE', trustRating: 0 },
      vehicles: [],
      bookings: [],
      agreements: [],
      inspections: [],
      fastagLogs: [],
      notifications: [],
      payments: [],
      paymentGateway: { gateway: 'Razorpay', mode: 'test', keyId: null },
      loyaltyTiers: [],
      promoOffers: [],
      standardFines: [],
    }}>
    {children}
  </AppProvider>
);

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
