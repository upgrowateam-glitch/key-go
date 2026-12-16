import { useRouter } from '@/shims/expo-router';
import { AlertTriangle, ArrowRight, Bell, CalendarCheck, CalendarDays, Car, ChevronDown, ChevronRight, ClipboardList, Clock, CreditCard, FileText, ShieldCheck, Gauge, IndianRupee, Plus, TrendingDown, Wallet, Wrench } from 'lucide-react-native';
import { useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
    Badge,
    BarChart,
    Button,
    Card,
    DonutChart,
    EmptyState,
    Grid,
    HBarChart,
    ListRow,
    Screen,
    Section,
    StatusBadge,
} from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useStaffSession } from '../../components/portal/PortalShell';
import { canAccess } from '../../services/auth';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { addDays, daysBetween, formatDate, formatINR, formatINRCompact } from '../../lib/format';
import { isOverdue, nextAction } from '../../lib/lifecycle';
import { effectiveReminderStatus } from '../../services/maintenance';
import { EXPENSE_CATEGORIES, fetchPayments, outstandingFor } from '../../services/finance';
import { useResource } from '../../services/mockClient';
import { useUtilization } from '../../services/tracking';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import type { Booking, MaintenanceReminder } from '../../types';
import { sumCategories, totalExpense, totalIncome, TREND_MONTHS, useLedger } from '../finance/useLedger';
import { DashPanel, DashSection, DashTile, RingTile } from './dashKit';

const UTILIZATION_DAYS = 30;
const RENEWAL_TYPES: MaintenanceReminder['type'][] = ['Insurance renewal', 'Emission renewal'];

/** Days of this booking inside the window, counting both ends. */
function occupiedDays(b: Booking, start: string, end: string) {
  const from = b.pickupDate > start ? b.pickupDate : start;
  const to = b.returnDate < end ? b.returnDate : end;
  return from > to ? 0 : daysBetween(from, to) + 1;
}

