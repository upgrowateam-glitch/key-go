import { Download } from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Button, Card, ChipGroup, Column, DataTable, EmptyState, Grid, HBarChart, ProgressBar, Section, SegmentedControl, StatTile, StatusBadge } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { downloadTablePdf } from '../../lib/documentsPdf';
import { formatDate, formatINR, formatKm } from '../../lib/format';
import { useUtilization, type UtilizationRow } from '../../services/tracking';
import { FilterGroup, ListToolbar, Pager, useCommonStyles, usePaged } from '../agreements/listTools';
import { CsvButton } from '../finance/tableTools';

const WINDOWS = ['7', '30', '90'] as const;
type WindowDays = (typeof WINDOWS)[number];
const SORTS = ['Most used', 'Least used', 'Vehicle A-Z'] as const;
type Sort = (typeof SORTS)[number];

/** "4.5 days" from hours */
export const daysText = (hours: number) => (hours < 24 ? `${Math.round(hours * 10) / 10} h` : `${Math.round((hours / 24) * 10) / 10} days`);

/**
 * Vehicle utilization from real use (worked out on the server): the hours each car was out on rent, from handover to
 * return, in the window; hours booked but never handed over are shown apart; plus trips, km and rental income.
 */
export default function UtilizationTab() {
  const styles = useCommonStyles();
  const { cols, isPhone } = useResponsive();
  const { vehicles, bookings, today } = useApp();
  const [windowDays, setWindowDays] = useState<WindowDays>('30');
  const [sort, setSort] = useState<Sort>('Most used');
  const [query, setQuery] = useState('');

  const days = parseInt(windowDays, 10);
  const res = useUtilization(days, undefined, bookings);
  const statusOf = useMemo(() => new Map(vehicles.map((v) => [v.id, v.status])), [vehicles]);
  const rows = useMemo(() => res.data?.rows ?? [], [res.data]);
  const fleetAvg = res.data?.fleetAvg ?? 0;
  const windowStart = res.data?.windowStart ?? today;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((u) => !q || u.name.toLowerCase().includes(q) || u.vehicleNumber.toLowerCase().includes(q))
      .sort((a, b) => (sort === 'Vehicle A-Z' ? a.name.localeCompare(b.name) : sort === 'Least used' ? a.pct - b.pct : b.pct - a.pct));
  }, [rows, query, sort]);
  const paged = usePaged(shown, `${query}|${sort}|${windowDays}`);

  if (!res.data) return <ResourceState loading={!res.error} error={res.error || undefined} onRetry={res.reload} />;

  const filtersActive = !!query || sort !== 'Most used';
  const reset = () => {
    setQuery('');
    setSort('Most used');
  };

  const columns: Column<UtilizationRow>[] = [
    {
      key: 'vehicle',
      label: 'Vehicle',
      flex: 1.5,
      minWidth: 170,
      render: (u) => (
        <View>
          <Text style={styles.strong} numberOfLines={1}>
            {u.name}
          </Text>
          <Text style={styles.sub}>{u.vehicleNumber}</Text>
        </View>
      ),
    },
    { key: 'status', label: 'Status', flex: 0.9, minWidth: 110, render: (u) => <StatusBadge status={statusOf.get(u.vehicleId) ?? 'Available'} /> },
    { key: 'used', label: 'On rent', flex: 0.8, minWidth: 100, align: 'right', value: (u) => daysText(u.usedHours) },
    { key: 'idle', label: 'Booked, not used', flex: 0.8, minWidth: 110, align: 'right', value: (u) => (u.idleBookedHours ? daysText(u.idleBookedHours) : '—') },
    { key: 'trips', label: 'Trips', flex: 0.5, minWidth: 60, align: 'right', value: (u) => String(u.trips) },
    { key: 'km', label: 'Km', flex: 0.7, minWidth: 90, align: 'right', value: (u) => formatKm(u.km) },
    { key: 'income', label: 'Rental income', flex: 0.9, minWidth: 110, align: 'right', value: (u) => formatINR(u.income) },
    {
      key: 'pct',
      label: 'Utilization',
      flex: 1.2,
      minWidth: 150,
      render: (u) => (
        <View style={{ alignSelf: 'stretch', gap: 4 }}>
          <Text style={styles.strong}>{u.pct}%</Text>
          <ProgressBar value={u.pct / 100} tone={u.pct === 0 ? 'warning' : 'primary'} />
        </View>
      ),
    },
  ];

  return (
    <View>
      <View style={{ marginBottom: 12, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <SegmentedControl options={WINDOWS} value={windowDays} onChange={setWindowDays} labels={{ '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days' }} />
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <CsvButton
            data={() => ({
              filename: `keygo-utilization-${windowDays}d.csv`,
              headers: ['Vehicle', 'Registration', 'On rent (hours)', 'Booked not used (hours)', 'Trips', 'Km', 'Rental income (INR)', 'Utilization (%)'],
              rows: shown.map((u) => [u.name, u.vehicleNumber, u.usedHours, u.idleBookedHours, u.trips, u.km, u.income, u.pct]),
            })}
          />
          <Button
            label="Download PDF"
            size="sm"
            variant="outline"
            icon={(c) => <Download size={14} color={c} />}
            onPress={() =>
              downloadTablePdf({
                filename: `keygo-utilization-${windowDays}d.pdf`,
                title: `Vehicle utilization report (${windowDays} days)`,
                subtitle: `${formatDate(windowStart, false)} – ${formatDate(today)} · real time on rent`,
                stats: [
                  { label: 'Fleet average', value: `${fleetAvg}%` },
                  { label: 'Trips', value: String(res.data?.totals.trips ?? 0) },
                  { label: 'Km driven', value: formatKm(res.data?.totals.km ?? 0) },
                  { label: 'Rental income', value: formatINR(res.data?.totals.income ?? 0) },
                ],
                headers: ['Vehicle', 'Number', 'On rent', 'Booked, not used', 'Trips', 'Km', 'Income', 'Utilization'],
                rows: shown.map((u) => [u.name, u.vehicleNumber, daysText(u.usedHours), u.idleBookedHours ? daysText(u.idleBookedHours) : '—', String(u.trips), formatKm(u.km), formatINR(u.income), `${u.pct}%`]),
                weights: [1.6, 1.2, 0.9, 1, 0.6, 0.8, 1, 0.8],
              })
            }
          />
        </View>
      </View>
      <Grid cols={cols(1, 2, 4)}>
        <StatTile label="Fleet average" value={`${fleetAvg}%`} tone="primary" hint={`${rows.length} vehicles in service`} />
        <StatTile label="Most used" value={rows[0] ? `${rows[0].pct}%` : '—'} tone="success" hint={rows[0] ? rows[0].name : undefined} />
        <StatTile label="Idle vehicles" value={rows.filter((u) => u.pct === 0).length} tone="warning" hint="Not on rent in this window" />
        <StatTile label="Km · income" value={formatKm(res.data.totals.km)} tone="info" hint={`${formatINR(res.data.totals.income)} from ${res.data.totals.trips} trips`} />
      </Grid>

      <Section title="Vehicle utilization" subtitle={`${formatDate(windowStart, false)} – ${formatDate(today)} · real time on rent`}>
        <Card>
          {rows.length ? (
            <HBarChart items={rows.map((u) => ({ label: u.name, sublabel: `${u.vehicleNumber} · ${daysText(u.usedHours)}`, value: u.pct }))} formatValue={(v) => `${v}%`} />
          ) : (
            <EmptyState compact title="No vehicles in service" />
          )}
        </Card>
        <Text style={[styles.sub, { marginTop: 8 }]}>
          Time on rent counts from the handover (pickup inspection) to the return (return inspection), or until now for cars still out. Bookings whose car was never
          handed over are shown as “Booked, not used” and do not count. Income and km are from rentals closed in the window.
        </Text>
      </Section>

      <Section title="By vehicle">
        <ListToolbar query={query} onQuery={setQuery} placeholder="Vehicle or number" onReset={filtersActive ? reset : undefined}>
          <FilterGroup label="Sort by">
            <ChipGroup options={SORTS} value={sort} onChange={setSort} scroll={isPhone} />
          </FilterGroup>
        </ListToolbar>
        <DataTable columns={columns} rows={paged.pageRows} rowKey={(u) => u.vehicleId} empty={<EmptyState compact title="No vehicles match" message="Try another search." />} />
        <Pager paged={paged} />
      </Section>
    </View>
  );
}
