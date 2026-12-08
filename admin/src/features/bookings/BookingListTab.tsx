import { useRouter } from '@/shims/expo-router';
import { Bell, CalendarCheck, Car, CheckCircle2, Download, FileText, IndianRupee, Plus, RotateCcw, Send } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { Badge, Button, Card, Column, DataTable, EmptyState, Grid, ListRow, Section, StatTile, StatusBadge } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { downloadBookingPdf, downloadTablePdf } from '../../lib/documentsPdf';
import { daysBetween, formatDate, formatINR, formatINRCompact } from '../../lib/format';
import { useThemeColors, useThemedStyles } from '../../theme';
import type { Booking } from '../../types';
import { FilterBar, FilterOptions, type ActiveFilter } from '../fleet/FilterBar';
import { ListPager, usePaged } from '../fleet/ListPager';
import {
    BookingCard,
    categoryFilters,
    CLASS_FILTERS,
    CLASS_TONE,
    makeStyles,
    matchesStatus,
    ReminderIndicator,
    sendReminderLabel,
    STATUS_FILTERS,
    StatusFilter,
    TERM_FILTERS,
} from './shared';

const SORT_KEYS = ['Newest', 'Pickup date', 'Amount', 'Customer'] as const;
type SortKey = (typeof SORT_KEYS)[number];
const SORTERS: Record<SortKey, (a: Booking, b: Booking) => number> = {
  Newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  'Pickup date': (a, b) => a.pickupDate.localeCompare(b.pickupDate),
  Amount: (a, b) => b.totalAmount - a.totalAmount,
  Customer: (a, b) => a.customerName.localeCompare(b.customerName),
};

