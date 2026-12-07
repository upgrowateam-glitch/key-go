import { useRouter } from '@/shims/expo-router';
import { Bell, Car, CarFront, CircleCheck, KeyRound, Plus, Shapes, Tag, Wrench } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
    Badge,
    Button,
    Card,
    Column,
    DataTable,
    EmptyState,
    Grid,
    PageHeader,
    ProgressBar,
    Screen,
    SegmentedControl,
    StatTile,
    StatusBadge,
    Tone,
    VehiclePhoto,
} from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { findSection } from '../../config/navigation';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { formatDate, formatINR, formatKm } from '../../lib/format';
import { categoryOf, loadFleetExtras, readFleetExtras, vehicleCategories } from '../../services/fleet';
import { allNames, masterLists } from '../../lib/catalog';
import { useResource } from '../../services/mockClient';
import { useThemeColors, useThemedStyles, withAlpha, type ThemeColors } from '../../theme';
import { Vehicle, VehicleStatus } from '../../types';
import { ListPager, usePaged } from './ListPager';
import { expiryFlag, VehicleThumb } from './shared';
import { VehicleForm } from './VehicleForm';
import { FilterBar, FilterOptions, type ActiveFilter } from './FilterBar';

const VIEW_MODES = ['Cards', 'Table'] as const;
type ViewMode = (typeof VIEW_MODES)[number];
const STATUS_FILTERS = ['All', 'Available', 'Reserved', 'On Rent', 'Maintenance', 'Sold'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];
type TypeFilter = string;
type CategoryFilter = string;
const SORT_KEYS = ['Name', 'Registration', 'Daily rate', 'Odometer', 'Insurance expiry'] as const;
type SortKey = (typeof SORT_KEYS)[number];
const SORTERS: Record<SortKey, (a: Vehicle, b: Vehicle) => number> = {
  Name: (a, b) => a.name.localeCompare(b.name),
  Registration: (a, b) => a.vehicleNumber.localeCompare(b.vehicleNumber),
  'Daily rate': (a, b) => b.pricePerDay - a.pricePerDay,
  Odometer: (a, b) => b.odometerKm - a.odometerKm,
  'Insurance expiry': (a, b) => a.insuranceExpiry.localeCompare(b.insuranceExpiry),
};

