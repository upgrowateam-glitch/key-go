import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Gift, Package, Pencil, Plus, Ticket, Trash2 } from 'lucide-react-native';
import { Avatar, Badge, Button, Card, ChipGroup, ConfirmDialog, DataTable, EmptyState, Field, FormRow, FormSheet, Grid, ProgressBar, Section, ToggleRow, type Column } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { useThemedStyles } from '../../theme';
import { api } from '../../lib/api';
import { formatDate, formatINR } from '../../lib/format';
import { giftsStore, type GiftItem } from '../../services/marketing';
import { ListToolbar, Pager, useListControls, WithStore } from '../notifications/listControls';
import type { Customer, LoyaltyRewardTier } from '../../types';
import { makeStyles, Metric, tierTone, TIER_ORDER } from './shared';

const GIFT_KINDS = ['Voucher', 'Upgrade', 'Merchandise'] as const;
const KIND_FILTERS = ['All', ...GIFT_KINDS] as const;
type KindFilter = (typeof KIND_FILTERS)[number];

/** A gift voucher kept by the server: ₹ off the customer's next rental, used once. */
interface Voucher {
  id: string;
  code: string;
  customerId: string;
  amount: number;
  title: string;
  validUntil: string;
  issuedBy?: string;
  issuedAt?: string;
  usedOn?: string | null;
  usedAt?: string | null;
}

/** Vouchers from the server; reloads when customers or bookings change (live updates). */
function useVouchers() {
  const { customers, bookings } = useApp();
  const [rows, setRows] = useState<Voucher[]>([]);
  const load = useCallback(() => {
    api<Voucher[]>('/admin/marketing/vouchers')
      .then((v) => setRows([...v].sort((a, b) => String(b.issuedAt ?? '').localeCompare(String(a.issuedAt ?? '')))))
      .catch(() => setRows([]));
  }, []);
  useEffect(() => {
    load();
  }, [load, customers, bookings]);
  return { rows, reload: load };
}

export default function GiftsRewardsTab() {
  const vouchers = useVouchers();
  return (
    <View>
      <RepeatCustomers vouchers={vouchers.rows} onIssued={vouchers.reload} />
      <VoucherList vouchers={vouchers.rows} />
      <WithStore store={giftsStore}>{(gifts, setGifts) => <GiftCatalog gifts={gifts} setGifts={setGifts} />}</WithStore>
    </View>
  );
}

// ---------------------------------------------------------------- repeat customers