export function BookingListTab() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { isDesktop, cols } = useResponsive();
  const { bookings, vehicles, customers, today, sendReminder: sendReminderNow } = useApp();
  const [sending, setSending] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('All');
  const [term, setTerm] = useState<(typeof TERM_FILTERS)[number]>('All');
  const [classification, setClassification] = useState<(typeof CLASS_FILTERS)[number]>('All');
  const [category, setCategory] = useState<string>('All');
  const [sort, setSort] = useState<SortKey>('Newest');

  const vehicleById = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);
  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const month = today.slice(0, 7);

  const kpis = useMemo(() => {
    const quotes = bookings.filter((b) => b.status === 'Quoted' || b.status === 'Pending');
    const confirmed = bookings.filter((b) => b.status === 'Confirmed');
    const active = bookings.filter((b) => b.status === 'Active');
    const completedThisMonth = bookings.filter(
      (b) => b.status === 'Completed' && (b.completedAt ?? b.returnDate).startsWith(month)
    );
    const revenue = bookings
      .filter((b) => ['Confirmed', 'Active', 'Completed'].includes(b.status) && b.pickupDate.startsWith(month))
      .reduce((s, b) => s + b.totalAmount, 0);
    return {
      quotes: quotes.length,
      quotesValue: quotes.reduce((s, b) => s + b.totalAmount, 0),
      confirmed: confirmed.length,
      active: active.length,
      completed: completedThisMonth.length,
      revenue,
    };
  }, [bookings, month]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = bookings.filter(
      (b) =>
        matchesStatus(b, status) &&
        (term === 'All' || b.term === term) &&
        (classification === 'All' || b.classification === classification) &&
        (category === 'All' || b.vehicleCategory === category) &&
        (!q ||
          [b.id, b.customerName, b.customerPhone, b.vehicleName, b.vehicleNumber, b.pickupLocation].some((s) =>
            s.toLowerCase().includes(q)
          ))
    );
    return [...rows].sort(SORTERS[sort]);
  }, [bookings, query, status, term, classification, category, sort]);
  const paged = usePaged(filtered);

  // Pickups inside the two-day reminder window that have not been reminded yet
  const dueReminders = useMemo(
    () =>
      bookings
        .filter((b) => {
          if (b.status !== 'Confirmed' && b.status !== 'Quoted' && b.status !== 'Pending') return false;
          const d = daysBetween(today, b.pickupDate);
          return d >= 0 && d <= 2;
        })
        .sort((a, b) => (a.pickupDate < b.pickupDate ? -1 : 1)),
    [bookings, today]
  );
  const wasReminded = (b: Booking) => !!b.reminderSent;

  const activeFilters: ActiveFilter[] = [
    ...(status !== 'All' ? [{ key: 'status', label: `Status: ${status}`, onClear: () => setStatus('All') }] : []),
    ...(term !== 'All' ? [{ key: 'term', label: `Term: ${term}`, onClear: () => setTerm('All') }] : []),
    ...(category !== 'All' ? [{ key: 'category', label: `Category: ${category}`, onClear: () => setCategory('All') }] : []),
    ...(classification !== 'All' ? [{ key: 'class', label: `Type: ${classification}`, onClear: () => setClassification('All') }] : []),
  ];
  const filtersActive = !!query || activeFilters.length > 0;
  const resetFilters = () => {
    setQuery('');
    setStatus('All');
    setTerm('All');
    setClassification('All');
    setCategory('All');
    setSort('Newest');
  };

  const open = (b: Booking) => router.push(`/bookings/${encodeURIComponent(b.id)}` as any);
  const downloadPdf = (b: Booking) =>
    downloadBookingPdf(b, vehicleById.get(b.vehicleId), b.customerId ? customerById.get(b.customerId) : undefined);
  const downloadRegistryPdf = () =>
    downloadTablePdf({
      filename: 'keygo-bookings.pdf',
      title: 'Booking Registry',
      subtitle: `Showing ${filtered.length} of ${bookings.length} bookings`,
      headers: ['Booking', 'Customer', 'Vehicle', 'Pickup', 'Return', 'Amount', 'Status'],
      rows: filtered.map((b) => [
        b.id,
        `${b.customerName}\n${b.customerPhone}`,
        `${b.vehicleName}\n${b.vehicleNumber}`,
        `${formatDate(b.pickupDate, false)}\n${b.pickupTime}`,
        `${formatDate(b.returnDate, false)}\n${b.returnTime}`,
        formatINR(b.totalAmount),
        b.status,
      ]),
      weights: [1.1, 1.4, 1.5, 1.1, 1.1, 0.9, 0.9],
    });
  /** Sends the real pickup reminder now (in the customer app, and by WhatsApp when KeyGo's number is linked). */
  const sendReminder = async (b: Booking) => {
    if (sending) return;
    setSending(b.id);
    await sendReminderNow(b.id);
    setSending(null);
  };

  const columns: Column<Booking>[] = [
    {
      key: 'id',
      label: 'Booking',
      flex: 1,
      minWidth: 124,
      render: (b) => (
        <Text style={styles.cellStrong} numberOfLines={1}>
          {b.id}
        </Text>
      ),
    },
    {
      key: 'customer',
      label: 'Customer',
      flex: 1.3,
      minWidth: 145,
      render: (b) => (
        <View style={{ width: '100%', minWidth: 0 }}>
          <Text style={styles.cellStrong} numberOfLines={1}>
            {b.customerName}
          </Text>
          <Text style={styles.cellSub} numberOfLines={1}>
            {b.customerPhone}
          </Text>
        </View>
      ),
    },
    {
      key: 'vehicle',
      label: 'Vehicle',
      flex: 1.5,
      minWidth: 168,
      render: (b) => (
        <View style={{ width: '100%', minWidth: 0 }}>
          <Text style={styles.cellStrong} numberOfLines={1}>
            {b.vehicleName}
          </Text>
          <Text style={styles.cellSub} numberOfLines={1}>
            {b.vehicleCategory} · {b.vehicleNumber}
          </Text>
        </View>
      ),
    },
    { key: 'createdAt', label: 'Reserved', flex: 0.8, minWidth: 84, value: (b) => formatDate(b.createdAt, false) },
    {
      key: 'pickup',
      label: 'Pickup',
      flex: 0.9,
      minWidth: 96,
      render: (b) => (
        <View style={{ minWidth: 0 }}>
          <Text style={styles.cell} numberOfLines={1}>{formatDate(b.pickupDate, false)}</Text>
          <Text style={styles.cellSub} numberOfLines={1}>{b.pickupTime}</Text>
        </View>
      ),
    },
    {
      key: 'return',
      label: 'Return',
      flex: 0.9,
      minWidth: 96,
      render: (b) => (
        <View style={{ minWidth: 0 }}>
          <Text style={styles.cell} numberOfLines={1}>{formatDate(b.returnDate, false)}</Text>
          <Text style={styles.cellSub} numberOfLines={1}>{b.returnTime}</Text>
        </View>
      ),
    },
    {
      key: 'term',
      label: 'Term',
      flex: 0.7,
      minWidth: 74,
      render: (b) => (
        <View style={{ minWidth: 0 }}>
          <Text style={styles.cell} numberOfLines={1}>{b.term}</Text>
          <Text style={styles.cellSub} numberOfLines={1}>{b.days}d</Text>
        </View>
      ),
    },
    { key: 'purpose', label: 'Purpose', flex: 0.8, minWidth: 86, value: (b) => b.purpose },
    {
      key: 'class',
      label: 'Type',
      flex: 1,
      minWidth: 112,
      render: (b) => <Badge label={b.classification} tone={CLASS_TONE[b.classification]} />,
    },
    {
      key: 'amount',
      label: 'Amount',
      flex: 0.9,
      minWidth: 90,
      align: 'right',
      render: (b) => <Text style={styles.cellStrong}>{formatINR(b.totalAmount)}</Text>,
    },
    { key: 'status', label: 'Status', flex: 0.9, minWidth: 105, render: (b) => <StatusBadge status={b.status} /> },
    {
      key: 'reminder',
      label: 'Reminder',
      flex: 1.2,
      minWidth: 138,
      render: (b) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <ReminderIndicator booking={b} compact />
          {sendReminderLabel(b) ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`${sendReminderLabel(b)} to ${b.customerName}`}
              onPress={() => sendReminder(b)}
              hitSlop={8}
              style={styles.sendBtn}>
              <Send size={13} color={colors.primaryText} />
            </TouchableOpacity>
          ) : null}
        </View>
      ),
    },
    {
      key: 'open',
      label: '',
      flex: 1,
      minWidth: 150,
      render: (b) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Button label="Open" variant="outline" size="sm" onPress={() => open(b)} />
          <Button label="PDF" variant="outline" size="sm" icon={(c) => <Download size={13} color={c} />} onPress={() => downloadPdf(b)} />
        </View>
      ),
    },
  ];

  const empty = (
    <EmptyState
      title={bookings.length === 0 ? 'No bookings yet' : 'No bookings match'}
      message={bookings.length === 0 ? 'Create a quote to start a reservation.' : 'Try a different search or clear the filters.'}
      icon={(c) => <CalendarCheck size={22} color={c} />}
      action={
        filtersActive ? (
          <Button label="Reset filters" variant="outline" size="sm" icon={(c) => <RotateCcw size={14} color={c} />} onPress={resetFilters} />
        ) : (
          <Button label="Create booking" size="sm" icon={(c) => <Plus size={14} color={c} />} onPress={() => router.push('/bookings?tab=create-booking' as any)} />
        )
      }
    />
  );

  return (
    <View>
      <Grid cols={cols(2, 3, 5)} style={{ marginTop: 12 }}>
        <StatTile label="Open quotes" value={kpis.quotes} hint={`${formatINRCompact(kpis.quotesValue)} quoted`} tone="info" icon={(c) => <FileText size={16} color={c} />} />
        <StatTile label="Confirmed" value={kpis.confirmed} hint="Awaiting pickup" tone="success" icon={(c) => <CalendarCheck size={16} color={c} />} />
        <StatTile label="Active rentals" value={kpis.active} hint="Currently on rent" tone="violet" icon={(c) => <Car size={16} color={c} />} />
        <StatTile label="Completed this month" value={kpis.completed} hint={formatDate(`${month}-01`).split(' ').slice(1).join(' ')} tone="neutral" icon={(c) => <CheckCircle2 size={16} color={c} />} />
        <StatTile label="Revenue this month" value={formatINRCompact(kpis.revenue)} hint="Confirmed, active & completed pickups" emphasis icon={(c) => <IndianRupee size={16} color={c} />} />
      </Grid>

      {dueReminders.length > 0 ? (
        <Section title="Two-day pickup reminders" subtitle="Pickups within the next two days" style={{ marginTop: 8 }}>
          <Card style={{ paddingVertical: 4 }}>
            {dueReminders.map((b, i) => (
              <ListRow
                key={b.id}
                title={`${b.id} · ${b.customerName}`}
                subtitle={`${b.vehicleName} · pickup ${formatDate(b.pickupDate, false)} at ${b.pickupTime}`}
                right={
                  wasReminded(b) ? (
                    <Badge label="Reminder sent" tone="success" />
                  ) : (
                    <Button label={sending === b.id ? 'Sending…' : 'Send'} variant="outline" size="sm" disabled={sending === b.id || b.status !== 'Confirmed'} icon={(c) => <Send size={14} color={c} />} onPress={() => sendReminder(b)} />
                  )
                }
                style={i === dueReminders.length - 1 ? { borderBottomWidth: 0 } : undefined}
              />
            ))}
          </Card>
        </Section>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line }}>
          <Bell size={14} color={colors.muted} />
          <Text style={styles.cardSub}>No two-day pickup reminders due</Text>
        </View>
      )}

      <View style={{ marginTop: 14, zIndex: 20 }}>
        <FilterBar
          query={query}
          onQuery={setQuery}
          placeholder="Search booking ID, customer, phone, vehicle or plate..."
          active={activeFilters}
          onClearAll={resetFilters}
          sortOptions={SORT_KEYS}
          sort={sort}
          onSort={setSort}
          panel={
            <>
              <FilterOptions label="Status" options={STATUS_FILTERS} value={status} onChange={setStatus} />
              <FilterOptions label="Term" options={TERM_FILTERS} value={term} onChange={setTerm} />
              <FilterOptions label="Vehicle category" options={categoryFilters()} value={category} onChange={setCategory} />
              <FilterOptions label="Classification" options={CLASS_FILTERS} value={classification} onChange={setClassification} />
            </>
          }
        />
        <Text style={[styles.cardSub, { marginTop: 10 }]}>
          Showing {filtered.length} of {bookings.length} bookings
        </Text>
      </View>

      <Section
        title="Booking registry"
        subtitle="Open a booking to see its rental workflow"
        action={
          filtered.length > 0 ? (
            <Button label="Download PDF" variant="outline" size="sm" icon={(c) => <Download size={14} color={c} />} onPress={downloadRegistryPdf} />
          ) : undefined
        }>
        <View nativeID="keygo-print-doc">
          {isDesktop ? (
            <DataTable columns={columns} rows={paged.rows} rowKey={(b) => b.id} empty={empty} />
          ) : filtered.length === 0 ? (
            <Card>{empty}</Card>
          ) : (
            <Grid cols={cols(1, 2, 2)}>
              {paged.rows.map((b) => (
                <BookingCard
                  key={b.id}
                  booking={b}
                  vehicle={vehicleById.get(b.vehicleId)}
                  onPress={() => open(b)}
                  onDownloadPdf={() => downloadPdf(b)}
                  onSendReminder={() => sendReminder(b)}
                />
              ))}
            </Grid>
          )}
        </View>
        <ListPager paged={paged} />
        <Text style={[styles.cardSub, { marginTop: 8 }]}>
          Pickup reminders go out automatically before pickup (set the day and time in Settings → Booking policies), in the customer app and by
          WhatsApp when KeyGo&apos;s number is linked. The send button sends one now.
        </Text>
      </Section>
    </View>
  );
}