export default function FleetScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { isPhone, cols } = useResponsive();
  const { vehicles, today } = useApp();
  const section = findSection('fleet')!;
  const extras = useResource(loadFleetExtras);

  // Supports deep-linking to "Vehicle Sales" (?status=Sold) or Categories breakdown (?view=categories)
  const search = useSearchParams();
  const statusParam = search.get('status');
  const categoriesParam = search.get('view') === 'categories';
  const statusFromLink = (STATUS_FILTERS as readonly string[]).includes(statusParam ?? '') ? (statusParam as StatusFilter) : 'All';

  const [showCategories, setShowCategories] = useState(categoriesParam);
  useEffect(() => setShowCategories(categoriesParam), [categoriesParam]);

  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>(statusFromLink);
  useEffect(() => setStatus(statusFromLink), [statusFromLink]);
  const [type, setType] = useState<TypeFilter>('All types');
  const [category, setCategory] = useState<CategoryFilter>('All categories');
  const [branch, setBranch] = useState('All branches');
  // Filters list every type, category and branch in the master lists and on the cars
  const TYPE_FILTERS = useMemo(() => ['All types', ...Array.from(new Set([...allNames(masterLists().vehicleTypes), ...vehicles.map((v) => v.type)]))], [vehicles]);
  const CATEGORY_FILTERS = useMemo(() => ['All categories', ...vehicleCategories()], []);
  const BRANCH_FILTERS = useMemo(() => ['All branches', ...Array.from(new Set(vehicles.map((v) => v.branch ?? 'No branch')))], [vehicles]);
  const [sort, setSort] = useState<SortKey>('Name');
  const [view, setView] = useState<ViewMode>('Cards');
  const [formOpen, setFormOpen] = useState(false);

  const counts = useMemo(() => {
    const c: Record<VehicleStatus, number> = { Available: 0, Reserved: 0, 'On Rent': 0, Maintenance: 0, Sold: 0 };
    vehicles.forEach((v) => (c[v.status] += 1));
    return c;
  }, [vehicles]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, '');
    return vehicles
      .filter((v) => {
        if (status !== 'All' && v.status !== status) return false;
        if (type !== 'All types' && v.type !== type) return false;
        if (category !== 'All categories' && extras.data && categoryOf(extras.data, v.id) !== category) return false;
        if (branch !== 'All branches' && (v.branch ?? 'No branch') !== branch) return false;
        if (!q) return true;
        const hay = [v.name, v.vehicleNumber, v.id, v.code ?? '', v.brand ?? ''].join('|').toLowerCase().replace(/\s+/g, '');
        return hay.includes(q);
      })
      .sort(SORTERS[sort]);
  }, [vehicles, query, status, type, category, branch, sort, extras.data]);
  const paged = usePaged(filtered);

  const activeFilters: ActiveFilter[] = [
    ...(branch !== 'All branches' ? [{ key: 'branch', label: `Branch: ${branch}`, onClear: () => setBranch('All branches') }] : []),
    ...(status !== 'All' ? [{ key: 'status', label: `Status: ${status}`, onClear: () => setStatus('All') }] : []),
    ...(type !== 'All types' ? [{ key: 'type', label: `Type: ${type}`, onClear: () => setType('All types') }] : []),
    ...(category !== 'All categories' ? [{ key: 'category', label: `Category: ${category}`, onClear: () => setCategory('All categories') }] : []),
  ];
  const resetFilters = () => {
    setQuery('');
    setStatus('All');
    setType('All types');
    setCategory('All categories');
    setBranch('All branches');
  };

  const openVehicle = (v: Vehicle) => router.push(`/fleet/${encodeURIComponent(v.id)}` as any);

  const header = (
    <PageHeader
      title={section.title}
      subtitle={section.description}
      actions={<Button label="Add vehicle" icon={(c) => <Plus size={16} color={c} />} onPress={() => setFormOpen(true)} />}
    />
  );

  if (!extras.data) {
    return (
      <Screen>
        {header}
        <ResourceState loading={extras.loading} error={extras.error} onRetry={extras.reload} />
      </Screen>
    );
  }
  const data = extras.data;

  const columns: Column<Vehicle>[] = [
    {
      key: 'vehicle',
      label: 'Vehicle',
      flex: 2.4,
      minWidth: 240,
      render: (v) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <VehicleThumb vehicle={v} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.cellTitle} numberOfLines={1}>
              {v.name}
            </Text>
            <Text style={styles.cellSub} numberOfLines={1}>
              {v.code ?? `ID ${v.id}`}
            </Text>
          </View>
        </View>
      ),
    },
    { key: 'number', label: 'Number', flex: 1.2, minWidth: 130, value: (v) => v.vehicleNumber },
    {
      key: 'type',
      label: 'Type',
      flex: 0.9,
      minWidth: 100,
      render: (v) => (
        <View>
          <Text style={styles.cellText}>{v.type}</Text>
          <Text style={styles.cellSub}>{categoryOf(data, v.id)}</Text>
        </View>
      ),
    },
    { key: 'status', label: 'Status', flex: 1, minWidth: 120, render: (v) => <StatusBadge status={v.status} /> },
    { key: 'odo', label: 'Odometer', flex: 1, minWidth: 110, align: 'right', value: (v) => formatKm(v.odometerKm) },
    {
      key: 'fuel',
      label: 'Fuel / charge',
      flex: 1,
      minWidth: 120,
      render: (v) => (
        <View style={{ width: '100%', gap: 4 }}>
          <Text style={styles.cellText}>{v.fuelLevelPercent}%</Text>
          <ProgressBar value={v.fuelLevelPercent / 100} tone={v.fuelLevelPercent < 25 ? 'warning' : 'primary'} height={5} />
        </View>
      ),
    },
    {
      key: 'insurance',
      label: 'Insurance expiry',
      flex: 1.3,
      minWidth: 150,
      render: (v) => {
        const flag = v.status === 'Sold' ? null : expiryFlag(v.insuranceExpiry, today);
        return (
          <View style={{ gap: 4 }}>
            <Text style={styles.cellText}>{formatDate(v.insuranceExpiry)}</Text>
            {flag ? <Badge label={flag.label} tone={flag.tone} /> : null}
          </View>
        );
      },
    },
  ];

  const kpis: { label: string; value: number; tone: Tone; filter: StatusFilter; icon: (c: string) => React.ReactNode }[] = [
    { label: 'Available', value: counts.Available, tone: 'success', filter: 'Available', icon: (c) => <CircleCheck size={16} color={c} /> },
    { label: 'On rent', value: counts['On Rent'], tone: 'violet', filter: 'On Rent', icon: (c) => <KeyRound size={16} color={c} /> },
    { label: 'Maintenance', value: counts.Maintenance, tone: 'warning', filter: 'Maintenance', icon: (c) => <Wrench size={16} color={c} /> },
    { label: 'Sold', value: counts.Sold, tone: 'danger', filter: 'Sold', icon: (c) => <Tag size={16} color={c} /> },
  ];

  const emptyNode = (
    <EmptyState
      title={vehicles.length ? 'No vehicles match' : 'No vehicles yet'}
      message={vehicles.length ? 'Try a different search or clear the filters.' : 'Add your first vehicle to start renting it out.'}
      icon={(c) => <CarFront size={22} color={c} />}
      action={
        vehicles.length ? (
          <Button label="Reset filters" variant="outline" size="sm" onPress={resetFilters} />
        ) : (
          <Button label="Add vehicle" size="sm" onPress={() => setFormOpen(true)} />
        )
      }
    />
  );

  return (
    <Screen>
      {header}

      <Grid cols={cols(2, 3, 5)} style={{ marginTop: 16 }}>
        <StatTile label="Total fleet" value={vehicles.length} hint={`${counts.Reserved} reserved`} emphasis icon={(c) => <Car size={16} color={c} />} onPress={() => setStatus('All')} />
        {kpis.map((k) => (
          <StatTile
            key={k.label}
            label={k.label}
            value={k.value}
            tone={k.tone}
            icon={k.icon}
            hint={status === k.filter ? 'Filtered' : 'Tap to filter'}
            onPress={() => setStatus(status === k.filter ? 'All' : k.filter)}
          />
        ))}
      </Grid>

      {showCategories && extras.data ? (
        <View style={{ marginTop: 4, marginBottom: 12 }}>
          <Text style={styles.filterLabel}>Vehicle categories</Text>
          <Grid cols={cols(2, 4, 4)}>
            {vehicleCategories().map((c) => {
              const inCategory = vehicles.filter((v) => categoryOf(extras.data!, v.id) === c);
              return (
                <StatTile
                  key={c}
                  label={c}
                  value={inCategory.length}
                  hint={inCategory.length ? inCategory.map((v) => v.name).slice(0, 3).join(', ') + (inCategory.length > 3 ? '…' : '') : 'No vehicles'}
                  tone={category === c ? 'primary' : 'neutral'}
                  icon={(col) => <Shapes size={16} color={col} />}
                  onPress={() => setCategory(category === c ? 'All categories' : c)}
                />
              );
            })}
          </Grid>
          <Text style={styles.resultText}>Change a vehicle's category with Edit vehicle on its page.</Text>
        </View>
      ) : null}

      <View style={{ marginTop: 4, zIndex: 20 }}>
        <FilterBar
          query={query}
          onQuery={setQuery}
          placeholder="Search vehicles..."
          active={activeFilters}
          onClearAll={resetFilters}
          sortOptions={SORT_KEYS}
          sort={sort}
          onSort={setSort}
          panel={
            <>
              <FilterOptions label="Status" options={STATUS_FILTERS} value={status} onChange={setStatus} />
              <FilterOptions label="Type" options={TYPE_FILTERS} value={type} onChange={setType} />
              <FilterOptions label="Category" options={CATEGORY_FILTERS} value={category} onChange={setCategory} />
              {BRANCH_FILTERS.length > 2 ? <FilterOptions label="Branch" options={BRANCH_FILTERS} value={branch} onChange={setBranch} /> : null}
            </>
          }
        />
        <View style={styles.resultsRow}>
          <Text style={styles.resultText}>
            Showing {filtered.length} of {vehicles.length} vehicles
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Button
              label="Categories"
              size="sm"
              variant={showCategories ? 'primary' : 'outline'}
              icon={(c) => <Shapes size={14} color={c} />}
              onPress={() => setShowCategories((v) => !v)}
            />
            {!isPhone ? <SegmentedControl options={VIEW_MODES} value={view} onChange={setView} /> : null}
          </View>
        </View>
      </View>

      <View style={{ marginTop: 14 }}>
        {isPhone || view === 'Cards' ? (
          filtered.length === 0 ? (
            <Card>{emptyNode}</Card>
          ) : (
            <Grid cols={cols(1, 2, 4)} gap={12}>
              {paged.rows.map((v) => (
                <VehicleCard
                  key={v.id}
                  vehicle={v}
                  category={categoryOf(data, v.id)}
                  today={today}
                  onPress={() => openVehicle(v)}
                />
              ))}
            </Grid>
          )
        ) : (
          <DataTable columns={columns} rows={paged.rows} rowKey={(v) => v.id} onRowPress={openVehicle} empty={emptyNode} />
        )}
        <ListPager paged={paged} />
      </View>

      {formOpen ? <VehicleForm onClose={() => setFormOpen(false)} onSaved={() => extras.setData(readFleetExtras())} /> : null}
    </Screen>
  );
}

