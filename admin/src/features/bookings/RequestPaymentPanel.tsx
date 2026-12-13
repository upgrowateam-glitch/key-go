import { useRouter } from '@/shims/expo-router';
import { BadgeCheck, CalendarCheck, IndianRupee, TriangleAlert } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Badge, Button, Card, ConfirmDialog, KeyValueGrid } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { formatDate, formatINR } from '../../lib/format';
import { useThemeColors } from '../../theme';
import type { Booking, Customer } from '../../types';

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');

/**
 * Bottom of a customer's Documents page: their booking requests and what they paid. Staff check a UPI payment reached
 * KeyGo's account and press Verify payment: the deposit and advance go into Billing and the booking confirms by itself.
 */
export function RequestPaymentPanel({ customer }: { customer: Customer }) {
  const colors = useThemeColors();
  const router = useRouter();
  const { bookings, verifyRequestPayment, confirmBooking } = useApp();
  const [checking, setChecking] = useState<Booking | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const requests = bookings.filter((b) => b.customerId === customer.id && (b.status === 'Quoted' || b.status === 'Pending') && b.request);
  if (!requests.length) {
    return <Text style={{ color: colors.muted, fontSize: 13 }}>No booking request is waiting. When this customer books and pays in the app, the payment to check appears here.</Text>;
  }
  const docsReady = customer.kycStatus === 'Verified';

  const run = async (b: Booking, action: () => Promise<unknown>) => {
    setBusy(b.id);
    await action();
    setBusy(null);
  };

  return (
    <View style={{ gap: 12 }}>
      {!docsReady ? (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <TriangleAlert size={16} color={colors.warmText} />
          <Text style={{ color: colors.warmText, fontSize: 13, fontWeight: '600', flex: 1 }}>Verify the documents above first. The booking can only be confirmed once they are verified.</Text>
        </View>
      ) : null}
      {requests.map((b) => {
        const r = b.request!;
        return (
          <Card key={b.id} style={{ gap: 10, marginTop: 0 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <Text style={{ color: colors.primaryText, fontWeight: '800', fontSize: 15 }} accessibilityRole="link" onPress={() => router.push(`/bookings/${encodeURIComponent(b.id)}` as any)}>
                {b.id}
              </Text>
              <Text style={{ color: colors.txt, fontSize: 13, flex: 1 }}>
                {b.vehicleName} · {formatDate(b.pickupDate, false)} – {formatDate(b.returnDate, false)}
              </Text>
              {r.verified ? (
                <Badge label={r.method === 'Razorpay' ? 'Paid online ✓' : r.method === 'Test' ? 'No payment (test mode)' : 'Payment verified ✓'} tone="success" icon={(c) => <BadgeCheck size={11} color={c} />} />
              ) : (
                <Badge label="Payment to check" tone="warning" icon={(c) => <IndianRupee size={11} color={c} />} />
              )}
            </View>
            <KeyValueGrid
              items={[
                { label: 'Security deposit', value: formatINR(r.deposit) },
                { label: 'Advance', value: formatINR(r.advance) },
                { label: 'Paid', value: r.method === 'Test' ? '₹0 (test mode)' : formatINR(r.amount) },
                { label: 'Paid by', value: r.method === 'UPI' ? `UPI · ref ${r.ref}` : r.method === 'Razorpay' ? `Razorpay · ${r.ref}` : 'Test mode' },
                { label: 'Paid on', value: when(r.paidAt) },
                { label: 'Trip total', value: `${formatINR(b.totalAmount)} (rest at pickup: ${formatINR(Math.max(0, b.totalAmount - r.advance))})` },
              ]}
            />
            {r.verified ? (
              <View style={{ gap: 8 }}>
                <Text style={{ color: colors.muted, fontSize: 12 }}>
                  {r.method === 'Test' ? 'No money was taken (online payment is not set up).' : `Payment verified${r.verifiedBy ? ` by ${r.verifiedBy}` : ''}.`} The booking confirms by itself once the documents are verified.
                </Text>
                <View style={{ flexDirection: 'row' }}>
                  <Button label={busy === b.id ? 'Confirming…' : 'Confirm booking'} size="sm" disabled={busy === b.id} icon={(c) => <CalendarCheck size={14} color={c} />} onPress={() => run(b, () => confirmBooking(b.id))} />
                </View>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                <Text style={{ color: colors.muted, fontSize: 12 }}>
                  Open KeyGo's bank or UPI app and check that {formatINR(r.amount)} with UPI reference {r.ref} has arrived. Only then press Verify payment: it is recorded in Billing and the booking confirms.
                </Text>
                <View style={{ flexDirection: 'row' }}>
                  <Button
                    label={busy === b.id ? 'Verifying…' : 'Verify payment'}
                    size="sm"
                    disabled={busy === b.id}
                    icon={(c) => <BadgeCheck size={14} color={c} />}
                    onPress={() => setChecking(b)}
                  />
                </View>
              </View>
            )}
          </Card>
        );
      })}
      <ConfirmDialog
        visible={checking !== null}
        title={`Verify payment for ${checking?.id ?? ''}?`}
        message={
          checking?.request
            ? `Only continue if ${formatINR(checking.request.amount)} with UPI reference ${checking.request.ref} has reached KeyGo's account. It will be recorded in Billing (deposit ${formatINR(checking.request.deposit)} + advance ${formatINR(checking.request.advance)}) and the booking will be confirmed.`
            : undefined
        }
        confirmLabel="Yes, the money arrived"
        onConfirm={() => {
          const b = checking;
          setChecking(null);
          if (b) void run(b, () => verifyRequestPayment(b.id));
        }}
        onCancel={() => setChecking(null)}
      />
    </View>
  );
}
