import { useRouter } from '@/shims/expo-router';
import { AlertTriangle, CreditCard, Pencil, Plus, Receipt, Wallet } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, ChipGroup, EmptyState, Field, PhoneField, FormRow, FormSheet, Grid, Section, SegmentedControl, StatTile } from '../../components/kit';
import { phoneProblem } from '../../lib/phone';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { formatINR, formatINRCompact } from '../../lib/format';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import type { Vehicle } from '../../types';
import { FilterGroup, ListToolbar, Pager, parseAmount, usePaged } from '../agreements/listTools';
import { billingState, FASTAG_STATUSES, fastagAccountStatus, LOW_BALANCE, lowThresholdOf, monthLabel, sumTolls, useTolls } from './useTolls';
import { RecordRechargeSheet } from './RecordRechargeSheet';

const BALANCE_FILTERS = ['All', 'Low balance'] as const;
type BalanceFilter = (typeof BALANCE_FILTERS)[number];
const SORTS = ['Lowest balance', 'Highest balance', 'Vehicle A-Z'] as const;
type Sort = (typeof SORTS)[number];

export default function FastagOverviewTab() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { cols, isPhone } = useResponsive();
  const { vehicles, correctFastagBalance, updateVehicle, showToast, today } = useApp();
  const { logs, manual } = useTolls();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<BalanceFilter>('All');
  const [sort, setSort] = useState<Sort>('Lowest balance');
  const [rechargeFor, setRechargeFor] = useState<Vehicle | null>(null);
  const [balanceFor, setBalanceFor] = useState<Vehicle | null>(null);
  const [balanceForm, setBalanceForm] = useState({ balance: '', reason: '' });
  const [balanceErrors, setBalanceErrors] = useState<{ balance?: string; reason?: string }>({});
  const [editAccountFor, setEditAccountFor] = useState<Vehicle | null>(null);
  const [accountForm, setAccountForm] = useState<{
    fastagId: string;
    fastagProvider: string;
    fastagWalletId: string;
    fastagLowThreshold: string;
    fastagStatus: NonNullable<Vehicle['fastagStatus']>;
    fastagMobile: string;
  }>({ fastagId: '', fastagProvider: '', fastagWalletId: '', fastagLowThreshold: String(LOW_BALANCE), fastagStatus: 'Active', fastagMobile: '' });

  const fleet = useMemo(() => vehicles.filter((v) => v.status !== 'Sold'), [vehicles]);
  const lowCount = fleet.filter((v) => v.fastagBalance < lowThresholdOf(v)).length;
  const totalBalance = fleet.reduce((s, v) => s + v.fastagBalance, 0);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return fleet
      .filter((v) => (filter === 'All' || v.fastagBalance < lowThresholdOf(v)) && (!q || [v.name, v.vehicleNumber, v.fastagId, v.fastagProvider ?? '', v.fastagWalletId ?? ''].some((s) => s.toLowerCase().includes(q))))
      .sort((a, b) => (sort === 'Vehicle A-Z' ? a.name.localeCompare(b.name) : sort === 'Highest balance' ? b.fastagBalance - a.fastagBalance : a.fastagBalance - b.fastagBalance));
  }, [fleet, query, filter, sort]);
  const paged = usePaged(shown, `${query}|${filter}|${sort}`, 9);

  if (manual.error || (manual.loading && !manual.data)) return <ResourceState loading={manual.loading} error={manual.error} onRetry={manual.reload} />;

  const month = today.slice(0, 7);
  const monthLogs = logs.filter((l) => l.dateTime.startsWith(month));
  const monthUnbilled = sumTolls(monthLogs.filter((l) => billingState(l) === 'Unbilled'));
  const monthBilled = sumTolls(monthLogs.filter((l) => billingState(l) === 'Billed'));
  const monthCompany = sumTolls(monthLogs.filter((l) => billingState(l) === 'Company'));

  const filtersActive = !!query || filter !== 'All' || sort !== 'Lowest balance';
  const reset = () => {
    setQuery('');
    setFilter('All');
    setSort('Lowest balance');
  };
  const openRecharge = (v: Vehicle) => setRechargeFor(v);
  const openBalance = (v: Vehicle) => {
    setBalanceForm({ balance: String(v.fastagBalance), reason: '' });
    setBalanceErrors({});
    setBalanceFor(v);
  };
  const submitBalance = async () => {
    if (!balanceFor) return;
    const b = Math.round(parseAmount(balanceForm.balance));
    const e: typeof balanceErrors = {};
    if (!(b >= 0) || balanceForm.balance.trim() === '') e.balance = 'Enter the balance the bank shows';
    if (balanceForm.reason.trim().length < 3) e.reason = 'Say why (for example "opening balance from the bank app")';
    setBalanceErrors(e);
    if (Object.keys(e).length) return;
    if (await correctFastagBalance(balanceFor.id, b, balanceForm.reason.trim())) setBalanceFor(null);
  };
  const openEditAccount = (v: Vehicle) => {
    setAccountForm({
      fastagId: v.fastagId,
      fastagProvider: v.fastagProvider ?? '',
      fastagWalletId: v.fastagWalletId ?? '',
      fastagLowThreshold: String(lowThresholdOf(v)),
      fastagStatus: fastagAccountStatus(v),
      fastagMobile: v.fastagMobile ?? '',
    });
    setEditAccountFor(v);
  };
  const saveAccount = () => {
    if (!editAccountFor) return;
    const threshold = Math.max(0, Math.round(parseAmount(accountForm.fastagLowThreshold) || LOW_BALANCE));
    updateVehicle(editAccountFor.id, {
      fastagId: accountForm.fastagId.trim().toUpperCase(),
      fastagProvider: accountForm.fastagProvider.trim() || undefined,
      fastagWalletId: accountForm.fastagWalletId.trim() || undefined,
      fastagLowThreshold: threshold,
      fastagStatus: accountForm.fastagStatus,
      fastagMobile: accountForm.fastagMobile.replace(/[^\d+]/g, '') || undefined,
    });
    showToast(`FASTag account updated for ${editAccountFor.vehicleNumber}`);
    setEditAccountFor(null);
  };

  return (
    <View>
      <Grid cols={cols(2, 2, 4)}>
        <StatTile label={`Tolls · ${monthLabel(month)}`} value={formatINR(sumTolls(monthLogs))} hint={`${monthLogs.length} crossings`} emphasis icon={(c) => <Receipt size={16} color={c} />} />
        <StatTile label="Billed to customers" value={formatINR(monthBilled)} tone="success" hint="This month" />
        <StatTile label="Unbilled" value={formatINR(monthUnbilled)} tone={monthUnbilled ? 'warning' : 'neutral'} hint={monthCompany ? `+ ${formatINR(monthCompany)} company trips` : 'Linked to bookings'} onPress={() => router.replace('/fastag?tab=customer-toll-billing')} />
        <StatTile
          label="Low-balance tags"
          value={lowCount}
          tone={lowCount ? 'danger' : 'success'}
          hint={`Below ${formatINR(LOW_BALANCE)} · total ${formatINRCompact(totalBalance)}`}
          icon={(c) => <AlertTriangle size={16} color={c} />}
          onPress={lowCount ? () => setFilter('Low balance') : undefined}
        />
      </Grid>

      <Section title="FASTag accounts & balances" subtitle={`${shown.length} of ${fleet.length} tags`}>
        <ListToolbar query={query} onQuery={setQuery} placeholder="Vehicle, reg no., tag ID or issuer" onReset={filtersActive ? reset : undefined}>
          <SegmentedControl options={BALANCE_FILTERS} value={filter} onChange={setFilter} />
          <FilterGroup label="Sort by">
            <ChipGroup options={SORTS} value={sort} onChange={setSort} scroll={isPhone} />
          </FilterGroup>
        </ListToolbar>
        {shown.length === 0 ? (
          <Card>
            <EmptyState
              title={fleet.length ? 'No tags match' : 'No vehicles'}
              message={fleet.length ? 'Try another search or filter.' : 'Vehicles with FASTags appear here.'}
              icon={(c) => <CreditCard size={22} color={c} />}
              action={filtersActive ? <Button label="Reset filters" variant="outline" size="sm" onPress={reset} /> : undefined}
            />
          </Card>
        ) : (
          <Grid cols={cols(1, 2, 3)}>
            {paged.pageRows.map((v) => {
              const status = fastagAccountStatus(v);
              const low = status === 'Low Balance' || v.fastagBalance < lowThresholdOf(v);
              const tone = status === 'Blacklisted' || low ? 'danger' : status === 'Inactive' ? 'neutral' : 'success';
              return (
                <Card key={v.id}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                    <View style={[styles.iconBox, low && { backgroundColor: colors.dangerGlow }]}>
                      <Wallet size={18} color={low ? colors.danger : colors.primaryText} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.cellTitle} numberOfLines={1}>
                        {v.name}
                      </Text>
                      <Text style={styles.cellSub} numberOfLines={1}>
                        {v.vehicleNumber} · {v.fastagId || 'No tag ID'}
                      </Text>
                      <Text style={styles.cellSub} numberOfLines={1}>
                        {v.fastagProvider || 'Issuer not set'}
                        {v.fastagWalletId ? ` · Wallet ${v.fastagWalletId}` : ''}
                      </Text>
                    </View>
                    <Badge label={status} tone={tone} />
                  </View>
                  <View style={styles.balanceRow}>
                    <View>
                      <Text style={styles.balanceLabel}>Balance · alert &lt; {formatINR(lowThresholdOf(v))}</Text>
                      <Text style={[styles.balance, low && { color: colors.danger }]}>{formatINR(v.fastagBalance)}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1 }}>
                      <Button label="Account" size="sm" variant="ghost" icon={(c) => <Pencil size={13} color={c} />} onPress={() => openEditAccount(v)} />
                      <Button label="Set balance" size="sm" variant="ghost" onPress={() => openBalance(v)} />
                      <Button label="Record recharge" size="sm" variant={low ? 'primary' : 'outline'} icon={(c) => <Plus size={14} color={c} />} onPress={() => openRecharge(v)} />
                    </View>
                  </View>
                </Card>
              );
            })}
          </Grid>
        )}
        <Pager paged={paged} />
      </Section>

      <RecordRechargeSheet vehicle={rechargeFor} onClose={() => setRechargeFor(null)} />

      <FormSheet
        visible={!!balanceFor}
        title="Set FASTag balance"
        onClose={() => setBalanceFor(null)}
        onSubmit={() => void submitBalance()}
        footer={
          <>
            <Button label="Cancel" variant="outline" onPress={() => setBalanceFor(null)} />
            <Button label="Save balance" onPress={() => void submitBalance()} />
          </>
        }>
        {balanceFor ? (
          <>
            <Text style={styles.cellTitle}>
              {balanceFor.name} · {balanceFor.vehicleNumber}
            </Text>
            <Text style={[styles.cellSub, { marginBottom: 12 }]}>
              Use this for the opening balance, or when the bank&apos;s app shows a different amount. Tolls and recharges change the balance by themselves.
            </Text>
            <FormRow>
              <Field label="Balance in the bank app (₹)" required keyboardType="number-pad" value={balanceForm.balance} onChangeText={(balance) => setBalanceForm({ ...balanceForm, balance })} error={balanceErrors.balance} />
              <Field label="Reason" required value={balanceForm.reason} onChangeText={(reason) => setBalanceForm({ ...balanceForm, reason })} placeholder="Opening balance from the bank app" error={balanceErrors.reason} />
            </FormRow>
          </>
        ) : null}
      </FormSheet>

      <FormSheet
        visible={!!editAccountFor}
        title="FASTag account details"
        onClose={() => setEditAccountFor(null)}
        onSubmit={saveAccount}
        footer={
          <>
            <Button label="Cancel" variant="outline" onPress={() => setEditAccountFor(null)} />
            <Button label="Save account" onPress={saveAccount} />
          </>
        }>
        {editAccountFor ? (
          <>
            <Text style={[styles.cellTitle, { marginBottom: 10 }]}>
              {editAccountFor.name} · {editAccountFor.vehicleNumber}
            </Text>
            <FormRow>
              <Field label="FASTag ID / Tag no." value={accountForm.fastagId} onChangeText={(fastagId) => setAccountForm({ ...accountForm, fastagId })} placeholder="e.g. 34161FA8..." />
              <Field label="Issuing bank / provider" value={accountForm.fastagProvider} onChangeText={(fastagProvider) => setAccountForm({ ...accountForm, fastagProvider })} placeholder="e.g. HDFC Bank, ICICI, IDFC" />
            </FormRow>
            <FormRow>
              <Field label="Wallet / customer account ID" value={accountForm.fastagWalletId} onChangeText={(fastagWalletId) => setAccountForm({ ...accountForm, fastagWalletId })} placeholder="Linked bank wallet ref" />
              <Field label="Low-balance alert (₹)" keyboardType="number-pad" value={accountForm.fastagLowThreshold} onChangeText={(fastagLowThreshold) => setAccountForm({ ...accountForm, fastagLowThreshold })} placeholder="500" />
            </FormRow>
            <PhoneField label="Mobile linked to the tag" value={accountForm.fastagMobile} onChangeText={(fastagMobile) => setAccountForm({ ...accountForm, fastagMobile })} hint="The number the bank sends toll SMS to" error={phoneProblem(accountForm.fastagMobile)} />
            <Text style={styles.balanceLabel}>Tag status</Text>
            <View style={{ marginTop: 6 }}>
              <ChipGroup options={FASTAG_STATUSES} value={accountForm.fastagStatus} onChange={(fastagStatus) => setAccountForm({ ...accountForm, fastagStatus })} />
            </View>
          </>
        ) : null}
      </FormSheet>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    cellTitle: { color: colors.txt, fontSize: 14, fontWeight: '700' },
    cellSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    iconBox: { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
    balanceRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: 14, gap: 8 },
    balanceLabel: { color: colors.muted, fontSize: 11, fontWeight: '600' },
    balance: { color: colors.txt, fontSize: 22, fontWeight: '800', letterSpacing: -0.4 },
  });
