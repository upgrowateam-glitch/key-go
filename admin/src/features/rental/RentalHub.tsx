import { useLocalSearchParams, useRouter } from '@/shims/expo-router';
import { Route as RouteIcon, Bell, CalendarClock, CheckCircle2, ClipboardCheck, Download, FileSignature, KeyRound, Printer, Receipt, RefreshCw, Send, XCircle } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
    Badge,
    Button,
    Card,
    ConfirmDialog,
    Divider,
    EmptyState,
    Field,
    FormRow,
    FormScope,
    GpsMapPlaceholder,
    KeyValueGrid,
    PageHeader,
    ProgressBar,
    Screen,
    Section,
    SplitView,
    StatusBadge,
    Stepper,
    StoredPhotoThumb,
    VEHICLE_PHOTO_ASPECT,
    VehiclePhoto,
} from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { findConflicts } from '../../lib/availability';
import { downloadBookingPdf } from '../../lib/documentsPdf';
import { formatDate, formatINR, formatKm, tripLabel } from '../../lib/format';
import { RENTAL_STEPS, currentStepIndex, elapsedDays, isOverdue, reminderState, rentalDurationLabel, returnStatusLabel } from '../../lib/lifecycle';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { LiveMap } from '../../components/portal/LiveMap';
import { useStaffSession } from '../../components/portal/PortalShell';
import { canAccess } from '../../services/auth';
import { ago, useGpsFeed } from '../../services/gps';
import { extensionLabel, extensionSummary } from '../../services/extensions';
import { chargesOutstanding, fetchFines, fetchPayments, type FineRecord, type PaymentRecord } from '../../services/finance';
import { ExtendRentalSheet } from './ExtendRentalSheet';
import { ExtensionsCard } from './ExtensionsCard';
import { CancelBookingSheet, ChangeDatesSheet } from './BookingChangeSheets';
import { gpsText } from '../tracking/ActiveRentalsTab';
import { leftLabel, useBookingTracking } from '../../services/tracking';
import type { Booking } from '../../types';

