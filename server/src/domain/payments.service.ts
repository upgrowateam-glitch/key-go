import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { todayIst } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { BookingsService, DOCS_AWAITING_CUSTOMER } from './bookings.service';
import { bookingToApi, type Json } from './mappers';
import { StoreService } from './store.service';
import { FINANCE_BOOK_KEY } from './finance-book';

export type PaymentMethod = 'UPI' | 'Card' | 'Bank transfer' | 'Cash';
export type PaymentStage = 'deposit' | 'balance';

export interface ServerPaymentRecord {
  id: string;
  receiptNo: string;
  txnRef: string;
  orderId?: string;
  gateway?: 'Razorpay' | 'Manual';
  mode?: 'razorpay' | 'test';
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
  stage: PaymentStage;
  mode: 'razorpay' | 'test';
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
  ) {}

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

  /** Never leaks secret keys; tells clients whether Razorpay keys are configured or test mode is active. */
  async publicConfig() {
    const { keyId, keySecret } = await this.credentials();
    const enabled = Boolean(keyId && keySecret);
    return { gateway: 'Razorpay' as const, mode: enabled ? ('razorpay' as const) : ('test' as const), keyId: enabled ? keyId : null };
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

  private amountDueFor(row: Awaited<ReturnType<BookingsService['getBooking']>>): { amount: number; stage: PaymentStage } {
    if (row.status === 'CANCELLED' || row.status === 'COMPLETED') return { amount: 0, stage: 'balance' };
    const api = bookingToApi(row);
    const deposit = Number(api.depositAmount) || 0;
    const total = Number(api.totalAmount) || 0;
    if (row.paymentStatus === 'UNPAID') {
      return deposit > 0 ? { amount: Math.round(deposit), stage: 'deposit' } : { amount: Math.round(total), stage: 'balance' };
    }
    if (row.paymentStatus === 'DEPOSIT_PAID') {
      return { amount: Math.round(total), stage: 'balance' };
    }
    return { amount: 0, stage: 'balance' };
  }

  /** One staff notification per booking: a customer's booking request waits for their documents to be verified. */
  private async askStaffToVerify(row: { id: string; customerName: unknown; customerId: string | null }) {
    const id = `NTF-DOCS-${row.id}`;
    if (await this.store.get('notifications', id)) return;
    const time = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    await this.store.put('notifications', id, {
      type: 'booking',
      title: 'Booking request: verify documents',
      message: `${String(row.customerName)} asked to book ${row.id}. Verify their documents (Customers → Documents), then confirm it in Quotations.`,
      time,
      unread: true,
    });
    this.realtime?.notifyStaff('notifications');
  }

  /** Creates a Razorpay order (or test order when keys are unset) and stores its authoritative INR amount on the server. */
  async createOrder(customerId: string, bookingId: string, methodHint?: string) {
    const row = await this.bookings.getBooking(bookingId);
    if (row.customerId !== customerId) throw new NotFoundException('Booking not found.');
    const { amount, stage } = this.amountDueFor(row);
    if (amount <= 0) throw new BadRequestException('Nothing is due on this booking.');
    const live = !!(await this.publicConfig()).keyId;
    // Never take money for a booking that cannot be confirmed (car taken, quote expired, documents, policies)
    if (row.status === 'QUOTED' || row.status === 'PENDING') {
      try {
        await this.bookings.checkConfirmable(bookingId, { byCustomer: true });
      } catch (e) {
        // Waiting for document checks: tell staff once per booking (pressing again does not repeat it)
        if ((e as Error).message === DOCS_AWAITING_CUSTOMER) await this.askStaffToVerify(row);
        throw e;
      }
    }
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
      description: stage === 'deposit' ? `Security deposit · ${bookingId}` : `Rental balance · ${bookingId}`,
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
    if (order.mode === 'test') {
      const row = await this.bookings.getBooking(order.bookingId);
      const booking =
        row.status === 'QUOTED' || row.status === 'PENDING'
          ? await this.bookings.confirmQuote(order.bookingId, { byCustomer: true, markPaid: false })
          : bookingToApi(row);
      await this.store.put('paymentOrders', order.orderId, { ...order, status: 'paid' } as unknown as Json);
      this.realtime?.notifyStaff('bookings', 'vehicles', 'notifications');
      this.realtime?.notifyCustomer(order.customerId, 'bookings', 'notifications');
      return { booking, payment: undefined, testMode: true as const };
    }

    const recorded = await this.store.withLock(FINANCE_BOOK_KEY, () => this.recordReceivedPayment(order, txnRef, method));
    if (!recorded.fresh) return { booking: bookingToApi(await this.bookings.getBooking(order.bookingId)), payment: recorded.payment };
    const payment = recorded.payment;

    let savedBooking: Json;
    try {
      const row = await this.bookings.getBooking(order.bookingId);
      savedBooking = bookingToApi(row);
      if (row.status === 'QUOTED' || row.status === 'PENDING') {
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
    const stageLabel = order.stage === 'deposit' ? 'security deposit' : 'rental balance';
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

    return { booking: savedBooking, payment };
  }

  /** Writes the receipt and ledger line for a real payment, once (called under the finance book lock). */
  private async recordReceivedPayment(order: PendingOrderRecord, txnRef: string, method: PaymentMethod): Promise<{ payment: ServerPaymentRecord; fresh: boolean }> {
    const currentBook = await this.book();
    const existingPayment = (currentBook.payments ?? []).find((p) => p.txnRef === txnRef || (p.orderId && p.orderId === order.orderId && p.status === 'Received'));
    if (existingPayment) return { payment: existingPayment, fresh: false };
    const row = await this.bookings.getBooking(order.bookingId);
    const savedBooking = bookingToApi(row);

    const { invoicePrefix } = await this.credentials();
    const date = todayIst();
    const seq = String((currentBook.payments?.length ?? 0) + 1).padStart(4, '0');
    const paymentId = `PAY-${randomBytes(4).toString('hex').toUpperCase()}`;
    const ledgerId = `LED-${randomBytes(4).toString('hex').toUpperCase()}`;

    const ledgerCategory = order.stage === 'deposit' ? 'Security deposit' : 'Rental income';
    const ledgerEntry: Json = {
      id: ledgerId,
      date,
      category: ledgerCategory,
      direction: 'in',
      amount: order.amountInr,
      vehicleId: String(savedBooking.vehicleId ?? ''),
      reference: `${order.bookingId} · ${txnRef}${order.stage === 'deposit' ? ' (deposit)' : ''}`,
      session: true,
    };

    const payment: ServerPaymentRecord = {
      id: paymentId,
      receiptNo: `${invoicePrefix}${seq}`,
      txnRef,
      orderId: order.orderId,
      gateway: 'Razorpay',
      mode: order.mode,
      stage: order.stage,
      bookingId: order.bookingId,
      customerId: order.customerId,
      customerName: order.customerName,
      method,
      amount: order.amountInr,
      date,
      status: 'Received',
      ledgerRef: ledgerId,
      session: true,
    };

    await this.store.saveSetting(
      FINANCE_BOOK_KEY,
      {
        ...currentBook,
        payments: [payment, ...(currentBook.payments ?? [])],
        ledgerExtras: [ledgerEntry, ...(currentBook.ledgerExtras ?? [])],
      },
      'payment-gateway',
    );
    await this.store.put('paymentOrders', order.orderId, { ...order, status: 'paid' } as unknown as Json);
    return { payment, fresh: true };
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
<p style="color:#555;font-size:14px">Booking ${escapeHtml(order.bookingId)} · ${order.stage === 'deposit' ? 'Refundable security deposit' : 'Rental balance'}</p>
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
      description: order.stage === 'deposit' ? `Security deposit · ${order.bookingId}` : `Rental balance · ${order.bookingId}`,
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