export default function OpsDashboardScreen() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { cols, isPhone, isDesktop } = useResponsive();
  const { vehicles, bookings, maintenanceReminders, today } = useApp();
  const { entries, extrasLoading, error, reload } = useLedger();
  // Money figures are shown only to roles that can open Finance
  const { session } = useStaffSession();
  const money = canAccess(session, 'finance');
  const pay = useResource(fetchPayments);

  const fleet = vehicles.filter((v) => v.status !== 'Sold');
  const count = (s: string) => vehicles.filter((v) => v.status === s).length;
  const utilization = fleet.length ? Math.round(((count('On Rent') + count('Reserved')) / fleet.length) * 100) : 0;

  const month = today.slice(0, 7);
  const monthEntries = entries.filter((f) => f.date.startsWith(month));
  const income = totalIncome(monthEntries);
  const expense = totalExpense(monthEntries);
  const outstanding = bookings.reduce((s, b) => s + outstandingFor(b, pay.data ?? []), 0);
  const unpaidCount = bookings.filter((b) => outstandingFor(b, pay.data ?? []) > 0).length;

  // Workflow queue: every booking that is waiting on staff
  const queue = bookings
    .filter((b) => b.status !== 'Cancelled' && b.status !== 'Completed')
    .map((b) => ({ b, action: nextAction(b) }))
    .filter((x) => x.action)
    .sort((a, z) => a.b.pickupDate.localeCompare(z.b.pickupDate));

  // Alerts
  const overdue = bookings.filter((b) => isOverdue(b, today));
  const expiring = fleet.flatMap((v) => {
    const out: { id: string; text: string; tone: 'danger' | 'warning'; vehicleId: string; kind: 'ins' | 'puc'; days: number }[] = [];
    const ins = daysBetween(today, v.insuranceExpiry);
    const puc = daysBetween(today, v.pucExpiry);
    if (ins <= 30) out.push({ id: `${v.id}-ins`, vehicleId: v.id, kind: 'ins', days: ins, text: `${v.name}: insurance ${ins < 0 ? 'expired' : `expires in ${ins} days`}`, tone: ins < 0 ? 'danger' : 'warning' });
    if (puc <= 30) out.push({ id: `${v.id}-puc`, vehicleId: v.id, kind: 'puc', days: puc, text: `${v.name}: PUC ${puc < 0 ? 'expired' : `expires in ${puc} days`}`, tone: puc < 0 ? 'danger' : 'warning' });
    return out;
  });
  const lowTag = fleet.filter((v) => v.fastagBalance < (v.fastagLowThreshold ?? 500));
  const vehicleById = new Map(vehicles.map((v) => [v.id, v]));
  const remindersWithStatus = maintenanceReminders.map((r) => ({ ...r, status: effectiveReminderStatus(r, vehicleById.get(r.vehicleId), today) }));
  const dueService = remindersWithStatus.filter((r) => r.status === 'Overdue' || r.status === 'Due soon');

  // Today and what is coming
  const live = bookings.filter((b) => b.status !== 'Cancelled');
  const todays = live.filter((b) => b.pickupDate === today || b.returnDate === today || b.createdAt === today);
  const horizon = addDays(today, 7);
  const upcomingPickups = live
    .filter((b) => (b.status === 'Confirmed' || b.status === 'Quoted' || b.status === 'Pending') && b.pickupDate >= today && b.pickupDate <= horizon)
    .sort((a, z) => a.pickupDate.localeCompare(z.pickupDate));
  const recent = bookings
    .slice()
    .sort((a, z) => z.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);

  const openReminders = remindersWithStatus.filter((r) => r.status !== 'Done').sort((a, z) => a.dueDate.localeCompare(z.dueDate));
  const upcomingService = openReminders.filter((r) => !RENEWAL_TYPES.includes(r.type)).slice(0, 4);
  const renewals = openReminders.filter((r) => RENEWAL_TYPES.includes(r.type)).slice(0, 4);
  const vehicleName = (id: string) => vehicles.find((v) => v.id === id)?.name ?? id;

  // Share of the last 30 days each vehicle was really out on rent (handover to return), worked out by the server
  const util = useUtilization(UTILIZATION_DAYS, undefined, bookings);
  const vehicleUtilization = useMemo(() => (util.data?.rows ?? []).map((r) => ({ label: r.name, sublabel: r.vehicleNumber, value: r.pct })), [util.data]);
  // The dashboard shows the five busiest; Tracking → Utilization has the full list
  const topUtilization = useMemo(() => vehicleUtilization.slice().sort((a, z) => z.value - a.value).slice(0, 5), [vehicleUtilization]);
  const categories = Array.from(new Set(fleet.map((v) => v.type)));
  const categoryOut = categories.map((c) => fleet.filter((v) => v.type === c && (v.status === 'On Rent' || v.status === 'Reserved')).length);
  const categoryFree = categories.map((c, i) => fleet.filter((v) => v.type === c).length - categoryOut[i]);

  const months = TREND_MONTHS.map((m) => m.key);
  const sum = (m: string, dir: 'in' | 'out') => {
    const list = entries.filter((f) => f.date.startsWith(m));
    return (dir === 'in' ? totalIncome(list) : totalExpense(list)) / 1000;
  };
  const expenseSplit = EXPENSE_CATEGORIES.map((c) => ({ label: c, value: sumCategories(monthEntries, [c]) })).filter((i) => i.value > 0);

  const open = (href: string) => router.push(href.startsWith('/') ? href : `/${href}`);
  const openBooking = (id: string) => router.push(`/bookings/${encodeURIComponent(id)}`);

  // Alerts grouped by kind, most urgent group and most urgent car first; each row is the same as before
  const expiryRow = (e: (typeof expiring)[number]) => (
    <ListRow
      key={e.id}
      title={e.text}
      left={<View style={[styles.dot, { backgroundColor: e.tone === 'danger' ? colors.danger : colors.warning }]} />}
      right={<Badge label={e.tone === 'danger' ? 'Expired' : 'Due soon'} tone={e.tone} />}
      onPress={() => router.push(`/fleet/${e.vehicleId}?tab=documents`)}
    />
  );
  const byDays = (a: { days: number }, z: { days: number }) => a.days - z.days;
  const insurance = expiring.filter((e) => e.kind === 'ins').sort(byDays);
  const puc = expiring.filter((e) => e.kind === 'puc').sort(byDays);
  const alertGroups = [
    {
      key: 'overdue',
      title: 'Overdue returns',
      icon: <View style={[styles.dot, { backgroundColor: colors.danger }]} />,
      urgent: overdue.length,
      badge: { label: 'Overdue', tone: 'danger' as const },
      rows: overdue
        .slice()
        .sort((a, z) => `${a.returnDate} ${a.returnTime}`.localeCompare(`${z.returnDate} ${z.returnTime}`))
        .map((b) => (
          <ListRow key={b.id} left={<View style={[styles.dot, { backgroundColor: colors.danger }]} />} title={`${b.vehicleName} return overdue`} subtitle={`${b.customerName} · due ${formatDate(b.returnDate, false)} ${b.returnTime}`} right={<Badge label="Overdue" tone="danger" />} onPress={() => openBooking(b.id)} />
        )),
    },
    {
      key: 'ins',
      title: 'Insurance expiry',
      icon: <ShieldCheck size={16} color={insurance.some((e) => e.tone === 'danger') ? colors.danger : colors.warmText} />,
      urgent: insurance.filter((e) => e.tone === 'danger').length,
      badge: insurance.some((e) => e.tone === 'danger') ? { label: `${insurance.filter((e) => e.tone === 'danger').length} expired`, tone: 'danger' as const } : { label: 'Due soon', tone: 'warning' as const },
      rows: insurance.map(expiryRow),
    },
    {
      key: 'puc',
      title: 'PUC expiry',
      icon: <FileText size={16} color={puc.some((e) => e.tone === 'danger') ? colors.danger : colors.warmText} />,
      urgent: puc.filter((e) => e.tone === 'danger').length,
      badge: puc.some((e) => e.tone === 'danger') ? { label: `${puc.filter((e) => e.tone === 'danger').length} expired`, tone: 'danger' as const } : { label: 'Due soon', tone: 'warning' as const },
      rows: puc.map(expiryRow),
    },
    {
      key: 'tag',
      title: 'FASTag low balance',
      icon: <CreditCard size={16} color={colors.warmText} />,
      urgent: 0,
      badge: { label: 'Low balance', tone: 'warning' as const },
      rows: lowTag
        .slice()
        .sort((a, z) => a.fastagBalance - z.fastagBalance)
        .map((v) => <ListRow key={`${v.id}-tag`} title={`${v.name}: FASTag ${formatINR(v.fastagBalance)}`} subtitle="Balance below ₹500" left={<CreditCard size={16} color={colors.warmText} />} onPress={() => open('/fastag')} />),
    },
  ].sort((a, z) => (z.urgent > 0 ? 1 : 0) - (a.urgent > 0 ? 1 : 0));

  const header = (
    <View style={styles.headerRow}>
      <View style={{ flexShrink: 1 }}>
        <Text style={styles.eyebrow}>ADMIN & STAFF</Text>
        <Text style={styles.title} accessibilityRole="header">
          Operations dashboard
        </Text>
        <View style={styles.dateRow}>
          <CalendarDays size={15} color={colors.muted} />
          <Text style={styles.dateText}>Today · {formatDate(today)}</Text>
        </View>
      </View>
      {/* phones: a 2 × 2 grid across the full width */}
      <View style={[styles.headerActions, isPhone && { width: '100%' }]}>
        {[
          <Button key="b" label="New booking" fullWidth={isPhone} icon={(c) => <Plus size={16} color={c} />} onPress={() => open('/bookings?tab=create-booking')} />,
          <Button key="v" label="Add vehicle" fullWidth={isPhone} variant="outline" icon={(c) => <Car size={16} color={c} />} onPress={() => open('/fleet/new')} />,
          <Button key="p" label="Staff punch" fullWidth={isPhone} variant="outline" icon={(c) => <Clock size={16} color={c} />} onPress={() => open('/people?tab=attendance')} />,
          <Button key="i" label="Inspect car" fullWidth={isPhone} variant="outline" icon={(c) => <ClipboardList size={16} color={c} />} onPress={() => open('/inspections')} />,
        ].map((b) => (isPhone ? <View key={b.key} style={{ flexBasis: '45%', flexGrow: 1 }}>{b}</View> : b))}
      </View>
    </View>
  );

  if (error || pay.error || extrasLoading || (pay.loading && !pay.data)) {
    return (
      <Screen>
        {header}
        <ResourceState
          loading={extrasLoading || pay.loading}
          error={error ?? pay.error}
          onRetry={() => {
            reload();
            pay.reload();
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      {header}

      <DashSection title={`Fleet · ${vehicles.length} vehicles`} subtitle="Current status of every vehicle" icon={(c) => <Car size={20} color={c} />} style={{ marginTop: 18 }}>
        <Grid cols={cols(2, 3, 5)}>
          <DashTile accentLabel label="Available" value={count('Available')} tone="success" icon={(c) => <Car size={19} color={c} />} onPress={() => open('/fleet?status=Available')} />
          <DashTile label="Reserved" value={count('Reserved')} tone="info" icon={(c) => <CalendarCheck size={19} color={c} />} onPress={() => open('/fleet?status=Reserved')} />
          <DashTile label="Rented" value={count('On Rent')} hint={`${overdue.length} overdue`} tone={overdue.length ? 'danger' : 'violet'} icon={(c) => <Gauge size={19} color={c} />} onPress={() => open('/tracking')} />
          <DashTile label="Maintenance" value={count('Maintenance')} tone="warning" icon={(c) => <Wrench size={19} color={c} />} onPress={() => open('/maintenance')} />
          <DashTile label="Sold" value={count('Sold')} tone="neutral" icon={(c) => <IndianRupee size={19} color={c} />} onPress={() => open('/fleet?status=Sold')} />
        </Grid>
      </DashSection>

      <Grid cols={cols(2, 3, 5)} style={{ marginTop: 14 }}>
        <RingTile label="Fleet utilization" percent={utilization} hint={`${count('On Rent')} on rent · ${count('Reserved')} reserved`} />
        {money ? <DashTile label="Rental income" value={formatINRCompact(income)} hint="This month, rentals + fines" tone="success" icon={(c) => <IndianRupee size={19} color={c} />} onPress={() => open('/finance')} /> : null}
        {money ? <DashTile label="Expenses" value={formatINRCompact(expense)} hint="This month" tone="warm" icon={(c) => <TrendingDown size={19} color={c} />} onPress={() => open('/finance?tab=expenses')} /> : null}
        {money ? <DashTile label="Outstanding payments" value={formatINRCompact(outstanding)} hint={`${unpaidCount} bookings with a balance`} tone={outstanding ? 'warning' : 'success'} icon={(c) => <Wallet size={19} color={c} />} onPress={() => open('/finance?tab=payments-and-refunds')} /> : null}
        <DashTile label="Needs attention" value={queue.length + overdue.length + expiring.length} hint="Tasks, overdue & expiries" tone="warning" icon={(c) => <AlertTriangle size={19} color={c} />} />
      </Grid>

      {/* Rental workflow (left, about 62%) and alerts grouped by kind (right, about 38%) */}
      <Pair
        wide={isDesktop}
        ratio={[62, 38]}
        left={
          <DashSection
            title="Rental workflow queue"
            subtitle="Bookings waiting on the next step"
            icon={(c) => <CalendarCheck size={20} color={c} />}
            action={
              <TouchableOpacity accessibilityRole="link" style={styles.linkRow} onPress={() => open('/bookings')}>
                <Text style={styles.linkText}>All bookings</Text>
                <ArrowRight size={15} color={colors.primaryText} />
              </TouchableOpacity>
            }>
            <DashPanel>
              {queue.length === 0 ? (
                <EmptyState title="All caught up" message="No bookings are waiting on staff right now." compact />
              ) : (
                queue.slice(0, 6).map(({ b, action }) => (
                  <TouchableOpacity key={b.id} accessibilityRole="button" style={styles.queueRow} onPress={() => router.push(action!.href)}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.queueTitle} numberOfLines={1}>
                        {b.id} · {b.customerName}
                      </Text>
                      <Text style={styles.queueSub} numberOfLines={1}>
                        {b.vehicleName} · pickup {formatDate(b.pickupDate, false)} {b.pickupTime}
                      </Text>
                    </View>
                    {!isPhone ? <StatusBadge status={b.status} /> : null}
                    <View style={styles.queueAction}>
                      <Text style={styles.queueActionText}>{action!.label}</Text>
                      <ArrowRight size={14} color={colors.primaryText} />
                    </View>
                  </TouchableOpacity>
                ))
              )}
            </DashPanel>
          </DashSection>
        }
        right={
          <DashSection title="Alerts" subtitle="Overdue returns, expiries & balances" icon={(c) => <Bell size={20} color={c} />}>
            <DashPanel>
              <View style={{ paddingHorizontal: 16 }}>
                {overdue.length + expiring.length + lowTag.length + dueService.length === 0 ? <EmptyState compact title="No alerts" message="Nothing needs attention right now." /> : null}
                {alertGroups.map((g) =>
                  g.rows.length ? (
                    <AlertGroup key={g.key} title={g.title} icon={g.icon} count={g.rows.length} urgent={g.urgent} badge={g.badge} defaultOpen={g.urgent > 0}>
                      {g.rows}
                    </AlertGroup>
                  ) : null
                )}
                {dueService.length ? (
                  <ListRow
                    title={`${dueService.length} maintenance reminders due`}
                    subtitle="Oil, brakes, service, insurance & emission"
                    left={<ClipboardList size={16} color={colors.warmText} />}
                    onPress={() => open('/maintenance')}
                    style={{ borderBottomWidth: 0 }}
                  />
                ) : null}
              </View>
            </DashPanel>
          </DashSection>
        }
      />

      {/* Today and the week ahead, side by side */}
      <Pair
        wide={!isPhone}
        left={
          <Section title="Today's bookings" subtitle={`Pickups, returns and new bookings · ${formatDate(today, false)}`} style={styles.fill}>
            <Card padded={false} style={[{ paddingHorizontal: 16 }, styles.fill]}>
              {todays.length === 0 ? (
                <EmptyState compact title="Nothing today" message="No pickups, returns or new bookings today." />
              ) : (
                todays.map((b) => (
                  <ListRow
                    key={b.id}
                    title={`${b.id} · ${b.customerName}`}
                    subtitle={b.pickupDate === today ? `Pickup ${b.pickupTime} · ${b.vehicleName}` : b.returnDate === today ? `Return ${b.returnTime} · ${b.vehicleName}` : `Booked today · ${b.vehicleName}`}
                    right={<StatusBadge status={b.status} />}
                    onPress={() => openBooking(b.id)}
                  />
                ))
              )}
            </Card>
          </Section>
        }
        right={
          <Section title="Upcoming pickups" subtitle="Next 7 days" style={styles.fill}>
            <Card padded={false} style={[{ paddingHorizontal: 16 }, styles.fill]}>
              {upcomingPickups.length === 0 ? (
                <EmptyState compact title="No pickups" message="No pickups in the next 7 days." />
              ) : (
                upcomingPickups.map((b) => (
                  <ListRow key={b.id} title={`${b.id} · ${b.customerName}`} subtitle={`${formatDate(b.pickupDate, false)} ${b.pickupTime} · ${b.vehicleName}`} right={<StatusBadge status={b.status} />} onPress={() => openBooking(b.id)} />
                ))
              )}
            </Card>
          </Section>
        }
      />

      {/* Analytics: money trend on the left, vehicle use on the right */}
      {(() => {
        const utilizationCard = (
          <Section
            title="Vehicle utilization"
            subtitle={`${vehicleUtilization.length > 5 ? `Top 5 of ${vehicleUtilization.length} · ` : ''}share of the last ${UTILIZATION_DAYS} days out on rent`}
            action={<Button label="View all" size="sm" variant="ghost" onPress={() => open('/tracking?tab=utilization')} />}>
            <Card>
              {topUtilization.length ? <HBarChart items={topUtilization} formatValue={(v) => `${v}%`} /> : <EmptyState compact title="No vehicles" message="Add vehicles to see utilization." />}
            </Card>
          </Section>
        );
        const categoryCard = (
          <Section title="By category, right now" subtitle="Vehicles on rent or reserved vs free" style={styles.fill}>
            <Card style={styles.fill}>
              <BarChart
                labels={categories}
                series={[
                  { name: 'Out', values: categoryOut, color: colors.chart[0] },
                  { name: 'Free', values: categoryFree, color: colors.chart[1] },
                ]}
                height={150}
              />
            </Card>
          </Section>
        );
        if (!money) return <Pair wide={isDesktop} left={utilizationCard} right={categoryCard} />;
        return (
          <Pair
            wide={isDesktop}
            left={
              <Section title="Revenue vs expenses" subtitle="Last three months (₹ thousands)" action={<Button label="Billing" size="sm" variant="ghost" onPress={() => open('/finance')} />} style={styles.fill}>
                <Card style={styles.fill}>
                  <BarChart
                    labels={TREND_MONTHS.map((m) => m.label)}
                    series={[
                      { name: 'Income', values: months.map((m) => Math.round(sum(m, 'in'))) },
                      { name: 'Expenses', values: months.map((m) => Math.round(sum(m, 'out'))) },
                    ]}
                    height={isDesktop ? 380 : 170}
                  />
                </Card>
              </Section>
            }
            right={
              <View style={styles.fill}>
                {utilizationCard}
                {categoryCard}
              </View>
            }
          />
        );
      })()}

      <Section title="Recent bookings" action={<Button label="All bookings" size="sm" variant="ghost" onPress={() => open('/bookings')} />}>
        <Card padded={false} style={{ paddingHorizontal: 16 }}>
          {recent.length === 0 ? (
            <EmptyState compact title="No bookings yet" message="New bookings will appear here." />
          ) : (
            recent.map((b) => (
              <ListRow key={b.id} title={`${b.id} · ${b.customerName}`} subtitle={`${b.vehicleName} · booked ${formatDate(b.createdAt, false)} · ${formatINR(b.totalAmount)}`} right={<StatusBadge status={b.status} />} onPress={() => openBooking(b.id)} />
            ))
          )}
        </Card>
      </Section>

      {(() => {
        const fleetStatus = (
          <Section title="Fleet status" style={styles.fill}>
            <Card style={styles.fill}>
              <DonutChart
                size={130}
                centerValue={String(vehicles.length)}
                centerLabel="vehicles"
                items={[
                  { label: 'Available', value: count('Available'), color: colors.status.available.text },
                  { label: 'Reserved', value: count('Reserved'), color: colors.status.reserved.text },
                  { label: 'On rent', value: count('On Rent'), color: colors.status.onRent.text },
                  { label: 'Maintenance', value: count('Maintenance'), color: colors.status.maintenance.text },
                  { label: 'Sold', value: count('Sold'), color: colors.status.sold.text },
                ]}
              />
            </Card>
          </Section>
        );
        if (!money) return fleetStatus;
        return (
          <Pair
            wide={!isPhone}
            left={fleetStatus}
            right={
              <Section title="Expenses this month" style={styles.fill}>
                <Card style={styles.fill}>
                  {expenseSplit.length ? <DonutChart size={130} items={expenseSplit} centerValue={formatINRCompact(expense)} centerLabel="Total" formatValue={formatINRCompact} /> : <EmptyState compact title="No expenses" message="Nothing recorded this month." />}
                </Card>
              </Section>
            }
          />
        );
      })()}

      <Pair
        wide={!isPhone}
        left={
          <Section title="Upcoming maintenance" action={<Button label="Schedule" size="sm" variant="ghost" onPress={() => open('/maintenance?tab=service-schedule')} />} style={styles.fill}>
            <Card padded={false} style={[{ paddingHorizontal: 16 }, styles.fill]}>
              {upcomingService.length === 0 ? (
                <EmptyState compact title="Nothing due" message="No open service reminders." />
              ) : (
                upcomingService.map((r) => <ReminderRow key={r.id} reminder={r} vehicle={vehicleName(r.vehicleId)} onPress={() => open('/maintenance?tab=service-schedule')} />)
              )}
            </Card>
          </Section>
        }
        right={
          <Section title="Renewal reminders" action={<Button label="Renewals" size="sm" variant="ghost" onPress={() => open('/maintenance?tab=renewal-reminders')} />} style={styles.fill}>
            <Card padded={false} style={[{ paddingHorizontal: 16 }, styles.fill]}>
              {renewals.length === 0 ? (
                <EmptyState compact title="Nothing due" message="No insurance or emission renewals open." />
              ) : (
                renewals.map((r) => <ReminderRow key={r.id} reminder={r} vehicle={vehicleName(r.vehicleId)} onPress={() => open('/maintenance?tab=renewal-reminders')} />)
              )}
            </Card>
          </Section>
        }
      />
    </Screen>
  );
}

function ReminderRow({ reminder: r, vehicle, onPress }: { reminder: MaintenanceReminder; vehicle: string; onPress: () => void }) {
  const tone = r.status === 'Overdue' ? 'danger' : r.status === 'Due soon' ? 'warning' : 'info';
  return <ListRow title={`${r.type} · ${vehicle}`} subtitle={`Due ${formatDate(r.dueDate, false)}${r.dueKm ? ` or ${r.dueKm.toLocaleString('en-IN')} km` : ''}`} right={<Badge label={r.status} tone={tone} />} onPress={onPress} />;
}

/** Two blocks side by side at equal height (wide screens), or one under the other. `ratio` sets the widths. */
function Pair({ left, right, wide, ratio = [1, 1] }: { left: ReactNode; right: ReactNode; wide: boolean; ratio?: [number, number] }) {
  if (!wide) {
    return (
      <View>
        {left}
        {right}
      </View>
    );
  }
  return (
    <View style={{ flexDirection: 'row', gap: 24, alignItems: 'stretch' }}>
      <View style={{ flex: ratio[0], minWidth: 0 }}>{left}</View>
      <View style={{ flex: ratio[1], minWidth: 0 }}>{right}</View>
    </View>
  );
}

/** One kind of alert (overdue returns, insurance, PUC, FASTag): a heading row with the count that opens to the cars. */
function AlertGroup({
  title,
  icon,
  count,
  urgent,
  badge,
  defaultOpen,
  children,
}: {
  title: string;
  icon: ReactNode;
  count: number;
  urgent: number;
  badge: { label: string; tone: 'danger' | 'warning' };
  defaultOpen: boolean;
  children: ReactNode[];
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [open, setOpen] = useState(defaultOpen);
  const [all, setAll] = useState(false);
  const LIMIT = 5;
  const shown = all ? children : children.slice(0, LIMIT);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View style={styles.group}>
      <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${title}, ${count} ${count === 1 ? 'vehicle' : 'vehicles'}`} style={styles.groupHead} onPress={() => setOpen((o) => !o)}>
        <View style={styles.groupIcon}>{icon}</View>
        <Text style={styles.groupTitle} numberOfLines={1}>
          {title} <Text style={[styles.groupCount, urgent > 0 && { color: colors.danger }]}>({count})</Text>
        </Text>
        <Badge label={badge.label} tone={badge.tone} />
        <Chevron size={16} color={colors.muted} />
      </TouchableOpacity>
      {open ? (
        <View style={styles.groupBody}>
          {shown}
          {children.length > LIMIT ? (
            <TouchableOpacity accessibilityRole="button" style={styles.groupMore} onPress={() => setAll((a) => !a)}>
              <Text style={styles.linkText}>{all ? 'Show fewer' : `Show all ${children.length}`}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    fill: { flexGrow: 1 },
    group: { borderBottomWidth: 1, borderBottomColor: colors.line },
    groupHead: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
    groupIcon: { width: 18, alignItems: 'center' },
    groupTitle: { flex: 1, minWidth: 0, color: colors.txt, fontSize: 14, fontWeight: '700' },
    groupCount: { color: colors.muted, fontWeight: '600' },
    groupBody: { paddingLeft: 8, paddingBottom: 4 },
    groupMore: { paddingVertical: 10, alignItems: 'flex-start' },
    headerRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 },
    eyebrow: { color: colors.primaryText, fontSize: 13, fontWeight: '800', letterSpacing: 1.2 },
    title: { color: colors.txt, fontSize: 32, fontWeight: '800', letterSpacing: -0.6, marginTop: 4 },
    dateRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
    dateText: { color: colors.muted, fontSize: 14 },
    headerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 8 },
    linkRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingVertical: 4 },
    linkText: { color: colors.primaryText, fontSize: 14, fontWeight: '700' },
    dot: { width: 8, height: 8, borderRadius: 4 },
    queueRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    queueTitle: {
      color: colors.txt,
      fontSize: 14,
      fontWeight: '700',
    },
    queueSub: {
      color: colors.muted,
      fontSize: 12,
      marginTop: 2,
    },
    queueAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      backgroundColor: colors.primarySoft,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    queueActionText: {
      color: colors.primaryText,
      fontSize: 12,
      fontWeight: '700',
    },
  });