export default function RentalHubScreen() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookingId = decodeURIComponent(id ?? '');
  const { bookings, vehicles, customers, inspections, agreements, fastagLogs, confirmBooking, cancelBooking, completeRental, reviewFuel, renewQuote, sendReminder, askToSign, updateTripOdometer, role, today } = useApp();
  const { feed: gpsFeed } = useGpsFeed();
  const { data: tr, reload: reloadTracking } = useBookingTracking(bookingId, bookings);
  const [reminding, setReminding] = useState(false);
  const [odoInput, setOdoInput] = useState('');
  const { cols } = useResponsive();
  const { session } = useStaffSession();
  const canEditBookings = canAccess(session, 'bookings', 'edit');
  const canApproveFuel = canAccess(session, 'fuelApproval', 'edit');
  const canSeeRoutes = canAccess(session, 'routeHistory');
  const [fuelAmount, setFuelAmount] = useState('');
  const [fuelReason, setFuelReason] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [extending, setExtending] = useState(false);
  const [changing, setChanging] = useState<'dates' | 'cancel' | null>(null);

  const booking = bookings.find((b) => b.id === bookingId);
  const vehicle = vehicles.find((v) => v.id === booking?.vehicleId);
  const customer = customers.find((c) => c.id === booking?.customerId);
  const pickup = inspections.find((i) => i.id === booking?.pickupInspectionId);
  const ret = inspections.find((i) => i.id === booking?.returnInspectionId);
  const agreement = agreements.find((a) => a.id === booking?.agreementId);
  const tolls = fastagLogs.filter((l) => l.bookingId === bookingId);
  const unbilledTolls = tolls.filter((l) => !l.billedToCustomer).reduce((s, l) => s + l.amount, 0);
  const billedTolls = booking?.tollCharges ?? 0;

  // Settlement form (pre-filled from the return inspection, tolls and agreement fines; editable by staff)
  // Staff edits override the pre-filled values; untouched fields follow the latest records
  const [pendingAction, setPendingAction] = useState<'confirm' | 'cancel' | null>(null);
  const [edits, setEdits] = useState<{ fuel?: string; toll?: string; fine?: string; damage?: string }>({});
  const suggestedFuel = ret?.fuelShortfallCharge ?? 0;
  const [closing, setClosing] = useState(false);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [fines, setFines] = useState<FineRecord[]>([]);
  useEffect(() => {
    let live = true;
    fetchPayments()
      .then((p) => {
        if (live) setPayments(p);
      })
      .catch(() => undefined);
    fetchFines()
      .then((f) => {
        if (live) setFines(f);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [booking?.status]);
  // The deposit the customer really paid (receipts): only this can cover charges or be refunded
  const depositPaid = payments.filter((p) => p.bookingId === bookingId && p.status === 'Received' && p.stage === 'deposit').reduce((s, p) => s + p.amount, 0);
  // Fines (traffic challans and the like) recorded on this rental and not yet billed or collected
  const dueFines = fines.filter((f) => f.bookingId === bookingId && f.status === 'Due');
  const dueFinesTotal = dueFines.reduce((s, f) => s + f.amount, 0);
  const fuel = edits.fuel ?? String(suggestedFuel);
  const toll = edits.toll ?? String(billedTolls + unbilledTolls);
  // Late fee and extra km from Booking policies, worked out on the server from the real return time and km
  const suggestedFine = (tr?.lateFee ?? 0) + (tr?.extraKmCharge ?? 0) + dueFinesTotal;
  const fine = edits.fine ?? String(suggestedFine);
  const damage = edits.damage ?? String(ret?.estimatedDamageCost ?? 0);
  const setFuel = (v: string) => setEdits((e) => ({ ...e, fuel: v }));
  const setToll = (v: string) => setEdits((e) => ({ ...e, toll: v }));
  const setFine = (v: string) => setEdits((e) => ({ ...e, fine: v }));
  const setDamage = (v: string) => setEdits((e) => ({ ...e, damage: v }));

  const settlement = useMemo(() => {
    const n = (s: string) => Math.max(0, parseInt(s.replace(/[^0-9]/g, ''), 10) || 0);
    // A reviewed fuel charge is fixed: the server uses only the confirmed amount
    const fuelNow = booking?.fuelReview ? Math.round(booking.fuelReview.amount ?? 0) : n(fuel);
    const extras = fuelNow + n(toll) + n(fine) + n(damage);
    const deposit = depositPaid;
    return { fuel: fuelNow, toll: n(toll), fine: n(fine), damage: n(damage), extras, refund: Math.max(0, deposit - extras), due: Math.max(0, extras - deposit) };
  }, [fuel, toll, fine, damage, depositPaid, booking?.fuelReview]);

  if (!booking) {
    return (
      <Screen>
        <PageHeader title="Rental not found" back />
        <EmptyState title="Unknown booking" message={`No booking with id ${bookingId}.`} />
      </Screen>
    );
  }

  const conflicts = findConflicts(bookings, booking, { excludeBookingId: booking.id, today });
  // Insurance or PUC that has expired or runs out before the rental ends: the car cannot be handed over
  const papersProblem = vehicle
    ? [
        vehicle.insuranceExpiry && vehicle.insuranceExpiry < booking.returnDate ? `insurance ${vehicle.insuranceExpiry < today ? 'expired' : 'expires'} on ${formatDate(vehicle.insuranceExpiry, false)}` : '',
        vehicle.pucExpiry && vehicle.pucExpiry < booking.returnDate ? `PUC ${vehicle.pucExpiry < today ? 'expired' : 'expires'} on ${formatDate(vehicle.pucExpiry, false)}` : '',
      ]
        .filter(Boolean)
        .join(' and ')
    : '';
  const papersWarning = papersProblem ? (
    <Text style={{ color: colors.danger, fontSize: 13, marginTop: 10 }}>
      {`${booking.vehicleName}'s ${papersProblem}, before this rental ends. Renew it and update the date in Maintenance → Renewal reminders, or give the customer another car. The car can't be handed over until then.`}
    </Text>
  ) : null;
  const step = currentStepIndex(booking);
  const enc = encodeURIComponent(booking.id);
  const overdue = isOverdue(booking, today);
  const reminder = reminderState(booking, today);
  const quoteExpired = (booking.status === 'Quoted' || booking.status === 'Pending') && !!booking.quoteValidUntil && Date.parse(booking.quoteValidUntil) < Date.now();
  const fuelDrop = pickup && ret ? Math.max(0, pickup.fuelPercent - ret.fuelPercent) : 0;
  const isOps = role === 'operations';

  const nextCard = () => {
    if (booking.status === 'Cancelled') {
      return (
        <Card>
          <EmptyState
            title="Booking cancelled"
            message={
              booking.cancelReason
                ? `${booking.cancelReason}${booking.cancelledBy ? ` · by ${booking.cancelledBy}` : ''}${booking.cancelledOn ? ` on ${formatDate(booking.cancelledOn.slice(0, 10))}` : ''}. The vehicle has been released.`
                : 'This booking was cancelled. The vehicle has been released.'
            }
            icon={(c) => <XCircle size={22} color={c} />}
            compact
          />
        </Card>
      );
    }
    switch (step) {
      case 0:
        return (
          <Card>
            <Text style={styles.cardTitle}>Quote ready for confirmation</Text>
            <Text style={styles.cardSub}>Review the quote with the customer, then confirm to reserve the vehicle and schedule the pickup reminder.</Text>
            <QuoteLines booking={booking} />
            {booking.quoteValidUntil ? (
              <Text style={[styles.cardSub, { marginTop: 8 }, quoteExpired && { color: colors.danger, fontWeight: '700' }]}>
                {quoteExpired ? 'This quotation has expired' : 'Valid until'}{' '}
                {new Date(booking.quoteValidUntil).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                {quoteExpired ? ' — renew it to confirm.' : ''}
              </Text>
            ) : null}
            {papersWarning}
            {conflicts.length ? <Text style={{ color: colors.danger, fontSize: 13, marginTop: 10 }}>{`${booking.vehicleName} is already held by ${conflicts[0].id} from ${formatDate(conflicts[0].pickupDate, false)} to ${formatDate(conflicts[0].returnDate, false)}. Change the dates or vehicle before confirming.`}</Text> : null}
            <View style={styles.actionsRow}>
              {quoteExpired ? (
                <Button label="Renew quotation" icon={(c) => <RefreshCw size={16} color={c} />} onPress={() => renewQuote(booking.id)} />
              ) : (
                <Button label="Confirm booking" disabled={conflicts.length > 0} icon={(c) => <CheckCircle2 size={16} color={c} />} onPress={() => setPendingAction('confirm')} />
              )}
              <Button label="Quotation" variant="outline" icon={(c) => <Printer size={16} color={c} />} onPress={() => router.push(`/bookings/${enc}/quotation` as any)} />
              <Button label="Cancel quote" variant="danger" onPress={() => setPendingAction('cancel')} />
            </View>
          </Card>
        );
      case 2:
        return (
          <Card>
            <Text style={styles.cardTitle}>Next: rental agreement</Text>
            <Text style={styles.cardSub}>Set deposit, discount and fines, preview the contract and capture the customer&apos;s signature.</Text>
            <View style={styles.actionsRow}>
              <Button label="Prepare & sign agreement" icon={(c) => <FileSignature size={16} color={c} />} onPress={() => router.push(`/bookings/${enc}/agreement` as any)} />
              {booking.customerId ? <Button label="Ask customer to sign in the app" variant="outline" icon={(c) => <Send size={16} color={c} />} onPress={() => askToSign(booking.id)} /> : null}
            </View>
          </Card>
        );
      case 3:
        return (
          <Card>
            <Text style={styles.cardTitle}>Next: pickup inspection</Text>
            <Text style={styles.cardSub}>Record photos, existing damage, fuel level and odometer before handing over the keys.</Text>
            {papersWarning}
            {depositPaid === 0 && booking.depositAmount > 0 ? (
              <Text style={{ color: colors.warning ?? colors.danger, fontSize: 13, marginTop: 10 }}>
                {`No deposit receipt yet: collect the ${formatINR(booking.depositAmount)} security deposit and record it in Billing → Payments & Refunds (Security deposit) before handing over. Only a recorded deposit can cover return charges.`}
              </Text>
            ) : null}
            <View style={styles.actionsRow}>
              <Button label="Start pickup inspection" icon={(c) => <ClipboardCheck size={16} color={c} />} onPress={() => router.push(`/bookings/${enc}/inspection?type=Pickup` as any)} />
            </View>
          </Card>
        );
      case 4: {
        const elapsed = elapsedDays(booking, today);
        const retStatus = returnStatusLabel(booking, today);
        const startOdo = booking.startOdometerKm ?? pickup?.odometerKm ?? vehicle?.odometerKm ?? 0;
        const kmNow = tr?.kmSoFar ?? booking.kmDriven ?? 0;
        const currentOdo = startOdo + (booking.kmDriven ?? 0);
        const livePos = vehicle ? gpsFeed?.cars.find((c) => c.vehicleId === vehicle.id) : undefined;
        const status = tr?.returnStatus ?? retStatus;
        const late = tr ? tr.lateMinutes > 0 : overdue;
        return (
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Text style={styles.cardTitle}>Rental in progress</Text>
              <Badge label={status.label} tone={status.tone} />
            </View>
            <KeyValueGrid
              cols={cols(2, 3, 3)}
              items={[
                { label: 'Planned pickup', value: `${formatDate(booking.pickupDate, false)} · ${booking.pickupTime}` },
                { label: 'Handed over', value: tr?.startedAt ?? '—' },
                { label: 'Return due', value: `${formatDate(booking.returnDate, false)} · ${booking.returnTime}` },
                { label: 'Time used', value: tr ? `${tr.usedLabel} of ${tr.bookedLabel}` : `Day ${Math.min(elapsed, booking.days)} of ${rentalDurationLabel(booking)}` },
                {
                  label: late ? 'Late' : 'Time left',
                  value: tr ? (late ? `${status.label.replace('Overdue ', '')}${tr.lateFee ? ` · late fee ${formatINR(tr.lateFee)}` : ''}` : tr.hoursLeft != null ? leftLabel(tr.hoursLeft) : '—') : '—',
                },
                {
                  label: 'Km so far',
                  value: `${formatKm(kmNow)}${tr?.kmAllowed ? ` of ${formatKm(tr.kmAllowed)}` : ''}${tr?.kmSource === 'gps' ? ' (GPS)' : tr?.kmSource === 'odometer update' ? ' (odometer)' : ''}`,
                },
              ]}
            />
            <ProgressBar value={tr ? Math.min(1, tr.progress) : elapsed / Math.max(1, booking.days)} tone={late ? 'danger' : 'primary'} />
            {tr && tr.extraKm > 0 ? (
              <Text style={[styles.cardSub, { color: colors.danger }]}>
                {formatKm(tr.extraKm)} over the included km · {formatINR(tr.extraKmCharge)} at {formatINR(tr.extraKmRate)} per km
              </Text>
            ) : null}
            {tr?.overdueAlertedAt ? <Text style={styles.cardSub}>Customer was sent an overdue reminder automatically.</Text> : null}
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
              <View style={{ flex: 1, minWidth: 180 }}>
                <Field
                  label="Update running odometer (km)"
                  value={odoInput}
                  onChangeText={setOdoInput}
                  keyboardType="numeric"
                  placeholder={`Current: ${currentOdo}`}
                  style={{ marginBottom: 0 }}
                />
              </View>
              <Button
                label="Log KM"
                size="sm"
                variant="outline"
                disabled={!odoInput.trim()}
                onPress={async () => {
                  const n = parseInt(odoInput.replace(/[^0-9]/g, ''), 10);
                  if (!Number.isFinite(n) || n <= 0) return;
                  if (await updateTripOdometer(booking.id, n)) {
                    setOdoInput('');
                    reloadTracking();
                  }
                }}
              />
            </View>
            {vehicle ? (
              <View style={{ marginTop: 14 }}>
                {livePos && livePos.lat !== null && livePos.lng !== null ? (
                  <View style={{ gap: 6 }}>
                    <LiveMap
                      height={190}
                      markers={[
                        {
                          id: vehicle.id,
                          lat: livePos.lat,
                          lng: livePos.lng,
                          title: `${vehicle.vehicleNumber} · ${vehicle.name}`,
                          detail: `${livePos.speedKmh ?? 0} km/h · ${ago(livePos.at)}`,
                          tone: overdue ? 'danger' : livePos.status === 'online' ? 'primary' : 'muted',
                        },
                      ]}
                    />
                    <Text style={styles.cardSub}>
                      Live GPS · {livePos.speedKmh ?? 0} km/h · {livePos.ignition === null ? '' : livePos.ignition ? 'Ignition on · ' : 'Parked · '}
                      updated {ago(livePos.at)}
                    </Text>
                  </View>
                ) : (
                  <View style={styles.noGps}>
                    <Text style={[styles.cardSub, { fontWeight: '700', marginTop: 0 }]}>{gpsText(tr ?? undefined, livePos).label}</Text>
                    <Text style={styles.cardSub}>{gpsText(tr ?? undefined, livePos).sub}</Text>
                  </View>
                )}
              </View>
            ) : null}
            <View style={styles.actionsRow}>
              <Button label="Start return inspection" icon={(c) => <ClipboardCheck size={16} color={c} />} onPress={() => router.push(`/bookings/${enc}/inspection?type=Return` as any)} />
            </View>
          </Card>
        );
      }
      case 6: {
        const settle = async () => {
          if (closing) return;
          setClosing(true);
          // Fines already counted in the Fines box are marked billed (unless staff changed the amount by hand)
          await completeRental(booking.id, { fuelCharges: settlement.fuel, tollCharges: settlement.toll, fineCharges: settlement.fine, damageCharges: settlement.damage }, edits.fine === undefined ? dueFines.map((f) => f.id) : []);
          setClosing(false);
        };
        const newMarks = ret?.damageMarks.filter((m) => !m.existing).length ?? 0;
        const review = booking.fuelReview;
        const fuelPending = review?.status === 'pending';
        const decide = async (decision: 'confirm' | 'change' | 'waive') => {
          if (deciding) return;
          const amount = Math.max(0, parseInt(fuelAmount.replace(/[^0-9]/g, ''), 10) || 0);
          setDeciding(true);
          const ok = await reviewFuel(booking.id, { decision, ...(decision === 'change' ? { amount } : {}), ...(decision !== 'confirm' ? { reason: fuelReason.trim() } : {}) });
          setDeciding(false);
          if (ok) {
            setFuelAmount('');
            setFuelReason('');
          }
        };
        const fuelPanel = review ? (
          <Card style={{ marginBottom: 14 }} tone={fuelPending ? undefined : 'soft'}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text style={styles.cardTitle}>Fuel shortage charge</Text>
              <Badge
                label={fuelPending ? 'Waiting for Owner' : review.status === 'waived' ? 'Waived' : review.status === 'changed' ? 'Changed' : 'Confirmed'}
                tone={fuelPending ? 'warning' : review.status === 'waived' ? 'neutral' : 'success'}
              />
            </View>
            <KeyValueGrid
              items={[
                { label: 'Pickup fuel', value: review.pickupPercent === null ? 'Not recorded' : `${review.pickupPercent}%` },
                { label: 'Return fuel', value: `${review.returnPercent}%` },
                { label: 'Shortage', value: `${review.shortage}%` },
                { label: 'Suggested', value: `${formatINR(review.suggested)} (${formatINR(review.ratePer10Percent)} per 10%)` },
              ]}
            />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardSub}>Pickup fuel gauge</Text>
                <StoredPhotoThumb fileId={pickup?.photoFileIds?.['Fuel gauge']} label="Pickup" height={110} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardSub}>Return fuel gauge</Text>
                <StoredPhotoThumb fileId={ret?.photoFileIds?.['Fuel gauge']} label="Return" height={110} />
              </View>
            </View>
            {!review.pickupPhoto ? (
              <Text style={[styles.cardSub, { color: colors.danger }]}>No fuel gauge photo at pickup (handed over before photos were required). Check the pickup fuel level before deciding.</Text>
            ) : null}
            <Text style={styles.cardSub}>
              Proposed by {review.proposedBy}: {formatINR(review.proposed)}
              {review.proposed !== review.suggested ? ` (suggested ${formatINR(review.suggested)})` : ''}
            </Text>
            {fuelPending ? (
              canApproveFuel ? (
                <View style={{ marginTop: 10 }}>
                  <FormRow>
                    <Field label="Different amount (₹)" value={fuelAmount} onChangeText={setFuelAmount} keyboardType="numeric" placeholder={String(review.proposed)} hint="Only for “Change amount”" />
                    <Field label="Reason" value={fuelReason} onChangeText={setFuelReason} placeholder="Needed to change or waive" />
                  </FormRow>
                  <View style={styles.actionsRow}>
                    <Button label={`Confirm ${formatINR(review.proposed)}`} disabled={deciding} icon={(c) => <CheckCircle2 size={16} color={c} />} onPress={() => void decide('confirm')} />
                    <Button label="Change amount" variant="outline" disabled={deciding || !fuelAmount.trim() || fuelReason.trim().length < 3} onPress={() => void decide('change')} />
                    <Button label="Waive" variant="danger" disabled={deciding || fuelReason.trim().length < 3} onPress={() => void decide('waive')} />
                  </View>
                </View>
              ) : (
                <Text style={[styles.cardSub, { fontWeight: '700' }]}>Waiting for the Owner to confirm the fuel charge. The rental can be closed after that.</Text>
              )
            ) : (
              <Text style={[styles.cardSub, { fontWeight: '700' }]}>
                Final fuel charge {formatINR(review.amount ?? 0)} · {review.status} by {review.decidedBy}
                {review.decidedAt ? ` on ${formatDate(review.decidedAt.slice(0, 10))}` : ''}
                {review.reason ? ` · “${review.reason}”` : ''}
              </Text>
            )}
          </Card>
        ) : null;
        return (
          <FormScope onSubmit={settle}>
          {fuelPanel}
          <Card>
            <Text style={styles.cardTitle}>Settle & complete rental</Text>
            <Text style={styles.cardSub}>
              Charges are pre-filled from the return inspection, FASTag tolls and agreement. Adjust if needed — they are deducted from the security deposit.
            </Text>
            <FormRow>
              <Field
                label="Fuel charge (₹)"
                value={review ? String(settlement.fuel) : fuel}
                onChangeText={setFuel}
                editable={!review}
                keyboardType="numeric"
                placeholder="0"
                hint={
                  review
                    ? fuelPending
                      ? 'Set by the Owner’s fuel charge decision above'
                      : `Decided by the Owner (${review.status}); cannot be changed here`
                    : fuelDrop > 0
                      ? `Returned with ${fuelDrop}% less fuel than pickup`
                      : 'Fuel level matched pickup'
                }
              />
              <Field label="Toll charges (₹)" value={toll} onChangeText={setToll} keyboardType="numeric" hint={`${tolls.length} FASTag entries on this rental`} />
            </FormRow>
            <FormRow>
              <Field
                label="Fines / penalties (₹)"
                value={fine}
                onChangeText={setFine}
                keyboardType="numeric"
                hint={
                  [
                    tr?.lateFee ? `Late fee ${formatINR(tr.lateFee)} (${tr.lateHoursCharged} h × ${formatINR(tr.lateFeePerHour)})` : '',
                    tr?.extraKmCharge ? `Extra km ${formatINR(tr.extraKmCharge)} (${tr.extraKm} km × ${formatINR(tr.extraKmRate)})` : '',
                    dueFinesTotal ? `Fines on file ${formatINR(dueFinesTotal)} (${dueFines.map((x) => x.type).join(', ')})` : '',
                  ]
                    .filter(Boolean)
                    .join(' + ') || (agreement?.fines.length ? 'Tap a rule below to add, or enter an amount' : 'Late return, traffic challans, etc.')
                }
              />
              <Field label="Damage charges (₹)" value={damage} onChangeText={setDamage} keyboardType="numeric" hint={newMarks ? `${newMarks} new damage mark(s) at return` : 'No new damage recorded'} />
            </FormRow>
            {agreement?.fines.length ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4, marginBottom: 8 }}>
                {agreement.fines.map((af) => (
                  <Button
                    key={af.id}
                    label={`+ ${af.label} (${formatINR(af.amount)})`}
                    size="sm"
                    variant="outline"
                    onPress={() => setFine(String((parseInt(fine.replace(/[^0-9]/g, ''), 10) || 0) + af.amount))}
                  />
                ))}
              </View>
            ) : null}
            <Divider />
            <Line label="Security deposit received" value={formatINR(depositPaid)} />
            {depositPaid === 0 && booking.depositAmount > 0 ? (
              <Text style={[styles.cardSub, { color: colors.danger }]}>
                No deposit receipt is recorded for this booking ({formatINR(booking.depositAmount)} was asked). Without it, all charges become balance due. Record the deposit in Billing → Payments &amp; Refunds if the customer paid it.
              </Text>
            ) : null}
            <Line label="Deductions" value={settlement.extras ? `− ${formatINR(settlement.extras)}` : formatINR(0)} />
            <Line label={settlement.due ? 'Balance due from customer' : 'Refund to customer'} value={formatINR(settlement.due || settlement.refund)} strong />
            <View style={styles.actionsRow}>
              <Button
                label={closing ? 'Closing…' : 'Complete rental'}
                disabled={closing || fuelPending}
                icon={(c) => <CheckCircle2 size={16} color={c} />}
                onPress={() => void settle()}
              />
            </View>
            <Text style={styles.cardSub}>
              Charges are taken from the deposit first. The rest of the deposit is logged as a refund in Billing → Payments &amp; Refunds; anything above the deposit stays on the booking as balance due. The car is released.
            </Text>
          </Card>
          </FormScope>
        );
      }
      default: {
        const extras = (booking.fuelCharges ?? 0) + (booking.tollCharges ?? 0) + (booking.fineCharges ?? 0) + (booking.damageCharges ?? 0);
        return (
          <Card tone="soft">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Receipt size={20} color={colors.secondaryText} />
              <Text style={styles.cardTitle}>Rental completed{booking.completedAt ? ` · ${formatDate(booking.completedAt)}` : ''}</Text>
            </View>
            <Divider />
            <Line label="Rental amount" value={formatINR(booking.totalAmount)} />
            <Line label="Fuel" value={formatINR(booking.fuelCharges ?? 0)} />
            <Line label="Tolls" value={formatINR(booking.tollCharges ?? 0)} />
            <Line label="Fines" value={formatINR(booking.fineCharges ?? 0)} />
            <Line label="Damage" value={formatINR(booking.damageCharges ?? 0)} />
            <Line label="Km driven" value={`${formatKm(tr?.kmSoFar ?? booking.kmDriven ?? 0)}${tr?.kmAllowed ? ` (${formatKm(tr.kmAllowed)} included)` : ''}`} />
            {tr?.startedAt ? <Line label="Handed over" value={tr.startedAt} /> : null}
            {tr?.returnedAt ? <Line label="Returned" value={`${tr.returnedAt} · ${tr.usedLabel} used of ${tr.bookedLabel}`} /> : null}
            {tr ? <Line label="Return status" value={tr.returnStatus.label} /> : null}
            <Divider />
            {booking.settlement ? (
              <>
                <Line label="Taken from the deposit" value={formatINR(booking.settlement.fromDeposit)} />
                <Line label="Deposit refund" value={formatINR(booking.settlement.refund)} strong />
                {booking.settlement.balanceDue > 0 ? (
                  <>
                    <Line label="Balance due after the deposit" value={formatINR(booking.settlement.balanceDue)} />
                    <Line label="Still to collect" value={formatINR(chargesOutstanding(booking, payments))} strong />
                    {chargesOutstanding(booking, payments) > 0 ? (
                      <View style={styles.actionsRow}>
                        <Button label="Record payment (Return charges)" icon={(c) => <Receipt size={16} color={c} />} onPress={() => router.push('/finance?tab=payments-and-refunds' as any)} />
                      </View>
                    ) : (
                      <Badge label="Balance paid" tone="success" />
                    )}
                  </>
                ) : null}
                <Text style={styles.cardSub}>Closed by {booking.settlement.by}</Text>
              </>
            ) : (
              <Line label="Deposit refunded" value={formatINR(Math.max(0, booking.depositAmount - extras))} strong />
            )}
          </Card>
        );
      }
    }
  };

  return (
    <Screen>
      <PageHeader
        eyebrow="Rental workflow"
        title={`${booking.id} · ${booking.customerName}`}
        subtitle={`${booking.vehicleName} · ${formatDate(booking.pickupDate, false)} → ${formatDate(booking.returnDate, false)}`}
        back
        actions={
          <>
            <StatusBadge status={booking.status} />
            {overdue ? <Badge label="Overdue" tone="danger" /> : null}
            <Button label="Download PDF" variant="outline" size="sm" icon={(c) => <Download size={14} color={c} />} onPress={() => downloadBookingPdf(booking, vehicle, customer)} />
          </>
        }
      />

      <View style={{ marginTop: 8 }}>
        <Stepper steps={RENTAL_STEPS} current={booking.status === 'Cancelled' ? -1 : step} />
      </View>

      <SplitView
        sideWidth={380}
        main={
          <View>
            <Section title="Next step" style={{ marginTop: 16 }}>
              {nextCard()}
            </Section>
            {canEditBookings && ['Quoted', 'Pending', 'Confirmed'].includes(booking.status) ? (
              <Section title="Booking changes">
                <Card>
                  <Text style={styles.cardSub}>
                    Before pickup you can move this booking to other dates or cancel it. The customer is told in the app.
                    {booking.datesChanged ? ` Dates last changed by ${booking.datesChanged.by} (was ${booking.datesChanged.was}).` : ''}
                  </Text>
                  <View style={styles.actionsRow}>
                    <Button label="Change dates" variant="outline" icon={(c) => <CalendarClock size={16} color={c} />} onPress={() => setChanging('dates')} />
                    <Button label="Cancel booking" variant="danger" icon={(c) => <XCircle size={16} color={c} />} onPress={() => setChanging('cancel')} />
                  </View>
                </Card>
              </Section>
            ) : null}
            <Section title="Extensions">
              <ExtensionsCard booking={booking} canEdit={canEditBookings} onExtend={() => setExtending(true)} />
            </Section>
            <Section title="Records">
              <Card padded={false}>
                <RecordRow
                  icon={<FileSignature size={16} color={colors.primaryText} />}
                  title="Rental agreement"
                  detail={agreement ? `${agreement.id} · signed ${formatDate(agreement.signedDate, false)} · ${agreement.status}` : 'Not signed yet'}
                  action={agreement || step >= 2 ? <Button label={agreement ? 'View' : 'Prepare'} size="sm" variant="outline" onPress={() => router.push(`/bookings/${enc}/agreement` as any)} /> : null}
                />
                <RecordRow
                  icon={<ClipboardCheck size={16} color={colors.primaryText} />}
                  title="Pickup inspection"
                  detail={pickup ? `${pickup.id} · fuel ${pickup.fuelPercent}% · ${formatKm(pickup.odometerKm)} · ${pickup.damageMarks.length} mark(s)` : 'Pending'}
                  action={pickup ? <Button label="View" size="sm" variant="outline" onPress={() => router.push(`/bookings/${enc}/inspection?type=Pickup` as any)} /> : null}
                />
                <RecordRow
                  icon={<ClipboardCheck size={16} color={colors.primaryText} />}
                  title="Return inspection"
                  detail={ret ? `${ret.id} · fuel ${ret.fuelPercent}% · ${formatKm(ret.odometerKm)} · est. damage ${formatINR(ret.estimatedDamageCost)}` : 'Pending'}
                  action={ret ? <Button label="View" size="sm" variant="outline" onPress={() => router.push(`/bookings/${enc}/inspection?type=Return` as any)} /> : null}
                />
                <RecordRow
                  icon={<KeyRound size={16} color={colors.primaryText} />}
                  title="FASTag tolls"
                  detail={`${tolls.length} entries · ${formatINR(tolls.reduce((s, l) => s + l.amount, 0))}${unbilledTolls ? ` · ${formatINR(unbilledTolls)} unbilled` : ''}`}
                  action={isOps ? <Button label="FASTag" size="sm" variant="ghost" onPress={() => router.push('/fastag' as any)} /> : null}
                  last={!(canSeeRoutes && (booking.status === 'Active' || booking.status === 'Completed'))}
                />
                {canSeeRoutes && (booking.status === 'Active' || booking.status === 'Completed') ? (
                  <RecordRow
                    icon={<RouteIcon size={16} color={colors.primaryText} />}
                    title="Trip route"
                    detail={booking.status === 'Active' ? 'Where the car has gone since handover (GPS)' : 'Where the car went during this rental (GPS)'}
                    action={<Button label="View route" size="sm" variant="outline" onPress={() => router.push(`/tracking?tab=route-history&booking=${enc}` as any)} />}
                    last
                  />
                ) : null}
              </Card>
            </Section>
          </View>
        }
        side={
          <Section title="Booking summary" style={{ marginTop: 16 }}>
            <Card>
              <VehiclePhoto source={vehicle?.imageAsset} style={styles.carImage} accessibilityLabel={booking.vehicleName} />
              <Text style={styles.cardTitle}>{booking.vehicleName}</Text>
              <Text style={styles.cardSub}>
                {booking.vehicleNumber} · {booking.vehicleCategory}
              </Text>
              <Divider />
              <Line label="Customer" value={booking.customerName} />
              <Line label="Phone" value={booking.customerPhone || '—'} />
              <Line label="Reservation date" value={formatDate(booking.createdAt)} />
              <Line label="Pickup" value={`${formatDate(booking.pickupDate, false)} · ${booking.pickupTime}`} />
              <Line label="Return" value={`${formatDate(booking.returnDate, false)} · ${booking.returnTime}${extensionSummary(booking).approved.length ? ' (extended)' : ''}`} />
              {extensionSummary(booking).pending ? <Line label="Extension asked" value={`${extensionLabel(extensionSummary(booking).pending!)} · waiting for you`} /> : null}
              <Line label="Pickup location" value={booking.pickupLocation} />
              <Line label="Term · days" value={`${booking.term} · ${booking.days}${booking.extraHours ? ` days + ${booking.extraHours} h` : ''}`} />
              <Line label="Purpose" value={booking.purpose} />
              {booking.tripReason ? <Line label="Trip (from customer)" value={tripLabel(booking)} /> : null}
              <Line label="Classification" value={booking.classification} />
              <Line label="Payment" value={booking.paymentStatus} />
              <Divider />
              <QuoteLines booking={booking} />
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 }}>
                <Bell size={14} color={reminder === 'none' ? colors.muted : colors.warmText} />
                <Text style={[styles.cardSub, { flex: 1 }]}>
                  {reminder === 'sent'
                    ? `Pickup reminder sent${booking.reminderLog ? ` ${new Date(booking.reminderLog.sentAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · ${booking.reminderLog.channels.length ? booking.reminderLog.channels.map((c) => (c === 'app' ? 'app' : 'WhatsApp')).join(' + ') : 'not delivered'}` : ''}`
                    : reminder === 'scheduled'
                      ? `Pickup reminder scheduled for ${formatDate(booking.reminderScheduledFor!, false)}`
                      : booking.status === 'Confirmed'
                        ? 'Pickup reminder due — sent automatically within a few minutes'
                        : 'No pickup reminder scheduled'}
                </Text>
                {booking.status === 'Confirmed' && isOps ? (
                  <Button
                    label={reminding ? 'Sending…' : reminder === 'sent' ? 'Send again' : 'Send now'}
                    variant="outline"
                    size="sm"
                    disabled={reminding}
                    onPress={async () => {
                      setReminding(true);
                      await sendReminder(booking.id);
                      setReminding(false);
                    }}
                  />
                ) : null}
              </View>
              {booking.reminderLog?.whatsappError ? <Text style={[styles.cardSub, { color: colors.warmText, marginTop: 4 }]}>WhatsApp: {booking.reminderLog.whatsappError}</Text> : null}
              {isOps && booking.customerId ? (
                <Button label="Open customer profile" variant="ghost" size="sm" onPress={() => router.push(`/customers/${booking.customerId}` as any)} style={{ marginTop: 8 }} />
              ) : null}
            </Card>
          </Section>
        }
      />
      {extending ? <ExtendRentalSheet booking={booking} onClose={() => setExtending(false)} /> : null}
      {changing === 'dates' ? <ChangeDatesSheet booking={booking} onClose={() => setChanging(null)} /> : null}
      {changing === 'cancel' ? <CancelBookingSheet booking={booking} onClose={() => setChanging(null)} /> : null}
      <ConfirmDialog
        visible={pendingAction !== null}
        title={pendingAction === 'confirm' ? 'Confirm this booking?' : 'Cancel this quote?'}
        message={pendingAction === 'confirm' ? `${booking.vehicleName} will be reserved for ${booking.customerName} and the pickup reminder scheduled.` : 'The quote will be cancelled and the vehicle released.'}
        confirmLabel={pendingAction === 'confirm' ? 'Confirm booking' : 'Cancel quote'}
        danger={pendingAction === 'cancel'}
        onConfirm={() => {
          if (pendingAction === 'confirm') confirmBooking(booking.id);
          else cancelBooking(booking.id);
          setPendingAction(null);
        }}
        onCancel={() => setPendingAction(null)}
      />
    </Screen>
  );
}

