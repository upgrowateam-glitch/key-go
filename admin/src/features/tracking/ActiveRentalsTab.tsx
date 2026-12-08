import { useRouter } from '@/shims/expo-router';
import { AlertTriangle, Gauge, KeyRound, MapPin, Navigation, Route } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, ChipGroup, EmptyState, Grid, ProgressBar, Section, SegmentedControl, StatTile } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { daysBetween, formatDate, formatINR, formatKm } from '../../lib/format';
import { elapsedDays, isOverdue, rentalDurationLabel, returnStatusLabel } from '../../lib/lifecycle';
import { ago, useGpsFeed, type CarPosition } from '../../services/gps';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import type { Booking } from '../../types';
import { FilterGroup, ListToolbar, Pager, usePaged } from '../agreements/listTools';
import { leftLabel, useActiveTracking, useUtilization, type RentalTracking } from '../../services/tracking';

const FILTERS = ['All', 'On time', 'Overdue'] as const;
type Filter = (typeof FILTERS)[number];
const SORTS = ['Return date', 'Longest running', 'Km driven', 'Customer A-Z'] as const;
type Sort = (typeof SORTS)[number];

export default function ActiveRentalsTab() {
  const router = useRouter();
  const { cols, isPhone } = useResponsive();
  const { bookings, vehicles, today } = useApp();
  const { feed } = useGpsFeed();
  const [filter, setFilter] = useState<Filter>('All');
  const [sort, setSort] = useState<Sort>('Return date');
  const [query, setQuery] = useState('');

  const { data: tracking } = useActiveTracking(bookings);
  const { data: util } = useUtilization(30, undefined, vehicles.length);
  const trackById = useMemo(() => new Map((tracking?.rentals ?? []).map((t) => [t.bookingId, t])), [tracking]);
  const liveByVehicle = useMemo(() => new Map((feed?.cars ?? []).map((c) => [c.vehicleId, c])), [feed]);
  const active = useMemo(() => bookings.filter((b) => b.status === 'Active'), [bookings]);
  // Overdue as the server works it out (past the return time and not yet returned)
  const late = useCallback(
    (b: Booking) => {
      const t = trackById.get(b.id);
      return t ? t.lateMinutes > 0 && !t.returnedAt : isOverdue(b, today);
    },
    [trackById, today]
  );
  const overdueCount = active.filter(late).length;
  const totalKm = active.reduce((s, b) => s + (trackById.get(b.id)?.kmSoFar ?? b.kmDriven ?? 0), 0);
  const fleetAvg = util?.fleetAvg ?? 0;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return active
      .filter((b) => (filter === 'All' ? true : filter === 'Overdue' ? late(b) : !late(b)))
      .filter((b) => !q || [b.id, b.customerName, b.vehicleName, b.vehicleNumber].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) =>
        sort === 'Customer A-Z'
          ? a.customerName.localeCompare(b.customerName)
          : sort === 'Km driven'
            ? (trackById.get(b.id)?.kmSoFar ?? b.kmDriven ?? 0) - (trackById.get(a.id)?.kmSoFar ?? a.kmDriven ?? 0)
            : sort === 'Longest running'
              ? a.pickupDate.localeCompare(b.pickupDate)
              : a.returnDate.localeCompare(b.returnDate)
      );
  }, [active, filter, query, sort, late, trackById]);
  const paged = usePaged(shown, `${filter}|${sort}|${query}`, 8);

  const filtersActive = filter !== 'All' || !!query || sort !== 'Return date';
  const reset = () => {
    setFilter('All');
    setSort('Return date');
    setQuery('');
  };

  return (
    <View>
      <Grid cols={cols(2, 2, 4)}>
        <StatTile label="Active rentals" value={active.length} emphasis icon={(c) => <KeyRound size={16} color={c} />} onPress={() => setFilter('All')} />
        <StatTile
          label="Overdue returns"
          value={overdueCount}
          tone={overdueCount ? 'danger' : 'success'}
          hint={overdueCount ? 'Tap to filter' : 'All on time'}
          icon={(c) => <AlertTriangle size={16} color={c} />}
          onPress={() => setFilter(overdueCount ? 'Overdue' : 'All')}
        />
        <StatTile label="Km driven (active)" value={formatKm(totalKm)} tone="info" icon={(c) => <Route size={16} color={c} />} />
        <StatTile label="Fleet utilization" value={`${fleetAvg}%`} tone="primary" hint="Last 30 days" icon={(c) => <Gauge size={16} color={c} />} onPress={() => router.replace('/tracking?tab=utilization')} />
      </Grid>

      <Section title="Active rentals" subtitle={`${shown.length} of ${active.length} shown`}>
        <ListToolbar query={query} onQuery={setQuery} placeholder="Booking, customer or vehicle" onReset={filtersActive ? reset : undefined}>
          <SegmentedControl options={FILTERS} value={filter} onChange={setFilter} />
          <FilterGroup label="Sort by">
            <ChipGroup options={SORTS} value={sort} onChange={setSort} scroll={isPhone} />
          </FilterGroup>
        </ListToolbar>
        {shown.length === 0 ? (
          <Card>
            <EmptyState
              title={active.length ? 'No rentals match' : 'No active rentals'}
              message={active.length ? 'No rentals in this filter.' : 'Rentals appear here once the pickup inspection is done.'}
              icon={(c) => <Navigation size={22} color={c} />}
              action={filtersActive ? <Button label="Show all" variant="outline" size="sm" onPress={reset} /> : undefined}
            />
          </Card>
        ) : (
          <Grid cols={cols(1, 2, 2)}>
            {paged.pageRows.map((b) => (
              <RentalCard
                key={b.id}
                booking={b}
                tracking={trackById.get(b.id)}
                liveGps={liveByVehicle.get(b.vehicleId)}
                today={today}
                onOpen={() => router.push(`/bookings/${encodeURIComponent(b.id)}`)}
              />
            ))}
          </Grid>
        )}
        <Pager paged={paged} />
      </Section>
    </View>
  );
}

