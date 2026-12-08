import { useRouter } from '@/shims/expo-router';
import { CheckCircle2, Download, IndianRupee, Pencil, Percent, Plus, Settings2, Tag, Trash2, Users } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import {
    Avatar,
    Badge,
    Button,
    Card,
    ChipGroup,
    ConfirmDialog,
    DataTable,
    EmptyState,
    Field,
    FormRow,
    FormSheet,
    Grid,
    Section,
    SegmentedControl,
    StatTile,
    VehiclePhoto,
    type Column,
} from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { downloadTablePdf } from '../../lib/documentsPdf';
import { formatINR, formatINRCompact } from '../../lib/format';
import { api } from '../../lib/api';
import {
    BASIS_LABELS,
    calculateCommission,
    commissionRulesStore,
    EARN_LABELS,
    vehicleRatesStore,
    type CommissionBasis,
    type CommissionEarnTrigger,
    type CommissionRuleConfig,
    type CustomerVehicleRate,
} from '../../services/marketing';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import type { CustomerCodeCommission } from '../../types';
import { downloadCsv } from '../agreements/listTools';
import { ListToolbar, Pager, useListControls, WithStore } from '../notifications/listControls';

const STATUS_FILTERS = ['All', 'Active', 'Inactive'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

/** Parses a percentage string; returns an error message or the number. */
function parsePercent(raw: string): { value?: number; error?: string } {
  const t = raw.trim();
  if (!t) return { error: 'Enter a percentage' };
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return { error: 'Use a number with up to 2 decimals' };
  const n = parseFloat(t);
  if (n < 0 || n > 100) return { error: 'Must be between 0 and 100' };
  return { value: n };
}

const calculate = calculateCommission;

/** One booking with a code, as the server works it out (agreed amount × percentage, earned once closed and paid). */
export interface CommissionRow {
  bookingId: string;
  code: string;
  kind: 'customer' | 'partner';
  ownerName: string;
  ownerCustomerId?: string;
  source: 'booking' | 'sign-up';
  customerName: string;
  vehicleName: string;
  status: string;
  base: number;
  percent: number;
  note: string;
  commission: number;
  state: 'Paid' | 'Earned' | 'Waiting for rent' | 'Not closed yet' | 'Cancelled' | 'No commission';
  paidRef?: string;
}
const STATE_TONE: Record<CommissionRow['state'], 'success' | 'warning' | 'info' | 'neutral' | 'danger'> = {
  Paid: 'success',
  Earned: 'warning',
  'Waiting for rent': 'info',
  'Not closed yet': 'neutral',
  Cancelled: 'neutral',
  'No commission': 'neutral',
};

export default function CustomerCommissionTab() {
  return (
    <WithStore store={commissionRulesStore}>
      {(rules, setRules) => <CustomerCommissionInner rules={rules} setRules={setRules} />}
    </WithStore>
  );
}

function CustomerCommissionInner({ rules, setRules }: { rules: CommissionRuleConfig; setRules: (r: CommissionRuleConfig) => void }) {
  const { commissions, customers, bookings, showToast, today } = useApp();
  const { cols } = useResponsive();
  const [filter, setFilter] = useState<StatusFilter>('All');
  const [createOpen, setCreateOpen] = useState(false);
  const [serverRows, setServerRows] = useState<CommissionRow[]>([]);
  const [payFor, setPayFor] = useState<{ code: string; ownerName: string; amount: number } | null>(null);
  const reloadRows = useCallback(() => {
    api<{ rows: CommissionRow[] }>('/admin/commission')
      .then((r) => setServerRows(r.rows))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    reloadRows();
  }, [reloadRows, bookings, commissions, rules]);
  const unpaidOf = (code: string) => serverRows.filter((r) => r.code === code.toUpperCase() && r.state === 'Earned').reduce((s, r) => s + r.commission, 0);

  // Figures for a code come from the server's commission list (bookings that carry the code)
  const metricsFor = (c: CustomerCodeCommission) => {
    const mine = serverRows.filter((r) => r.code === c.code.toUpperCase() && r.state !== 'Cancelled');
    const counted = mine.filter((r) => r.state === 'Earned' || r.state === 'Paid');
    return { count: mine.length, revenue: counted.reduce((s, r) => s + r.base, 0), commission: counted.reduce((s, r) => s + r.commission, 0), isLive: true, unpaid: unpaidOf(c.code), pending: mine.filter((r) => r.state === 'Not closed yet' || r.state === 'Waiting for rent').length };
  };

  const filtered = useMemo(() => commissions.filter((c) => (filter === 'All' ? true : filter === 'Active' ? c.active : !c.active)), [commissions, filter]);
  const list = useListControls(filtered, {
    search: (c) => `${c.code} ${c.ownerName}`,
    sorts: {
      Code: (a, b) => a.code.localeCompare(b.code),
      'Highest revenue': (a, b) => metricsFor(b).revenue - metricsFor(a).revenue,
      'Highest %': (a, b) => b.commissionPercent - a.commissionPercent,
    },
    pageSize: 6,
  });
  const rows = list.pageRows;
  const active = commissions.filter((c) => c.active);
  const totalBookings = active.reduce((s, c) => s + metricsFor(c).count, 0);
  const totalRevenue = active.reduce((s, c) => s + metricsFor(c).revenue, 0);
  const totalCommission = active.reduce((s, c) => s + metricsFor(c).commission, 0);
  const linkedCustomers = customers.filter((cu) => cu.customerCode && commissions.some((c) => c.code === cu.customerCode)).length;

  const exportPdf = () => {
    downloadTablePdf({
      filename: 'keygo-customer-commissions.pdf',
      title: 'Customer code commissions',
      subtitle: `${BASIS_LABELS[rules.basis]} · ${EARN_LABELS[rules.earnOn]}`,
      stats: [
        { label: 'Active codes', value: `${active.length}/${commissions.length}` },
        { label: 'Eligible rental', value: formatINR(totalRevenue) },
        { label: 'Total commission', value: formatINR(totalCommission) },
      ],
      headers: ['Code', 'Owner', 'Rate %', 'Bookings', 'Eligible rental', 'Commission', 'Status'],
      rows: filtered.map((c) => {
        const m = metricsFor(c);
        return [c.code, c.ownerName, `${c.commissionPercent}%`, m.count, formatINR(m.revenue), formatINR(m.commission), c.active ? 'Active' : 'Inactive'];
      }),
      weights: [1, 1.4, 0.7, 0.8, 1.1, 1, 0.8],
    });
    showToast('Commission report PDF downloaded');
  };

  const exportCsv = () => {
    downloadCsv('keygo-customer-commissions.csv', [
      ['Code', 'Owner', 'Rule basis', 'Earn trigger', 'Rate (%)', 'Bookings', 'Eligible rental (INR)', 'Calculated commission (INR)', 'Status'],
      ...filtered.map((c) => {
        const m = metricsFor(c);
        return [c.code, c.ownerName, BASIS_LABELS[rules.basis], EARN_LABELS[rules.earnOn], c.commissionPercent, m.count, m.revenue, m.commission, c.active ? 'Active' : 'Inactive'];
      }),
    ]);
    showToast(`Exported ${filtered.length} customer codes`);
  };

  return (
    <View>
      <CommissionRulesCard rules={rules} setRules={setRules} />

      <Grid cols={cols(2, 2, 4)} style={{ marginTop: 10 }}>
        <StatTile label="Active codes" value={`${active.length}/${commissions.length}`} hint={`${linkedCustomers} customers linked`} tone="primary" icon={(c) => <Tag size={16} color={c} />} />
        <StatTile label="Eligible bookings" value={totalBookings} hint={EARN_LABELS[rules.earnOn]} tone="info" icon={(c) => <Users size={16} color={c} />} />
        <StatTile label="Eligible rental" value={formatINRCompact(totalRevenue)} hint={BASIS_LABELS[rules.basis]} tone="success" icon={(c) => <IndianRupee size={16} color={c} />} />
        <StatTile label="Calculated commission" value={formatINRCompact(totalCommission)} hint="At configured % & rules" emphasis icon={(c) => <Percent size={16} color={c} />} />
      </Grid>

      <Section
        title="Customer codes"
        subtitle={`${list.total} of ${commissions.length} shown`}
        action={
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {filter !== 'All' ? <Button label="Reset" size="sm" variant="ghost" onPress={() => setFilter('All')} /> : null}
            <Button label="Export CSV" size="sm" variant="outline" disabled={!filtered.length} icon={(c) => <Download size={14} color={c} />} onPress={exportCsv} />
            <Button label="Download PDF" size="sm" variant="outline" disabled={!filtered.length} icon={(c) => <Download size={14} color={c} />} onPress={exportPdf} />
            <Button label="New customer code" size="sm" icon={(c) => <Plus size={14} color={c} />} onPress={() => setCreateOpen(true)} />
          </View>
        }>
        <ListToolbar controls={list} placeholder="Search code or owner" filters={<ChipGroup options={STATUS_FILTERS} value={filter} onChange={setFilter} />} />
        {rows.length === 0 ? (
          <Card>
            <EmptyState
              title="No customer codes"
              message={filter === 'All' ? 'Create a code to start tracking referral bookings.' : `No ${filter.toLowerCase()} codes.`}
              action={
                filter === 'All' ? (
                  <Button label="New customer code" size="sm" onPress={() => setCreateOpen(true)} />
                ) : (
                  <Button label="Show all" size="sm" variant="outline" onPress={() => setFilter('All')} />
                )
              }
            />
          </Card>
        ) : (
          <Grid cols={cols(1, 1, 2)} gap={16}>
            {rows.map((c) => {
              const m = metricsFor(c);
              return <CommissionCard key={c.code} c={c} metrics={m} rules={rules} today={today} onPay={() => setPayFor({ code: c.code.toUpperCase(), ownerName: c.ownerName, amount: m.unpaid })} />;
            })}
          </Grid>
        )}
        <Pager controls={list} />
      </Section>

      <CommissionByBooking rows={serverRows} onPay={(code, ownerName, amount) => setPayFor({ code, ownerName, amount })} />

      <WithStore store={vehicleRatesStore}>{(rates, setRates) => <VehicleRatesSection rates={rates} setRates={setRates} rules={rules} />}</WithStore>

      <PayoutSheet target={payFor} onClose={() => setPayFor(null)} onPaid={() => {
        setPayFor(null);
        reloadRows();
      }} />

      <CreateCodeSheet visible={createOpen} defaultPct={rules.defaultPercent} onClose={() => setCreateOpen(false)} />
    </View>
  );
}

function CommissionRulesCard({ rules, setRules }: { rules: CommissionRuleConfig; setRules: (r: CommissionRuleConfig) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { showToast } = useApp();
  const [editing, setEditing] = useState(false);
  const [basis, setBasis] = useState<CommissionBasis>(rules.basis);
  const [earnOn, setEarnOn] = useState<CommissionEarnTrigger>(rules.earnOn);
  const [defaultPct, setDefaultPct] = useState(String(rules.defaultPercent));
  const parsed = parsePercent(defaultPct);
  const sampleAmount = 5000;
  const sampleCommission = calculate(sampleAmount, rules.defaultPercent);

  const openEdit = () => {
    setBasis(rules.basis);
    setEarnOn(rules.earnOn);
    setDefaultPct(String(rules.defaultPercent));
    setEditing(true);
  };
  const save = () => {
    if (parsed.value === undefined) return;
    setRules({ basis, earnOn, defaultPercent: parsed.value });
    showToast('Commission calculation rules saved');
    setEditing(false);
  };

  return (
    <Card tone="primary" style={{ marginTop: 8 }}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <View style={{ flex: 1, minWidth: 240 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Settings2 size={16} color={colors.highlight} />
            <Text style={[styles.cardTitle, { color: colors.onPrimary }]}>Commission calculation rules</Text>
          </View>
          <Text style={[styles.body, { color: colors.onPrimary, marginTop: 6 }]}>
            Basis: <Text style={{ fontWeight: '800' }}>{BASIS_LABELS[rules.basis]}</Text> · Trigger: <Text style={{ fontWeight: '800' }}>{EARN_LABELS[rules.earnOn]}</Text>
          </Text>
          <Text style={[styles.meta, { color: colors.onPrimary, opacity: 0.9, marginTop: 4 }]}>
            Example at {rules.defaultPercent}%: {formatINR(sampleAmount)} rental → {formatINR(sampleCommission)} calculated commission
          </Text>
        </View>
        <Button label="Configure rules" size="sm" variant="highlight" icon={(c) => <Pencil size={12} color={c} />} onPress={openEdit} />
      </View>

      <FormSheet
        visible={editing}
        title="Configure commission rules"
        onClose={() => setEditing(false)}
        onSubmit={save}
        footer={
          <>
            <Button label="Cancel" variant="ghost" onPress={() => setEditing(false)} />
            <Button label="Save rules" onPress={save} />
          </>
        }>
        <Text style={styles.subhead}>Percentage calculated on</Text>
        <View style={{ gap: 8 }}>
          {(['net', 'discounted_net', 'gross'] as CommissionBasis[]).map((opt) => (
            <Button
              key={opt}
              label={BASIS_LABELS[opt]}
              size="sm"
              variant={basis === opt ? 'primary' : 'outline'}
              icon={basis === opt ? (c) => <CheckCircle2 size={14} color={c} /> : undefined}
              onPress={() => setBasis(opt)}
            />
          ))}
        </View>
        <Text style={styles.subhead}>When commission is earned</Text>
        <SegmentedControl
          options={[EARN_LABELS.completed, EARN_LABELS.confirmed_and_completed] as const}
          value={EARN_LABELS[earnOn]}
          onChange={(label) => setEarnOn(label === EARN_LABELS.completed ? 'completed' : 'confirmed_and_completed')}
        />
        <View style={{ height: 14 }} />
        <Field label="Default commission %" required value={defaultPct} onChangeText={setDefaultPct} keyboardType="decimal-pad" error={parsed.error} right={<Text style={styles.meta}>%</Text>} hint="Pre-fills new customer codes; each code can set its own %." />
      </FormSheet>
    </Card>
  );
}

function CommissionCard({
  c,
  metrics,
  rules,
  today,
  onPay,
}: {
  c: CustomerCodeCommission;
  metrics: { count: number; revenue: number; commission: number; isLive: boolean; unpaid: number; pending: number };
  rules: CommissionRuleConfig;
  today: string;
  onPay: () => void;
}) {
  const { vehicles, customers, updateCommission, showToast } = useApp();
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const [draft, setDraft] = useState(String(c.commissionPercent));
  const [confirmOff, setConfirmOff] = useState(false);

  const parsed = parsePercent(draft);
  const dirty = parsed.value !== undefined && parsed.value !== c.commissionPercent;
  const pct = parsed.value ?? c.commissionPercent;
  const calculated = calculate(metrics.revenue, pct);
  const linkedVehicles = vehicles.filter((v) => c.vehicleIds.includes(v.id));
  const codeCustomers = customers.filter((cu) => cu.customerCode === c.code);

  const save = () => {
    if (parsed.value === undefined) return;
    updateCommission(c.code, { commissionPercent: parsed.value, commissionEarned: calculate(metrics.revenue, parsed.value) });
    showToast(`${c.code} set to ${parsed.value}%`);
  };


  const setActive = (next: boolean) => {
    updateCommission(c.code, { active: next });
    showToast(`${c.code} ${next ? 'activated' : 'deactivated'}`);
  };

  return (
    <Card style={!c.active && { opacity: 0.8 }}>
      <View style={styles.head}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Text style={styles.code}>{c.code}</Text>
            <Badge label={c.active ? 'Active' : 'Inactive'} tone={c.active ? 'success' : 'neutral'} />
          </View>
          <Text style={styles.meta}>{c.ownerName}</Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Switch
            accessibilityLabel={`${c.code} active`}
            value={c.active}
            onValueChange={(v) => (v ? setActive(true) : setConfirmOff(true))}
            trackColor={{ false: colors.lineStrong, true: colors.secondary }}
            thumbColor={c.active ? colors.primary : colors.card}
            {...({ activeThumbColor: colors.primary } as object)}
          />
          <Text style={styles.meta}>{c.active ? 'Active' : 'Off'}</Text>
        </View>
      </View>

      <View style={styles.statsRow}>
        <MiniStat label="Bookings with this code" value={String(metrics.count)} hint={metrics.pending ? `${metrics.pending} not closed or not paid yet` : 'All counted'} />
        <MiniStat label="Eligible rental" value={formatINR(metrics.revenue)} hint={rules.basis === 'net' ? 'Before GST' : rules.basis === 'discounted_net' ? 'After discount' : 'Incl. GST'} />
        <MiniStat label="Commission earned" value={formatINR(metrics.commission)} hint={metrics.unpaid ? `${formatINR(metrics.unpaid)} to pay` : 'Nothing to pay'} strong />
      </View>

      <View style={styles.pctRow}>
        <Field
          label="Configurable %"
          value={draft}
          onChangeText={setDraft}
          keyboardType="decimal-pad"
          error={parsed.error}
          hint={`Applied on ${BASIS_LABELS[rules.basis].toLowerCase()}`}
          right={<Text style={styles.meta}>%</Text>}
          style={{ flex: 1, marginBottom: 0 }}
        />
        <View style={{ paddingTop: 22, flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          <Button label="Save" size="sm" disabled={!dirty} onPress={save} />
          {dirty || parsed.error ? <Button label="Undo" size="sm" variant="ghost" onPress={() => setDraft(String(c.commissionPercent))} /> : null}
          {metrics.unpaid > 0 ? <Button label={`Pay ${formatINR(metrics.unpaid)}`} size="sm" variant="outline" onPress={onPay} /> : null}
        </View>
      </View>

      <Text style={styles.subhead}>Linked vehicles</Text>
      {linkedVehicles.length === 0 ? (
        <Text style={styles.meta}>No vehicles linked.</Text>
      ) : (
        <View style={styles.vehicleWrap}>
          {linkedVehicles.map((v) => (
            <TouchableOpacity
              key={v.id}
              accessibilityRole="button"
              accessibilityLabel={`Open ${v.name}`}
              style={styles.vehicleChip}
              onPress={() => router.push(`/fleet/${v.id}` as any)}>
              <VehiclePhoto source={v.imageAsset} style={styles.thumb} radius={6} />
              <View style={{ minWidth: 0, flexShrink: 1 }}>
                <Text style={styles.vehicleName} numberOfLines={1}>
                  {v.name}
                </Text>
                <Text style={styles.meta} numberOfLines={1}>
                  {v.vehicleNumber}
                </Text>
              </View>
            </TouchableOpacity>
          ))}
        </View>
      )}

      <Text style={[styles.meta, { marginTop: 6 }]}>Preview at {pct}%: {formatINR(calculated)} on {formatINR(metrics.revenue)}</Text>

      <Text style={styles.subhead}>Customers using this code</Text>
      {codeCustomers.length === 0 ? (
        <Text style={styles.meta}>No customer profiles use this code yet.</Text>
      ) : (
        <View style={styles.vehicleWrap}>
          {codeCustomers.map((cu) => (
            <TouchableOpacity
              key={cu.id}
              accessibilityRole="button"
              accessibilityLabel={`Open ${cu.name}`}
              style={styles.customerChip}
              onPress={() => router.push(`/customers/${cu.id}` as any)}>
              <Avatar name={cu.name} bg={cu.avatarBg} size={26} />
              <Text style={styles.vehicleName} numberOfLines={1}>
                {cu.name}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      <ConfirmDialog
        visible={confirmOff}
        title={`Deactivate ${c.code}?`}
        message={`New bookings using ${c.code} will no longer be attributed to ${c.ownerName}. Existing figures are kept. You can reactivate the code at any time.`}
        confirmLabel="Deactivate"
        danger
        onCancel={() => setConfirmOff(false)}
        onConfirm={() => {
          setActive(false);
          setConfirmOff(false);
        }}
      />

    </Card>
  );
}

function MiniStat({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.mini, strong && styles.miniStrong]}>
      <Text style={styles.miniLabel} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.miniValue, strong && styles.miniValueStrong]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      {hint ? (
        <Text style={styles.miniLabel} numberOfLines={1}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- create sheet

function VehicleRatesSection({ rates, setRates, rules }: { rates: CustomerVehicleRate[]; setRates: (rates: CustomerVehicleRate[]) => void; rules: CommissionRuleConfig }) {
  const { customers, vehicles, showToast } = useApp();
  const [editing, setEditing] = useState<CustomerVehicleRate | 'new' | null>(null);
  const [removing, setRemoving] = useState<CustomerVehicleRate | null>(null);
  const customerName = (id: string) => customers.find((c) => c.id === id)?.name ?? id;
  const vehicleLabel = (id: string) => {
    const v = vehicles.find((x) => x.id === id);
    return v ? `${v.name} · ${v.vehicleNumber}` : id;
  };
  const list = useListControls(rates, {
    search: (r) => `${customerName(r.customerId)} ${vehicleLabel(r.vehicleId)} ${r.note}`,
    sorts: {
      Customer: (a, b) => customerName(a.customerId).localeCompare(customerName(b.customerId)),
      'Highest %': (a, b) => b.percent - a.percent,
      Vehicle: (a, b) => vehicleLabel(a.vehicleId).localeCompare(vehicleLabel(b.vehicleId)),
    },
  });

  const columns: Column<CustomerVehicleRate>[] = [
    { key: 'customer', label: 'Customer', flex: 1.4, minWidth: 150, value: (r) => customerName(r.customerId) },
    { key: 'vehicle', label: 'Vehicle', flex: 1.6, minWidth: 190, value: (r) => vehicleLabel(r.vehicleId) },
    { key: 'percent', label: 'Rental %', minWidth: 80, align: 'right', value: (r) => `${r.percent}%` },
    { key: 'note', label: 'Note', flex: 1.6, minWidth: 170 },
    {
      key: 'actions',
      label: 'Actions',
      minWidth: 170,
      align: 'right',
      render: (r) => (
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Button label="Edit" size="sm" variant="outline" icon={(c) => <Pencil size={12} color={c} />} onPress={() => setEditing(r)} />
          <Button label="Remove" size="sm" variant="danger" icon={(c) => <Trash2 size={12} color={c} />} onPress={() => setRemoving(r)} />
        </View>
      ),
    },
  ];

  return (
    <Section
      title="Customer-specific vehicle rates"
      subtitle="Rental percentage agreed with one customer for one vehicle"
      action={<Button label="Add rate" size="sm" icon={(c) => <Plus size={14} color={c} />} onPress={() => setEditing('new')} />}>
      <ListToolbar controls={list} placeholder="Search customer, vehicle or note" />
      <DataTable
        columns={columns}
        rows={list.pageRows}
        rowKey={(r) => r.id}
        empty={<EmptyState title="No customer rates" message="Add a rate to give a customer their own percentage on a vehicle." compact />}
      />
      <Pager controls={list} />
      {editing ? (
        <VehicleRateSheet
          rate={editing === 'new' ? null : editing}
          rates={rates}
          rules={rules}
          onClose={() => setEditing(null)}
          onSave={(rate) => {
            setRates(rates.some((r) => r.id === rate.id) ? rates.map((r) => (r.id === rate.id ? rate : r)) : [rate, ...rates]);
            showToast(`${customerName(rate.customerId)} set to ${rate.percent}%`);
            setEditing(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        visible={!!removing}
        title="Remove this rate?"
        message={removing ? `${customerName(removing.customerId)} will no longer have a custom percentage on ${vehicleLabel(removing.vehicleId)}.` : undefined}
        confirmLabel="Remove rate"
        danger
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) setRates(rates.filter((r) => r.id !== removing.id));
          setRemoving(null);
        }}
      />
    </Section>
  );
}

function VehicleRateSheet({
  rate,
  rates,
  rules,
  onClose,
  onSave,
}: {
  rate: CustomerVehicleRate | null;
  rates: CustomerVehicleRate[];
  rules: CommissionRuleConfig;
  onClose: () => void;
  onSave: (r: CustomerVehicleRate) => void;
}) {
  const { customers, vehicles } = useApp();
  const styles = useThemedStyles(makeStyles);
  const fleet = useMemo(() => vehicles.filter((v) => v.status !== 'Sold'), [vehicles]);
  const [customerId, setCustomerId] = useState(rate?.customerId ?? '');
  const [vehicleId, setVehicleId] = useState(rate?.vehicleId ?? '');
  const [pct, setPct] = useState(rate ? String(rate.percent) : '10');
  const [note, setNote] = useState(rate?.note ?? '');
  const [touched, setTouched] = useState(false);

  const parsed = parsePercent(pct);
  const customerError = !customerId ? 'Choose a customer' : undefined;
  const vehicleError = !vehicleId
    ? 'Choose a vehicle'
    : rates.some((r) => r.id !== rate?.id && r.customerId === customerId && r.vehicleId === vehicleId)
      ? 'This customer already has a rate for this vehicle'
      : undefined;

  const submit = () => {
    setTouched(true);
    if (customerError || vehicleError || parsed.value === undefined) return;
    onSave({ id: rate?.id ?? `CVR-${Date.now()}`, customerId, vehicleId, percent: parsed.value, note: note.trim() });
  };

  return (
    <FormSheet
      visible
      title={rate ? 'Edit customer rate' : 'Add customer rate'}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label="Save rate" onPress={submit} />
        </>
      }>
      <Text style={styles.subhead}>Customer</Text>
      <ChipGroup options={customers.map((c) => c.id)} value={customerId} labels={Object.fromEntries(customers.map((c) => [c.id, c.name]))} onChange={setCustomerId} />
      {touched && customerError ? <Text style={[styles.meta, { marginTop: 6 }]}>{customerError}</Text> : null}
      <Text style={styles.subhead}>Vehicle</Text>
      <ChipGroup options={fleet.map((v) => v.id)} value={vehicleId} labels={Object.fromEntries(fleet.map((v) => [v.id, `${v.name} · ${v.vehicleNumber}`]))} onChange={setVehicleId} />
      {touched && vehicleError ? <Text style={[styles.meta, { marginTop: 6 }]}>{vehicleError}</Text> : null}
      <View style={{ height: 14 }} />
      <Field
        label="Rental %"
        required
        value={pct}
        onChangeText={setPct}
        keyboardType="decimal-pad"
        error={touched ? parsed.error : undefined}
        hint={`Applied per ${BASIS_LABELS[rules.basis].toLowerCase()}`}
        right={<Text style={styles.meta}>%</Text>}
      />
      <Field label="Note" value={note} onChangeText={setNote} placeholder="Why this rate was agreed" />
    </FormSheet>
  );
}

function CreateCodeSheet({ visible, defaultPct, onClose }: { visible: boolean; defaultPct: number; onClose: () => void }) {
  const { commissions, vehicles, addCommission } = useApp();
  const styles = useThemedStyles(makeStyles);
  const [code, setCode] = useState('');
  const [owner, setOwner] = useState('');
  const [pct, setPct] = useState(String(defaultPct));
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);

  const fleet = useMemo(() => vehicles.filter((v) => v.status !== 'Sold'), [vehicles]);
  const labels = useMemo(() => Object.fromEntries(fleet.map((v) => [v.id, `${v.name} · ${v.vehicleNumber}`])), [fleet]);

  const normalized = code.trim().toUpperCase();
  const codeError = !normalized
    ? 'Code is required'
    : !/^[A-Z0-9-]{3,20}$/.test(normalized)
      ? '3–20 characters: letters, numbers and hyphens'
      : commissions.some((c) => c.code === normalized)
        ? 'This code already exists'
        : undefined;
  const ownerError = !owner.trim() ? 'Owner name is required' : undefined;
  const pctParsed = parsePercent(pct);

  const reset = () => {
    setCode('');
    setOwner('');
    setPct(String(defaultPct));
    setVehicleIds([]);
    setTouched(false);
  };

  const close = () => {
    reset();
    onClose();
  };

  const submit = () => {
    setTouched(true);
    if (codeError || ownerError || pctParsed.value === undefined) return;
    addCommission({
      code: normalized,
      ownerName: owner.trim(),
      commissionPercent: pctParsed.value,
      totalBookings: 0,
      totalRevenueGenerated: 0,
      commissionEarned: 0,
      vehicleIds,
      active: true,
    });
    close();
  };

  return (
    <FormSheet
      visible={visible}
      title="New customer code"
      onClose={close}
      onSubmit={submit}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={close} />
          <Button label="Create code" onPress={submit} />
        </>
      }>
      <FormRow>
        <Field
          label="Code"
          required
          value={code}
          onChangeText={(t) => setCode(t.toUpperCase())}
          placeholder="e.g. CORP-ACME"
          error={touched ? codeError : undefined}
          hint="Customers enter this code at booking"
        />
        <Field
          label="Configurable %"
          required
          value={pct}
          onChangeText={setPct}
          keyboardType="decimal-pad"
          error={touched ? pctParsed.error : undefined}
          hint="0–100"
          right={<Text style={styles.meta}>%</Text>}
        />
      </FormRow>
      <Field label="Owner" required value={owner} onChangeText={setOwner} placeholder="Partner or referrer name" error={touched ? ownerError : undefined} />
      <Text style={styles.subhead}>Linked vehicles</Text>
      <Text style={[styles.meta, { marginBottom: 8 }]}>Select the vehicles this percentage applies to (optional).</Text>
      {fleet.length === 0 ? (
        <Text style={styles.meta}>No vehicles in the fleet.</Text>
      ) : (
        <ChipGroup
          options={fleet.map((v) => v.id)}
          value={vehicleIds}
          labels={labels}
          onChange={(id) => setVehicleIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
        />
      )}
      <View style={{ height: 12 }} />
      <Text style={styles.meta}>All linked completed/matching bookings automatically calculate commission under your configured rule.</Text>
    </FormSheet>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    cardTitle: {
      color: colors.txt,
      fontSize: 14,
      fontWeight: '800',
    },
    body: {
      color: colors.txt,
      fontSize: 13,
      lineHeight: 19,
      marginTop: 2,
    },
    meta: {
      color: colors.muted,
      fontSize: 12,
      lineHeight: 17,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 12,
    },
    code: {
      color: colors.primaryText,
      fontSize: 16,
      fontWeight: '800',
      letterSpacing: 0.4,
    },
    statsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 14,
    },
    mini: {
      flexGrow: 1,
      flexBasis: 140,
      backgroundColor: colors.bg,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.line,
      padding: 10,
    },
    miniStrong: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryBorder,
    },
    miniLabel: {
      color: colors.muted,
      fontSize: 11,
      fontWeight: '600',
    },
    miniValue: {
      color: colors.txt,
      fontSize: 16,
      fontWeight: '800',
      marginVertical: 2,
    },
    miniValueStrong: {
      color: colors.primaryText,
    },
    pctRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      marginTop: 14,
      flexWrap: 'wrap',
    },
    subhead: {
      color: colors.txt,
      fontSize: 12,
      fontWeight: '800',
      marginTop: 16,
      marginBottom: 8,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },
    vehicleWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    vehicleChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.bg,
      borderRadius: 12,
      paddingVertical: 6,
      paddingHorizontal: 8,
      maxWidth: '100%',
    },
    customerChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: 999,
      paddingVertical: 4,
      paddingLeft: 4,
      paddingRight: 12,
      maxWidth: '100%',
    },
    thumb: {
      width: 56,
      height: 34,
      borderRadius: 8,
      backgroundColor: colors.card,
    },
    vehicleName: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '700',
    },
  });

/** Every booking that carries a customer or partner code, with its commission and where it stands. */
function CommissionByBooking({ rows, onPay }: { rows: CommissionRow[]; onPay: (code: string, ownerName: string, amount: number) => void }) {
  const styles = useThemedStyles(makeStyles);
  const owed = new Map<string, { ownerName: string; amount: number }>();
  for (const r of rows.filter((x) => x.state === 'Earned')) {
    const cur = owed.get(r.code) ?? { ownerName: r.ownerName, amount: 0 };
    cur.amount += r.commission;
    owed.set(r.code, cur);
  }
  const columns: Column<CommissionRow>[] = [
    { key: 'booking', label: 'Booking', minWidth: 120, value: (r) => r.bookingId },
    { key: 'code', label: 'Code', minWidth: 140, render: (r) => <View><Text style={styles.vehicleName}>{r.code}</Text><Text style={styles.meta}>{r.ownerName}{r.kind === 'partner' ? ' · partner' : ''}</Text></View> },
    { key: 'customer', label: 'Customer', minWidth: 140, render: (r) => <View><Text style={styles.vehicleName}>{r.customerName}</Text><Text style={styles.meta}>{r.source === 'sign-up' ? 'Referred at sign-up' : 'Code on booking'}</Text></View> },
    { key: 'base', label: 'Amount', minWidth: 100, align: 'right', value: (r) => formatINR(r.base) },
    { key: 'pct', label: '%', minWidth: 60, align: 'right', value: (r) => `${r.percent}%` },
    { key: 'commission', label: 'Commission', minWidth: 110, align: 'right', value: (r) => formatINR(r.commission) },
    { key: 'state', label: 'Status', minWidth: 140, render: (r) => <View style={{ gap: 2 }}><Badge label={r.state} tone={STATE_TONE[r.state]} />{r.paidRef ? <Text style={styles.meta}>{r.paidRef}</Text> : null}</View> },
  ];
  return (
    <Section title="Commission by booking" subtitle="Customer codes (KG1001…) and partner codes. Earned once the rental is closed and its rent received.">
      {owed.size ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          {[...owed.entries()].map(([code, o]) => (
            <Button key={code} label={`Pay ${code} · ${formatINR(o.amount)}`} size="sm" variant="outline" onPress={() => onPay(code, o.ownerName, o.amount)} />
          ))}
        </View>
      ) : null}
      <DataTable columns={columns} rows={rows} rowKey={(r) => r.bookingId} empty={<EmptyState compact title="No bookings with a code yet" message="When a customer signs up or books with a code, the booking appears here." />} />
    </Section>
  );
}

/** Pays a code's earned commission through the server (recorded once in Billing). */
function PayoutSheet({ target, onClose, onPaid }: { target: { code: string; ownerName: string; amount: number } | null; onClose: () => void; onPaid: () => void }) {
  const { showToast } = useApp();
  const [method, setMethod] = useState<'UPI' | 'Bank transfer' | 'Cash'>('UPI');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const pay = async () => {
    if (!target || saving) return;
    if (reference.trim().length < 4) {
      showToast('Enter the payment reference');
      return;
    }
    setSaving(true);
    try {
      const r = await api<{ amount: number; bookings: number }>(`/admin/commission/${encodeURIComponent(target.code)}/pay`, { method: 'POST', body: { method, reference: reference.trim() } });
      showToast(`${formatINR(r.amount)} commission paid to ${target.ownerName} (${r.bookings} booking(s)) · posted to Billing`);
      setReference('');
      onPaid();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <FormSheet
      visible={!!target}
      title={target ? `Pay commission · ${target.code}` : ''}
      onClose={onClose}
      onSubmit={() => void pay()}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label={saving ? 'Saving…' : `Record payment${target ? ` of ${formatINR(target.amount)}` : ''}`} disabled={saving} onPress={() => void pay()} />
        </>
      }>
      {target ? (
        <>
          <Text style={{ fontSize: 13, marginBottom: 12 }}>
            {formatINR(target.amount)} earned and unpaid for {target.ownerName}. Pay them by UPI, bank or cash as usual, then record it here. It is posted once to Billing as Commission.
          </Text>
          <SegmentedControl options={['UPI', 'Bank transfer', 'Cash'] as const} value={method} onChange={setMethod} />
          <Field label="Payment reference" required value={reference} onChangeText={setReference} placeholder="UPI / bank reference or cash receipt no." style={{ marginTop: 12 }} />
        </>
      ) : null}
    </FormSheet>
  );
}