function QuoteLines({ booking }: { booking: Booking }) {
  // Extension days are charged separately (their own line), so the base line shows the original days
  const ext = extensionSummary(booking);
  const baseDays = Math.max(1, booking.days - ext.days);
  return (
    <View style={{ marginTop: 8 }}>
      <Line label={`${formatINR(booking.baseRatePerDay)} × ${baseDays} days`} value={formatINR(booking.baseRatePerDay * baseDays)} />
      {ext.approved.length ? <Line label={`Extensions (${ext.approved.map(extensionLabel).join(', ')})`} value={formatINR(ext.subtotal)} /> : null}
      {booking.discount ? <Line label="Discounts" value={`− ${formatINR(booking.discount)}`} /> : null}
      <Line label="GST (18%)" value={formatINR(booking.tax)} />
      <Line label="Total" value={formatINR(booking.totalAmount)} strong />
      <Line label="Refundable deposit" value={formatINR(booking.depositAmount)} />
    </View>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.lineStrong]}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.lineStrong]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

function RecordRow({ icon, title, detail, action, last }: { icon: React.ReactNode; title: string; detail: string; action?: React.ReactNode; last?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.recordRow, last && { borderBottomWidth: 0 }]}>
      <View style={styles.recordIcon}>{icon}</View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.recordTitle}>{title}</Text>
        <Text style={styles.cardSub} numberOfLines={2}>
          {detail}
        </Text>
      </View>
      {action}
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
    cardSub: {
      color: colors.muted,
      fontSize: 13,
      marginTop: 2,
      lineHeight: 18,
      flexShrink: 1,
    },
    noGps: {
      marginTop: 4,
      padding: 14,
      borderRadius: 12,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: colors.line,
      backgroundColor: colors.bg2,
    },
    actionsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 10,
      marginTop: 16,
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
      flexShrink: 1,
    },
    lineStrong: {
      color: colors.txt,
      fontSize: 15,
      fontWeight: '800',
    },
    carImage: {
      width: '100%',
      aspectRatio: VEHICLE_PHOTO_ASPECT,
      marginBottom: 10,
    },
    recordRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 14,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    recordIcon: {
      width: 34,
      height: 34,
      borderRadius: 10,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    recordTitle: {
      color: colors.txt,
      fontSize: 14,
      fontWeight: '700',
    },
  });
