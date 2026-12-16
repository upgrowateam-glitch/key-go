import { useRouter } from '@/shims/expo-router';
import { CalendarCheck2, CheckCircle2, IndianRupee, Route } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, ChipGroup, EmptyState, Grid, Section, StatTile } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { formatDate, formatINR, formatINRCompact, formatKm } from '../../lib/format';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import type { Booking } from '../../types';
import { FilterGroup, ListToolbar, Pager, usePaged } from '../agreements/listTools';

const SORTS = ['Latest closed', 'Highest amount', 'Km driven', 'Customer A-Z'] as const;
type Sort = (typeof SORTS)[number];

/** When the rental was closed: the return inspection time, else the planned return date. */
const closedOn = (b: Booking) => (b.completedAt ?? b.returnDate).slice(0, 10);

/** Rentals → Closed Rentals: finished rentals (car returned and the rental closed), newest first. */
export default function ClosedRentalsTab() {
  const router = useRouter();
  const { cols, isPhone } = useResponsive();
  const { bookings, today } = useApp();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('Latest closed');

  const closed = useMemo(() => bookings.filter((b) => b.status === 'Completed'), [bookings]);
  const month = today.slice(0, 7);
  const thisMonth = closed.filter((b) => closedOn(b).startsWith(month));
  const balanceDue = closed.reduce((s, b) => s + (b.settlement?.balanceDue ?? 0), 0);
  const withBalance = closed.filter((b) => (b.settlement?.balanceDue ?? 0) > 0).length;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return closed
      .filter((b) => !q || [b.id, b.customerName, b.customerPhone, b.vehicleName, b.vehicleNumber].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) =>
        sort === 'Customer A-Z'
          ? a.customerName.localeCompare(b.customerName)
          : sort === 'Highest amount'
            ? b.totalAmount - a.totalAmount
            : sort === 'Km driven'
              ? (b.kmDriven ?? 0) - (a.kmDriven ?? 0)
              : closedOn(b).localeCompare(closedOn(a))
      );
  }, [closed, query, sort]);
  const paged = usePaged(shown, `${query}|${sort}`, 8);

  const filtersActive = !!query || sort !== 'Latest closed';
  const reset = () => {
    setQuery('');
    setSort('Latest closed');
  };

  return (
    <View>
      <Grid cols={cols(2, 3, 3)}>
        <StatTile label="Closed rentals" value={closed.length} emphasis icon={(c) => <CheckCircle2 size={16} color={c} />} />
        <StatTile label="Closed this month" value={thisMonth.length} tone="info" icon={(c) => <CalendarCheck2 size={16} color={c} />} />
        <StatTile
          label="Balance still due"
          value={formatINRCompact(balanceDue)}
          tone={balanceDue ? 'warning' : 'success'}
          hint={withBalance ? `${withBalance} rental${withBalance === 1 ? '' : 's'} with charges to collect` : 'Nothing to collect'}
          icon={(c) => <IndianRupee size={16} color={c} />}
        />
      </Grid>

      <Section title="Closed rentals" subtitle={`${shown.length} of ${closed.length} shown`}>
        <ListToolbar query={query} onQuery={setQuery} placeholder="Booking, customer, phone or vehicle" onReset={filtersActive ? reset : undefined}>
          <FilterGroup label="Sort by">
            <ChipGroup options={SORTS} value={sort} onChange={setSort} scroll={isPhone} />
          </FilterGroup>
        </ListToolbar>
        {shown.length === 0 ? (
          <Card>
            <EmptyState
              title={closed.length ? 'No rentals match' : 'No closed rentals yet'}
              message={closed.length ? 'Try another search.' : 'A rental appears here once the return inspection closes it.'}
              icon={(c) => <CheckCircle2 size={22} color={c} />}
              action={filtersActive ? <Button label="Show all" variant="outline" size="sm" onPress={reset} /> : undefined}
            />
          </Card>
        ) : (
          <Grid cols={cols(1, 2, 2)}>
            {paged.pageRows.map((b) => (
              <ClosedCard key={b.id} booking={b} onOpen={() => router.push(`/bookings/${encodeURIComponent(b.id)}`)} />
            ))}
          </Grid>
        )}
        <Pager paged={paged} />
      </Section>
    </View>
  );
}

function ClosedCard({ booking: b, onOpen }: { booking: Booking; onOpen: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const s = b.settlement;
  const due = s?.balanceDue ?? 0;
  const extra = s ? s.total : (b.damageCharges ?? 0) + (b.fuelCharges ?? 0) + (b.tollCharges ?? 0) + (b.fineCharges ?? 0);
  return (
    <Card onPress={onOpen}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }} accessibilityLabel={`Closed rental ${b.id}, ${b.customerName}`}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>
            {b.customerName}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {b.id} · {b.vehicleName} · {b.vehicleNumber}
          </Text>
        </View>
        {due > 0 ? <Badge label={`${formatINR(due)} due`} tone="warning" /> : <Badge label="Closed" tone="success" />}
      </View>

      <View style={{ marginTop: 10, gap: 3 }}>
        <Text style={styles.meta}>
          Rented: <Text style={styles.strong}>{formatDate(b.pickupDate, false)} · {b.pickupTime}</Text> →{' '}
          <Text style={styles.strong}>{formatDate(b.returnDate, false)} · {b.returnTime}</Text>
        </Text>
        <Text style={styles.meta}>
          Closed: <Text style={styles.strong}>{formatDate(closedOn(b), false)}</Text>
          {s?.by ? ` by ${s.by}` : ''}
        </Text>
      </View>

      <View style={styles.metaRow}>
        <View style={styles.metaItem}>
          <Route size={14} color={colors.muted} />
          <Text style={styles.metaText}>{b.kmDriven != null ? formatKm(b.kmDriven) : 'Km not recorded'}</Text>
        </View>
        <Text style={styles.metaText}>Rental {formatINR(b.totalAmount)}</Text>
        {extra > 0 ? <Text style={styles.metaText}>Return charges {formatINR(extra)}</Text> : null}
        {s && s.refund > 0 ? <Text style={[styles.metaText, { color: colors.success }]}>Refunded {formatINR(s.refund)}</Text> : null}
      </View>
    </Card>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    title: { color: colors.txt, fontSize: 14, fontWeight: '700' },
    sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    meta: { color: colors.muted, fontSize: 12 },
    strong: { color: colors.txt, fontWeight: '600' },
    metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.line },
    metaItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    metaText: { color: colors.txt, fontSize: 12, fontWeight: '600' },
  });