function RepeatCustomers({ vouchers, onIssued }: { vouchers: Voucher[]; onIssued: () => void }) {
  const { customers, bookings, loyaltyTiers } = useApp();
  const styles = useThemedStyles(makeStyles);
  const { cols } = useResponsive();
  const [giftFor, setGiftFor] = useState<Customer | null>(null);

  const tiers = useMemo(() => [...loyaltyTiers].sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier)), [loyaltyTiers]);
  const repeat = useMemo(() => {
    const tripsOf = (id: string) => bookings.filter((b) => b.customerId === id && b.status === 'Completed').length;
    return customers.map((c) => ({ c, trips: tripsOf(c.id) })).filter((x) => x.trips >= 2 || TIER_ORDER.indexOf(x.c.loyaltyTier) >= 1);
  }, [customers, bookings]);
  const nextTier = (t: Customer['loyaltyTier']): LoyaltyRewardTier | undefined => tiers.find((x) => TIER_ORDER.indexOf(x.tier) === TIER_ORDER.indexOf(t) + 1);

  const list = useListControls(repeat, {
    search: (x) => `${x.c.name} ${x.c.phone}`,
    sorts: {
      'Highest tier': (a, b) => TIER_ORDER.indexOf(b.c.loyaltyTier) - TIER_ORDER.indexOf(a.c.loyaltyTier) || b.trips - a.trips,
      'Most trips': (a, b) => b.trips - a.trips,
      Name: (a, b) => a.c.name.localeCompare(b.c.name),
    },
    pageSize: 6,
  });

  return (
    <Section title="Repeat customers" subtitle="2+ completed rentals or Silver tier and above. KeyGo also gives a voucher by itself at your rental milestones (Automation)." style={{ marginTop: 0 }}>
      <ListToolbar controls={list} placeholder="Search name or phone" />
      {list.total === 0 ? (
        <Card>
          <EmptyState title="No repeat customers" message="Customers with two or more completed rentals will appear here." icon={(c) => <Gift size={22} color={c} />} />
        </Card>
      ) : (
        <Grid cols={cols(1, 2, 3)} gap={16}>
          {list.pageRows.map(({ c, trips: n }) => {
            const next = nextTier(c.loyaltyTier);
            const progress = next ? Math.min(1, n / next.minTrips) : 1;
            const open = vouchers.filter((v) => v.customerId === c.id && !v.usedOn).length;
            return (
              <Card key={c.id}>
                <View style={styles.custHead}>
                  <Avatar name={c.name} bg={c.avatarBg} size={40} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {c.name}
                    </Text>
                    <Text style={styles.meta} numberOfLines={1}>
                      {c.phone}
                    </Text>
                  </View>
                  <Badge label={c.loyaltyTier} tone={tierTone(c.loyaltyTier)} />
                </View>
                <View style={styles.metricsRow}>
                  <Metric label="Rentals" value={String(n)} />
                  <Metric label="Points" value={c.loyaltyPoints.toLocaleString('en-IN')} />
                  <Metric label="Since" value={formatDate(c.customerSince)} />
                </View>
                <View style={{ marginTop: 12 }}>
                  <View style={styles.progressHead}>
                    <Text style={styles.metricLabel}>{next ? `Rentals toward ${next.tier}` : 'Top tier reached'}</Text>
                    <Text style={styles.metricLabel}>{next ? `${Math.min(n, next.minTrips)}/${next.minTrips}` : '—'}</Text>
                  </View>
                  <ProgressBar value={progress} tone={next ? 'primary' : 'success'} />
                  <Text style={[styles.meta, { marginTop: 6 }]} numberOfLines={2}>
                    {next ? `Next reward: ${next.reward}` : 'Enjoys all VIP benefits'}
                  </Text>
                </View>
                <View style={{ marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  {open ? <Badge label={`${open} voucher${open > 1 ? 's' : ''} not used yet`} tone="success" /> : null}
                  <View style={{ flex: 1 }} />
                  <Button label="Give voucher" size="sm" variant={open ? 'outline' : 'highlight'} icon={(col) => <Gift size={12} color={col} />} onPress={() => setGiftFor(c)} />
                </View>
              </Card>
            );
          })}
        </Grid>
      )}
      <Pager controls={list} />
      {giftFor ? (
        <GiveVoucherSheet
          customer={giftFor}
          onClose={() => setGiftFor(null)}
          onDone={() => {
            setGiftFor(null);
            onIssued();
          }}
        />
      ) : null}
    </Section>
  );
}

function GiveVoucherSheet({ customer, onClose, onDone }: { customer: Customer; onClose: () => void; onDone: () => void }) {
  const { showToast } = useApp();
  const [amount, setAmount] = useState('500');
  const [title, setTitle] = useState('A thank-you gift from KeyGo');
  const [days, setDays] = useState('90');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const amountError = !/^[1-9]\d{0,5}$/.test(amount.trim()) ? 'Enter the amount in rupees' : undefined;
  const daysError = !/^[1-9]\d{0,3}$/.test(days.trim()) ? 'Enter the number of days' : undefined;

  const submit = async () => {
    setTouched(true);
    if (amountError || daysError || saving) return;
    setSaving(true);
    try {
      const v = await api<Voucher>('/admin/marketing/vouchers', { method: 'POST', body: { customerId: customer.id, amount: Number(amount), title: title.trim(), validDays: Number(days) } });
      showToast(`Voucher ${v.code} (${formatINR(v.amount)}) given to ${customer.name} · they got a message`);
      onDone();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormSheet
      visible
      title={`Give a voucher to ${customer.name}`}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label={saving ? 'Giving…' : 'Give voucher'} disabled={saving} onPress={() => void submit()} />
        </>
      }>
      <FormRow>
        <Field label="Amount (₹ off the next rental)" required value={amount} onChangeText={setAmount} keyboardType="number-pad" error={touched ? amountError : undefined} />
        <Field label="Valid for (days)" required value={days} onChangeText={setDays} keyboardType="number-pad" error={touched ? daysError : undefined} />
      </FormRow>
      <Field label="Title" value={title} onChangeText={setTitle} placeholder="e.g. Thanks for your fifth rental" />
      <Text style={{ fontSize: 12, opacity: 0.75 }}>
        The customer gets an app notification with the code (and WhatsApp if they said yes to offers). They enter the code when booking; it can be used once.
      </Text>
    </FormSheet>
  );
}

// ---------------------------------------------------------------- vouchers

const VOUCHER_FILTERS = ['All', 'Not used', 'Used', 'Expired'] as const;

function VoucherList({ vouchers }: { vouchers: Voucher[] }) {
  const { customers, today } = useApp();
  const [filter, setFilter] = useState<(typeof VOUCHER_FILTERS)[number]>('All');
  const customerName = (id: string) => customers.find((c) => c.id === id)?.name ?? id;
  const statusOf = (v: Voucher) => (v.usedOn ? 'Used' : v.validUntil < today ? 'Expired' : 'Not used');
  const filtered = useMemo(() => vouchers.filter((v) => filter === 'All' || statusOf(v) === filter), [vouchers, filter, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useListControls(filtered, { search: (v) => `${v.code} ${customerName(v.customerId)} ${v.title}`, pageSize: 8 });
  const columns: Column<Voucher>[] = [
    { key: 'code', label: 'Code', minWidth: 160, value: (v) => v.code },
    { key: 'customer', label: 'Customer', flex: 1.4, minWidth: 150, value: (v) => customerName(v.customerId) },
    { key: 'amount', label: 'Amount', minWidth: 90, align: 'right', value: (v) => formatINR(v.amount) },
    { key: 'title', label: 'Title', flex: 1.4, minWidth: 160, value: (v) => v.title },
    { key: 'valid', label: 'Valid until', minWidth: 110, value: (v) => formatDate(v.validUntil) },
    { key: 'by', label: 'Given by', minWidth: 130, value: (v) => v.issuedBy ?? '—' },
    {
      key: 'status',
      label: 'Status',
      minWidth: 150,
      render: (v) => {
        const st = statusOf(v);
        return <Badge label={st === 'Used' ? `Used on ${v.usedOn}` : st} tone={st === 'Used' ? 'info' : st === 'Expired' ? 'neutral' : 'success'} />;
      },
    },
  ];
  return (
    <Section title="Gift vouchers" subtitle="Given by hand or by KeyGo at rental milestones; customers use the code when booking">
      <ListToolbar controls={list} placeholder="Search code, customer or title" filters={<ChipGroup options={VOUCHER_FILTERS} value={filter} onChange={setFilter} />} />
      <DataTable columns={columns} rows={list.pageRows} rowKey={(v) => v.id ?? v.code} empty={<EmptyState title="No vouchers" message="Vouchers you or KeyGo give appear here." icon={(c) => <Ticket size={22} color={c} />} compact />} />
      <Pager controls={list} />
    </Section>
  );
}

// ---------------------------------------------------------------- catalog

function GiftCatalog({ gifts, setGifts }: { gifts: GiftItem[]; setGifts: (g: GiftItem[]) => void }) {
  const { showToast } = useApp();
  const styles = useThemedStyles(makeStyles);
  const [filter, setFilter] = useState<KindFilter>('All');
  const [editing, setEditing] = useState<GiftItem | 'new' | null>(null);
  const [removing, setRemoving] = useState<GiftItem | null>(null);
  const filtered = useMemo(() => gifts.filter((g) => filter === 'All' || g.kind === filter), [gifts, filter]);
  const list = useListControls(filtered, {
    search: (g) => `${g.name} ${g.kind}`,
    sorts: {
      Name: (a, b) => a.name.localeCompare(b.name),
      'Lowest stock': (a, b) => a.stock - b.stock,
      'Points cost': (a, b) => a.pointsCost - b.pointsCost,
    },
    pageSize: 6,
  });
  const columns: Column<GiftItem>[] = [
    { key: 'name', label: 'Gift', flex: 2, minWidth: 180, render: (g) => <Text style={styles.rowTitle}>{g.name}</Text> },
    { key: 'kind', label: 'Kind', minWidth: 110 },
    { key: 'points', label: 'Points cost', minWidth: 90, align: 'right', value: (g) => g.pointsCost.toLocaleString('en-IN') },
    { key: 'stock', label: 'Stock', minWidth: 70, align: 'right', value: (g) => g.stock },
    { key: 'status', label: 'Status', minWidth: 90, render: (g) => <Badge label={g.active ? 'Active' : 'Inactive'} tone={g.active ? 'success' : 'neutral'} /> },
    {
      key: 'actions',
      label: 'Actions',
      minWidth: 170,
      align: 'right',
      render: (g) => (
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Button label="Edit" size="sm" variant="outline" icon={(c) => <Pencil size={12} color={c} />} onPress={() => setEditing(g)} />
          <Button label="Delete" size="sm" variant="danger" icon={(c) => <Trash2 size={12} color={c} />} onPress={() => setRemoving(g)} />
        </View>
      ),
    },
  ];

  return (
    <Section title="Gift catalog" subtitle="Things you keep in stock to hand over at the counter (vouchers above are used on bookings)" action={<Button label="Add gift" size="sm" icon={(c) => <Plus size={14} color={c} />} onPress={() => setEditing('new')} />}>
      <ListToolbar controls={list} placeholder="Search gifts" filters={<ChipGroup options={KIND_FILTERS} value={filter} onChange={setFilter} />} />
      <DataTable columns={columns} rows={list.pageRows} rowKey={(g) => g.id} empty={<EmptyState title="No gifts" message="Add a gift to start rewarding customers." icon={(c) => <Package size={22} color={c} />} compact />} />
      <Pager controls={list} />
      {editing ? (
        <GiftSheet
          gift={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSave={(g) => {
            setGifts(gifts.some((x) => x.id === g.id) ? gifts.map((x) => (x.id === g.id ? g : x)) : [g, ...gifts]);
            showToast(`${g.name} saved`);
            setEditing(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        visible={!!removing}
        title={`Delete "${removing?.name}"?`}
        message="It is removed from the catalog. Past gift records stay in the history."
        confirmLabel="Delete gift"
        danger
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) setGifts(gifts.filter((g) => g.id !== removing.id));
          setRemoving(null);
        }}
      />
    </Section>
  );
}

function GiftSheet({ gift, onClose, onSave }: { gift: GiftItem | null; onClose: () => void; onSave: (g: GiftItem) => void }) {
  const styles = useThemedStyles(makeStyles);
  const [name, setName] = useState(gift?.name ?? '');
  const [kind, setKind] = useState<GiftItem['kind']>(gift?.kind ?? 'Voucher');
  const [points, setPoints] = useState(gift ? String(gift.pointsCost) : '500');
  const [stock, setStock] = useState(gift ? String(gift.stock) : '10');
  const [active, setActive] = useState(gift?.active ?? true);
  const [touched, setTouched] = useState(false);

  const nameError = !name.trim() ? 'Gift name is required' : undefined;
  const pointsError = !/^\d{1,6}$/.test(points.trim()) ? 'Enter a whole number of points' : undefined;
  const stockError = !/^\d{1,5}$/.test(stock.trim()) ? 'Enter a whole number' : undefined;

  const submit = () => {
    setTouched(true);
    if (nameError || pointsError || stockError) return;
    onSave({ id: gift?.id ?? `GIFT-${Date.now()}`, name: name.trim(), kind, pointsCost: Number(points), stock: Number(stock), active });
  };

  return (
    <FormSheet
      visible
      title={gift ? 'Edit gift' : 'Add gift'}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label="Save gift" onPress={submit} />
        </>
      }>
      <Field label="Gift name" required value={name} onChangeText={setName} placeholder="e.g. Rs 500 fuel voucher" error={touched ? nameError : undefined} />
      <Text style={styles.label}>Kind</Text>
      <ChipGroup options={GIFT_KINDS} value={kind} onChange={setKind} />
      <View style={{ height: 14 }} />
      <FormRow>
        <Field label="Points cost" required value={points} onChangeText={setPoints} keyboardType="number-pad" error={touched ? pointsError : undefined} />
        <Field label="Stock" required value={stock} onChangeText={setStock} keyboardType="number-pad" error={touched ? stockError : undefined} />
      </FormRow>
      <ToggleRow label="Active" description="Inactive gifts cannot be sent" value={active} onValueChange={setActive} />
    </FormSheet>
  );
}
