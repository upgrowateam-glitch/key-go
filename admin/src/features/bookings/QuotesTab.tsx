import { useRouter } from '@/shims/expo-router';
import { BadgeCheck, CalendarCheck, Clock3, Download, FileText, IndianRupee, Inbox, Plus, RefreshCw, Send, TriangleAlert, X } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Badge, Button, ChipGroup, Column, ConfirmDialog, DataTable, EmptyState, Grid, StatTile, StatusBadge } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { findConflicts } from '../../lib/availability';
import { api } from '../../lib/api';
import { holdWarning, type CarHold } from '../../lib/holds';
import { downloadBookingPdf } from '../../lib/documentsPdf';
import { formatDate, formatINR, formatINRCompact, tripLabel } from '../../lib/format';
import { useThemedStyles } from '../../theme';
import type { Booking } from '../../types';
import { FilterGroup, ListToolbar } from '../agreements/listTools';
import { ListPager, usePaged } from '../fleet/ListPager';
import { makeStyles } from './shared';

const SORT_KEYS = ['Newest', 'Pickup date', 'Amount'] as const;
const SHOW = ['All', 'Booking requests', 'Quotes'] as const;
type Show = (typeof SHOW)[number];

/** "Paid ₹6,416 by UPI · 123456789012": what the customer paid for a booking request. */
const paidLine = (b: Booking) => (b.request ? `Paid ${formatINR(b.request.amount)}${b.request.method === 'Test' ? ' (test mode, no money)' : ` by ${b.request.method}`}` : '');
type SortKey = (typeof SORT_KEYS)[number];
const SORTERS: Record<SortKey, (a: Booking, b: Booking) => number> = {
  Newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  'Pickup date': (a, b) => a.pickupDate.localeCompare(b.pickupDate),
  Amount: (a, b) => b.totalAmount - a.totalAmount,
};

