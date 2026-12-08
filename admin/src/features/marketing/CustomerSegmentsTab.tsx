import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Download, Megaphone, MessageCircle, Plus, Repeat, Send, Trash2, Users } from 'lucide-react-native';
import { Avatar, Badge, Button, Card, ChipGroup, ConfirmDialog, DataTable, EmptyState, Field, FormSheet, Grid, Section, StatTile, type Column } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { useThemedStyles } from '../../theme';
import { downloadTablePdf } from '../../lib/documentsPdf';
import { formatDate, formatINR } from '../../lib/format';
import { segmentsStore, type CustomSegment } from '../../services/marketing';
import { downloadCsv } from '../agreements/listTools';
import { ListToolbar, Pager, useListControls, WithStore } from '../notifications/listControls';
import type { Customer } from '../../types';
import { CreateCampaignSheet } from './CampaignsTab';
import { messageCustomer, useMarketingCustomers, type Segment } from './ServerAutomation';
import { makeStyles, tierTone, TIER_ORDER } from './shared';

interface CustomerStats {
  customer: Customer;
  trips: number;
  revenue: number;
  lastTrip?: string;
  corporate: boolean;
  /** The server's group: New, Repeat (2+ completed), Loyal (5+), Inactive (no rental for 90+ days). */
  segment?: Segment;
  whatsappOptIn: boolean;
}

const TIER_OPTIONS = ['Any', ...TIER_ORDER] as const;
type TierOption = (typeof TIER_OPTIONS)[number];

export default function CustomerSegmentsTab() {
  return <WithStore store={segmentsStore}>{(segments, setSegments) => <Segments custom={segments} setCustom={setSegments} />}</WithStore>;
}

function useCustomerStats(): CustomerStats[] {
  const { customers, bookings } = useApp();
  // Groups come from the server (same rules as automation and campaigns); trips here are completed rentals
  const server = useMarketingCustomers(customers).rows;
  return useMemo(() => {
    const byId = new Map((server ?? []).map((m) => [m.customerId, m]));
    return customers.map((customer) => {
      const own = bookings.filter((b) => b.customerId === customer.id && b.status !== 'Cancelled');
      const m = byId.get(customer.id);
      return {
        customer,
        trips: m?.completed ?? own.filter((b) => b.status === 'Completed').length,
        revenue: own.reduce((s, b) => s + b.totalAmount, 0),
        lastTrip: m?.lastRental ?? own.map((b) => b.pickupDate).sort().pop(),
        corporate: own.some((b) => b.classification === 'Corporate'),
        segment: m?.segment,
        whatsappOptIn: !!m?.whatsappOptIn,
      };
    });
  }, [customers, bookings, server]);
}

const matchesCustom = (s: CustomerStats, seg: CustomSegment) =>
  s.trips >= seg.minTrips && (seg.tier === 'Any' || s.customer.loyaltyTier === seg.tier) && (!seg.city || s.customer.city.toLowerCase() === seg.city.toLowerCase());

