import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bell, CheckCircle2, Clock, CreditCard, Landmark, MapPin, QrCode, ShieldCheck, Smartphone, Wallet } from 'lucide-react-native';
import { DateField } from '../../components/ui/DateField';
import { addDaysYmd, textToYmd, todayYmd } from '../../components/ui/DateCalendar';
import { useApp } from '../../context/AppContext';
import { api } from '../../lib/api';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { useResponsive } from '../../hooks/useResponsive';
import {
  ActionBar,
  Badge,
  Button,
  Card,
  ChipGroup,
  Divider,
  DocumentSlot,
  Field,
  FormRow,
  FormScope,
  PageHeader,
  Screen,
  Section,
  SegmentedControl,
  SplitView,
  ToggleRow,
  Stepper,
  VehiclePhoto,
  VEHICLE_PHOTO_ASPECT,
} from '../../components/kit';
import { Booking, RentalPurpose, RentalTerm, VerificationStatus } from '../../types';
import { findConflicts } from '../../lib/availability';
import { computeQuote, PRICING_RULES, termForDays } from '../../lib/pricing';
import { addDays, daysBetween, formatDate, formatINR, parseISODate } from '../../lib/format';

const STEPS = [
  { key: 'trip', label: 'Trip details' },
  { key: 'quote', label: 'Quote' },
  { key: 'docs', label: 'Documents' },
  { key: 'pay', label: 'Payment' },
] as const;

const PURPOSES: RentalPurpose[] = ['Personal', 'Business', 'Outstation', 'Vacation'];
const TERMS: RentalTerm[] = ['Daily', 'Weekly', 'Monthly'];
const PAY_METHODS = ['UPI', 'Card', 'Net banking', 'Wallet'] as const;

