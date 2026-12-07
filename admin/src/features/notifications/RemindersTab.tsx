import React, { ReactNode, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Search, Send } from 'lucide-react-native';
import { Badge, Button, Card, ChipGroup, ConfirmDialog, EmptyState, Field, Grid, ListRow, StatTile, toneColors, type Tone } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { useThemeColors, useThemedStyles } from '../../theme';
import { daysBetween, formatDate, formatINR } from '../../lib/format';
import { isOverdue, reminderState } from '../../lib/lifecycle';
import { defaultNextDue, fetchLoans, fetchPayments, outstandingFor } from '../../services/finance';
import { effectiveReminderStatus } from '../../services/maintenance';
import { useResource } from '../../services/mockClient';
import { sendWhatsAppText } from '../../services/whatsapp';
import type { Booking, MaintenanceReminder, MaintenanceReminderType, NotificationType, Vehicle } from '../../types';
import { dueBadge, makeStyles, TYPE_META } from './shared';

const RENEWAL_WINDOW_DAYS = 60;

const REMINDER_FILTERS = ['All', 'Booking', 'Pickup', 'Return', 'Overdue', 'Payment', 'Insurance', 'PUC', 'Service', 'EMI'] as const;
type ReminderFilter = (typeof REMINDER_FILTERS)[number];

interface RenewalItem {
  id: string;
  vehicle: Vehicle;
  dueDate: string;
  detail: string;
}

