import React, { useMemo } from 'react';
import { Text, View } from 'react-native';
import { Car } from 'lucide-react-native';
import { Card, DataTable, EmptyState, Grid, HBarChart, ProgressBar, StatTile, StatusBadge, type Column } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { daysBetween, formatINR, formatKm } from '../../lib/format';
import { useThemedStyles } from '../../theme';
import { computeUtilization } from '../tracking/UtilizationTab';
import { makeReportStyles, ReportFrame, useReports } from './reportsShared';

interface UtilRow {
  id: string;
  name: string;
  number: string;
  type: string;
  status: string;
  booked: number;
  idle: number;
  pct: number;
  km: number;
  revenue: number;
}

export default function UtilizationTab() {
  const styles = useThemedStyles(makeReportStyles);
  const { cols } = useResponsive();
  const { bookings } = useApp();
  const { scopedVehicles, buckets, windowBookings, windowLabel } = useReports();

  const windowStart = buckets[0].start;
  const windowEnd = buckets[buckets.length - 1].end;
  const windowDays = Math.max(1, daysBetween(windowStart, windowEnd) + 1);

  const { rows: rawRows, fleetAvg } = useMemo(
    () => computeUtilization(scopedVehicles, bookings, windowEnd, windowDays),
    [scopedVehicles, bookings, windowEnd, windowDays]
  );

  const rows: UtilRow[] = useMemo(
    () =>
      rawRows.map((r) => {
        const vTrips = windowBookings.filter((b) => b.vehicleId === r.vehicle.id);
        return {
          id: r.vehicle.id,
          name: r.vehicle.name,
          number: r.vehicle.vehicleNumber,
          type: r.vehicle.type,
          status: r.vehicle.status,
          booked: r.booked,
          idle: Math.max(0, windowDays - r.booked),
          pct: r.pct,
          km: vTrips.reduce((s, b) => s + (b.kmDriven ?? 0), 0),
          revenue: vTrips.reduce((s, b) => s + b.totalAmount, 0),
        };
      }),
    [rawRows, windowBookings, windowDays]
  );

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
          <Text style={styles.muted}>{r.number} · {r.type}</Text>
        </View>
      ),
    },
    { key: 'status', label: 'Status', minWidth: 110, render: (r) => <StatusBadge status={r.status} /> },
    { key: 'booked', label: 'Days rented', minWidth: 90, flex: 0.7, align: 'right', value: (r) => `${r.booked}/${windowDays}d` },
    { key: 'idle', label: 'Idle days', minWidth: 80, flex: 0.6, align: 'right', value: (r) => `${r.idle}d` },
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
    { key: 'km', label: 'Km driven', minWidth: 95, flex: 0.8, align: 'right', value: (r) => formatKm(r.km) },
    { key: 'revenue', label: 'Booking value', minWidth: 110, align: 'right', value: (r) => formatINR(r.revenue) },
  ];

  return (
    <ReportFrame
      name="Vehicle Utilization"
      csv={() => ({
        filename: 'keygo-vehicle-utilization-report.csv',
        headers: ['Vehicle', 'Number', 'Category', 'Status', 'Days rented', 'Window days', 'Utilization (%)', 'Km driven', 'Booking value (INR)'],
        rows: rows.map((r) => [r.name, r.number, r.type, r.status, r.booked, windowDays, r.pct, r.km, r.revenue]),
      })}>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label="Fleet average utilization" value={`${fleetAvg}%`} hint={`${windowLabel} (${windowDays} days)`} tone="primary" icon={(c) => <Car size={16} color={c} />} />
        <StatTile label="Active fleet" value={rows.length} hint={`${rows.filter((r) => r.booked > 0).length} rented in window`} tone="info" />
        <StatTile label="Highest utilized" value={mostUsed ? `${mostUsed.pct}%` : '—'} hint={mostUsed ? `${mostUsed.name} (${mostUsed.booked}d)` : 'No bookings'} tone="success" />
      </Grid>

      <Card style={{ marginTop: 12, marginBottom: 16 }}>
        <Text style={styles.cardTitle}>Utilization by vehicle (%)</Text>
        <Text style={[styles.muted, { marginBottom: 14 }]}>{windowLabel}</Text>
        {rows.length ? (
          <HBarChart items={rows.slice(0, 10).map((r) => ({ label: r.name, sublabel: `${r.booked}/${windowDays} days`, value: r.pct }))} formatValue={(n) => `${n}%`} />
        ) : (
          <EmptyState compact title="No vehicles" message="No vehicles match the selected category." />
        )}
      </Card>

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} empty={<EmptyState compact title="No utilization data" message="No active vehicles to measure." />} />
    </ReportFrame>
  );
}
