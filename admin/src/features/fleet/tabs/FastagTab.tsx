import { useRouter } from '@/shims/expo-router';
import { CreditCard, Plus, Tag, Wallet } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Badge, Button, Card, Column, DataTable, EmptyState, Grid, StatTile } from '../../../components/kit';
import { RecordRechargeSheet } from '../../fastag/RecordRechargeSheet';
import { useResponsive } from '../../../hooks/useResponsive';
import { formatDate, formatINR } from '../../../lib/format';
import { useThemeColors, useThemedStyles } from '../../../theme';
import { FASTagLog, Vehicle } from '../../../types';
import { fastagAccountStatus, lowThresholdOf, useTolls } from '../../fastag/useTolls';
import { makeStyles } from '../detailStyles';
import { ListPager, usePaged } from '../ListPager';

export function FastagTab({ v }: { v: Vehicle }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { cols } = useResponsive();
  const router = useRouter();
  const { logs: allLogs } = useTolls();
  const [open, setOpen] = useState(false);

  const logs = allLogs.filter((l) => l.vehicleNumber === v.vehicleNumber);
  const totalTolls = logs.reduce((s, l) => s + l.amount, 0);
  const unbilled = logs.filter((l) => l.bookingId && !l.billedToCustomer).reduce((s, l) => s + l.amount, 0);
  const threshold = lowThresholdOf(v);
  const status = fastagAccountStatus(v);
  const low = status === 'Low Balance' || v.fastagBalance < threshold;
  const isSold = v.status === 'Sold';
  const paged = usePaged(logs);

  const columns: Column<FASTagLog>[] = [
    { key: 'dateTime', label: 'Date & time', flex: 1.2, minWidth: 150, value: (l) => `${formatDate(l.dateTime.slice(0, 10), false)} ${l.dateTime.slice(11)}` },
    { key: 'plaza', label: 'Toll plaza', flex: 2, minWidth: 200, value: (l) => l.plazaName },
    {
      key: 'booking',
      label: 'Booking',
      flex: 1,
      minWidth: 110,
      render: (l) =>
        l.bookingId ? (
          <Text
            style={styles.link}
            accessibilityRole="link"
            onPress={() => router.push(`/bookings/${encodeURIComponent(l.bookingId!)}` as any)}>
            {l.bookingId}
          </Text>
        ) : (
          <Text style={styles.muted}>—</Text>
        ),
    },
    { key: 'amount', label: 'Amount', flex: 0.8, minWidth: 90, align: 'right', value: (l) => formatINR(l.amount) },
    {
      key: 'billed',
      label: 'Billing',
      flex: 1,
      minWidth: 110,
      render: (l) => (l.bookingId ? <Badge label={l.billedToCustomer ? 'Billed' : 'Unbilled'} tone={l.billedToCustomer ? 'success' : 'warning'} /> : <Badge label="Company" tone="neutral" />),
    },
  ];

  return (
    <View>
      <Grid cols={cols(2, 2, 4)}>
        <StatTile label="FASTag balance" value={formatINR(v.fastagBalance)} tone={low ? 'danger' : 'success'} hint={low ? `Below ${formatINR(threshold)}` : status} icon={(c) => <Wallet size={16} color={c} />} />
        <StatTile label="Tag ID & bank" value={v.fastagId || 'Not set'} tone="neutral" hint={[v.fastagProvider || 'Issuer unset', v.fastagWalletId].filter(Boolean).join(' · ')} icon={(c) => <Tag size={16} color={c} />} />
        <StatTile label="Tolls recorded" value={formatINR(totalTolls)} tone="info" hint={`${logs.length} entries`} />
        <StatTile label="Unbilled to customers" value={formatINR(unbilled)} tone={unbilled ? 'warning' : 'neutral'} />
      </Grid>
      <Card style={{ marginBottom: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <View style={styles.iconBox}>
            <CreditCard size={18} color={colors.primaryText} />
          </View>
          <View style={{ flex: 1, minWidth: 180 }}>
            <Text style={styles.cardTitle}>Recharge FASTag</Text>
            <Text style={styles.hint}>{low ? `Balance is below ${formatINR(threshold)} — recharge before the next trip.` : 'Recharged in the bank app? Record it here to update the balance.'}</Text>
          </View>
          <Badge label={status} tone={low || status === 'Blacklisted' ? 'danger' : status === 'Inactive' ? 'neutral' : 'success'} />
          <Button label="Record recharge" disabled={isSold} onPress={() => setOpen(true)} icon={(c) => <Plus size={14} color={c} />} />
        </View>
      </Card>
      <DataTable
        columns={columns}
        rows={paged.rows}
        rowKey={(l) => l.id}
        empty={<EmptyState compact title="No toll entries" message="Toll deductions for this vehicle will appear here." />}
      />
      <ListPager paged={paged} />
      <Text style={[styles.hint, { marginTop: 8 }]}>Tolls are entered in FASTag → Toll transactions until your bank&apos;s FASTag statement can be connected.</Text>

      <RecordRechargeSheet vehicle={open ? v : null} onClose={() => setOpen(false)} />
    </View>
  );
}