function VehicleCard({ vehicle: v, category, today, onPress }: { vehicle: Vehicle; category: string; today: string; onPress: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const ins = v.status === 'Sold' ? null : expiryFlag(v.insuranceExpiry, today);
  const puc = v.status === 'Sold' ? null : expiryFlag(v.pucExpiry, today);
  const alerts = [
    ins ? { key: 'ins', text: `Insurance: ${ins.label}`, tone: ins.tone } : null,
    puc ? { key: 'puc', text: `PUC: ${puc.label}`, tone: puc.tone } : null,
  ].filter(Boolean) as { key: string; text: string; tone: Tone }[];
  const hasDanger = alerts.some((a) => a.tone === 'danger');

  return (
    <Card onPress={onPress} padded={false} style={styles.vehicleCard}>
      <View style={[styles.photoStage, !v.imageAsset && { backgroundColor: colors.bg2 }]} accessibilityLabel={`${v.name}, ${v.vehicleNumber}, ${v.status}`}>
        <View style={styles.photoBox}>
          <VehiclePhoto source={v.imageAsset} style={{ width: '100%', height: '100%' }} radius={0} />
        </View>
        <View style={styles.photoBadges}>
          <View style={styles.codePill}>
            <Text style={styles.codeText}>{v.code ?? v.id}</Text>
          </View>
          <View style={styles.topRightBadges}>
            {alerts.length ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={alerts.map((a) => a.text).join(', ')}
                onHoverIn={() => setAlertsOpen(true)}
                onHoverOut={() => setAlertsOpen(false)}
                onPress={(e) => {
                  e.stopPropagation?.();
                  setAlertsOpen((o) => !o);
                }}
                style={[
                  styles.alertBellBtn,
                  {
                    backgroundColor: hasDanger ? withAlpha(colors.danger, 0.12) : withAlpha(colors.warning, 0.14),
                    borderColor: hasDanger ? withAlpha(colors.danger, 0.35) : withAlpha(colors.warning, 0.4),
                  },
                ]}>
                <Bell size={12.5} color={hasDanger ? colors.danger : colors.warning} strokeWidth={2.3} />
                <View style={[styles.alertBellCount, { backgroundColor: hasDanger ? colors.danger : colors.warning }]}>
                  <Text style={styles.alertBellCountText}>{alerts.length}</Text>
                </View>
              </Pressable>
            ) : null}
            <StatusBadge status={v.status} />
          </View>
        </View>
        {alertsOpen && alerts.length ? (
          <View style={styles.alertPopover}>
            {alerts.map((a) => (
              <Badge key={a.key} label={a.text} tone={a.tone} />
            ))}
          </View>
        ) : null}
      </View>

      <View style={styles.cardBody}>
        <View style={styles.titleRow}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.cardTitle} numberOfLines={1}>
              {v.name}
            </Text>
            <Text style={styles.cellSub} numberOfLines={1}>
              {v.vehicleNumber} · {v.type} · {category}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end', flexShrink: 0 }}>
            <Text style={[styles.rateValue, { color: colors.primaryText }]}>{formatINR(v.pricePerDay)}</Text>
            <Text style={styles.rateUnit}>per day</Text>
          </View>
        </View>

        <View style={styles.cardMetrics}>
          <View style={styles.metricCol}>
            <Text style={styles.metricLabel}>Odometer</Text>
            <Text style={styles.metricVal} numberOfLines={1}>
              {formatKm(v.odometerKm)}
            </Text>
          </View>
          <View style={styles.metricCol}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={styles.metricLabel}>{v.fuel === 'Electric' ? 'Charge' : 'Fuel'}</Text>
              <Text style={styles.metricVal}>{v.fuelLevelPercent}%</Text>
            </View>
            <View style={{ marginTop: 4 }}>
              <ProgressBar value={v.fuelLevelPercent / 100} tone={v.fuelLevelPercent < 25 ? 'warning' : 'primary'} height={4} />
            </View>
          </View>
          <View style={styles.metricCol}>
            <Text style={styles.metricLabel}>Insurance</Text>
            <Text style={styles.metricVal} numberOfLines={1}>
              {formatDate(v.insuranceExpiry, false) || '—'}
            </Text>
          </View>
        </View>
      </View>
    </Card>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    cellTitle: { color: colors.txt, fontSize: 14, fontWeight: '700' },
    cellSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    cellText: { color: colors.txt, fontSize: 13 },
    filterLabel: { color: colors.muted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
    resultsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 12, flexWrap: 'wrap' },
    resultText: { color: colors.muted, fontSize: 12.5, fontWeight: '500' },
    vehicleCard: { overflow: 'hidden' },
    photoStage: {
      position: 'relative',
      width: '100%',
      height: 128,
      backgroundColor: '#FFFFFF',
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
      paddingTop: 28,
      paddingHorizontal: 10,
      paddingBottom: 6,
    },
    photoBox: { width: '100%', height: '100%' },
    photoBadges: {
      position: 'absolute',
      top: 8,
      left: 8,
      right: 8,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
      zIndex: 5,
    },
    topRightBadges: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    alertBellBtn: {
      height: 24,
      minWidth: 26,
      paddingHorizontal: 6,
      borderRadius: 999,
      borderWidth: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
    },
    alertBellCount: {
      minWidth: 14,
      height: 14,
      paddingHorizontal: 3.5,
      borderRadius: 7,
      alignItems: 'center',
      justifyContent: 'center',
    },
    alertBellCountText: { color: '#FFFFFF', fontSize: 9.5, fontWeight: '800' },
    alertPopover: {
      position: 'absolute',
      top: 36,
      right: 8,
      zIndex: 10,
      padding: 8,
      borderRadius: 10,
      backgroundColor: withAlpha(colors.card, 0.97),
      borderWidth: 1,
      borderColor: colors.lineStrong,
      gap: 5,
      alignItems: 'flex-end',
      boxShadow: `0px 8px 20px ${withAlpha(colors.shadow, 0.14)}`,
    } as never,
    codePill: {
      paddingHorizontal: 7,
      paddingVertical: 2.5,
      borderRadius: 999,
      backgroundColor: withAlpha(colors.card, 0.94),
      borderWidth: 1,
      borderColor: colors.line,
    },
    codeText: { color: colors.txt, fontSize: 10.5, fontWeight: '700', letterSpacing: 0.2 },
    cardBody: { padding: 12, gap: 9 },
    titleRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
    cardTitle: { color: colors.txt, fontSize: 14.5, fontWeight: '700', letterSpacing: -0.2 },
    rateValue: { fontSize: 14, fontWeight: '800', letterSpacing: -0.2 },
    rateUnit: { color: colors.muted, fontSize: 10.5, marginTop: 1 },
    cardMetrics: {
      flexDirection: 'row',
      gap: 8,
      paddingTop: 9,
      borderTopWidth: 1,
      borderTopColor: colors.line,
    },
    metricCol: { flex: 1, minWidth: 0 },
    metricLabel: { color: colors.muted, fontSize: 10.5, fontWeight: '600', marginBottom: 2 },
    metricVal: { color: colors.txt, fontSize: 11.5, fontWeight: '700' },
  });
