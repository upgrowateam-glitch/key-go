import { useRouter } from '@/shims/expo-router';
import { Car, CarFront, ChevronRight, CircleCheck, FileText, KeyRound, Plus, Printer, QrCode, Shapes, Tag, Wrench } from 'lucide-react-native';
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
import { categoryOf, DOC_SHORT, documentsOf, loadFleetExtras, readFleetExtras, vehicleCategories, type VehicleDocument } from '../../services/fleet';
import { DocsQrSheet, printAllStickers } from './DocsQr';
import { allNames, masterLists } from '../../lib/catalog';
import { useResource } from '../../services/mockClient';
import { useThemeColors, useThemedStyles, withAlpha, type ThemeColors } from '../../theme';
import { Vehicle, VehicleStatus } from '../../types';
import { ListPager, usePaged } from './ListPager';
import { expiryFlag, fuelKnown, odometerText, VehicleThumb } from './shared';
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
  const { vehicles, today, showToast } = useApp();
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
  const [qrFor, setQrFor] = useState<Vehicle | null>(null);
  const [printing, setPrinting] = useState(false);
  const printAll = async () => {
    setPrinting(true);
    try {
      const n = await printAllStickers(vehicles);
      showToast(n ? `${n} QR stickers ready to print` : 'No cars to print');
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setPrinting(false);
    }
  };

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
      actions={
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button label={printing ? 'Preparing…' : 'Print QR stickers'} variant="outline" disabled={printing} icon={(c) => <Printer size={16} color={c} />} onPress={printAll} />
          <Button label="Add vehicle" icon={(c) => <Plus size={16} color={c} />} onPress={() => router.push('/fleet/new' as any)} />
        </View>
      }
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
    { key: 'odo', label: 'Odometer', flex: 1, minWidth: 110, align: 'right', render: (v) => <Text style={v.odometerKm > 0 ? styles.cellText : styles.cellSub}>{odometerText(v)}</Text> },
    {
      key: 'fuel',
      label: 'Fuel / charge',
      flex: 1,
      minWidth: 120,
      render: (v) =>
        fuelKnown(v) ? (
          <View style={{ width: '100%', gap: 4 }}>
            <Text style={styles.cellText}>{v.fuelLevelPercent}%</Text>
            <ProgressBar value={v.fuelLevelPercent / 100} tone={v.fuelLevelPercent < 25 ? 'warning' : 'primary'} height={5} />
          </View>
        ) : (
          <Text style={styles.cellSub}>Not checked</Text>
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
          <Button label="Add vehicle" size="sm" onPress={() => router.push('/fleet/new' as any)} />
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
          onQuery={(t) => setQuery(t.toUpperCase())}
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
            <Grid cols={cols(1, 2, 3)} gap={12}>
              {paged.rows.map((v) => (
                <VehicleCard
                  key={v.id}
                  vehicle={v}
                  docs={documentsOf(data, v.id)}
                  category={categoryOf(data, v.id)}
                  today={today}
                  onPress={() => openVehicle(v)}
                  onQr={() => setQrFor(v)}
                />
              ))}
            </Grid>
          )
        ) : (
          <DataTable columns={columns} rows={paged.rows} rowKey={(v) => v.id} onRowPress={openVehicle} empty={emptyNode} />
        )}
        <ListPager paged={paged} />
      </View>

      {qrFor ? <DocsQrSheet vehicle={qrFor} onClose={() => setQrFor(null)} /> : null}
    </Screen>
  );
}

