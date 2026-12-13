import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { toDataURL } from 'qrcode';
import { todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { MessagesService } from '../messaging/messages.service';
import { BookingsService, requestOf, type BookingRequest } from './bookings.service';
import { bookingToApi, type Json } from './mappers';
import { StoreService } from './store.service';
import { FINANCE_BOOK_KEY } from './finance-book';

export type PaymentMethod = 'UPI' | 'Card' | 'Bank transfer' | 'Cash';
export type PaymentStage = 'deposit' | 'balance';
/** What an order pays for: the deposit, the rent, or a booking request (deposit + advance, recorded as two receipts). */
export type OrderStage = PaymentStage | 'request';

export interface ServerPaymentRecord {
  id: string;
  receiptNo: string;
  txnRef: string;
  orderId?: string;
  gateway?: 'Razorpay' | 'Manual';
  mode?: 'razorpay' | 'test' | 'manual';
  stage?: PaymentStage;
  bookingId: string;
  customerId?: string;
  customerName: string;
  method: PaymentMethod;
  amount: number;
  date: string;
  status: 'Received' | 'Voided';
  ledgerRef: string;
  session?: boolean;
}

interface FinanceBookDoc {
  ledgerExtras: Json[];
  payments: ServerPaymentRecord[];
  refunds: Json[];
  fines: Json[];
  loanTerms: Json[];
  emiPayments: Json[];
}

interface PendingOrderRecord {
  id: string;
  orderId: string;
  bookingId: string;
  customerId: string;
  customerName: string;
  amountInr: number;
  amountPaise: number;
  currency: 'INR';
  stage: OrderStage;
  /** For a booking request: the two parts of the amount. */
  deposit?: number;
  advance?: number;
  mode: 'razorpay' | 'test' | 'manual';
  methodHint?: string;
  status: 'created' | 'paid';
  createdAt: string;
}

const PAYMENTS_SETTINGS_KEY = 'settings.payments';

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

function safeHexEqual(a: string, b: string) {
  const bufA = Buffer.from(a.trim().toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.trim().toLowerCase(), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function normaliseMethod(raw?: string): PaymentMethod {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'card') return 'Card';
  if (s === 'cash') return 'Cash';
  if (s.includes('net') || s.includes('bank') || s.includes('transfer')) return 'Bank transfer';
  return 'UPI';
}

/**
 * Online payment checkout (Razorpay Orders + HMAC-SHA256 verification + webhooks) and shared payment ledger
 * persisted into PostgreSQL (`finance.book` + `paymentOrders`).
 */
@Injectable()
export class PaymentsService {
  private readonly log = new Logger('Payments');

  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly bookings: BookingsService,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly messages?: MessagesService,
  ) {}

  /** WhatsApp to KeyGo's phone at once, in the background (the customer never waits for it, a failure is only logged). */
  private tellKeyGo(bookingId: string, paidNote: string) {
    if (!this.messages) return;
    void this.messages.bookingRequest(bookingId, paidNote).catch((e: Error) => this.log.warn(`Booking request message for ${bookingId} failed: ${e.message}`));
  }

  private async credentials(): Promise<{ keyId: string; keySecret: string; webhookSecret: string; invoicePrefix: string }> {
    const saved = await this.store.setting<Json>(PAYMENTS_SETTINGS_KEY, {});
    const envId = (this.config.get<string>('RAZORPAY_KEY_ID') ?? '').trim();
    const envSecret = (this.config.get<string>('RAZORPAY_KEY_SECRET') ?? '').trim();
    const envWebhook = (this.config.get<string>('RAZORPAY_WEBHOOK_SECRET') ?? '').trim();
    const dbId = typeof saved.razorpayKeyId === 'string' ? saved.razorpayKeyId.trim() : '';
    const dbSecret = typeof saved.razorpayKeySecret === 'string' ? saved.razorpayKeySecret.trim() : '';
    const invoicePrefix = typeof saved.invoicePrefix === 'string' && saved.invoicePrefix.trim() ? saved.invoicePrefix.trim() : 'KG-INV-';
    return {
      keyId: envId || dbId,
      keySecret: envSecret || dbSecret,
      webhookSecret: envWebhook || (typeof saved.razorpayWebhookSecret === 'string' ? saved.razorpayWebhookSecret.trim() : ''),
      invoicePrefix,
    };
  }

  /**
   * Never leaks secret keys. mode: 'razorpay' when Razorpay keys are set; otherwise 'upi' when KeyGo's UPI ID is set
   * (customers pay by UPI and type the transaction number, staff check it); otherwise 'test' (no money is taken).
   */
  async publicConfig() {
    const { keyId, keySecret } = await this.credentials();
    const enabled = Boolean(keyId && keySecret);
    const upi = await this.upiAccount();
    const mode = enabled ? ('razorpay' as const) : upi ? ('upi' as const) : ('test' as const);
    return { gateway: 'Razorpay' as const, mode, keyId: enabled ? keyId : null, upiId: upi?.upiId ?? null, upiName: upi?.name ?? null };
  }

  /** KeyGo's UPI ID and the name shown in UPI apps (Settings → Payment settings), when set. */
  private async upiAccount() {
    const saved = await this.store.setting<Json>(PAYMENTS_SETTINGS_KEY, {});
    if (saved.upi === false) return null;
    const upiId = typeof saved.upiId === 'string' ? saved.upiId.trim() : '';
    if (!/^[\w.-]{2,}@[a-zA-Z][\w.-]*$/.test(upiId)) return null;
    const name = typeof saved.accountName === 'string' && saved.accountName.trim() ? saved.accountName.trim().slice(0, 60) : 'KeyGo';
    return { upiId, name };
  }

  /** Strips secret credentials from `settings.payments` before sending to the admin portal. */
  async sanitizeSettingsForAdmin(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const obj = raw as Json;
    const hasDbSecret = typeof obj.razorpayKeySecret === 'string' && obj.razorpayKeySecret.trim().length > 0;
    const { keyId, keySecret } = await this.credentials();
    return {
      ...obj,
      razorpayKeyId: typeof obj.razorpayKeyId === 'string' ? obj.razorpayKeyId : '',
      razorpayKeySecret: '',
      razorpayKeySecretSet: hasDbSecret || Boolean(keyId && keySecret),
      gatewayConfigured: Boolean(obj.gatewayConfigured || (keyId && keySecret)),
    };
  }

  /** Preserves existing stored Key Secret when the admin saves other payment settings without re-typing it. */
  async mergeSettingsBeforeSave(incoming: unknown) {
    const next = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? { ...(incoming as Json) } : {};
    const current = await this.store.setting<Json>(PAYMENTS_SETTINGS_KEY, {});
    const submittedSecret = typeof next.razorpayKeySecret === 'string' ? next.razorpayKeySecret.trim() : '';
    if (submittedSecret) {
      next.razorpayKeySecret = submittedSecret;
    } else if (typeof current.razorpayKeySecret === 'string' && current.razorpayKeySecret.trim()) {
      next.razorpayKeySecret = current.razorpayKeySecret;
    } else {
      delete next.razorpayKeySecret;
    }
    delete next.razorpayKeySecretSet;
    next.gatewayConfigured = Boolean(
      (typeof next.razorpayKeyId === 'string' && next.razorpayKeyId.trim() && typeof next.razorpayKeySecret === 'string' && next.razorpayKeySecret.trim()) ||
        (typeof next.merchantId === 'string' && next.merchantId.trim()),
    );
    return next;
  }

  private async book(): Promise<FinanceBookDoc> {
    return this.store.setting<FinanceBookDoc>(FINANCE_BOOK_KEY, {
      ledgerExtras: [],
      payments: [],
      refunds: [],
      fines: [],
      loanTerms: [],
      emiPayments: [],
    });
  }

  async listForCustomer(customerId: string, bookingIds: Set<string>): Promise<ServerPaymentRecord[]> {
    const { payments } = await this.book();
    return (payments ?? []).filter((p) => p.customerId === customerId || bookingIds.has(p.bookingId));
  }

  /** Rent already received for a booking (the advance and any balance payments). */
  private async rentPaid(bookingId: string) {
    const { payments } = await this.book();
    return (payments ?? []).filter((p) => p.bookingId === bookingId && p.status === 'Received' && p.stage !== 'deposit').reduce((s, p) => s + (Number(p.amount) || 0), 0);
  }

  /**
   * What the customer pays next. A booking not yet requested: the deposit plus the advance. Once the deposit is
   * paid: the rest of the rent (the trip total less the advance and anything else already paid).
   */
  private async amountDueFor(row: Awaited<ReturnType<BookingsService['getBooking']>>): Promise<{ amount: number; stage: OrderStage; deposit?: number; advance?: number }> {
    if (row.status === 'CANCELLED' || row.status === 'COMPLETED') return { amount: 0, stage: 'balance' };
    const api = bookingToApi(row);
    const deposit = Math.round(Number(api.depositAmount) || 0);
    const advance = Math.round(Number(api.advanceAmount) || 0);
    const total = Number(api.totalAmount) || 0;
    if ((row.status === 'QUOTED' || row.status === 'PENDING') && row.paymentStatus === 'UNPAID') {
      if (requestOf(row.details)) return { amount: 0, stage: 'request' };
      return { amount: deposit + advance, stage: 'request', deposit, advance };
    }
    if (row.paymentStatus === 'UNPAID') {
      return deposit > 0 ? { amount: Math.round(deposit), stage: 'deposit' } : { amount: Math.round(total), stage: 'balance' };
    }
    if (row.paymentStatus === 'DEPOSIT_PAID') {
      return { amount: Math.max(0, Math.round(total - (await this.rentPaid(row.id)))), stage: 'balance' };
    }
    return { amount: 0, stage: 'balance' };
  }

  /** A paid booking request waits for staff: they check the documents and confirm it (never confirmed by the payment alone). */
  private async askStaffToConfirm(row: { id: string; customerName: unknown }, paidNote: string) {
    const id = `NTF-REQ-${row.id}`;
    if (await this.store.get('notifications', id)) return;
    this.tellKeyGo(row.id, paidNote.includes('test mode') ? 'Test mode: no money taken.' : `Paid${paidNote.replace(/^ and paid/, '')}.`);
    const time = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    await this.store.put('notifications', id, {
      type: 'booking',
      title: 'Booking request to approve',
      message: `${String(row.customerName)} asked to book ${row.id}${paidNote}. Check their documents (Customers → Documents), then confirm it in Bookings → Booking Requests.`,
      time,
      unread: true,
    });
    this.realtime?.notifyStaff('notifications');
  }

  /** Creates a Razorpay order (or test order when keys are unset) and stores its authoritative INR amount on the server. */
  async createOrder(customerId: string, bookingId: string, methodHint?: string) {
    const row = await this.bookings.getBooking(bookingId);
    if (row.customerId !== customerId) throw new NotFoundException('Booking not found.');
    if ((row.status === 'QUOTED' || row.status === 'PENDING') && requestOf(row.details)) throw new BadRequestException('This booking request is already paid. KeyGo is checking it.');
    const { amount, stage, deposit, advance } = await this.amountDueFor(row);
    if (amount <= 0) throw new BadRequestException('Nothing is due on this booking.');
    const live = !!(await this.publicConfig()).keyId;
    // Never take money for a booking that cannot be accepted (car taken, quote expired, documents not sent, policies).
    // Documents are verified by KeyGo after the payment.
    // With KeyGo's UPI ID set and no Razorpay, a booking request is paid by UPI (never a no-money test order)
    if (stage === 'request' && !live && (await this.upiAccount())) throw new BadRequestException('Please pay by UPI on the booking page and send the transaction number.');
    if (row.status === 'QUOTED' || row.status === 'PENDING') await this.bookings.checkConfirmable(bookingId, { byCustomer: true, skipVerifiedDocuments: true });
    else if (!live) throw new BadRequestException('Online payment is not switched on yet. Please pay at the KeyGo counter.');

    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    const customerName = customer ? `${customer.firstName} ${customer.lastName}`.trim() : String(row.customerName);
    const amountPaise = amount * 100;
    const { keyId, keySecret } = await this.credentials();

    let orderId = `order_test_${randomBytes(6).toString('hex')}`;
    let mode: 'razorpay' | 'test' = 'test';

    if (keyId && keySecret) {
      const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          receipt: `${bookingId}-${stage}`,
          notes: { bookingId, customerId, stage },
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { description?: string } };
      if (!res.ok || !json.id) {
        const reason = json.error?.description ?? `Razorpay returned HTTP ${res.status}`;
        this.log.error(`Razorpay order creation failed for ${bookingId}: ${reason}`);
        throw new BadRequestException(`Could not start Razorpay payment: ${reason}`);
      }
      orderId = json.id;
      mode = 'razorpay';
    }

    const order: PendingOrderRecord = {
      id: orderId,
      orderId,
      bookingId,
      customerId,
      customerName,
      amountInr: amount,
      amountPaise,
      currency: 'INR',
      stage,
      ...(stage === 'request' ? { deposit, advance } : {}),
      mode,
      methodHint,
      status: 'created',
      createdAt: new Date().toISOString(),
    };
    await this.store.put('paymentOrders', orderId, order as unknown as Json);

    return {
      mode,
      gateway: 'Razorpay' as const,
      keyId: mode === 'razorpay' ? keyId : null,
      orderId,
      amountInr: amount,
      amountPaise,
      currency: 'INR' as const,
      bookingId,
      stage,
      deposit,
      advance,
      description: stage === 'request' ? `Deposit + advance · ${bookingId}` : stage === 'deposit' ? `Security deposit · ${bookingId}` : `Rental balance · ${bookingId}`,
      customer: {
        name: customerName,
        email: customer?.email ?? '',
        phone: customer?.phone ?? '',
      },
    };
  }

  /** Verifies Razorpay signature (when live/test Razorpay keys are active), updates booking state, and writes receipt + ledger entry. */
  async verifyAndRecord(
    customerId: string,
    bookingId: string,
    input: {
      orderId: string;
      razorpayPaymentId?: string;
      razorpaySignature?: string;
      method?: string;
    },
  ) {
    const row = await this.bookings.getBooking(bookingId);
    if (row.customerId !== customerId) throw new NotFoundException('Booking not found.');

    const stored = (await this.store.get('paymentOrders', input.orderId)) as PendingOrderRecord | null;
    if (!stored || stored.bookingId !== bookingId || stored.customerId !== customerId) {
      throw new BadRequestException('Payment order was not found for this booking. Please start the payment again.');
    }

    const { keySecret } = await this.credentials();
    const txnRef = (input.razorpayPaymentId ?? '').trim() || `TEST-${randomBytes(4).toString('hex').toUpperCase()}`;

    if (stored.mode === 'razorpay') {
      if (!keySecret) throw new BadRequestException('Razorpay secret key is not configured on the server.');
      if (!input.razorpayPaymentId || !input.razorpaySignature) {
        throw new BadRequestException('Missing Razorpay payment confirmation.');
      }
      const expected = createHmac('sha256', keySecret).update(`${input.orderId}|${input.razorpayPaymentId}`).digest('hex');
      if (!safeHexEqual(expected, input.razorpaySignature)) {
        throw new BadRequestException('Payment signature check failed. Please contact KeyGo if money was debited.');
      }
    }

    return this.finalizeOrderPayment(stored, txnRef, normaliseMethod(input.method ?? stored.methodHint));
  }

  /**
   * Finishes a payment. Test mode (no Razorpay keys): no money moved, so it only confirms the quotation and records
   * nothing as received; KeyGo collects at pickup. Real payment: the receipt and ledger line are written first (one
   * at a time, never twice for the same payment), then the booking is confirmed or marked paid. If that step fails
   * (car taken meanwhile…), the money stays recorded and staff are told to refund or rebook.
   */
  async finalizeOrderPayment(order: PendingOrderRecord, txnRef: string, method: PaymentMethod) {
    return this.bookings.underCarLock(() => this.finalizeOrderPaymentLocked(order, txnRef, method));
  }

  private async finalizeOrderPaymentLocked(order: PendingOrderRecord, txnRef: string, method: PaymentMethod) {
    if (order.mode === 'test') {
      const row = await this.bookings.getBooking(order.bookingId);
      let booking = bookingToApi(row);
      let waiting = false;
      if (row.status === 'QUOTED' || row.status === 'PENDING') {
        // No money moves in test mode: the request is saved and confirms once KeyGo has verified the documents
        if (!requestOf(row.details)) {
          const request: BookingRequest = {
            method: 'Test', ref: txnRef, amount: 0, deposit: order.deposit ?? 0, advance: order.advance ?? 0,
            paidAt: new Date().toISOString(), verified: true, verifiedBy: 'Test mode (no payment taken)',
          };
          booking = await this.bookings.setServerDetails(order.bookingId, { request }, { status: 'PENDING' });
          await this.prisma.vehicleHold.deleteMany({ where: { customerId: order.customerId, vehicleId: row.vehicleId } });
        }
        // Pending until KeyGo approves it (staff confirm; the customer is told then)
        waiting = true;
        await this.askStaffToConfirm(row, ' (test mode, no money taken)');
      }
      await this.store.put('paymentOrders', order.orderId, { ...order, status: 'paid' } as unknown as Json);
      this.realtime?.notifyStaff('bookings', 'vehicles', 'notifications');
      this.realtime?.notifyCustomer(order.customerId, 'bookings', 'notifications');
      return { booking, payment: undefined, testMode: true as const, waiting };
    }

    const recorded = await this.store.withLock(FINANCE_BOOK_KEY, () => this.recordReceivedPayment(order, txnRef, method));
    if (!recorded.fresh) return { booking: bookingToApi(await this.bookings.getBooking(order.bookingId)), payment: recorded.payment };
    const payment = recorded.payment;

    let savedBooking: Json;
    let waiting = false;
    try {
      const row = await this.bookings.getBooking(order.bookingId);
      savedBooking = bookingToApi(row);
      if ((row.status === 'QUOTED' || row.status === 'PENDING') && order.stage === 'request') {
        // Paid online: the payment is verified by Razorpay; the booking stays pending until staff confirm it
        const now = new Date().toISOString();
        const request: BookingRequest = {
          method: 'Razorpay', ref: txnRef, amount: order.amountInr, deposit: order.deposit ?? 0, advance: order.advance ?? 0,
          paidAt: now, verified: true, verifiedBy: 'Razorpay', verifiedAt: now, receipts: recorded.receipts,
        };
        savedBooking = await this.bookings.setServerDetails(order.bookingId, { request }, { status: 'PENDING' });
        await this.prisma.vehicleHold.deleteMany({ where: { customerId: order.customerId, vehicleId: row.vehicleId } });
        // Paid, but pending until KeyGo approves it (staff confirm; the customer is told then)
        waiting = true;
        await this.askStaffToConfirm(row, ` and paid ₹${order.amountInr.toLocaleString('en-IN')} online (Razorpay ${txnRef})`);
      } else if (row.status === 'QUOTED' || row.status === 'PENDING') {
        savedBooking = await this.bookings.confirmQuote(order.bookingId, { byCustomer: true, markPaid: true });
        if (order.stage === 'balance') savedBooking = await this.bookings.patchBooking(order.bookingId, { paymentStatus: 'Paid' });
      } else if (row.paymentStatus === 'UNPAID') {
        savedBooking = await this.bookings.patchBooking(order.bookingId, { paymentStatus: order.stage === 'deposit' ? 'Deposit paid' : 'Paid' });
      } else if (row.paymentStatus === 'DEPOSIT_PAID') {
        savedBooking = await this.bookings.patchBooking(order.bookingId, { paymentStatus: 'Paid' });
      }
    } catch (e) {
      const reason = (e as Error).message;
      this.log.error(`Payment ${payment.receiptNo} for ${order.bookingId} was received but the booking could not be updated: ${reason}`);
      await this.store.notify({
        type: 'alert',
        title: 'Payment received — booking not confirmed',
        message: `${order.customerName} paid ₹${order.amountInr.toLocaleString('en-IN')} for ${order.bookingId} (receipt ${payment.receiptNo}), but it could not be confirmed: ${reason} Refund or rebook the customer.`,
      });
      savedBooking = await this.bookings.setServerDetails(order.bookingId, { paymentIssue: { receiptNo: payment.receiptNo, reason, on: new Date().toISOString() } });
    }

    const amountLabel = `₹${order.amountInr.toLocaleString('en-IN')}`;
    const stageLabel = order.stage === 'request' ? 'deposit + advance' : order.stage === 'deposit' ? 'security deposit' : 'rental balance';
    await this.store.notify({
      type: 'booking',
      title: 'Online payment received',
      message: `${order.customerName} paid ${amountLabel} (${stageLabel}) for ${order.bookingId} · Ref ${txnRef}.`,
    });
    await this.store.notify({
      type: 'booking',
      customerId: order.customerId,
      title: 'Payment receipt',
      message: `We received ${amountLabel} for ${order.bookingId}. Receipt ${payment.receiptNo} · Ref ${txnRef}.`,
    });

    this.realtime?.notifyStaff('bookings', 'vehicles', 'records', 'notifications', 'settings');
    this.realtime?.notifyCustomer(order.customerId, 'bookings', 'notifications');
    this.realtime?.notifyAllCustomers('vehicles');

    return { booking: savedBooking, payment, waiting };
  }

  /**
   * Writes the receipt and ledger line for a real payment, once (called under the finance book lock). A booking
   * request is written as two receipts: the deposit (held, not income) and the advance (rental income), so the
   * deposit refund and the rent still due both come out right.
   */
  private async recordReceivedPayment(
    order: PendingOrderRecord,
    txnRef: string,
    method: PaymentMethod,
    gateway: 'Razorpay' | 'Manual' = 'Razorpay',
  ): Promise<{ payment: ServerPaymentRecord; receipts: string[]; fresh: boolean }> {
    const currentBook = await this.book();
    const existingPayment = (currentBook.payments ?? []).find((p) => p.txnRef === txnRef || (p.orderId && p.orderId === order.orderId && p.status === 'Received'));
    if (existingPayment) return { payment: existingPayment, receipts: [existingPayment.receiptNo], fresh: false };
    const row = await this.bookings.getBooking(order.bookingId);
    const savedBooking = bookingToApi(row);

    const { invoicePrefix } = await this.credentials();
    const date = todayIst();
    const parts: { stage: PaymentStage; amount: number; ref: string; note: string }[] =
      order.stage === 'request'
        ? [
            { stage: 'deposit' as const, amount: order.deposit ?? 0, ref: txnRef, note: ' (deposit)' },
            { stage: 'balance' as const, amount: order.advance ?? 0, ref: (order.deposit ?? 0) > 0 ? `${txnRef}-ADV` : txnRef, note: ' (advance)' },
          ].filter((p) => p.amount > 0)
        : [{ stage: order.stage, amount: order.amountInr, ref: txnRef, note: order.stage === 'deposit' ? ' (deposit)' : '' }];

    const payments: ServerPaymentRecord[] = [];
    const ledger: Json[] = [];
    parts.forEach((part, i) => {
      const ledgerId = `LED-${randomBytes(4).toString('hex').toUpperCase()}`;
      ledger.push({
        id: ledgerId,
        date,
        category: part.stage === 'deposit' ? 'Security deposit' : 'Rental income',
        direction: 'in',
        amount: part.amount,
        vehicleId: String(savedBooking.vehicleId ?? ''),
        reference: `${order.bookingId} · ${txnRef}${part.note}`,
        session: true,
      });
      payments.push({
        id: `PAY-${randomBytes(4).toString('hex').toUpperCase()}`,
        receiptNo: `${invoicePrefix}${String((currentBook.payments?.length ?? 0) + 1 + i).padStart(4, '0')}`,
        txnRef: part.ref,
        orderId: order.orderId,
        gateway,
        mode: order.mode,
        stage: part.stage,
        bookingId: order.bookingId,
        customerId: order.customerId,
        customerName: order.customerName,
        method,
        amount: part.amount,
        date,
        status: 'Received',
        ledgerRef: ledgerId,
        session: true,
      });
    });

    await this.store.saveSetting(
      FINANCE_BOOK_KEY,
      {
        ...currentBook,
        payments: [...payments.slice().reverse(), ...(currentBook.payments ?? [])],
        ledgerExtras: [...ledger.slice().reverse(), ...(currentBook.ledgerExtras ?? [])],
      },
      gateway === 'Manual' ? 'payment-verified' : 'payment-gateway',
    );
    await this.store.put('paymentOrders', order.orderId, { ...order, status: 'paid' } as unknown as Json);
    return { payment: payments[0], receipts: payments.map((p) => p.receiptNo), fresh: true };
  }

  // ---------------------------------------------------------------- booking request paid by UPI (staff check it)

  /** KeyGo's UPI details for a booking request: the amount, a UPI link that opens the customer's UPI app, and its QR code. */
  async upiDetails(customerId: string, bookingId: string) {
    const upi = await this.upiAccount();
    if (!upi) throw new BadRequestException('UPI payment is not set up yet. Please contact KeyGo.');
    const row = await this.bookings.getBooking(bookingId);
    if (row.customerId !== customerId) throw new NotFoundException('Booking not found.');
    const due = await this.amountDueFor(row);
    if (due.stage !== 'request' || due.amount <= 0) throw new BadRequestException('Nothing is due on this booking now.');
    const link = `upi://pay?pa=${encodeURIComponent(upi.upiId)}&pn=${encodeURIComponent(upi.name)}&am=${due.amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(`KeyGo ${bookingId}`)}`;
    const qr = await toDataURL(link, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
    return { upiId: upi.upiId, upiName: upi.name, amount: due.amount, deposit: due.deposit ?? 0, advance: due.advance ?? 0, link, qr };
  }

  /**
   * The customer paid the deposit and advance by UPI and sends the 12-digit transaction number. The booking becomes a
   * booking request; staff check the money reached KeyGo and press Verify payment (nothing is recorded in Billing yet).
   */
  async submitUpiRequest(customerId: string, bookingId: string, utrRaw: unknown) {
    return this.bookings.underCarLock(() => this.submitUpiRequestLocked(customerId, bookingId, utrRaw));
  }

  private async submitUpiRequestLocked(customerId: string, bookingId: string, utrRaw: unknown) {
    if (!(await this.upiAccount())) throw new BadRequestException('UPI payment is not set up yet. Please contact KeyGo.');
    const row = await this.bookings.getBooking(bookingId);
    if (row.customerId !== customerId) throw new NotFoundException('Booking not found.');
    if (row.status !== 'QUOTED' && row.status !== 'PENDING') throw new BadRequestException('This booking is not waiting for a payment.');
    if (requestOf(row.details)) throw new BadRequestException('You have already sent the payment details for this booking. KeyGo is checking them.');
    const utr = String(utrRaw ?? '').replace(/\s+/g, '');
    if (!/^\d{12}$/.test(utr)) throw new BadRequestException('Enter the 12-digit UPI transaction number (UTR / UPI Ref No.) shown in your UPI app after paying.');
    const { payments } = await this.book();
    const usedInBilling = (payments ?? []).some((p) => p.txnRef === utr || p.txnRef === `${utr}-ADV`);
    const usedOnRequest = await this.prisma.booking.count({ where: { id: { not: bookingId }, details: { path: ['request', 'ref'], equals: utr } } });
    if (usedInBilling || usedOnRequest) throw new BadRequestException('This transaction number was already used for another booking. Check the number in your UPI app.');
    await this.bookings.checkConfirmable(bookingId, { byCustomer: true, skipVerifiedDocuments: true });
    const due = await this.amountDueFor(row);
    if (due.stage !== 'request' || due.amount <= 0) throw new BadRequestException('Nothing is due on this booking now.');
    const request: BookingRequest = { method: 'UPI', ref: utr, amount: due.amount, deposit: due.deposit ?? 0, advance: due.advance ?? 0, paidAt: new Date().toISOString(), verified: false };
    const saved = await this.bookings.setServerDetails(bookingId, { request }, { status: 'PENDING' });
    await this.prisma.vehicleHold.deleteMany({ where: { customerId, vehicleId: row.vehicleId } });
    const amount = `₹${due.amount.toLocaleString('en-IN')}`;
    const time = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    await this.store.put('notifications', `NTF-REQ-${bookingId}`, {
      type: 'booking',
      title: 'Booking request: check payment and documents',
      message: `${String(row.customerName)} asked to book ${bookingId} and paid ${amount} by UPI (transaction ${utr}). Check the money reached KeyGo's account, verify their documents, then press Verify payment on their Documents page.`,
      time,
      unread: true,
    });
    this.tellKeyGo(bookingId, `Paid ${amount} by UPI (transaction ${utr}) — check it reached KeyGo's account.`);
    await this.store.notify({
      type: 'booking',
      customerId,
      title: 'Booking request sent',
      message: `We got your payment details for ${bookingId} (${amount}, UPI ${utr}). KeyGo will check your payment and documents, then confirm your booking.`,
    });
    this.realtime?.notifyStaff('bookings', 'notifications');
    this.realtime?.notifyCustomer(customerId, 'bookings', 'notifications');
    return saved;
  }

  /**
   * Staff checked that the UPI payment reached KeyGo: the deposit and advance are recorded in Billing and the booking
   * confirms. Refused, with nothing recorded, while the documents are not verified or the car is no longer free.
   */
  async verifyRequestPayment(bookingId: string, by: string) {
    return this.bookings.underCarLock(() => this.verifyRequestPaymentLocked(bookingId, by));
  }

  private async verifyRequestPaymentLocked(bookingId: string, by: string) {
    const row = await this.bookings.getBooking(bookingId);
    const request = requestOf(row.details);
    if ((row.status !== 'QUOTED' && row.status !== 'PENDING') || !request) throw new BadRequestException('This booking has no payment waiting to be verified.');
    if (request.verified) return { booking: await this.bookings.confirmQuote(bookingId, { markPaid: request.method !== 'Test' }), receipts: request.receipts ?? [] };
    // Documents verified, car still free, booking policies: checked before anything is recorded
    await this.bookings.checkConfirmable(bookingId);
    const order: PendingOrderRecord = {
      id: `upi-${bookingId}`,
      orderId: `upi-${bookingId}`,
      bookingId,
      customerId: row.customerId ?? '',
      customerName: String(row.customerName),
      amountInr: request.amount,
      amountPaise: request.amount * 100,
      currency: 'INR',
      stage: 'request',
      deposit: request.deposit,
      advance: request.advance,
      mode: 'manual',
      status: 'created',
      createdAt: new Date().toISOString(),
    };
    const recorded = await this.store.withLock(FINANCE_BOOK_KEY, () => this.recordReceivedPayment(order, request.ref, 'UPI', 'Manual'));
    const now = new Date().toISOString();
    await this.bookings.setServerDetails(bookingId, { request: { ...request, verified: true, verifiedBy: by, verifiedAt: now, receipts: recorded.receipts } });
    const booking = await this.bookings.confirmQuote(bookingId, { markPaid: true });
    if (row.customerId) {
      await this.store.notify({
        type: 'booking',
        customerId: row.customerId,
        title: 'Payment received',
        message: `We received ₹${request.amount.toLocaleString('en-IN')} for ${bookingId} (UPI ${request.ref}). Receipt${recorded.receipts.length > 1 ? 's' : ''} ${recorded.receipts.join(', ')}.`,
      });
    }
    this.realtime?.notifyStaff('bookings', 'vehicles', 'records', 'notifications', 'settings');
    if (row.customerId) this.realtime?.notifyCustomer(row.customerId, 'bookings', 'notifications');
    this.realtime?.notifyAllCustomers('vehicles');
    return { booking, receipts: recorded.receipts };
  }

  /** Issues a short-lived signed URL for Mobile `expo-web-browser` Razorpay Checkout. */
  async createCheckoutUrl(customerId: string, bookingId: string, returnUrl: string, apiOrigin: string, methodHint?: string) {
    const order = await this.createOrder(customerId, bookingId, methodHint);
    const token = await this.jwt.signAsync(
      {
        kind: 'rzp-checkout',
        orderId: order.orderId,
        bookingId,
        customerId,
        returnUrl,
      },
      { expiresIn: '20m' },
    );
    return {
      checkoutUrl: `${apiOrigin.replace(/\/$/, '')}/public/razorpay/checkout?token=${encodeURIComponent(token)}`,
      orderId: order.orderId,
      mode: order.mode,
    };
  }

  private async verifyCheckoutToken(token: string) {
    try {
      const payload = await this.jwt.verifyAsync<{ kind: string; orderId: string; bookingId: string; customerId: string; returnUrl: string }>(token);
      if (payload?.kind !== 'rzp-checkout' || !payload.orderId || !payload.bookingId || !payload.customerId) {
        throw new Error('bad token');
      }
      return payload;
    } catch {
      throw new BadRequestException('This checkout session expired. Return to the app and try again.');
    }
  }

  /** Standalone KeyGo-branded Razorpay Checkout HTML page opened on mobile devices via `WebBrowser.openAuthSessionAsync`. */
  async renderCheckoutHtml(token: string, apiOrigin: string): Promise<string> {
    const payload = await this.verifyCheckoutToken(token);
    const order = (await this.store.get('paymentOrders', payload.orderId)) as PendingOrderRecord | null;
    if (!order) throw new NotFoundException('Payment order not found.');
    const customer = await this.prisma.customer.findUnique({ where: { id: payload.customerId } });
    const { keyId } = await this.credentials();
    const completeUrl = `${apiOrigin.replace(/\/$/, '')}/public/razorpay/complete`;
    const cancelUrl = `${payload.returnUrl}${payload.returnUrl.includes('?') ? '&' : '?'}status=cancelled`;

    if (order.mode === 'test' || !keyId) {
      return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>KeyGo Payment</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#edf3ee;color:#111;margin:0;padding:24px;display:flex;justify-content:center}
.card{max-width:420px;width:100%;background:#fff;border-radius:16px;padding:24px;box-shadow:0 8px 30px rgba(0,0,0,.08)}
.btn{width:100%;padding:14px;border:none;border-radius:10px;background:#0c3b2e;color:#fff;font-size:15px;font-weight:700;cursor:pointer;margin-top:16px}
.ghost{display:block;text-align:center;margin-top:14px;color:#666;text-decoration:none;font-size:14px}
.err{color:#b42318;font-size:13px;margin-top:10px}
.tag{display:inline-block;background:#fef3c7;color:#92400e;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;margin-bottom:10px}</style></head>
<body><div class="card"><span class="tag">Razorpay Test Mode (no API keys set)</span><h2 style="margin:4px 0">Pay ₹${escapeHtml(order.amountInr.toLocaleString('en-IN'))}</h2>
<p style="color:#555;font-size:14px">Booking ${escapeHtml(order.bookingId)} · ${order.stage === 'request' ? 'Refundable deposit + advance' : order.stage === 'deposit' ? 'Refundable security deposit' : 'Rental balance'}</p>
<button id="payBtn" class="btn" type="button">Complete Test Payment</button><div id="err" class="err"></div>
<a class="ghost" href="${escapeHtml(cancelUrl)}">Cancel and go back</a></div>
<script>
document.getElementById('payBtn').onclick = async function() {
  this.disabled = true; this.textContent = 'Recording payment…';
  try {
    const r = await fetch(${JSON.stringify(completeUrl)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: ${JSON.stringify(token)} }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || 'Payment failed');
    window.location.replace(d.redirectUrl);
  } catch (e) {
    document.getElementById('err').textContent = e.message;
    this.disabled = false; this.textContent = 'Complete Test Payment';
  }
};
</script></body></html>`;
    }

    const rzpOptions = JSON.stringify({
      key: keyId,
      amount: order.amountPaise,
      currency: 'INR',
      name: 'KeyGo Car Rentals',
      description: order.stage === 'request' ? `Deposit + advance · ${order.bookingId}` : order.stage === 'deposit' ? `Security deposit · ${order.bookingId}` : `Rental balance · ${order.bookingId}`,
      order_id: order.orderId,
      prefill: {
        name: order.customerName,
        email: customer?.email ?? '',
        contact: customer?.phone ?? '',
      },
      theme: { color: '#0C3B2E' },
    });

    return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>KeyGo Razorpay Checkout</title>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#edf3ee;margin:0;padding:24px;text-align:center;color:#0c3b2e}
.box{max-width:400px;margin:40px auto;background:#fff;border-radius:16px;padding:24px;box-shadow:0 8px 30px rgba(0,0,0,.08)}</style></head>
<body><div class="box"><h3>Opening Razorpay Checkout…</h3><p id="msg" style="color:#555;font-size:14px">Do not close this window until payment finishes.</p></div>
<script>
const opts = ${rzpOptions};
opts.handler = async function(res) {
  document.getElementById('msg').textContent = 'Confirming payment with KeyGo…';
  try {
    const r = await fetch(${JSON.stringify(completeUrl)}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ${JSON.stringify(token)}, razorpay_payment_id: res.razorpay_payment_id || '', razorpay_signature: res.razorpay_signature || '' })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || 'Verification failed');
    window.location.replace(d.redirectUrl);
  } catch (e) {
    document.getElementById('msg').textContent = e.message;
  }
};
opts.modal = { ondismiss: function() { window.location.href = ${JSON.stringify(cancelUrl)}; } };
try { new Razorpay(opts).open(); } catch (e) { document.getElementById('msg').textContent = 'Could not load Razorpay. ' + e.message; }
</script></body></html>`;
  }

  async completeHostedCheckout(body: { token?: string; razorpay_payment_id?: string; razorpay_signature?: string }) {
    const payload = await this.verifyCheckoutToken(body.token ?? '');
    const result = await this.verifyAndRecord(payload.customerId, payload.bookingId, {
      orderId: payload.orderId,
      razorpayPaymentId: body.razorpay_payment_id,
      razorpaySignature: body.razorpay_signature,
    });
    const sep = payload.returnUrl.includes('?') ? '&' : '?';
    const txnRef = result.payment?.txnRef ?? 'TEST';
    return {
      ok: true,
      bookingId: payload.bookingId,
      txnRef,
      receiptNo: result.payment?.receiptNo,
      redirectUrl: `${payload.returnUrl}${sep}status=success&bookingId=${encodeURIComponent(payload.bookingId)}&txnRef=${encodeURIComponent(txnRef)}`,
    };
  }

  /** Server-to-server Razorpay webhook (`payment.captured` or `order.paid`), verified with `RAZORPAY_WEBHOOK_SECRET`. */
  async handleWebhook(signatureHeader: string | undefined, body: Json, rawBody?: Buffer) {
    const { webhookSecret } = await this.credentials();
    if (!webhookSecret) throw new BadRequestException('RAZORPAY_WEBHOOK_SECRET is not set.');
    const raw = rawBody ? rawBody.toString('utf8') : JSON.stringify(body);
    const expected = createHmac('sha256', webhookSecret).update(raw).digest('hex');
    if (!signatureHeader || !safeHexEqual(expected, signatureHeader)) {
      throw new BadRequestException('Invalid Razorpay webhook signature.');
    }
    const event = String(body.event ?? '');
    if (event !== 'payment.captured' && event !== 'order.paid') return { received: true, ignored: event };
    const entity = (body.payload as Json | undefined)?.payment && ((body.payload as Json).payment as Json).entity ? (((body.payload as Json).payment as Json).entity as Json) : undefined;
    const orderId = typeof entity?.order_id === 'string' ? entity.order_id : '';
    const paymentId = typeof entity?.id === 'string' ? entity.id : '';
    if (!orderId || !paymentId) return { received: true, ignored: 'missing order or payment id' };
    const stored = (await this.store.get('paymentOrders', orderId)) as PendingOrderRecord | null;
    if (!stored) return { received: true, ignored: 'unknown order' };
    await this.finalizeOrderPayment(stored, paymentId, normaliseMethod(typeof entity?.method === 'string' ? entity.method : undefined));
    return { received: true };
  }
}