/** What to show for a car's GPS: live position, linked but silent, not linked, or the GPS server not reachable. Never sample data. */
export function gpsText(t?: RentalTracking, live?: CarPosition) {
  const pos = live ?? t?.gps?.position ?? null;
  if (pos && pos.lat != null)
    return {
      label: `${pos.status === 'online' ? 'Live' : 'Last seen'} · ${pos.speedKmh ?? 0} km/h (${pos.lat.toFixed(4)}, ${pos.lng?.toFixed(4)})`,
      sub: `GPS updated ${ago(pos.at)}`,
      live: pos.status === 'online',
    };
  if (t?.gps && !t.gps.connected) return { label: 'GPS server not reachable', sub: 'Check System → Integrations', live: false };
  if (t?.gps?.linked) return { label: 'GPS device linked · no signal yet', sub: 'The device has not sent a location', live: false };
  return { label: 'No GPS device linked', sub: 'Add the GPS device ID in Fleet to track this car', live: false };
}

function RentalCard({ booking: b, tracking: t, liveGps, today, onOpen }: { booking: Booking; tracking?: RentalTracking; liveGps?: CarPosition; today: string; onOpen: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const overdue = t ? t.lateMinutes > 0 && !t.returnedAt : isOverdue(b, today);
  const elapsed = elapsedDays(b, today);
  const left = Math.max(0, daysBetween(today, b.returnDate));
  const retStatus = t?.returnStatus ?? returnStatusLabel(b, today);
  const durationText = t?.bookedLabel ?? rentalDurationLabel(b);
  const gps = gpsText(t, liveGps);
  const gpsLabel = gps.label;

  return (
    <Card onPress={onOpen}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }} accessibilityLabel={`Rental ${b.id}, ${b.customerName}, ${retStatus.label}`}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.cellTitle} numberOfLines={1}>
            {b.customerName}
          </Text>
          <Text style={styles.cellSub} numberOfLines={1}>
            {b.id} · {b.vehicleName} · {b.vehicleNumber}
          </Text>
        </View>
        <Badge label={retStatus.label} tone={retStatus.tone} />
      </View>

      <View style={{ marginTop: 10, gap: 3 }}>
        <Text style={styles.metaLabel}>
          Planned: <Text style={{ color: colors.txt, fontWeight: '600' }}>{formatDate(b.pickupDate, false)} · {b.pickupTime}</Text> →{' '}
          <Text style={{ color: colors.txt, fontWeight: '600' }}>{formatDate(b.returnDate, false)} · {b.returnTime}</Text>
        </Text>
        {t?.startedAt ? (
          <Text style={styles.metaLabel}>
            Handed over: <Text style={{ color: colors.txt, fontWeight: '600' }}>{t.startedAt}</Text>
            {t.returnedAt ? (
              <>
                {' '}
                · Returned: <Text style={{ color: colors.txt, fontWeight: '600' }}>{t.returnedAt}</Text>
              </>
            ) : null}
          </Text>
        ) : null}
      </View>

      <View style={{ marginTop: 10 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
          <Text style={styles.metaLabel}>{t ? `Used ${t.usedLabel} of ${durationText}` : `Day ${elapsed} of ${durationText}`}</Text>
          <Text style={[styles.metaLabel, overdue && { color: colors.danger, fontWeight: '700' }]}>
            {overdue
              ? t
                ? `${t.returnStatus.label}${t.lateFee ? ` · late fee ${formatINR(t.lateFee)}` : ''}`
                : `Was due ${formatDate(b.returnDate, false)} · ${b.returnTime}`
              : t?.hoursLeft != null
                ? leftLabel(t.hoursLeft)
                : left === 0
                  ? `Due today · ${b.returnTime}`
                  : `${left}d remaining`}
          </Text>
        </View>
        <ProgressBar value={t ? Math.min(1, t.progress) : b.days ? elapsed / b.days : 0} tone={overdue ? 'danger' : 'primary'} />
      </View>

      <View style={styles.metaRow}>
        <View style={styles.metaItem}>
          <Route size={14} color={colors.muted} />
          <Text style={styles.metaText}>
            {formatKm(t?.kmSoFar ?? b.kmDriven ?? 0)} so far
            {t?.kmAllowed ? ` of ${formatKm(t.kmAllowed)} included` : ''}
            {t?.kmSource === 'gps' ? ' (GPS)' : t?.kmSource === 'odometer update' ? ' (odometer)' : ''}
          </Text>
        </View>
        {t && t.extraKm > 0 ? (
          <Text style={[styles.metaText, { color: colors.danger }]}>
            +{formatKm(t.extraKm)} extra · {formatINR(t.extraKmCharge)}
          </Text>
        ) : null}
        <View style={[styles.metaItem, { flexShrink: 1 }]}>
          <MapPin size={14} color={gps.live ? colors.primaryText : colors.muted} />
          <Text style={styles.metaText} numberOfLines={1}>
            {gpsLabel}
          </Text>
        </View>
      </View>
      <Text style={styles.updated}>{gps.sub}</Text>
    </Card>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    cellTitle: { color: colors.txt, fontSize: 14, fontWeight: '700' },
    cellSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    metaLabel: { color: colors.muted, fontSize: 12 },
    metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.line },
    metaItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    metaText: { color: colors.txt, fontSize: 12, fontWeight: '600', flexShrink: 1 },
    updated: { color: colors.muted, fontSize: 11, marginTop: 6 },
  });
