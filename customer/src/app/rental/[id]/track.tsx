import React, { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Car, ExternalLink, MapPin } from 'lucide-react-native';
import { useApp } from '../../../context/AppContext';
import { Badge, Button, Card, EmptyState, GpsMapPlaceholder, KeyValueGrid, PageHeader, ProgressBar, Screen, Section, SimulatedNote } from '../../../components/kit';
import { api } from '../../../lib/api';
import { elapsedDays, isOverdue } from '../../../lib/lifecycle';
import { formatDate, formatKm } from '../../../lib/format';

const ROUTE = [
  { x: 0.08, y: 0.82 },
  { x: 0.2, y: 0.7 },
  { x: 0.34, y: 0.72 },
  { x: 0.42, y: 0.5 },
  { x: 0.56, y: 0.44 },
  { x: 0.66, y: 0.3 },
];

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

export default function TrackRentalScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookingId = decodeURIComponent(id ?? '');
  const { bookings, vehicles, currentCustomerId, today } = useApp();
  const booking = bookings.find((b) => b.id === bookingId && b.customerId === currentCustomerId);
  const vehicle = vehicles.find((v) => v.id === booking?.vehicleId);
  const [live, setLive] = useState<LiveBookingGps | null>(null);

  useEffect(() => {
    if (!booking || booking.status !== 'Active') return;
    let mounted = true;
    const load = () => {
      api<LiveBookingGps>(`/me/bookings/${encodeURIComponent(booking.id)}/gps`)
        .then((res) => {
          if (mounted) setLive(res);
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

  const overdue = isOverdue(booking, today);
  const pos = live?.position;
  const hasLiveFix = Boolean(live?.connected && pos && pos.lat !== null && pos.lng !== null);
  const elapsed = elapsedDays(booking, today);
  const durationLabel = booking.extraHours ? `${booking.days}d + ${booking.extraHours}h` : `${booking.days} ${booking.days === 1 ? 'day' : 'days'}`;

  return (
    <Screen>
      <PageHeader
        eyebrow="Active rental"
        title="Track my car"
        subtitle={`${booking.vehicleName} · ${booking.vehicleNumber}`}
        back
        actions={<Badge label={overdue ? 'Return overdue' : booking.returnInspectionId ? 'Return inspected' : 'On trip'} tone={overdue ? 'danger' : booking.returnInspectionId ? 'warning' : 'success'} />}
      />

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
              <Button
                label="Open in Google Maps"
                size="sm"
                icon={(c) => <ExternalLink size={14} color={c} />}
                onPress={() => void Linking.openURL(`https://maps.google.com/?q=${pos.lat},${pos.lng}`)}
              />
              <MapPin size={16} color="#0C3B2E" />
            </View>
          </Card>
        ) : (
          <GpsMapPlaceholder
            height={260}
            route={ROUTE}
            markers={[
              { id: 'start', label: 'Pickup', x: ROUTE[0].x, y: ROUTE[0].y, tone: 'neutral' },
              { id: 'now', label: vehicle.gps.area, ...ROUTE[ROUTE.length - 1], tone: overdue ? 'danger' : 'primary' },
            ]}
            caption={`Sample GPS · updated ${vehicle.gps.updatedAt}`}
          />
        )}
      </Section>

      <Section title="Trip">
        <Card>
          <KeyValueGrid
            cols={2}
            items={[
              { label: 'Start', value: `${formatDate(booking.pickupDate, false)}, ${booking.pickupTime}` },
              { label: 'Return by', value: `${formatDate(booking.returnDate, false)}, ${booking.returnTime}` },
              { label: 'Duration', value: `Day ${Math.min(elapsed, booking.days)} of ${durationLabel}` },
              { label: 'Driven so far', value: formatKm(booking.kmDriven ?? 0) },
              { label: 'Status', value: hasLiveFix && pos ? (pos.ignition ? `Moving at ${pos.speedKmh ?? 0} km/h` : 'Parked') : vehicle.gps.ignitionOn ? `Moving at ${vehicle.gps.speedKmh} km/h` : 'Parked' },
              { label: 'Return status', value: overdue ? 'Overdue' : booking.returnInspectionId ? 'Inspected · pending settlement' : 'Active' },
            ]}
          />
          <ProgressBar value={Math.min(1, elapsed / Math.max(1, booking.days))} tone={overdue ? 'danger' : 'primary'} />
        </Card>
      </Section>
      {!hasLiveFix ? <SimulatedNote>Live Traccar GPS coordinates appear automatically once this vehicle&apos;s tracker reports.</SimulatedNote> : null}
    </Screen>
  );
}
