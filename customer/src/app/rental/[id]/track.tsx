import React, { useEffect, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Car, ExternalLink, MapPin, MapPinOff } from 'lucide-react-native';
import { useApp } from '../../../context/AppContext';
import { Badge, Button, Card, EmptyState, KeyValueGrid, PageHeader, ProgressBar, Screen, Section } from '../../../components/kit';
import { api } from '../../../lib/api';
import { formatDate, formatKm } from '../../../lib/format';
import { useThemeColors } from '../../../theme';
import type { RentalTracking } from '../../../types';

interface LiveBookingGps {
  connected: boolean;
  position: {
    deviceId: string;
    name: string;
    status: string;
    lat: number | null;
    lng: number | null;
    speedKmh: number | null;
    at: string | null;
    ignition: boolean | null;
  } | null;
}

const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  return `${Math.round(mins / 60)} h ago`;
};

const leftLabel = (h: number) => {
  if (h < 1) return `${Math.max(0, Math.round(h * 60))} min left`;
  const d = Math.floor(h / 24);
  const rest = Math.round(h - d * 24);
  return `${d ? `${d} day${d === 1 ? '' : 's'}${rest ? ` ${rest} h` : ''}` : `${Math.round(h)} h`} left`;
};

export default function TrackRentalScreen() {
  const colors = useThemeColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookingId = decodeURIComponent(id ?? '');
  const { bookings, vehicles, currentCustomerId } = useApp();
  const booking = bookings.find((b) => b.id === bookingId && b.customerId === currentCustomerId);
  const vehicle = vehicles.find((v) => v.id === booking?.vehicleId);
  const [live, setLive] = useState<LiveBookingGps | null>(null);
  const [trip, setTrip] = useState<RentalTracking | null>(null);

  useEffect(() => {
    if (!booking || booking.status !== 'Active') return;
    let mounted = true;
    const enc = encodeURIComponent(booking.id);
    const load = () => {
      api<LiveBookingGps>(`/me/bookings/${enc}/gps`)
        .then((res) => {
          if (mounted) setLive(res);
        })
        .catch(() => undefined);
      api<RentalTracking>(`/me/bookings/${enc}/tracking`)
        .then((res) => {
          if (mounted) setTrip(res);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 20_000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [booking]);

  if (!booking || !vehicle || booking.status !== 'Active') {
    return (
      <Screen>
        <PageHeader title="Track my car" back />
        <EmptyState title="Tracking isn't available" message="GPS tracking is shown while your rental is active." icon={(c) => <Car size={22} color={c} />} />
      </Screen>
    );
  }

  const pos = live?.position;
  const hasLiveFix = Boolean(live?.connected && pos && pos.lat !== null && pos.lng !== null);
  const late = (trip?.lateMinutes ?? 0) > 0 && !trip?.returnedAt;
  const status = trip?.returnStatus ?? { label: 'On trip', tone: 'success' as const };
  // No GPS device on this car, or it has not reported yet: say so, never show a made-up position
  const noGps = !live
    ? 'Looking for the car’s GPS…'
    : !live.connected
      ? 'Live location is not available right now.'
      : !trip?.gps?.linked
        ? 'This car has no GPS tracker linked.'
        : 'The car’s GPS tracker has not reported a location yet.';

  return (
    <Screen>
      <PageHeader eyebrow="Active rental" title="Track my car" subtitle={`${booking.vehicleName} · ${booking.vehicleNumber}`} back actions={<Badge label={status.label} tone={status.tone} />} />

      <Section title="Live location" style={{ marginTop: 12 }}>
        {hasLiveFix && pos ? (
          <Card style={{ gap: 12 }}>
            <KeyValueGrid
              cols={2}
              items={[
                { label: 'GPS status', value: pos.status === 'online' ? 'Online' : 'Offline' },
                { label: 'Speed', value: `${pos.speedKmh ?? 0} km/h` },
                { label: 'Coordinates', value: `${pos.lat!.toFixed(5)}, ${pos.lng!.toFixed(5)}` },
                { label: 'Last ping', value: ago(pos.at) },
              ]}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Button label="Open in Google Maps" size="sm" icon={(c) => <ExternalLink size={14} color={c} />} onPress={() => void Linking.openURL(`https://maps.google.com/?q=${pos.lat},${pos.lng}`)} />
              <MapPin size={16} color={colors.primaryText} />
            </View>
          </Card>
        ) : (
          <Card style={{ alignItems: 'center', gap: 8, paddingVertical: 24 }}>
            <MapPinOff size={26} color={colors.muted} />
            <Text style={{ color: colors.txt, fontSize: 14, fontWeight: '700', textAlign: 'center' }}>{noGps}</Text>
            <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center' }}>Your trip details below are kept up to date by KeyGo.</Text>
          </Card>
        )}
      </Section>

      <Section title="Trip">
        <Card>
          <KeyValueGrid
            cols={2}
            items={[
              { label: 'Picked up', value: trip?.startedAt ?? `${formatDate(booking.pickupDate, false)}, ${booking.pickupTime}` },
              { label: 'Return by', value: `${formatDate(booking.returnDate, false)}, ${booking.returnTime}` },
              { label: 'Time used', value: trip ? `${trip.usedLabel} of ${trip.bookedLabel}` : '—' },
              {
                label: late ? 'Late by' : 'Time left',
                value: trip ? (late ? status.label.replace('Overdue ', '') : trip.hoursLeft != null ? leftLabel(trip.hoursLeft) : '—') : '—',
              },
              { label: 'Driven so far', value: `${formatKm(trip?.kmSoFar ?? booking.kmDriven ?? 0)}${trip?.kmAllowed ? ` of ${formatKm(trip.kmAllowed)} included` : ''}` },
              { label: 'Car', value: hasLiveFix && pos ? (pos.ignition ? `Moving at ${pos.speedKmh ?? 0} km/h` : 'Parked') : '—' },
            ]}
          />
          <ProgressBar value={Math.min(1, trip?.progress ?? 0)} tone={late ? 'danger' : 'primary'} />
          {late ? (
            <Text style={{ color: colors.danger, fontSize: 12, marginTop: 10, fontWeight: '700' }}>
              Your return time has passed. Please return the car or ask KeyGo to extend.{trip?.lateFeePerHour ? ` A late fee of ₹${trip.lateFeePerHour.toLocaleString('en-IN')} per hour applies.` : ''}
            </Text>
          ) : null}
          {trip && trip.extraKm > 0 ? (
            <Text style={{ color: colors.danger, fontSize: 12, marginTop: 6 }}>
              {formatKm(trip.extraKm)} over the included km (₹{trip.extraKmRate} per extra km).
            </Text>
          ) : null}
        </Card>
      </Section>
    </Screen>
  );
}
