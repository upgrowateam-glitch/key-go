import React, { useEffect, useState } from 'react';
import { Image, Linking, StyleSheet, Text, View } from 'react-native';
import { ShieldCheck, Smartphone } from 'lucide-react-native';
import { useApp } from '../../context/AppContext';
import { api } from '../../lib/api';
import { formatINR } from '../../lib/format';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { Button, Card, Divider, Field } from '../kit';

/** KeyGo's UPI details for a booking request, from the server (the amount there is the one to pay). */
interface UpiDetails {
  upiId: string;
  upiName: string;
  amount: number;
  deposit: number;
  advance: number;
  link: string;
  qr: string;
}

/** The 12-digit UPI transaction number (UTR / UPI Ref No.) the customer types after paying. */
export const utrError = (utr: string) => (/^\d{12}$/.test(utr.replace(/\s+/g, '')) ? undefined : 'Enter the 12-digit UPI transaction number from your UPI app');

/**
 * What a customer pays to request a booking: the refundable deposit plus the advance (a share of the trip total),
 * the rest of the rent at pickup. With UPI (until Razorpay is switched on) it shows KeyGo's UPI QR code and asks for
 * the transaction number; KeyGo checks the payment and documents, then confirms.
 */
export function RequestPayment({
  bookingId,
  deposit,
  advance,
  advancePercent,
  total,
  utr,
  onUtr,
  showErrors,
}: {
  bookingId: string;
  deposit: number;
  advance: number;
  advancePercent: number;
  total: number;
  utr: string;
  onUtr: (v: string) => void;
  showErrors?: boolean;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { paymentGateway, resolveBookingId, showToast } = useApp();
  const mode = paymentGateway.mode;
  const [upi, setUpi] = useState<UpiDetails | null>(null);
  const [upiError, setUpiError] = useState('');

  // The UPI amount comes from the server; a booking made a moment ago may still be getting its ID, so try a few times
  useEffect(() => {
    if (mode !== 'upi') return;
    let live = true;
    let tries = 0;
    const load = () => {
      api<UpiDetails>(`/me/bookings/${encodeURIComponent(resolveBookingId(bookingId))}/payment/upi`)
        .then((d) => {
          if (live) {
            setUpi(d);
            setUpiError('');
          }
        })
        .catch((e: Error) => {
          if (!live) return;
          if (++tries < 6) setTimeout(load, 1500);
          else setUpiError(e.message);
        });
    };
    load();
    return () => {
      live = false;
    };
  }, [mode, bookingId]); // eslint-disable-line react-hooks/exhaustive-deps

  const dep = upi?.deposit ?? deposit;
  const adv = upi?.advance ?? advance;
  const payNow = upi?.amount ?? dep + adv;

  const openUpiApp = async () => {
    if (!upi) return;
    try {
      await Linking.openURL(upi.link);
    } catch {
      showToast('No UPI app found here. Scan the QR code with your phone instead.');
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <Card>
        <Line label="Security deposit (refundable, returned within 48 hours of drop-off)" value={formatINR(dep)} />
        <Line label={`Advance (${advancePercent}% of the trip total ${formatINR(total)})`} value={formatINR(adv)} />
        <Divider />
        <Line label="Pay now" value={formatINR(payNow)} strong />
        <Line label="Rest of the rent, paid at pickup" value={formatINR(Math.max(0, total - adv))} />
        <View style={styles.note}>
          <ShieldCheck size={16} color={colors.primaryText} />
          <Text style={[styles.muted, { flex: 1 }]}>The advance is part of your trip total, so you pay less at pickup. The deposit comes back after the trip, less any fuel, damage or fines.</Text>
        </View>
      </Card>

      {mode === 'upi' ? (
        <Card>
          <Text style={styles.title}>Pay {formatINR(payNow)} to KeyGo by UPI</Text>
          {upi ? (
            <View style={{ alignItems: 'center', gap: 8, marginTop: 10 }}>
              <Image source={{ uri: upi.qr }} style={styles.qr} accessibilityLabel={`UPI QR code to pay ${formatINR(upi.amount)} to ${upi.upiName}`} />
              <Text style={styles.muted}>Scan with any UPI app (GPay, PhonePe, Paytm, BHIM)</Text>
              <Text style={styles.upiId} selectable>
                {upi.upiId}
              </Text>
              <Text style={styles.muted}>{upi.upiName}</Text>
              <Button label="Open UPI app" variant="outline" icon={(c) => <Smartphone size={16} color={c} />} onPress={() => void openUpiApp()} />
            </View>
          ) : (
            <Text style={[styles.muted, { marginTop: 8 }]}>{upiError || 'Loading KeyGo’s UPI details…'}</Text>
          )}
          <View style={{ height: 14 }} />
          <Field
            label="UPI transaction number *"
            value={utr}
            onChangeText={(v) => onUtr(v.replace(/[^\d\s]/g, '').slice(0, 16))}
            keyboardType="number-pad"
            placeholder="12 digits, e.g. 412345678901"
            hint="After paying, your UPI app shows it as UPI Ref No., UTR or Transaction ID."
            error={showErrors ? utrError(utr) : undefined}
          />
          <Text style={styles.muted}>Pay exactly {formatINR(payNow)}. KeyGo checks your payment and documents, then confirms your booking and lets you know.</Text>
        </Card>
      ) : mode === 'razorpay' ? (
        <Text style={styles.muted}>You pay securely in Razorpay Checkout (UPI, cards, net banking or wallets) and get a receipt.</Text>
      ) : (
        <Text style={styles.muted}>Online payment is not switched on yet: no money is taken now. KeyGo checks your documents and confirms your booking; you pay at the counter.</Text>
      )}
    </View>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.strong]}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.strong]}>{value}</Text>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    title: { color: colors.txt, fontSize: 16, fontWeight: '800' },
    muted: { color: colors.muted, fontSize: 13, lineHeight: 18 },
    line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 5 },
    lineLabel: { color: colors.muted, fontSize: 13, flexShrink: 1 },
    lineValue: { color: colors.txt, fontSize: 13, fontWeight: '600' },
    strong: { color: colors.txt, fontSize: 16, fontWeight: '800' },
    note: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', marginTop: 10, padding: 10, borderRadius: 10, backgroundColor: colors.primarySoft },
    qr: { width: 220, height: 220, borderRadius: 8, backgroundColor: '#FFFFFF' },
    upiId: { color: colors.txt, fontSize: 16, fontWeight: '800', marginTop: 4 },
  });