/** One car, like the old RentDocs list: photo, number plate, name, and its papers as four bars (RC, Insurance, PUC, Photo). */
function VehicleCard({ vehicle: v, docs, category, today, onPress, onQr }: { vehicle: Vehicle; docs: VehicleDocument[]; category: string; today: string; onPress: () => void; onQr: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const sold = v.status === 'Sold';
  const expiryOf = (d: VehicleDocument) => (d.kind === 'insurance' ? v.insuranceExpiry : d.kind === 'puc' ? v.pucExpiry : d.expiry) ?? '';
  const hasPhoto = !!v.photos && Object.keys(v.photos).length > 0;
  const parts = [
    ...docs.map((d) => {
      const flag = sold ? null : expiryFlag(expiryOf(d), today);
      const bad = d.status === 'Rejected' || flag?.tone === 'danger';
      return { key: d.kind, label: DOC_SHORT[d.kind], done: d.files.length > 0, bad, flag };
    }),
    { key: 'photo', label: 'Photo', done: hasPhoto, bad: false, flag: null as ReturnType<typeof expiryFlag> },
  ];
  const done = parts.filter((p) => p.done).length;
  const alerts = parts
    .filter((p) => p.flag)
    .map((p) => ({ key: p.key, text: `${p.label}: ${p.flag!.label.replace(/ in (\d+)d$/, ' in $1 days')}`, tone: p.flag!.tone }));
  const rejected = parts.filter((p) => p.key !== 'photo' && docs.find((d) => d.kind === p.key)?.status === 'Rejected');
  const all = done === parts.length;

  return (
    <Card onPress={onPress} style={styles.vehicleCard}>
      <View style={styles.cardTop}>
        <View style={[styles.thumb, { backgroundColor: colors.bg2 }]}>
          {v.imageAsset ? (
            <VehiclePhoto source={v.imageAsset} style={{ width: '100%', height: '100%' }} radius={12} accessibilityLabel={`Photo of ${v.vehicleNumber}`} />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4 }}>
              <CarFront size={26} color={colors.muted} />
              <Text style={{ color: colors.muted, fontSize: 9.5, fontWeight: '700', letterSpacing: 0.4 }}>NO PHOTO</Text>
            </View>
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <View style={styles.plate}>
              <Text style={styles.plateText} numberOfLines={1}>
                {v.vehicleNumber}
              </Text>
            </View>
            <StatusBadge status={v.status} />
          </View>
          <Text style={styles.cardTitle} numberOfLines={1}>
            {[v.brand, v.name].filter(Boolean).join(' ')}
          </Text>
          <Text style={styles.cellSub} numberOfLines={1}>
            {v.code ?? v.id} · {v.type} · {category}
          </Text>
          <Text style={[styles.rateLine, { color: v.pricePerDay > 0 ? colors.primaryText : colors.warning }]} numberOfLines={1}>
            {v.pricePerDay > 0 ? `${formatINR(v.pricePerDay)} per day` : 'No price yet'}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`QR document pass for ${v.vehicleNumber}`}
          onPress={(e) => {
            e.stopPropagation?.();
            onQr();
          }}
          style={styles.qrBtn}>
          <QrCode size={22} color={colors.primaryText} />
          <Text style={[styles.qrText, { color: colors.primaryText }]}>QR</Text>
        </Pressable>
      </View>

      <View style={styles.docsBlock}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <FileText size={15} color={colors.muted} />
          <Text style={[styles.cellTitle, { flex: 1 }]}>Documents</Text>
          <View style={[styles.countPill, { backgroundColor: withAlpha(all ? colors.success : colors.warning, 0.14), borderColor: withAlpha(all ? colors.success : colors.warning, 0.4) }]}>
            <View style={[styles.dot, { backgroundColor: all ? colors.success : colors.warning }]} />
            <Text style={{ color: all ? colors.success : colors.warning, fontSize: 12, fontWeight: '800' }}>
              {done}/{parts.length}
            </Text>
          </View>
          <ChevronRight size={16} color={colors.muted} />
        </View>
        <View style={{ flexDirection: 'row', gap: 6, marginTop: 10 }}>
          {parts.map((p) => {
            const tone = !p.done ? colors.line : p.bad ? colors.danger : colors.success;
            return (
              <View key={p.key} style={{ flex: 1, alignItems: 'center', gap: 5 }} accessibilityLabel={`${p.label}: ${p.done ? (p.bad ? 'needs attention' : 'uploaded') : 'missing'}`}>
                <View style={[styles.bar, { backgroundColor: tone }]} />
                <Text style={{ fontSize: 11, fontWeight: '700', color: p.done ? (p.bad ? colors.danger : colors.txt) : colors.muted }} numberOfLines={1}>
                  {p.label}
                </Text>
              </View>
            );
          })}
        </View>
        {alerts.map((a) => (
          <View key={a.key} style={[styles.alertLine, { backgroundColor: withAlpha(a.tone === 'danger' ? colors.danger : colors.warning, 0.1), borderColor: withAlpha(a.tone === 'danger' ? colors.danger : colors.warning, 0.35) }]}>
            <View style={[styles.dot, { backgroundColor: a.tone === 'danger' ? colors.danger : colors.warning }]} />
            <Text style={{ color: a.tone === 'danger' ? colors.danger : colors.warning, fontSize: 12.5, fontWeight: '700' }}>{a.text}</Text>
          </View>
        ))}
        {rejected.map((p) => (
          <View key={`rej-${p.key}`} style={[styles.alertLine, { backgroundColor: withAlpha(colors.danger, 0.1), borderColor: withAlpha(colors.danger, 0.35) }]}>
            <View style={[styles.dot, { backgroundColor: colors.danger }]} />
            <Text style={{ color: colors.danger, fontSize: 12.5, fontWeight: '700' }}>{p.label}: rejected, upload a new file</Text>
          </View>
        ))}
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
    vehicleCard: { overflow: 'hidden', gap: 0 },
    cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    thumb: { width: 84, height: 84, borderRadius: 12, overflow: 'hidden' },
    plate: { borderWidth: 1.5, borderColor: colors.txt, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, backgroundColor: colors.card },
    plateText: { color: colors.txt, fontSize: 13, fontWeight: '800', letterSpacing: 0.8 },
    cardTitle: { color: colors.txt, fontSize: 15, fontWeight: '700', letterSpacing: -0.2 },
    rateLine: { fontSize: 12.5, fontWeight: '700' },
    qrBtn: { width: 56, height: 60, borderRadius: 14, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', gap: 2, backgroundColor: withAlpha(colors.primary, 0.06) },
    qrText: { fontSize: 11, fontWeight: '800' },
    docsBlock: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.line, gap: 0 },
    countPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, borderWidth: 1 },
    dot: { width: 7, height: 7, borderRadius: 4 },
    bar: { width: '100%', height: 6, borderRadius: 3 },
    alertLine: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, borderWidth: 1 },
  });