/** "Wed 25 Nov, 11:42 am" in India time. */
const validLabel = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function QuotesTab() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { cols } = useResponsive();
  const { bookings, vehicles, customers, today, confirmBooking, cancelBooking, renewQuote, sendQuote } = useApp();
  const [sending, setSending] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('Pickup date');
  const [show, setShow] = useState<Show>('All');
  const [confirming, setConfirming] = useState<Booking | null>(null);
  const [cancelling, setCancelling] = useState<Booking | null>(null);
  // customers holding this car right now in the app (a warning; staff may still confirm)
  const [holds, setHolds] = useState<{ id: string; list: CarHold[] } | null>(null);
  useEffect(() => {
    if (!confirming) return;
    let live = true;
    api<CarHold[]>(`/admin/bookings/${confirming.id}/holds`)
      .then((list) => live && setHolds({ id: confirming.id, list }))
      .catch(() => live && setHolds(null));
    return () => {
      live = false;
    };
  }, [confirming]);
  const holdNote = confirming && holds?.id === confirming.id ? holdWarning(holds.list) : '';

  const quotes = useMemo(() => bookings.filter((b) => b.status === 'Quoted' || b.status === 'Pending'), [bookings]);
  const requests = quotes.filter((b) => b.request);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return quotes
      .filter((b) => show === 'All' || (show === 'Booking requests') === !!b.request)
      .filter((b) => !q || [b.id, b.customerName, b.customerPhone, b.vehicleName, b.vehicleNumber, b.tripReason, b.request?.ref].some((s) => (s ?? '').toLowerCase().includes(q)))
      // booking requests (customers waiting) first
      .sort((a, b) => Number(!!b.request) - Number(!!a.request) || SORTERS[sort](a, b));
  }, [quotes, query, sort, show]);
  const paged = usePaged(filtered);

  const clashes = (b: Booking) => findConflicts(bookings, b, { excludeBookingId: b.id, today });
  // a booking request the customer paid for never expires
  const expired = (b: Booking) => !b.request && !!b.quoteValidUntil && Date.parse(b.quoteValidUntil) < Date.now();
  const share = async (b: Booking) => {
    setSending(b.id);
    await sendQuote(b.id);
    setSending(null);
  };

  const columns: Column<Booking>[] = [
    { key: 'id', label: 'Booking', flex: 0.7, minWidth: 90, render: (b) => <Text style={styles.link} accessibilityRole="link" onPress={() => router.push(`/bookings/${encodeURIComponent(b.id)}` as any)}>{b.id}</Text> },
    {
      key: 'customer',
      label: 'Customer',
      flex: 1.2,
      minWidth: 130,
      render: (b) => (
        <View>
          <Text style={styles.cellStrong} numberOfLines={1}>{b.customerName}</Text>
          <Text style={styles.cellSub} numberOfLines={1}>{b.customerPhone}</Text>
          {b.tripReason ? <Text style={styles.cellSub} numberOfLines={2}>Trip: {tripLabel(b)}</Text> : null}
        </View>
      ),
    },
    {
      key: 'vehicle',
      label: 'Vehicle',
      flex: 1.3,
      minWidth: 140,
      render: (b) => (
        <View>
          <Text style={styles.cellStrong} numberOfLines={1}>{b.vehicleName}</Text>
          {clashes(b).length ? <Badge label={`Clashes with ${clashes(b)[0].id}`} tone="danger" icon={(c) => <TriangleAlert size={11} color={c} />} /> : <Text style={styles.cellSub}>{b.vehicleNumber}</Text>}
        </View>
      ),
    },
    {
      key: 'dates',
      label: 'Trip',
      flex: 1.2,
      minWidth: 130,
      render: (b) => (
        <View>
          <Text style={styles.cell}>{formatDate(b.pickupDate, false)} – {formatDate(b.returnDate, false)}</Text>
          <Text style={styles.cellSub}>{b.term} · {b.days}d</Text>
        </View>
      ),
    },
    {
      key: 'amount',
      label: 'Total',
      flex: 0.8,
      minWidth: 110,
      align: 'right',
      render: (b) => (
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={styles.cellStrong}>{formatINR(b.totalAmount)}</Text>
          {b.request ? <Text style={styles.cellSub}>{paidLine(b)}</Text> : null}
          {b.request && b.request.method !== 'Test' ? <Text style={styles.cellSub}>Deposit {formatINR(b.request.deposit)} + advance {formatINR(b.request.advance)}</Text> : null}
        </View>
      ),
    },
    {
      key: 'valid',
      label: 'Valid until',
      flex: 0.9,
      minWidth: 110,
      render: (b) =>
        b.request ? (
          <Text style={styles.cellSub}>Paid: does not expire</Text>
        ) : !b.quoteValidUntil ? (
          <Text style={styles.cellSub}>—</Text>
        ) : expired(b) ? (
          <Badge label="Expired" tone="danger" icon={(c) => <Clock3 size={11} color={c} />} />
        ) : (
          <Text style={styles.cell}>{validLabel(b.quoteValidUntil)}</Text>
        ),
    },
    {
      key: 'status',
      label: 'Status',
      flex: 1,
      minWidth: 140,
      render: (b) =>
        b.request ? (
          <View style={{ gap: 4, alignItems: 'flex-start' }}>
            <Badge label="Booking request" tone="info" icon={(c) => <Inbox size={11} color={c} />} />
            {b.request.verified ? (
              <Badge label={b.request.method === 'Razorpay' ? 'Paid online ✓' : b.request.method === 'Test' ? 'No payment (test)' : 'Payment verified ✓'} tone="success" icon={(c) => <BadgeCheck size={11} color={c} />} />
            ) : (
              <Badge label="Payment to check" tone="warning" icon={(c) => <IndianRupee size={11} color={c} />} />
            )}
            {b.request.method === 'UPI' ? <Text style={styles.cellSub}>UPI ref {b.request.ref}</Text> : null}
          </View>
        ) : (
          <StatusBadge status={b.status} />
        ),
    },
    {
      key: 'actions',
      label: 'Actions',
      flex: 2.2,
      minWidth: 340,
      render: (b) => (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {expired(b) ? (
            <Button label="Renew" size="sm" icon={(c) => <RefreshCw size={14} color={c} />} onPress={() => renewQuote(b.id)} />
          ) : (
            <Button label="Confirm" size="sm" disabled={clashes(b).length > 0} icon={(c) => <CalendarCheck size={14} color={c} />} onPress={() => setConfirming(b)} />
          )}
          {b.request ? null : (
            <Button
              label={sending === b.id ? 'Sending…' : b.quoteSentAt ? 'Sent ✓' : 'WhatsApp'}
              variant="outline"
              size="sm"
              disabled={sending === b.id || expired(b)}
              icon={(c) => <Send size={14} color={c} />}
              onPress={() => share(b)}
            />
          )}
          <Button
            label="Download PDF"
            variant="outline"
            size="sm"
            icon={(c) => <Download size={14} color={c} />}
            onPress={() =>
              downloadBookingPdf(
                b,
                vehicles.find((v) => v.id === b.vehicleId),
                b.customerId ? customers.find((c) => c.id === b.customerId) : undefined,
              )
            }
          />
          <Button label="Cancel" variant="ghost" size="sm" icon={(c) => <X size={14} color={c} />} onPress={() => setCancelling(b)} />
        </View>
      ),
    },
  ];

  return (
    <View>
      <Grid cols={cols(2, 3, 3)} style={{ marginBottom: 4 }}>
        <StatTile
          label="Booking requests"
          value={requests.length}
          tone="info"
          hint={`${requests.filter((b) => !b.request?.verified).length} payment${requests.filter((b) => !b.request?.verified).length === 1 ? '' : 's'} to check`}
          icon={(c) => <Inbox size={16} color={c} />}
        />
        <StatTile
          label="Open quotes"
          value={quotes.length - requests.length}
          tone="primary"
          hint={`Worth ${formatINRCompact(quotes.filter((b) => !b.request).reduce((s, b) => s + b.totalAmount, 0))}`}
          icon={(c) => <FileText size={16} color={c} />}
        />
        <StatTile
          label="Clashes or expired"
          value={quotes.filter((b) => clashes(b).length > 0 || expired(b)).length}
          tone="warning"
          hint="Renew or change before confirming"
          icon={(c) => <TriangleAlert size={16} color={c} />}
        />
      </Grid>
      <ListToolbar
        query={query}
        onQuery={setQuery}
        placeholder="Booking ID, customer, phone, vehicle, plate or UPI ref"
        onReset={
          sort !== 'Pickup date' || show !== 'All'
            ? () => {
                setSort('Pickup date');
                setShow('All');
              }
            : undefined
        }>
        <FilterGroup label="Show">
          <ChipGroup options={SHOW} value={show} onChange={setShow} scroll />
        </FilterGroup>
        <FilterGroup label="Sort by">
          <ChipGroup options={SORT_KEYS} value={sort} onChange={setSort} scroll />
        </FilterGroup>
      </ListToolbar>
      <DataTable
        columns={columns}
        rows={paged.rows}
        rowKey={(b) => b.id}
        empty={
          <EmptyState
            title={quotes.length ? 'Nothing matches' : 'No booking requests or quotes'}
            message={quotes.length ? 'Try a different search.' : 'Customers\' booking requests appear here after they pay. Staff can also make a quote in Create Booking.'}
            icon={(c) => <FileText size={22} color={c} />}
            action={quotes.length ? undefined : <Button label="Create booking" size="sm" icon={(c) => <Plus size={14} color={c} />} onPress={() => router.push('/bookings?tab=create-booking' as any)} />}
          />
        }
      />
      <ListPager paged={paged} />
      <Text style={[styles.cardSub, { marginTop: 8 }]}>
        Booking request: the customer has paid the deposit and advance. Verify their documents, then press Verify payment at the bottom of their Documents page; the booking confirms by itself. WhatsApp sends a quotation from KeyGo's linked number (System → Reminders & Notifications → WhatsApp & SMS Settings).
      </Text>

      <ConfirmDialog
        visible={confirming !== null}
        title={`Confirm ${confirming?.id ?? ''}?`}
        message={
          confirming
            ? `${confirming.vehicleName} will be held for ${confirming.customerName} from ${formatDate(confirming.pickupDate, false)} to ${formatDate(confirming.returnDate)}. A pickup reminder is scheduled for two days before.${
                confirming.request && !confirming.request.verified ? ' The payment must be verified first (Verify payment on the customer\'s Documents page).' : ''
              }${holdNote ? `\n\n⚠ ${holdNote}` : ''}`
            : undefined
        }
        confirmLabel="Confirm booking"
        onConfirm={() => {
          if (confirming) confirmBooking(confirming.id);
          setConfirming(null);
        }}
        onCancel={() => setConfirming(null)}
      />
      <ConfirmDialog
        visible={cancelling !== null}
        title={`Cancel ${cancelling?.id ?? ''}?`}
        message={
          cancelling?.request && cancelling.request.amount > 0
            ? `The customer paid ${formatINR(cancelling.request.amount)} (${cancelling.request.method} ${cancelling.request.ref}). After declining, refund it in Billing → Transactions & Payments. The customer is told the booking was declined.`
            : 'The quote will be marked as cancelled and can no longer be confirmed.'
        }
        confirmLabel={cancelling?.request ? 'Decline request' : 'Cancel quote'}
        danger
        onConfirm={() => {
          if (cancelling) cancelBooking(cancelling.id);
          setCancelling(null);
        }}
        onCancel={() => setCancelling(null)}
      />
    </View>
  );
}
