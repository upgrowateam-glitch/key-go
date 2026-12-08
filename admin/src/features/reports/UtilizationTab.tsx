import React, { useMemo } from 'react';
import { Text, View } from 'react-native';
import { Car } from 'lucide-react-native';
import { Card, DataTable, EmptyState, Grid, HBarChart, ProgressBar, StatTile, StatusBadge, type Column } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { daysBetween, formatINR, formatKm } from '../../lib/format';
import { useUtilization } from '../../services/tracking';
import { useThemedStyles } from '../../theme';
import { daysText } from '../tracking/UtilizationTab';
import { makeReportStyles, ReportFrame, useReports } from './reportsShared';

interface UtilRow {
  id: string;
  name: string;
  number: string;
  type: string;
  status: string;
  usedHours: number;
  idleBookedHours: number;
  trips: number;
  pct: number;
  km: number;
  revenue: number;
}

/** Vehicle utilization for the report period, from real time on rent (same numbers as Rental tracking → Utilization). */
export default function UtilizationTab() {
  const styles = useThemedStyles(makeReportStyles);
  const { cols } = useResponsive();
  const { bookings } = useApp();
  const { scopedVehicles, buckets, windowLabel } = useReports();

  const windowStart = buckets[0].start;
  const windowEnd = buckets[buckets.length - 1].end;
  const windowDays = Math.max(1, daysBetween(windowStart, windowEnd) + 1);
  const res = useUtilization(windowDays, windowEnd, bookings);

  const rows: UtilRow[] = useMemo(() => {
    const byId = new Map((res.data?.rows ?? []).map((r) => [r.vehicleId, r]));
    return scopedVehicles
      .filter((v) => v.status !== 'Sold')
      .map((v) => {
        const r = byId.get(v.id);
        return {
          id: v.id,
          name: v.name,
          number: v.vehicleNumber,
          type: v.type,
          status: v.status,
          usedHours: r?.usedHours ?? 0,
          idleBookedHours: r?.idleBookedHours ?? 0,
          trips: r?.trips ?? 0,
          pct: r?.pct ?? 0,
          km: r?.km ?? 0,
          revenue: r?.income ?? 0,
        };
      })
      .sort((a, b) => b.pct - a.pct);
  }, [res.data, scopedVehicles]);

  if (!res.data) return <ResourceState loading={!res.error} error={res.error || undefined} onRetry={res.reload} />;

  const fleetAvg = rows.length ? Math.round(rows.reduce((s, r) => s + r.pct, 0) / rows.length) : 0;
  const mostUsed = rows[0];
  const columns: Column<UtilRow>[] = [
    {
      key: 'vehicle',
      label: 'Vehicle',
      flex: 1.6,
      minWidth: 170,
      render: (r) => (
        <View>
          <Text style={styles.cellStrong}>{r.name}</Text>
          <Text style={styles.muted}>
            {r.number} · {r.type}
          </Text>
        </View>
      ),
    },
    { key: 'status', label: 'Status', minWidth: 110, render: (r) => <StatusBadge status={r.status} /> },
    { key: 'used', label: 'On rent', minWidth: 90, flex: 0.7, align: 'right', value: (r) => daysText(r.usedHours) },
    { key: 'idle', label: 'Booked, not used', minWidth: 110, flex: 0.8, align: 'right', value: (r) => (r.idleBookedHours ? daysText(r.idleBookedHours) : '—') },
    {
      key: 'pct',
      label: 'Utilization',
      minWidth: 140,
      flex: 1.1,
      render: (r) => (
        <View style={{ alignSelf: 'stretch', gap: 4 }}>
          <Text style={styles.cellStrong}>{r.pct}%</Text>
          <ProgressBar value={r.pct / 100} height={6} />
        </View>
      ),
    },
    { key: 'trips', label: 'Trips', minWidth: 60, flex: 0.5, align: 'right', value: (r) => String(r.trips) },
    { key: 'km', label: 'Km driven', minWidth: 95, flex: 0.8, align: 'right', value: (r) => formatKm(r.km) },
    { key: 'revenue', label: 'Rental income', minWidth: 110, align: 'right', value: (r) => formatINR(r.revenue) },
  ];

  return (
    <ReportFrame
      name="Vehicle Utilization"
      csv={() => ({
        filename: 'keygo-vehicle-utilization-report.csv',
        headers: ['Vehicle', 'Number', 'Category', 'Status', 'On rent (hours)', 'Booked not used (hours)', 'Window days', 'Utilization (%)', 'Trips', 'Km driven', 'Rental income (INR)'],
        rows: rows.map((r) => [r.name, r.number, r.type, r.status, r.usedHours, r.idleBookedHours, windowDays, r.pct, r.trips, r.km, r.revenue]),
      })}>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label="Fleet average utilization" value={`${fleetAvg}%`} hint={`${windowLabel} (${windowDays} days)`} tone="primary" icon={(c) => <Car size={16} color={c} />} />
        <StatTile label="Active fleet" value={rows.length} hint={`${rows.filter((r) => r.usedHours > 0).length} rented in window`} tone="info" />
        <StatTile label="Highest utilized" value={mostUsed ? `${mostUsed.pct}%` : '—'} hint={mostUsed ? `${mostUsed.name} (${daysText(mostUsed.usedHours)})` : 'No bookings'} tone="success" />
      </Grid>

      <Card style={{ marginTop: 12, marginBottom: 16 }}>
        <Text style={styles.cardTitle}>Utilization by vehicle (%)</Text>
        <Text style={[styles.muted, { marginBottom: 14 }]}>{windowLabel} · real time on rent, from handover to return</Text>
        {rows.length ? (
          <HBarChart items={rows.slice(0, 10).map((r) => ({ label: r.name, sublabel: daysText(r.usedHours), value: r.pct }))} formatValue={(n) => `${n}%`} />
        ) : (
          <EmptyState compact title="No vehicles" message="No vehicles match the selected category." />
        )}
      </Card>

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} empty={<EmptyState compact title="No utilization data" message="No active vehicles to measure." />} />
    </ReportFrame>
  );
}