function Segments({ custom, setCustom }: { custom: CustomSegment[]; setCustom: (s: CustomSegment[]) => void }) {
  const { showToast } = useApp();
  const styles = useThemedStyles(makeStyles);
  const { cols } = useResponsive();
  const stats = useCustomerStats();
  const [selected, setSelected] = useState('Repeat customers');
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<CustomSegment | null>(null);
  const [campaignFor, setCampaignFor] = useState<string | null>(null);
  const [followUp, setFollowUp] = useState<CustomerStats | null>(null);

  const isRepeat = (s: CustomerStats) => s.trips >= 2;
  const builtIn: { name: string; description: string; test: (s: CustomerStats) => boolean }[] = [
    { name: 'All customers', description: 'Everyone with a profile', test: () => true },
    { name: 'New customers', description: 'Fewer than 2 completed rentals', test: (s) => s.segment === 'New' },
    { name: 'Repeat customers', description: '2 to 4 completed rentals', test: (s) => s.segment === 'Repeat' },
    { name: 'Loyal customers', description: '5+ completed rentals', test: (s) => s.segment === 'Loyal' },
    { name: 'Inactive 90+ days', description: 'Rented before, nothing in the last 90 days', test: (s) => s.segment === 'Inactive' },
    { name: 'Corporate', description: 'Has a corporate booking', test: (s) => s.corporate },
  ];
  const segments = [
    ...builtIn.map((b) => ({ ...b, custom: undefined as CustomSegment | undefined })),
    ...custom.map((c) => ({
      name: c.name,
      description: `${c.minTrips}+ trips · ${c.tier === 'Any' ? 'any tier' : c.tier}${c.city ? ` · ${c.city}` : ''}`,
      test: (s: CustomerStats) => matchesCustom(s, c),
      custom: c,
    })),
  ];
  const active = segments.find((s) => s.name === selected) ?? segments[0];
  const members = useMemo(() => stats.filter(active.test), [stats, active.name, custom]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useListControls(members, {
    search: (s) => `${s.customer.name} ${s.customer.phone} ${s.customer.city}`,
    sorts: {
      'Most trips': (a, b) => b.trips - a.trips,
      'Highest revenue': (a, b) => b.revenue - a.revenue,
      'Recent trip': (a, b) => (b.lastTrip ?? '').localeCompare(a.lastTrip ?? ''),
      Name: (a, b) => a.customer.name.localeCompare(b.customer.name),
    },
  });

  const repeatCount = stats.filter(isRepeat).length;
  const columns: Column<CustomerStats>[] = [
    {
      key: 'name',
      label: 'Customer',
      flex: 2,
      minWidth: 200,
      render: (s) => (
        <View style={[styles.custHead, { flexShrink: 1 }]}>
          <Avatar name={s.customer.name} bg={s.customer.avatarBg} size={30} />
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {s.customer.name}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {s.customer.city}
            </Text>
          </View>
        </View>
      ),
    },
    { key: 'tier', label: 'Tier', minWidth: 90, render: (s) => <Badge label={s.customer.loyaltyTier} tone={tierTone(s.customer.loyaltyTier)} /> },
    { key: 'trips', label: 'Rentals', minWidth: 60, align: 'right', value: (s) => s.trips },
    { key: 'revenue', label: 'Revenue', minWidth: 100, align: 'right', value: (s) => formatINR(s.revenue) },
    { key: 'last', label: 'Last trip', minWidth: 110, value: (s) => (s.lastTrip ? formatDate(s.lastTrip) : 'No trips') },
    {
      key: 'followup',
      label: 'Follow-up',
      minWidth: 120,
      align: 'right',
      render: (s) => (
        <Button label="Follow up" size="sm" variant="outline" icon={(c) => <MessageCircle size={12} color={c} />} onPress={() => setFollowUp(s)} />
      ),
    },
  ];

  return (
    <View>
      <Grid cols={cols(2, 3, 3)}>
        <StatTile label="Customers" value={stats.length} tone="primary" icon={(c) => <Users size={16} color={c} />} />
        <StatTile label="Repeat customers" value={repeatCount} hint={stats.length ? `2+ completed rentals · ${Math.round((repeatCount / stats.length) * 100)}% of customers` : undefined} tone="success" icon={(c) => <Repeat size={16} color={c} />} />
        <StatTile label="Segments" value={segments.length} hint={`${custom.length} custom`} tone="info" icon={(c) => <Megaphone size={16} color={c} />} />
      </Grid>

      <Section title="Segments" subtitle="Choose a segment to see who is in it" action={<Button label="New segment" size="sm" icon={(c) => <Plus size={14} color={c} />} onPress={() => setCreating(true)} />}>
        <Grid cols={cols(1, 2, 3)} gap={12}>
          {segments.map((s) => (
            <Card key={s.name} onPress={() => setSelected(s.name)} style={s.name === active.name ? styles.selectedCard : undefined}>
              <View style={styles.cardTop}>
                <Text style={[styles.rowTitle, { flex: 1 }]}>{s.name}</Text>
                <Badge label={String(stats.filter(s.test).length)} tone={s.name === active.name ? 'primary' : 'neutral'} />
              </View>
              <Text style={styles.meta}>{s.description}</Text>
            </Card>
          ))}
        </Grid>
      </Section>

      <Section
        title={active.name}
        subtitle="Repeat tracking: trips, revenue and last visit for each customer"
        action={
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {active.custom ? <Button label="Delete segment" size="sm" variant="danger" icon={(c) => <Trash2 size={12} color={c} />} onPress={() => setRemoving(active.custom!)} /> : null}
            <Button
              label="Export CSV"
              size="sm"
              variant="outline"
              disabled={members.length === 0}
              icon={(c) => <Download size={12} color={c} />}
              onPress={() => {
                downloadCsv(`segment-${active.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`, [
                  ['Customer', 'City', 'Phone', 'Tier', 'Trips', 'Revenue (INR)', 'Last trip'],
                  ...members.map((s) => [s.customer.name, s.customer.city, s.customer.phone, s.customer.loyaltyTier, s.trips, s.revenue, s.lastTrip ?? '']),
                ]);
                showToast(`Exported ${members.length} customers`);
              }}
            />
            <Button
              label="Download PDF"
              size="sm"
              variant="outline"
              disabled={members.length === 0}
              icon={(c) => <Download size={12} color={c} />}
              onPress={() => {
                downloadTablePdf({
                  filename: `segment-${active.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`,
                  title: `Customer segment · ${active.name}`,
                  subtitle: `${members.length} customers · ${active.description}`,
                  headers: ['Customer', 'City', 'Tier', 'Trips', 'Revenue', 'Last trip'],
                  rows: members.map((s) => [s.customer.name, s.customer.city || '—', s.customer.loyaltyTier, s.trips, formatINR(s.revenue), s.lastTrip ? formatDate(s.lastTrip, false) : 'No trips']),
                  weights: [1.4, 1, 0.8, 0.6, 1, 1],
                });
                showToast('Segment PDF downloaded');
              }}
            />
            <Button label="Campaign to this segment" size="sm" variant="outline" disabled={members.length === 0} icon={(c) => <Megaphone size={12} color={c} />} onPress={() => setCampaignFor(`${active.name} (${members.length})`)} />
          </View>
        }>
        <ListToolbar controls={list} placeholder="Search name, phone or city" />
        <DataTable columns={columns} rows={list.pageRows} rowKey={(s) => s.customer.id} empty={<EmptyState title="No customers" message="Nobody matches this segment or search." compact />} />
        <Pager controls={list} />
      </Section>

      {creating ? (
        <SegmentSheet
          existing={segments.map((s) => s.name)}
          onClose={() => setCreating(false)}
          onSave={(seg) => {
            setCustom([...custom, seg]);
            setSelected(seg.name);
            setCreating(false);
            showToast(`Segment "${seg.name}" created`);
          }}
        />
      ) : null}
      {campaignFor ? <CreateCampaignSheet visible audienceLabel={campaignFor} onClose={() => setCampaignFor(null)} /> : null}
      {followUp ? (
        <FollowUpSheet
          stats={followUp}
          isRepeat={isRepeat(followUp)}
          onClose={() => setFollowUp(null)}
          onSend={async (message) => {
            try {
              const r = await messageCustomer(followUp.customer.id, 'A message from KeyGo', message);
              showToast(`Sent to ${followUp.customer.name} in the app${r.whatsappQueued ? ' · WhatsApp queued' : ' (no WhatsApp: they have not said yes to offers)'}`);
              setFollowUp(null);
            } catch (e) {
              showToast((e as Error).message);
            }
          }}
        />
      ) : null}
      <ConfirmDialog
        visible={!!removing}
        title={`Delete "${removing?.name}"?`}
        message="Customers are not affected. Existing campaigns keep their audience label."
        confirmLabel="Delete segment"
        danger
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) {
            setCustom(custom.filter((c) => c.id !== removing.id));
            setSelected('Repeat customers');
          }
          setRemoving(null);
        }}
      />
    </View>
  );
}