export default function BookingFlowScreen() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isPhone } = useResponsive();
  const params = useLocalSearchParams<{ vehicleId?: string }>();
  const { vehicles, bookings, customers, currentCustomerId, bookingDraft, setBookingDraft, createQuote, showToast, resolveBookingId, refreshMe, payBookingOnline, paymentGateway } = useApp();

  const bookable = vehicles.filter((v) => v.status === 'Available');
  const [vehicleId, setVehicleId] = useState(params.vehicleId ?? bookable[0]?.id ?? vehicles[0].id);
  const vehicle = vehicles.find((v) => v.id === vehicleId) ?? vehicles[0];
  const customer = customers.find((c) => c.id === currentCustomerId);

  const [step, setStep] = useState(0);
  const [termOverride, setTermOverride] = useState<RentalTerm | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [done, setDone] = useState(false);
  const [triedNext, setTriedNext] = useState(false);
  // The customer's real documents (Profile → Identity Verification); the server checks the same before confirming
  const docOf = (kind: string) => customer?.identityDocs?.find((x) => x.kind === kind);
  const docStatus = (kind: string): VerificationStatus => docOf(kind)?.status ?? 'Not uploaded';
  const docs: Record<'dl' | 'id' | 'face', VerificationStatus> = {
    dl: docStatus('dl_front'),
    id: docStatus('id_front'),
    face: customer?.faceVerification ?? 'Not uploaded',
  };
  const [opening, setOpening] = useState(false);
  const openedUpload = useRef(false);
  // Coming back from the upload page: load the documents again
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && openedUpload.current) {
        openedUpload.current = false;
        refreshMe().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, [refreshMe]);
  const openUpload = async () => {
    if (opening) return;
    setOpening(true);
    try {
      const { url } = await api<{ url: string }>('/me/document-link', { method: 'POST' });
      openedUpload.current = true;
      await Linking.openURL(url);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setOpening(false);
    }
  };
  const [payMethod, setPayMethod] = useState<(typeof PAY_METHODS)[number]>('UPI');
  const [upi, setUpi] = useState('');

  const d = bookingDraft;
  const days = Math.max(0, daysBetween(d.pickupDate, d.returnDate));
  const term = termOverride ?? termForDays(days);
  const quote = useMemo(() => computeQuote(vehicle, Math.max(1, days), term), [vehicle, days, term]);

  const conflicts = days > 0 ? findConflicts(bookings, vehicle.id, d) : [];

  const errors = {
    pickupLocation: d.pickupLocation.trim() ? undefined : 'Enter a pickup location',
    pickupDate: parseISODate(d.pickupDate) ? undefined : 'Use YYYY-MM-DD',
    returnDate: !parseISODate(d.returnDate) ? 'Use YYYY-MM-DD' : days < 1 ? 'Return must be after pickup' : undefined,
    term: days && days < PRICING_RULES.minDays[term] ? `${term} needs at least ${PRICING_RULES.minDays[term]} days` : undefined,
    vehicle: vehicle.status !== 'Available' ? 'Vehicle unavailable' : conflicts.length ? 'Already booked for these dates' : undefined,
  };
  const tripValid = !Object.values(errors).some(Boolean);
  const usable = (st: VerificationStatus) => st !== 'Not uploaded' && st !== 'Rejected';
  const docsValid = usable(docs.dl) && usable(docs.id);

  // Editing the trip after a quote was generated invalidates that quote; a new one is created on the next step
  const set = (patch: Partial<typeof d>) => {
    setBookingDraft((prev) => ({ ...prev, ...patch }));
    setBooking(null);
  };

  const [paying, setPaying] = useState(false);
  // A friend's or partner code for this booking (optional; KeyGo's server checks it)
  const [refCode, setRefCode] = useState('');
  const [refInfo, setRefInfo] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    const c = refCode.trim().toUpperCase();
    if (c.length < 3) return;
    let live = true;
    const t = setTimeout(() => {
      api<{ valid: boolean; from?: string }>(`/public/codes/${encodeURIComponent(c)}`)
        .then((r) => {
          if (live) setRefInfo(r.valid ? { ok: true, text: `Code from ${r.from}` } : { ok: false, text: 'This code was not found' });
        })
        .catch(() => undefined);
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [refCode]);
  // Only show the check for the code as it is now (a short or emptied code shows nothing)
  const refShown = refCode.trim().length >= 3 ? refInfo : null;

  // Level 11: an offer or voucher code and loyalty points. The server works out the price; this only previews it.
  const [offerCode, setOfferCode] = useState('');
  const [usePoints, setUsePoints] = useState(false);
  const [rewards, setRewards] = useState<{ points: number; pointValue: number; maxRedeemPercent: number; vouchers: { code: string; amount: number; title: string }[] } | null>(null);
  useEffect(() => {
    let live = true;
    api<{ points: number; pointValue: number; maxRedeemPercent: number; vouchers: { code: string; amount: number; title: string }[] }>('/me/rewards')
      .then((r) => {
        if (live) setRewards(r);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  type PriceCheck = { applied: boolean; total?: number; tax?: number; offer?: { code: string; title: string; discount: number }; pointsUsed?: { points: number; value: number } };
  const [check, setCheck] = useState<{ key: string; result?: PriceCheck; error?: string } | null>(null);
  const code = offerCode.trim().toUpperCase();
  const checkKey = `${vehicle.id}|${quote.days}|${term}|${code}|${usePoints}`;
  useEffect(() => {
    if (!code && !usePoints) return;
    if (code && code.length < 3) return;
    let live = true;
    const t = setTimeout(() => {
      api<PriceCheck>('/me/price-check', { method: 'POST', body: { vehicleId: vehicle.id, days: quote.days, term, offerCode: code || undefined, usePoints } })
        .then((result) => {
          if (live) setCheck({ key: checkKey, result });
        })
        .catch((e: Error) => {
          if (live) setCheck({ key: checkKey, error: e.message });
        });
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [checkKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const priced = check && check.key === checkKey && (code || usePoints) ? check : null;
  const savings = priced?.result?.applied ? priced.result : null;
  const shownTotal = savings?.total ?? quote.total;
  const shownTax = savings?.tax ?? quote.tax;
  const next = async () => {
    setTriedNext(true);
    if (step === 0 && !tripValid) return;
    if (step === 1 && !booking) {
      // Generating the quote creates the booking in the "Quoted" state
      const b = createQuote({
        vehicleId: vehicle.id,
        customerId: currentCustomerId,
        pickupLocation: d.pickupLocation,
        pickupDate: d.pickupDate,
        pickupTime: d.pickupTime,
        returnDate: d.returnDate,
        returnTime: d.returnTime,
        term,
        purpose: d.purpose,
        classification: 'Online',
        referralCode: refCode.trim().toUpperCase() || undefined,
        // A code the server refused is not sent (the customer sees why above)
        offerCode: code && !priced?.error ? code : undefined,
        usePoints: usePoints || undefined,
      }, () => {
        // The server refused the quote (car taken, too little notice, age…): back to the quote step
        setBooking(null);
        setStep(1);
      });
      setBooking(b);
    }
    if (step === 2 && !docsValid) return;
    if (step === 3) {
      if (!booking || paying) return;
      // The server checks the car is still free and the documents are on file before any money is taken.
      // With online payment switched on this opens Razorpay; until then it confirms and the deposit is paid at pickup.
      setPaying(true);
      try {
        const res = await payBookingOnline(booking.id, payMethod);
        if (res.cancelled) {
          showToast('Payment cancelled');
          return;
        }
        showToast(res.mode === 'razorpay' ? 'Payment received · booking confirmed' : 'Booking confirmed · pay the deposit at pickup');
        setDone(true);
      } catch (e) {
        showToast((e as Error).message);
      } finally {
        setPaying(false);
      }
      return;
    }
    setTriedNext(false);
    setStep((s) => s + 1);
  };

  const back = () => (step > 0 && !done ? setStep((s) => s - 1) : router.back());


  // ------------------------------------------------ Confirmation
  if (done && booking) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
        <Screen maxWidth={640}>
          <View style={styles.confirmIcon}>
            <CheckCircle2 size={40} color={colors.onPrimary} />
          </View>
          <Text style={styles.confirmTitle}>Booking confirmed</Text>
          <Text style={styles.confirmSub}>We&apos;ll deliver {vehicle.name} to {d.pickupLocation}.</Text>

          <Card style={{ marginTop: 20 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={styles.cardTitle}>{resolveBookingId(booking.id)}</Text>
              <Badge label="Confirmed" tone="success" />
            </View>
            <Text style={styles.muted}>
              {formatDate(d.pickupDate)} {d.pickupTime} → {formatDate(d.returnDate)} {d.returnTime}
            </Text>
            <Divider />
            <Line label="Paid now (deposit)" value={formatINR(quote.deposit)} />
            <Line label="Rental total" value={formatINR(shownTotal)} strong />
            <View style={styles.reminderChip}>
              <Bell size={14} color={colors.warmText} />
              <Text style={styles.reminderText}>Pickup reminder scheduled for {formatDate(addDays(d.pickupDate, -2), false)} (2 days before)</Text>
            </View>
            <View style={styles.qr}>
              <QrCode size={96} color={colors.primaryText} />
              <Text style={styles.muted}>Scan at pickup for keyless handover</Text>
            </View>
          </Card>

          <Section title="Next steps">
            <Card>
              <Text style={styles.muted}>Sign your rental agreement now to speed up the handover.</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                <Button label="Review & sign agreement" onPress={() => router.replace(`/rental/${encodeURIComponent(resolveBookingId(booking.id))}/agreement` as any)} />
                <Button label="Go to My Bookings" variant="outline" onPress={() => router.replace('/(tabs)/bookings' as any)} />
              </View>
            </Card>
          </Section>
        </Screen>
      </View>
    );
  }

  // ------------------------------------------------ Steps
  const summary = (
    <Card>
      <VehiclePhoto source={vehicle.imageAsset} style={styles.carImage} accessibilityLabel={`${vehicle.brand ?? ''} ${vehicle.name}`.trim()} />
      <Text style={styles.cardTitle}>{vehicle.name}</Text>
      <Text style={styles.muted}>
        {vehicle.type} · {vehicle.seats} seats · {vehicle.transmission} · {vehicle.fuel}
      </Text>
      <Divider />
      <Line label={`${formatINR(quote.ratePerDay)} × ${quote.days} day${quote.days > 1 ? 's' : ''}`} value={formatINR(quote.base)} />
      {quote.termDiscount ? <Line label={`${term} discount`} value={`− ${formatINR(quote.termDiscount)}`} /> : null}
      {savings?.offer ? <Line label={savings.offer.title} value={`− ${formatINR(savings.offer.discount)}`} /> : null}
      {savings?.pointsUsed ? <Line label={`${savings.pointsUsed.points} points`} value={`− ${formatINR(savings.pointsUsed.value)}`} /> : null}
      <Line label="GST (18%)" value={formatINR(shownTax)} />
      <Line label="Total" value={formatINR(shownTotal)} strong />
      <Line label="Refundable deposit" value={formatINR(quote.deposit)} />
    </Card>
  );

  return (
    <FormScope onSubmit={next} allowEnterAnywhere>
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
      <Screen
        footer={
          <View style={{ paddingBottom: Math.max(insets.bottom, 0) }}>
            <ActionBar>
              <View style={{ flex: 1 }}>
                <Text style={styles.muted}>Total ({quote.days} day{quote.days > 1 ? 's' : ''})</Text>
                <Text style={styles.footerTotal}>{formatINR(shownTotal)}</Text>
              </View>
              {!isPhone ? <Button label="Back" variant="ghost" onPress={back} /> : null}
              <Button
                label={step === 1 ? (booking ? 'Continue' : 'Accept quote') : step === 3 ? (paying ? 'Confirming…' : paymentGateway.mode === 'razorpay' ? `Pay ${formatINR(quote.deposit)} deposit` : 'Confirm booking') : 'Continue'}
                size="lg"
                disabled={paying}
                onPress={next}
              />
            </ActionBar>
          </View>
        }>
        <PageHeader eyebrow={`Step ${step + 1} of ${STEPS.length}`} title="Book your car" subtitle={vehicle.name} back={back} />
        <Stepper steps={STEPS} current={step} />

        <SplitView
          sideWidth={360}
          main={
            <View>
              {step === 0 && (
                <>
                  <Section title="Vehicle">
                    <ChipGroup
                      scroll
                      options={bookable.map((v) => v.id)}
                      labels={Object.fromEntries(bookable.map((v) => [v.id, `${v.name} · ${formatINR(v.pricePerDay)}`]))}
                      value={vehicleId}
                      onChange={(id) => {
                        setVehicleId(id);
                        setBooking(null);
                      }}
                    />
                    {vehicle.status !== 'Available' ? <Text style={styles.error}>{vehicle.name} is currently {vehicle.status.toLowerCase()} — pick another vehicle.</Text> : null}
                    {conflicts.length ? <Text style={styles.error}>{vehicle.name} is already booked from {formatDate(conflicts[0].pickupDate, false)} to {formatDate(conflicts[0].returnDate, false)}. Change your dates or pick another vehicle.</Text> : null}
                  </Section>
                  <Section title="Pickup & return">
                    <Card>
                      <Field
                        label="Pickup location"
                        value={d.pickupLocation}
                        onChangeText={(t) => set({ pickupLocation: t })}
                        required
                        left={<MapPin size={16} color={colors.primaryText} />}
                        error={triedNext ? errors.pickupLocation : undefined}
                      />
                      <FormRow>
                        <DateField label="Pickup date" value={d.pickupDate} onChange={(t) => set({ pickupDate: t })} min={todayYmd()} error={triedNext ? errors.pickupDate : undefined} />
                        <Field label="Pickup time" value={d.pickupTime} onChangeText={(t) => set({ pickupTime: t })} placeholder="10:00 AM" left={<Clock size={16} color={colors.primaryText} />} />
                      </FormRow>
                      <FormRow>
                        <DateField label="Return date" value={d.returnDate} onChange={(t) => set({ returnDate: t })} min={addDaysYmd(textToYmd(d.pickupDate) ?? todayYmd(), 1)} rangeFrom={textToYmd(d.pickupDate)} error={triedNext ? errors.returnDate : undefined} />
                        <Field label="Return time" value={d.returnTime} onChangeText={(t) => set({ returnTime: t })} placeholder="06:00 PM" left={<Clock size={16} color={colors.primaryText} />} />
                      </FormRow>
                      <Field
                        label="Referral code (optional)"
                        value={refCode}
                        onChangeText={(t) => {
                          setRefCode(t);
                          setBooking(null);
                        }}
                        placeholder="A friend's code, e.g. KG1001"
                        hint={refShown?.ok ? refShown.text : undefined}
                        error={refShown && !refShown.ok ? refShown.text : undefined}
                      />
                    </Card>
                  </Section>
                  <Section title="Rental plan" subtitle={`${days || 0} day trip · weekly saves 10%, monthly saves 25% (sample rates)`}>
                    <SegmentedControl options={TERMS} value={term} onChange={(t) => {
                      setTermOverride(t);
                      setBooking(null);
                    }} />
                    {triedNext && errors.term ? <Text style={styles.error}>{errors.term}</Text> : null}
                  </Section>
                  <Section title="Offers & points" subtitle="Optional — the price is checked by KeyGo">
                    <Card>
                      <Field
                        label="Offer or voucher code"
                        value={offerCode}
                        onChangeText={(t) => {
                          setOfferCode(t);
                          setBooking(null);
                        }}
                        placeholder="e.g. WEEKEND10 or your GIFT- code"
                        hint={savings?.offer ? `${savings.offer.title}: you save ${formatINR(savings.offer.discount)}` : undefined}
                        error={code && priced?.error ? priced.error : undefined}
                      />
                      {rewards?.vouchers.length ? (
                        <ChipGroup
                          scroll
                          options={rewards.vouchers.map((v) => v.code)}
                          labels={Object.fromEntries(rewards.vouchers.map((v) => [v.code, `${formatINR(v.amount)} · ${v.title}`]))}
                          value={code}
                          onChange={(c) => {
                            setOfferCode(c);
                            setBooking(null);
                          }}
                        />
                      ) : null}
                      {rewards && rewards.points > 0 ? (
                        <ToggleRow
                          label={`Use my points (${rewards.points.toLocaleString('en-IN')} available)`}
                          description={
                            savings?.pointsUsed
                              ? `${savings.pointsUsed.points} points take ${formatINR(savings.pointsUsed.value)} off`
                              : !code && priced?.error
                                ? priced.error
                                : `1 point = ${formatINR(rewards.pointValue)} · up to ${rewards.maxRedeemPercent}% of the rent`
                          }
                          value={usePoints}
                          onValueChange={(v) => {
                            setUsePoints(v);
                            setBooking(null);
                          }}
                        />
                      ) : null}
                    </Card>
                  </Section>
                  <Section title="Purpose of rental">
                    <ChipGroup options={PURPOSES} value={d.purpose} onChange={(p) => set({ purpose: p })} />
                  </Section>
                </>
              )}

              {step === 1 && (
                <Section title="Your quote" subtitle="All-inclusive — insurance, delivery and unlimited km included">
                  <Card>
                    <Line label="Vehicle category" value={vehicle.type} />
                    <Line label="Pickup" value={`${formatDate(d.pickupDate)} · ${d.pickupTime}`} />
                    <Line label="Return" value={`${formatDate(d.returnDate)} · ${d.returnTime}`} />
                    <Line label="Plan · purpose" value={`${term} · ${d.purpose}`} />
                    <Divider />
                    <Line label={`Base (${formatINR(quote.ratePerDay)} × ${quote.days} days)`} value={formatINR(quote.base)} />
                    <Line label={`${term} plan discount`} value={quote.termDiscount ? `− ${formatINR(quote.termDiscount)}` : '—'} />
                    <Line label="Zero-liability insurance" value="Included" />
                    <Line label="Doorstep delivery" value="Included" />
                    {savings?.offer ? <Line label={savings.offer.title} value={`− ${formatINR(savings.offer.discount)}`} /> : null}
                    {savings?.pointsUsed ? <Line label={`${savings.pointsUsed.points} loyalty points`} value={`− ${formatINR(savings.pointsUsed.value)}`} /> : null}
                    <Line label="GST (18%)" value={formatINR(shownTax)} />
                    <Divider />
                    <Line label="Trip total" value={formatINR(shownTotal)} strong />
                    <View style={styles.depositBox}>
                      <ShieldCheck size={16} color={colors.primaryText} />
                      <Text style={[styles.muted, { flex: 1 }]}>Refundable security deposit {formatINR(quote.deposit)} — returned within 48 hours of drop-off.</Text>
                    </View>
                    {booking ? <Badge label={resolveBookingId(booking.id) !== booking.id ? `Quote ${resolveBookingId(booking.id)} saved` : "Saving quote…"} tone="info" /> : null}
                  </Card>
                </Section>
              )}

              {step === 2 && (
                <Section title="Documents & identity" subtitle="Upload once — reused for future trips">
                  <Card>
                    <DocumentSlot
                      title="Driving licence"
                      subtitle={docOf('dl_front')?.rejectReason ? `Rejected: ${docOf('dl_front')!.rejectReason}` : customer?.dlNumber ? `${customer.dlNumber}${customer.dlState ? ` · ${customer.dlState}` : ''}` : 'Front and back'}
                      status={docs.dl}
                      onUpload={usable(docs.dl) ? undefined : openUpload}
                    />
                    <DocumentSlot
                      title="Government ID (Aadhaar / passport)"
                      subtitle={docOf('id_front')?.rejectReason ? `Rejected: ${docOf('id_front')!.rejectReason}` : customer?.aadhaarNo || 'Front and back'}
                      status={docs.id}
                      onUpload={usable(docs.id) ? undefined : openUpload}
                    />
                    <DocumentSlot
                      title="Face verification"
                      subtitle={docs.face === 'Verified' ? 'Checked by KeyGo' : 'Upload a selfie; KeyGo staff compare it with your ID'}
                      status={docs.face}
                      onUpload={docs.face === 'Verified' || docStatus('selfie') !== 'Not uploaded' ? undefined : openUpload}
                    />
                    {triedNext && !docsValid ? <Text style={styles.error}>Upload your driving licence and ID card to continue (a rejected one must be uploaded again).</Text> : null}
                    <Text style={styles.docNote}>
                      {opening
                        ? 'Opening the upload page…'
                        : 'Upload opens KeyGo’s secure page. Files are encrypted; KeyGo staff check them before your pickup. Pending documents are fine for booking.'}
                    </Text>
                  </Card>
                </Section>
              )}

              {step === 3 && (
                <Section title="Payment" subtitle={paymentGateway.mode === 'razorpay' ? `Pay the ${formatINR(quote.deposit)} refundable deposit now; the rental amount is charged at pickup.` : `Online payment is not switched on yet: confirm now and pay the ${formatINR(quote.deposit)} deposit at pickup.`}>
                  <Card>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {PAY_METHODS.map((m) => {
                        const active = m === payMethod;
                        const Icon = m === 'UPI' ? Smartphone : m === 'Card' ? CreditCard : m === 'Net banking' ? Landmark : Wallet;
                        return (
                          <TouchableOpacity
                            key={m}
                            accessibilityRole="radio"
                            accessibilityState={{ selected: active }}
                            onPress={() => setPayMethod(m)}
                            style={[styles.payMethod, active && { borderColor: colors.primary, backgroundColor: colors.primarySoft }]}>
                            <Icon size={18} color={active ? colors.primaryText : colors.muted} />
                            <Text style={[styles.payLabel, active && { color: colors.primaryText }]}>{m}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <View style={{ marginTop: 16 }}>
                      {payMethod === 'UPI' ? <Field label="UPI ID" value={upi} onChangeText={setUpi} /> : null}
                      {payMethod === 'Card' ? (
                        <>
                          <Field label="Card number" value="4111 1111 1111 1111" editable={false} />
                          <FormRow>
                            <Field label="Expiry" value="12/29" editable={false} />
                            <Field label="CVV" value="•••" editable={false} />
                          </FormRow>
                        </>
                      ) : null}
                      {payMethod === 'Net banking' ? <ChipGroup options={['HDFC', 'ICICI', 'SBI', 'Axis'] as const} value="HDFC" onChange={() => undefined} /> : null}
                      {payMethod === 'Wallet' ? <ChipGroup options={['Paytm', 'PhonePe', 'Amazon Pay'] as const} value="Paytm" onChange={() => undefined} /> : null}
                    </View>
                    {paymentGateway.mode === 'razorpay' ? <Text style={styles.docNote}>You pay securely in Razorpay Checkout and get a receipt.</Text> : <Text style={styles.docNote}>No money is taken in the app yet. KeyGo collects the deposit at pickup and gives you a receipt.</Text>}
                  </Card>
                </Section>
              )}
            </View>
          }
          side={<Section title="Summary">{summary}</Section>}
        />
      </Screen>
    </View>
    </FormScope>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.lineStrong]}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.lineStrong]}>{value}</Text>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    cardTitle: {
      color: colors.txt,
      fontSize: 16,
      fontWeight: '800',
    },
    muted: {
      color: colors.muted,
      fontSize: 13,
      lineHeight: 18,
    },
    docNote: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 10 },
    error: {
      color: colors.danger,
      fontSize: 12,
      fontWeight: '600',
      marginTop: 8,
    },
    carImage: {
      width: '100%',
      aspectRatio: VEHICLE_PHOTO_ASPECT,
      marginBottom: 8,
    },
    line: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 5,
    },
    lineLabel: {
      color: colors.muted,
      fontSize: 13,
      flexShrink: 1,
    },
    lineValue: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '600',
      textAlign: 'right',
    },
    lineStrong: {
      color: colors.txt,
      fontSize: 16,
      fontWeight: '800',
    },
    depositBox: {
      flexDirection: 'row',
      gap: 10,
      alignItems: 'center',
      backgroundColor: colors.primarySoft,
      borderRadius: 10,
      padding: 12,
      marginVertical: 12,
    },
    footerTotal: {
      color: colors.txt,
      fontSize: 20,
      fontWeight: '800',
    },
    payMethod: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 12,
      borderWidth: 1.5,
      borderColor: colors.lineStrong,
      backgroundColor: colors.card,
      minWidth: 130,
    },
    payLabel: {
      color: colors.txt,
      fontSize: 14,
      fontWeight: '700',
    },
    confirmIcon: {
      width: 72,
      height: 72,
      borderRadius: 36,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'center',
      marginTop: 24,
    },
    confirmTitle: {
      color: colors.txt,
      fontSize: 24,
      fontWeight: '800',
      textAlign: 'center',
      marginTop: 14,
    },
    confirmSub: {
      color: colors.muted,
      fontSize: 14,
      textAlign: 'center',
      marginTop: 4,
    },
    reminderChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.highlightSoft,
      borderRadius: 10,
      padding: 10,
      marginTop: 12,
    },
    reminderText: {
      color: colors.onHighlight,
      fontSize: 12,
      fontWeight: '600',
      flex: 1,
    },
    qr: {
      alignItems: 'center',
      gap: 6,
      marginTop: 16,
    },
  });
