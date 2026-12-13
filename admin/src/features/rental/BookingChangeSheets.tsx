'use client';

import { CheckCircle2, Clock3, TriangleAlert } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Button, ChipGroup, Field, FormRow, FormSheet } from '../../components/kit';
import { SelectField } from '../../components/portal/SelectField';
import { DateField } from '../../components/ui/DateField';
import { addDaysYmd, textToYmd, todayYmd } from '../../components/ui/DateCalendar';
import { useApp } from '../../context/AppContext';
import { api } from '../../lib/api';
import { holdWarning, type CarHold } from '../../lib/holds';
import { daysBetween, formatDate, formatINR } from '../../lib/format';
import { computeQuote } from '../../lib/pricing';
import { useThemeColors } from '../../theme';
import type { Booking } from '../../types';

/** Pickup and return times, every half hour ("10:00 AM"). */
const TIMES = Array.from({ length: 48 }, (_, i) => {
  const h = Math.floor(i / 2);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${i % 2 ? '30' : '00'} ${h < 12 ? 'AM' : 'PM'}`;
});
const timeOption = (t: string) => TIMES.find((x) => x === t.trim().toUpperCase().replace(/^(\d):/, '0$1:')) ?? '10:00 AM';

/**
 * Move a booking that has not started to new pickup and return times. Shows whether the car is free then (the
 * server's check, leaving this booking out) and the new price; the server re-prices it, checks clashes again and
 * resets the pickup reminder.
 */
export function ChangeDatesSheet({ booking, onClose }: { booking: Booking; onClose: () => void }) {
  const colors = useThemeColors();
  const { vehicles, rescheduleBooking } = useApp();
  const [pickupDate, setPickupDate] = useState(booking.pickupDate);
  const [pickupTime, setPickupTime] = useState(timeOption(booking.pickupTime));
  const [returnDate, setReturnDate] = useState(booking.returnDate);
  const [returnTime, setReturnTime] = useState(timeOption(booking.returnTime));
  const [saving, setSaving] = useState(false);
  const [check, setCheck] = useState<{ key: string; state: 'checking' | 'free' | 'busy' | 'error'; clashes: Booking[]; holds?: CarHold[] } | null>(null);

  const vehicle = vehicles.find((v) => v.id === booking.vehicleId);
  const days = daysBetween(pickupDate, returnDate);
  const unchanged = pickupDate === booking.pickupDate && returnDate === booking.returnDate && pickupTime === timeOption(booking.pickupTime) && returnTime === timeOption(booking.returnTime);
  const quote = vehicle && days >= 1 ? computeQuote(vehicle, days, booking.term, booking.manualDiscount ?? 0) : null;
  const key = days >= 1 ? [pickupDate, pickupTime, returnDate, returnTime].join('|') : '';

  useEffect(() => {
    if (!key) return;
    let live = true;
    const t = setTimeout(() => {
      setCheck({ key, state: 'checking', clashes: [] });
      const q = new URLSearchParams({ vehicleId: booking.vehicleId, pickupDate, pickupTime, returnDate, returnTime, except: booking.id });
      api<{ available: boolean; clashes: Booking[]; holds?: CarHold[] }>(`/admin/bookings/availability?${q.toString()}`)
        .then((r) => live && setCheck({ key, state: r.available ? 'free' : 'busy', clashes: r.clashes, holds: r.holds }))
        .catch(() => live && setCheck({ key, state: 'error', clashes: [] }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = check && check.key === key ? check : null;

  const save = async () => {
    setSaving(true);
    const saved = await rescheduleBooking(booking.id, { pickupDate, pickupTime, returnDate, returnTime });
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <FormSheet
      visible
      title={`Change dates · ${booking.id}`}
      onClose={onClose}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label={saving ? 'Saving…' : 'Save new dates'} disabled={saving || unchanged || days < 1 || now?.state === 'busy'} onPress={save} />
        </>
      }>
      <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 12 }}>
        Now: {formatDate(booking.pickupDate)} {booking.pickupTime} → {formatDate(booking.returnDate)} {booking.returnTime} · {booking.vehicleName}
      </Text>
      <FormRow>
        <DateField label="Pickup date" required value={pickupDate} onChange={setPickupDate} min={todayYmd()} />
        <SelectField label="Pickup time" required value={pickupTime} options={TIMES} onChange={setPickupTime} />
      </FormRow>
      <FormRow>
        <DateField
          label="Return date"
          required
          value={returnDate}
          onChange={setReturnDate}
          min={addDaysYmd(textToYmd(pickupDate) ?? todayYmd(), 1)}
          rangeFrom={textToYmd(pickupDate)}
          error={days < 1 ? 'Return must be after pickup' : undefined}
        />
        <SelectField label="Return time" required value={returnTime} options={TIMES} onChange={setReturnTime} />
      </FormRow>

      {days >= 1 && !unchanged ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {now?.state === 'busy' ? (
              <TriangleAlert size={16} color={colors.danger} />
            ) : now?.state === 'free' ? (
              <CheckCircle2 size={16} color={colors.primaryText} />
            ) : (
              <Clock3 size={16} color={colors.muted} />
            )}
            <Text style={{ color: now?.state === 'busy' ? colors.danger : colors.txt, fontSize: 13.5, flex: 1 }}>
              {now?.state === 'busy'
                ? `${booking.vehicleName} is booked then: ${now.clashes.map((c) => `${c.id} (${formatDate(c.pickupDate, false)} ${c.pickupTime} – ${formatDate(c.returnDate, false)} ${c.returnTime})`).join(', ')}`
                : now?.state === 'free'
                  ? `${booking.vehicleName} is free for these dates and times.`
                  : now?.state === 'error'
                    ? 'Could not check now — the server checks again when you save.'
                    : 'Checking…'}
            </Text>
          </View>
          {holdWarning(now?.holds) ? <Text style={{ color: colors.warmText, fontSize: 13 }}>⚠ {holdWarning(now?.holds)}</Text> : null}
          {quote ? (
            <Text style={{ color: colors.txt, fontSize: 13.5 }}>
              {days} day{days === 1 ? '' : 's'} · new total <Text style={{ fontWeight: '800' }}>{formatINR(quote.total)}</Text>
              {quote.total !== booking.totalAmount ? ` (was ${formatINR(booking.totalAmount)}${booking.paymentStatus !== 'Unpaid' ? ' — settle the difference with the customer' : ''})` : ' (same as before)'}
            </Text>
          ) : null}
          {booking.status === 'Confirmed' ? <Text style={{ color: colors.muted, fontSize: 12.5 }}>The pickup reminder moves to the new date and the customer is told in the app.</Text> : null}
        </View>
      ) : null}
    </FormSheet>
  );
}

const REASONS = ['Customer asked', 'Car not available', 'No payment', 'Other'] as const;

/** Cancel a quotation or a confirmed booking that has not started. The reason is shown to the customer. */
export function CancelBookingSheet({ booking, onClose }: { booking: Booking; onClose: () => void }) {
  const colors = useThemeColors();
  const { cancelBooking } = useApp();
  const [pick, setPick] = useState<(typeof REASONS)[number]>('Customer asked');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const reason = pick === 'Other' ? note.trim() : note.trim() ? `${pick}: ${note.trim()}` : pick;
  const error = reason.length < 3 ? 'Write the reason' : undefined;

  const save = async () => {
    setTouched(true);
    if (error) return;
    setSaving(true);
    const saved = await cancelBooking(booking.id, reason);
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <FormSheet
      visible
      title={`Cancel ${booking.id}?`}
      onClose={onClose}
      footer={
        <>
          <Button label="Keep booking" variant="ghost" onPress={onClose} />
          <Button label={saving ? 'Cancelling…' : 'Cancel booking'} variant="danger" disabled={saving} onPress={save} />
        </>
      }>
      <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 12 }}>
        {booking.customerName} · {booking.vehicleName} · {formatDate(booking.pickupDate)} → {formatDate(booking.returnDate)}. The car is released for these dates
        {booking.status === 'Confirmed' ? ', the pickup reminder is not sent,' : ''} and the customer sees the reason in the app.
        {booking.paymentStatus !== 'Unpaid' ? ' Refund any money paid as per your cancellation policy.' : ''}
      </Text>
      <Text style={{ color: colors.txt, fontSize: 12, fontWeight: '700', marginBottom: 6 }}>Reason</Text>
      <ChipGroup options={REASONS} value={pick} onChange={setPick} />
      <Field
        label={pick === 'Other' ? 'Reason' : 'Details (optional)'}
        required={pick === 'Other'}
        value={note}
        onChangeText={setNote}
        placeholder="e.g. Plans changed, will book again next month"
        error={touched ? error : undefined}
        style={{ marginTop: 12 }}
      />
    </FormSheet>
  );
}