function FollowUpSheet({
  stats,
  isRepeat,
  onClose,
  onSend,
}: {
  stats: CustomerStats;
  isRepeat: boolean;
  onClose: () => void;
  onSend: (message: string) => Promise<void>;
}) {
  const styles = useThemedStyles(makeStyles);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState(
    isRepeat
      ? `Hi ${stats.customer.firstName || stats.customer.name}, thanks for your ${stats.trips} rentals with KeyGo! Check Offers & Discounts in the app for your next ride.`
      : `Hi ${stats.customer.firstName || stats.customer.name}, we miss having you drive with KeyGo! Book your next trip this week for special member savings.`
  );
  const submit = () => {
    if (!message.trim() || sending) return;
    setSending(true);
    void onSend(message.trim()).finally(() => setSending(false));
  };
  return (
    <FormSheet
      visible
      title={`Follow up · ${stats.customer.name}`}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label={sending ? 'Sending…' : 'Send follow-up'} disabled={!message.trim() || sending} icon={(c) => <Send size={13} color={c} />} onPress={submit} />
        </>
      }>
      <Text style={[styles.meta, { marginBottom: 10 }]}>
        {stats.customer.loyaltyTier} tier · {stats.trips} completed rentals · {formatINR(stats.revenue)} booked
      </Text>
      <Text style={[styles.meta, { marginBottom: 10 }]}>
        {stats.whatsappOptIn ? 'Goes to the Customer App and WhatsApp (they said yes to offers).' : 'Goes to the Customer App only. WhatsApp is sent only to customers who said yes to offers.'}
      </Text>
      <Field label="Follow-up message" required multiline value={message} onChangeText={setMessage} />
    </FormSheet>
  );
}

