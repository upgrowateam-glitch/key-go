import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CheckCircle2, ShieldCheck } from 'lucide-react-native';
import { useApp } from '../../../context/AppContext';
import { Badge, Button, Card, ChipGroup, EmptyState, FormScope, PageHeader, Screen, Section, SimulatedNote } from '../../../components/kit';
import { amountDue } from '../../../lib/payments';
import { formatINR } from '../../../lib/format';
import { useThemeColors } from '../../../theme';

const METHODS = ['UPI', 'Card', 'Net banking', 'Wallet'] as const;

export default function PaymentScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookingId = decodeURIComponent(id ?? '');
  const { bookings, currentCustomerId, payBookingOnline, paymentGateway, showToast } = useApp();
  const booking = bookings.find((b) => b.id === bookingId && b.customerId === currentCustomerId);

  const [method, setMethod] = useState<(typeof METHODS)[number]>('UPI');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!booking) {
    return (
      <Screen>
        <PageHeader title="Payment" back />
        <EmptyState title="We couldn't find this booking" />
      </Screen>
    );
  }

  const due = amountDue(booking);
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
          eyebrow="Online payment"
          title={`Pay ${formatINR(due)}`}
          subtitle={`${booking.paymentStatus === 'Unpaid' ? 'Refundable security deposit' : 'Rental balance'} · Booking ${booking.id}`}
          back
          actions={<Badge label={liveRazorpay ? 'Razorpay Checkout' : 'Test mode'} tone={liveRazorpay ? 'success' : 'warning'} />}
        />
        <Section title="Preferred payment method">
          <ChipGroup options={METHODS} value={method} onChange={setMethod} />
        </Section>
        <Card style={{ marginTop: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <ShieldCheck size={16} color={colors.primaryText} />
            <Text style={{ color: colors.txt, fontSize: 13.5, fontWeight: '700' }}>
              {liveRazorpay ? 'Secured by Razorpay (UPI, Cards, NetBanking & Wallets)' : 'Server Test Mode — creates a real payment receipt'}
            </Text>
          </View>
          <Text style={{ color: colors.muted, fontSize: 12.5, marginBottom: 14 }}>
            {liveRazorpay
              ? 'You will complete payment inside Razorpay Checkout and receive an instant receipt.'
              : 'Razorpay API keys are not set on the server yet, so confirming records a test transaction and receipt.'}
          </Text>
          {error ? <Text style={{ color: colors.danger, fontSize: 13, fontWeight: '600', marginBottom: 10 }}>{error}</Text> : null}
          <Button label={busy ? 'Opening checkout…' : `Pay ${formatINR(due)}`} size="lg" fullWidth disabled={busy} onPress={() => void pay()} />
        </Card>
        {!liveRazorpay ? <SimulatedNote>Test Mode active until Razorpay Key ID &amp; Secret are saved in Admin Settings.</SimulatedNote> : null}
      </Screen>
    </FormScope>
  );
}
