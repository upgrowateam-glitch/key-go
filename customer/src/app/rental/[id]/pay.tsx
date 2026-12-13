import React, { useEffect, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CheckCircle2, ShieldCheck } from 'lucide-react-native';
import { useApp } from '../../../context/AppContext';
import { Badge, Button, Card, ChipGroup, EmptyState, FormScope, PageHeader, Screen, Section } from '../../../components/kit';
import { amountDue } from '../../../lib/payments';
import { RequestPayment, utrError } from '../../../components/booking/RequestPayment';
import { HoldBanner } from '../../../components/booking/HoldBanner';
import { acquireHold, refreshHold, releaseHold, useHoldSecondsLeft, type CarHold } from '../../../lib/holds';
import { formatINR } from '../../../lib/format';
import { useThemeColors } from '../../../theme';

const METHODS = ['UPI', 'Card', 'Net banking', 'Wallet'] as const;

export default function PaymentScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookingId = decodeURIComponent(id ?? '');
  const { bookings, currentCustomerId, payBookingOnline, paymentGateway, showToast, sendUpiPayment } = useApp();
  const booking = bookings.find((b) => b.id === bookingId && b.customerId === currentCustomerId);

  const [method, setMethod] = useState<(typeof METHODS)[number]>('UPI');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [utr, setUtr] = useState('');
  const [tried, setTried] = useState(false);

  // Paying for a quote: this exact car is kept for the customer while they pay (released when they leave)
  const needsHold = !!booking && (booking.status === 'Quoted' || booking.status === 'Pending') && !booking.request;
  const [hold, setHold] = useState<CarHold | null>(null);
  const [holdError, setHoldError] = useState('');
  const secondsLeft = useHoldSecondsLeft(hold);
  useEffect(() => {
    if (!needsHold || !booking) return;
    let live = true;
    let mine: CarHold | null = null;
    acquireHold({ vehicleId: booking.vehicleId, pickupDate: booking.pickupDate, pickupTime: booking.pickupTime, returnDate: booking.returnDate, returnTime: booking.returnTime, exact: true })
      .then((h) => {
        mine = h;
        if (live) setHold(h);
        else releaseHold(h.id);
      })
      .catch((e) => live && setHoldError((e as Error).message));
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && mine && Date.parse(mine.expiresAt) > Date.now())
        refreshHold(mine.id)
          .then((h) => {
            mine = h;
            if (live) setHold(h);
          })
          .catch(() => undefined);
    });
    return () => {
      live = false;
      sub.remove();
      if (mine) releaseHold(mine.id);
    };
  }, [needsHold, bookingId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!booking) {
    return (
      <Screen>
        <PageHeader title="Payment" back />
        <EmptyState title="We couldn't find this booking" />
      </Screen>
    );
  }

  const due = amountDue(booking);
  // A quote not yet requested: pay the deposit and the advance; KeyGo checks it and confirms
  if ((booking.status === 'Quoted' || booking.status === 'Pending') && !booking.request) {
    const advance = booking.advanceAmount ?? 0;
    const percent = booking.totalAmount ? Math.round((advance / booking.totalAmount) * 100) : 0;
    const send = async () => {
      setTried(true);
      if (paymentGateway.mode === 'upi' && utrError(utr)) return;
      setBusy(true);
      setError('');
      try {
        if (paymentGateway.mode === 'upi') await sendUpiPayment(booking.id, utr.replace(/\s+/g, ''));
        else {
          const res = await payBookingOnline(booking.id, method);
          if (res.cancelled) {
            showToast('Payment cancelled');
            return;
          }
        }
        showToast('Your booking is pending approval. We will notify you once your booking is approved.');
        router.back();
      } catch (e) {
        setError((e as Error).message || 'Could not send the booking request.');
      } finally {
        setBusy(false);
      }
    };
    return (
      <FormScope onSubmit={() => void send()} allowEnterAnywhere>
        <Screen maxWidth={640}>
          <PageHeader eyebrow="Confirm booking" title={`Pay ${formatINR(due)}`} subtitle={`Deposit + advance · Booking ${booking.id}`} back />
          {hold && secondsLeft !== null ? <HoldBanner secondsLeft={secondsLeft} carName={booking.vehicleName} /> : null}
          {holdError ? <Text style={{ color: colors.danger, fontSize: 13, fontWeight: '600', marginBottom: 10 }}>{holdError}</Text> : null}
          <RequestPayment bookingId={booking.id} deposit={booking.depositAmount} advance={advance} advancePercent={percent} total={booking.totalAmount} utr={utr} onUtr={setUtr} showErrors={tried} />
          {paymentGateway.mode === 'razorpay' ? (
            <Section title="Preferred payment method">
              <ChipGroup options={METHODS} value={method} onChange={setMethod} />
            </Section>
          ) : null}
          {error ? <Text style={{ color: colors.danger, fontSize: 13, fontWeight: '600', marginTop: 10 }}>{error}</Text> : null}
          <View style={{ marginTop: 14 }}>
            <Button
              label={busy ? 'Sending…' : paymentGateway.mode === 'upi' ? 'I have paid · Send request' : paymentGateway.mode === 'razorpay' ? `Pay ${formatINR(due)}` : 'Send booking request'}
              size="lg"
              fullWidth
              disabled={busy}
              onPress={() => void send()}
            />
          </View>
        </Screen>
      </FormScope>
    );
  }
  if (booking.request && (booking.status === 'Quoted' || booking.status === 'Pending')) {
    return (
      <Screen>
        <PageHeader title="Payment" subtitle={`Booking ${booking.id}`} back />
        <EmptyState title="Pending approval" message="Your booking is pending approval. We will notify you once your booking is approved." icon={(c) => <CheckCircle2 size={22} color={c} />} />
      </Screen>
    );
  }
  if (due === 0) {
    return (
      <Screen>
        <PageHeader title="Payment" subtitle={`Booking ${booking.id}`} back />
        <EmptyState title="Nothing to pay" message="This booking has no payment due." icon={(c) => <CheckCircle2 size={22} color={c} />} />
      </Screen>
    );
  }

  const pay = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await payBookingOnline(booking.id, method);
      if (res.cancelled) {
        showToast('Payment cancelled');
        return;
      }
      showToast(
        res.mode === 'razorpay'
          ? `Payment of ${formatINR(due)} received${res.payment ? ` · Receipt ${res.payment.receiptNo ?? res.payment.txnRef}` : ''}`
          : `Test payment of ${formatINR(due)} recorded${res.payment ? ` · Receipt ${res.payment.receiptNo ?? res.payment.txnRef}` : ''}`,
      );
      router.back();
    } catch (e) {
      setError((e as Error).message || 'Payment could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const liveRazorpay = paymentGateway.mode === 'razorpay';

  return (
    <FormScope onSubmit={() => void pay()} allowEnterAnywhere>
      <Screen maxWidth={640}>
        <PageHeader
          eyebrow={liveRazorpay ? 'Online payment' : 'Payment'}
          title={`${liveRazorpay ? 'Pay' : 'Due'} ${formatINR(due)}`}
          subtitle={`${booking.paymentStatus === 'Unpaid' ? 'Refundable security deposit' : 'Rental balance'} · Booking ${booking.id}`}
          back
          actions={<Badge label={liveRazorpay ? 'Razorpay Checkout' : 'Pay at counter'} tone={liveRazorpay ? 'success' : 'warning'} />}
        />
        {liveRazorpay ? (
          <Section title="Preferred payment method">
            <ChipGroup options={METHODS} value={method} onChange={setMethod} />
          </Section>
        ) : null}
        <Card style={{ marginTop: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <ShieldCheck size={16} color={colors.primaryText} />
            <Text style={{ color: colors.txt, fontSize: 13.5, fontWeight: '700' }}>
              {liveRazorpay ? 'Secured by Razorpay (UPI, Cards, NetBanking & Wallets)' : 'Online payment is not switched on yet'}
            </Text>
          </View>
          <Text style={{ color: colors.muted, fontSize: 12.5, marginBottom: 14 }}>
            {liveRazorpay
              ? 'You will complete payment inside Razorpay Checkout and receive an instant receipt.'
              : 'Please pay at the KeyGo counter (cash, UPI or card). KeyGo gives you a receipt, and it appears here under your payments.'}
          </Text>
          {error ? <Text style={{ color: colors.danger, fontSize: 13, fontWeight: '600', marginBottom: 10 }}>{error}</Text> : null}
          {liveRazorpay ? <Button label={busy ? 'Opening checkout…' : `Pay ${formatINR(due)}`} size="lg" fullWidth disabled={busy} onPress={() => void pay()} /> : null}
        </Card>
      </Screen>
    </FormScope>
  );
}