export default function RemindersTab() {
  const { bookings, vehicles, maintenanceReminders, notificationSettings, today, completeReminder, sendReminder, sendCustomerCommunication, showToast } = useApp();
  const { cols } = useResponsive();
  const colors = useThemeColors();
  const payRes = useResource(fetchPayments);
  const loanRes = useResource(fetchLoans);
  const [filter, setFilter] = useState<ReminderFilter>('All');
  const [query, setQuery] = useState('');
  const [completing, setCompleting] = useState<MaintenanceReminder | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const q = query.trim().toLowerCase();
  const hit = (...parts: (string | undefined)[]) => !q || parts.join(' ').toLowerCase().includes(q);
  const show = (key: ReminderFilter) => filter === 'All' || filter === key;

  const channelFor = (type: NotificationType): 'WhatsApp' | 'SMS' => {
    const setting = notificationSettings.find((s) => s.type === type);
    return setting?.sms && !setting?.whatsapp ? 'SMS' : 'WhatsApp';
  };

  const notifyCustomer = async (
    key: string,
    b: Booking,
    type: 'booking' | 'return' | 'insurance' | 'emission' | 'service' | 'emi',
    title: string,
    message: string,
  ) => {
    setBusyId(key);
    const ch = channelFor(type);
    const setting = notificationSettings.find((s) => s.type === type);
    let sentLiveWa = false;
    if (b.customerPhone && (setting?.whatsapp ?? true)) {
      try {
        await sendWhatsAppText(b.customerPhone, message);
        sentLiveWa = true;
      } catch {
        // WhatsApp session may be unlinked — fall back cleanly to in-app + Delivery History log
      }
    }
    sendCustomerCommunication({
      customerId: b.customerId,
      recipient: b.customerPhone || b.customerName,
      channel: ch,
      type,
      title,
      message,
    });
    setBusyId(null);
    showToast(sentLiveWa ? `${title} sent via WhatsApp & Customer App` : `${title} sent to Customer App & logged (${ch})`);
  };

  const bookingReminders = useMemo(
    () =>
      bookings
        .map((b) => ({ b, state: reminderState(b, today) }))
        .filter((x) => x.state !== 'none' && x.b.status !== 'Cancelled' && x.b.status !== 'Completed')
        .sort((a, b) => (a.b.pickupDate < b.b.pickupDate ? -1 : 1)),
    [bookings, today]
  );

  const returns = useMemo(
    () => bookings.filter((b) => b.status === 'Active').sort((a, b) => (a.returnDate < b.returnDate ? -1 : 1)),
    [bookings]
  );

  const vehicleById = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);

  const renewals = (field: 'insuranceExpiry' | 'pucExpiry', reminderType: MaintenanceReminderType): RenewalItem[] => {
    const map = new Map<string, RenewalItem>();
    vehicles
      .filter((v) => v.status !== 'Sold')
      .forEach((v) => {
        if (field === 'pucExpiry' && v.pucCertificateNo.toLowerCase().startsWith('exempt')) return;
        const due = v[field];
        if (daysBetween(today, due) <= RENEWAL_WINDOW_DAYS) {
          map.set(v.id, {
            id: `${field}-${v.id}`,
            vehicle: v,
            dueDate: due,
            detail: field === 'insuranceExpiry' ? `${v.insuranceProvider} · ${v.insurancePolicyNo}` : `PUC ${v.pucCertificateNo}`,
          });
        }
      });
    maintenanceReminders
      .filter((r) => r.type === reminderType && r.status !== 'Done')
      .forEach((r) => {
        const v = vehicleById.get(r.vehicleId);
        if (!v || v.status === 'Sold') return;
        const existing = map.get(v.id);
        if (existing && existing.dueDate <= r.dueDate) return;
        if (!existing && daysBetween(today, r.dueDate) > RENEWAL_WINDOW_DAYS) return;
        map.set(v.id, {
          id: r.id,
          vehicle: v,
          dueDate: r.dueDate,
          detail: field === 'insuranceExpiry' ? `${v.insuranceProvider} · ${v.insurancePolicyNo}` : `PUC ${v.pucCertificateNo}`,
        });
      });
    return Array.from(map.values()).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  };

  const hitVehicle = (r: RenewalItem) => hit(r.vehicle.name, r.vehicle.vehicleNumber, r.detail);
  const insurance = renewals('insuranceExpiry', 'Insurance renewal').filter(hitVehicle);
  const emission = renewals('pucExpiry', 'Emission renewal').filter(hitVehicle);
  const confirmations = bookings
    .filter((b) => (b.status === 'Quoted' || b.status === 'Pending') && hit(b.customerName, b.vehicleName, b.id))
    .sort((a, b) => (a.pickupDate < b.pickupDate ? -1 : 1));
  const pickups = bookingReminders.filter((x) => hit(x.b.customerName, x.b.vehicleName, x.b.id));
  const dueReturns = returns.filter((b) => !isOverdue(b, today) && hit(b.customerName, b.vehicleName, b.id, b.vehicleNumber));
  const overdueReturns = returns.filter((b) => isOverdue(b, today) && hit(b.customerName, b.vehicleName, b.id, b.vehicleNumber));

  const payments = payRes.data ?? [];
  const duePayments = bookings
    .map((b) => ({ b, due: outstandingFor(b, payments) }))
    .filter((x) => x.due > 0 && hit(x.b.customerName, x.b.vehicleName, x.b.id, x.b.vehicleNumber))
    .sort((a, z) => z.due - a.due);

  const service = maintenanceReminders
    .filter((r) => (r.type === 'Oil change' || r.type === 'Brake pad' || r.type === 'Service') && r.status !== 'Done')
    .map((r) => ({ ...r, status: effectiveReminderStatus(r, vehicleById.get(r.vehicleId), today) }))
    .filter((r) => hit(r.type, vehicleById.get(r.vehicleId)?.name, vehicleById.get(r.vehicleId)?.vehicleNumber))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const loanTerms = loanRes.data?.terms ?? [];
  const defaultEmiDue = defaultNextDue();
  const emiVehicles = vehicles
    .filter((v) => v.loanDetails && v.status !== 'Sold' && v.loanDetails.paidMonths < v.loanDetails.tenureMonths && hit(v.name, v.vehicleNumber, v.loanDetails.bankName))
    .map((v) => ({
      v,
      dueDate: loanTerms.find((t) => t.vehicleId === v.id)?.nextDue ?? defaultEmiDue,
    }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const emiTotal = emiVehicles.reduce((s, x) => s + (x.v.loanDetails?.emiAmount ?? 0), 0);

  return (
    <View>
      <Grid cols={cols(2, 5, 9)}>
        <StatTile label="Booking" value={confirmations.length} tone="primary" icon={(c) => TYPE_META.booking.icon(c)} />
        <StatTile label="Pickup (T-2)" value={pickups.length} tone="primary" icon={(c) => TYPE_META.booking.icon(c)} />
        <StatTile label="Returns" value={dueReturns.length} tone="violet" icon={(c) => TYPE_META.return.icon(c)} />
        <StatTile label="Overdue" value={overdueReturns.length} tone={overdueReturns.length ? 'danger' : 'success'} icon={(c) => TYPE_META.alert.icon(c)} />
        <StatTile label="Payment due" value={duePayments.length} tone={duePayments.length ? 'warning' : 'success'} icon={(c) => TYPE_META.booking.icon(c)} />
        <StatTile label="Insurance" value={insurance.length} tone="info" icon={(c) => TYPE_META.insurance.icon(c)} />
        <StatTile label="PUC" value={emission.length} tone="success" icon={(c) => TYPE_META.emission.icon(c)} />
        <StatTile label="Service" value={service.length} tone="warning" icon={(c) => TYPE_META.service.icon(c)} />
        <StatTile label="EMI" value={emiVehicles.length} tone="warm" icon={(c) => TYPE_META.emi.icon(c)} />
      </Grid>

      <Field label="Search" value={query} onChangeText={setQuery} placeholder="Search customer, vehicle or booking" left={<Search size={16} color={colors.muted} />} style={{ marginBottom: 10 }} />
      <View style={{ marginBottom: 14 }}>
        <ChipGroup options={REMINDER_FILTERS} value={filter} onChange={setFilter} scroll />
      </View>

      <Grid cols={cols(1, 1, filter === 'All' ? 2 : 1)} gap={16}>
        {show('Booking') ? <ReminderCard title="Booking confirmation" subtitle="Quotes & pending bookings awaiting confirmation" type="booking" count={confirmations.length}>
          {confirmations.map((b) => (
            <ListRow
              key={b.id}
              title={`${b.customerName} · ${b.vehicleName}`}
              subtitle={`${b.id} · ${b.status}\nPickup ${formatDate(b.pickupDate)}, ${b.pickupTime}`}
              right={
                <View style={{ alignItems: 'flex-end', gap: 6 }}>
                  <Badge label={b.status} tone="warning" />
                  <Button
                    label="Notify"
                    size="sm"
                    variant="outline"
                    disabled={busyId === `conf-${b.id}`}
                    icon={(c) => <Send size={12} color={c} />}
                    onPress={() =>
                      notifyCustomer(
                        `conf-${b.id}`,
                        b,
                        'booking',
                        'Booking update',
                        `Hi ${b.customerName.split(' ')[0]}, your KeyGo booking ${b.id} (${b.vehicleName}) for ${formatDate(b.pickupDate)} is ready for confirmation.`
                      )
                    }
                  />
                </View>
              }
            />
          ))}
        </ReminderCard> : null}

        {show('Pickup') ? <ReminderCard title="Two-day pickup reminders" subtitle="Pickup reminder is sent 2 days before pickup (T-2)" type="booking" count={pickups.length}>
          {pickups.map(({ b, state }) => (
            <ListRow
              key={b.id}
              title={`${b.customerName} · ${b.vehicleName}`}
              subtitle={`${b.id} · Pickup ${formatDate(b.pickupDate)}, ${b.pickupTime}\nT-2 reminder ${b.reminderScheduledFor ? formatDate(b.reminderScheduledFor) : '—'}`}
              right={
                <View style={{ alignItems: 'flex-end', gap: 6 }}>
                  <Badge label={state === 'sent' ? 'Sent' : 'Scheduled'} tone={state === 'sent' ? 'success' : 'info'} />
                  <Button
                    label="Send now"
                    size="sm"
                    variant="outline"
                    disabled={busyId === `pickup-${b.id}`}
                    icon={(c) => <Send size={12} color={c} />}
                    onPress={async () => {
                      setBusyId(`pickup-${b.id}`);
                      try {
                        await sendReminder(b.id);
                      } catch {
                        await notifyCustomer(
                          `pickup-${b.id}`,
                          b,
                          'booking',
                          'Pickup reminder',
                          `Hi ${b.customerName.split(' ')[0]}, reminder: your ${b.vehicleName} (${b.id}) pickup is on ${formatDate(b.pickupDate)} at ${b.pickupTime}.`
                        );
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  />
                </View>
              }
            />
          ))}
        </ReminderCard> : null}

        {show('Return') ? <ReminderCard title="Return reminders" subtitle="Upcoming active rentals due back" type="return" count={dueReturns.length}>
          {dueReturns.map((b) => {
            const badge = dueBadge(today, b.returnDate);
            return (
              <ListRow
                key={b.id}
                title={`${b.customerName} · ${b.vehicleName}`}
                subtitle={`${b.id} · ${b.vehicleNumber}\nReturn ${formatDate(b.returnDate)}, ${b.returnTime}`}
                right={
                  <View style={{ alignItems: 'flex-end', gap: 6 }}>
                    <Badge label={badge.label} tone={badge.tone} />
                    <Button
                      label="Remind"
                      size="sm"
                      variant="outline"
                      disabled={busyId === `ret-${b.id}`}
                      icon={(c) => <Send size={12} color={c} />}
                      onPress={() =>
                        notifyCustomer(
                          `ret-${b.id}`,
                          b,
                          'return',
                          'Return reminder',
                          `Hi ${b.customerName.split(' ')[0]}, your ${b.vehicleName} (${b.id}) is due back on ${formatDate(b.returnDate)} at ${b.returnTime}.`
                        )
                      }
                    />
                  </View>
                }
              />
            );
          })}
        </ReminderCard> : null}

        {show('Overdue') ? <ReminderCard title="Overdue reminders" subtitle="Active rentals past scheduled return date/time" type="alert" count={overdueReturns.length}>
          {overdueReturns.map((b) => (
            <ListRow
              key={b.id}
              title={`${b.customerName} · ${b.vehicleName}`}
              subtitle={`${b.id} · ${b.vehicleNumber}\nWas due ${formatDate(b.returnDate)} at ${b.returnTime}`}
              right={
                <View style={{ alignItems: 'flex-end', gap: 6 }}>
                  <Badge label="Overdue" tone="danger" />
                  <Button
                    label="Alert customer"
                    size="sm"
                    variant="outline"
                    disabled={busyId === `ov-${b.id}`}
                    icon={(c) => <Send size={12} color={c} />}
                    onPress={() =>
                      notifyCustomer(
                        `ov-${b.id}`,
                        b,
                        'return',
                        'Overdue rental return',
                        `Urgent: Your ${b.vehicleName} (${b.id}) return was scheduled for ${formatDate(b.returnDate)} at ${b.returnTime}. Please return or extend immediately.`
                      )
                    }
                  />
                </View>
              }
            />
          ))}
        </ReminderCard> : null}

        {show('Payment') ? <ReminderCard title="Payment reminders" subtitle="Billable bookings with unpaid rental balance" type="booking" count={duePayments.length}>
          {duePayments.map(({ b, due }) => (
            <ListRow
              key={b.id}
              title={`${b.customerName} · ${formatINR(due)} due`}
              subtitle={`${b.id} · ${b.vehicleName}\nTotal ${formatINR(b.totalAmount)} · ${b.status}`}
              right={
                <View style={{ alignItems: 'flex-end', gap: 6 }}>
                  <Badge label="Payment due" tone="warning" />
                  <Button
                    label="Send payment link"
                    size="sm"
                    variant="outline"
                    disabled={busyId === `pay-${b.id}`}
                    icon={(c) => <Send size={12} color={c} />}
                    onPress={() =>
                      notifyCustomer(
                        `pay-${b.id}`,
                        b,
                        'booking',
                        'Payment reminder',
                        `Hi ${b.customerName.split(' ')[0]}, balance of ${formatINR(due)} is due for booking ${b.id} (${b.vehicleName}). Pay conveniently inside your KeyGo app.`
                      )
                    }
                  />
                </View>
              }
            />
          ))}
        </ReminderCard> : null}

        {show('Insurance') ? <ReminderCard title="Insurance renewal" subtitle={`Policies expired or expiring within ${RENEWAL_WINDOW_DAYS} days`} type="insurance" count={insurance.length}>
          {insurance.map((r) => {
            const badge = dueBadge(today, r.dueDate);
            return (
              <ListRow
                key={r.id}
                title={`${r.vehicle.name} · ${r.vehicle.vehicleNumber}`}
                subtitle={`${r.detail}\nExpires ${formatDate(r.dueDate)}`}
                right={<Badge label={badge.label} tone={badge.tone} />}
              />
            );
          })}
        </ReminderCard> : null}

        {show('PUC') ? <ReminderCard title="PUC renewal" subtitle={`Certificates expired or expiring within ${RENEWAL_WINDOW_DAYS} days`} type="emission" count={emission.length}>
          {emission.map((r) => {
            const badge = dueBadge(today, r.dueDate);
            return (
              <ListRow
                key={r.id}
                title={`${r.vehicle.name} · ${r.vehicle.vehicleNumber}`}
                subtitle={`${r.detail}\nExpires ${formatDate(r.dueDate)}`}
                right={<Badge label={badge.label} tone={badge.tone} />}
              />
            );
          })}
        </ReminderCard> : null}

        {show('Service') ? <ReminderCard title="Service reminders" subtitle="Oil change, brake pads and periodic service" type="service" count={service.length}>
          {service.map((r) => {
            const v = vehicleById.get(r.vehicleId);
            const badge = dueBadge(today, r.dueDate);
            const kmPart = r.dueKm ? ` or ${r.dueKm.toLocaleString('en-IN')} km${v ? ` (now ${v.odometerKm.toLocaleString('en-IN')} km)` : ''}` : '';
            return (
              <ListRow
                key={r.id}
                title={`${r.type} · ${v?.name ?? r.vehicleId}`}
                subtitle={`${v?.vehicleNumber ?? ''}\nDue ${formatDate(r.dueDate)}${kmPart}`}
                right={
                  <View style={{ alignItems: 'flex-end', gap: 6 }}>
                    <Badge label={badge.label} tone={badge.tone} />
                    <Button label="Mark done" size="sm" variant="ghost" onPress={() => setCompleting(r)} />
                  </View>
                }
              />
            );
          })}
        </ReminderCard> : null}

        {show('EMI') ? <ReminderCard
          title="Loan EMI"
          subtitle={`Total open EMIs ${formatINR(emiTotal)}`}
          type="emi"
          count={emiVehicles.length}>
          {emiVehicles.map(({ v, dueDate }) => {
            const loan = v.loanDetails!;
            const badge = dueBadge(today, dueDate);
            return (
              <ListRow
                key={v.id}
                title={`${v.name} · ${formatINR(loan.emiAmount)}`}
                subtitle={`${loan.bankName} · ${loan.accountNo}\n${loan.paidMonths}/${loan.tenureMonths} paid · due ${formatDate(dueDate)}`}
                right={<Badge label={badge.label} tone={badge.tone} />}
              />
            );
          })}
        </ReminderCard> : null}
      </Grid>
      <ConfirmDialog
        visible={!!completing}
        title={`Mark ${completing?.type ?? 'reminder'} as done?`}
        message={`${completing ? vehicleById.get(completing.vehicleId)?.name ?? '' : ''} will no longer show this reminder.`}
        confirmLabel="Mark done"
        onCancel={() => setCompleting(null)}
        onConfirm={() => {
          if (completing) completeReminder(completing.id);
          setCompleting(null);
        }}
      />
    </View>
  );
}

function ReminderCard({
  title,
  subtitle,
  type,
  count,
  children,
}: {
  title: string;
  subtitle: string;
  type: NotificationType;
  count: number;
  children: ReactNode;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const meta = TYPE_META[type];
  const tc = toneColors(colors, meta.tone);
  return (
    <Card>
      <View style={styles.cardHead}>
        <View style={[styles.typeIcon, { backgroundColor: tc.bg, borderColor: tc.border }]}>{meta.icon(tc.text, 18)}</View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.cardTitle}>{title}</Text>
          <Text style={styles.meta}>{subtitle}</Text>
        </View>
        <Badge label={String(count)} tone={count > 0 ? meta.tone : 'neutral'} />
      </View>
      {count === 0 ? <EmptyState title="Nothing due" message="No reminders in this category." compact /> : children}
    </Card>
  );
}