function SegmentSheet({ existing, onClose, onSave }: { existing: string[]; onClose: () => void; onSave: (s: CustomSegment) => void }) {
  const styles = useThemedStyles(makeStyles);
  const [name, setName] = useState('');
  const [minTrips, setMinTrips] = useState('1');
  const [tier, setTier] = useState<TierOption>('Any');
  const [city, setCity] = useState('');
  const [touched, setTouched] = useState(false);

  const nameError = !name.trim() ? 'Segment name is required' : existing.some((e) => e.toLowerCase() === name.trim().toLowerCase()) ? 'A segment with this name already exists' : undefined;
  const tripsError = !/^\d{1,3}$/.test(minTrips.trim()) ? 'Enter a whole number of trips' : undefined;

  const submit = () => {
    setTouched(true);
    if (nameError || tripsError) return;
    onSave({ id: `SEG-${Date.now()}`, name: name.trim(), minTrips: Number(minTrips), tier, city: city.trim() });
  };

  return (
    <FormSheet
      visible
      title="New segment"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label="Create segment" onPress={submit} />
        </>
      }>
      <Field label="Segment name" required value={name} onChangeText={setName} placeholder="e.g. Mumbai regulars" error={touched ? nameError : undefined} />
      <Field label="Minimum trips" required value={minTrips} onChangeText={setMinTrips} keyboardType="number-pad" error={touched ? tripsError : undefined} />
      <Text style={styles.label}>Loyalty tier</Text>
      <ChipGroup options={TIER_OPTIONS} value={tier} onChange={setTier} />
      <View style={{ height: 14 }} />
      <Field label="City" value={city} onChangeText={setCity} placeholder="Any city" hint="Leave blank for every city" />
    </FormSheet>
  );
}
