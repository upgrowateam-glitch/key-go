import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Gift, Share2, Users } from 'lucide-react-native';
import { Badge, Card, ChipGroup, DataTable, EmptyState, Grid, Section, StatTile, type Column } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { useThemedStyles } from '../../theme';
import { formatDate } from '../../lib/format';
import { ListToolbar, Pager, useListControls, WithStore } from '../notifications/listControls';
import { automationStore, useMarketingCustomers, type MarketingCustomer } from './ServerAutomation';
import { makeStyles } from './shared';

/**
 * Referrals (Level 11): every customer's own code (KG1001…) is their referral code. A new customer enters it when they
 * sign up; when that friend's first rental is closed and paid, the server gives the referrer points (Automation rules).
 */
const FILTERS = ['All', 'Rewarded', 'Waiting'] as const;
type Filter = (typeof FILTERS)[number];

interface ReferralRow {
  friend: MarketingCustomer;
  referrer?: MarketingCustomer;
  rewarded: boolean;
}

export default function ReferralCodesTab() {
  return <WithStore store={automationStore}>{(rules) => <Referrals rewardPoints={rules.referralRewardPoints} />}</WithStore>;
}

function Referrals({ rewardPoints }: { rewardPoints: number }) {
  const { customers } = useApp();
  const styles = useThemedStyles(makeStyles);
  const { cols } = useResponsive();
  const [filter, setFilter] = useState<Filter>('All');
  const server = useMarketingCustomers(customers).rows;

  const rows = useMemo<ReferralRow[]>(() => {
    const all = server ?? [];
    const byCode = new Map(all.map((m) => [m.code.toUpperCase(), m]));
    return all
      .filter((m) => m.referredBy)
      .map((friend) => ({ friend, referrer: byCode.get(String(friend.referredBy).toUpperCase()), rewarded: !!friend.referralRewarded }))
      .sort((a, b) => String(b.friend.referredOn ?? '').localeCompare(String(a.friend.referredOn ?? '')));
  }, [server]);
  const filtered = useMemo(() => rows.filter((r) => filter === 'All' || (filter === 'Rewarded' ? r.rewarded : !r.rewarded)), [rows, filter]);
  const list = useListControls(filtered, {
    search: (r) => `${r.friend.name} ${r.friend.code} ${r.friend.referredBy} ${r.referrer?.name ?? ''}`,
    pageSize: 10,
  });

  const rewarded = rows.filter((r) => r.rewarded).length;
  const referrers = new Set(rows.map((r) => r.friend.referredBy)).size;

  const columns: Column<ReferralRow>[] = [
    {
      key: 'friend',
      label: 'New customer',
      flex: 1.6,
      minWidth: 180,
      render: (r) => (
        <View>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {r.friend.name}
          </Text>
          <Text style={styles.meta}>{r.friend.code}</Text>
        </View>
      ),
    },
    {
      key: 'referrer',
      label: 'Referred by',
      flex: 1.6,
      minWidth: 180,
      render: (r) => (
        <View>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {r.referrer?.name ?? 'Code not found'}
          </Text>
          <Text style={styles.meta}>{r.friend.referredBy}</Text>
        </View>
      ),
    },
    { key: 'on', label: 'Joined', minWidth: 110, value: (r) => (r.friend.referredOn ? formatDate(r.friend.referredOn) : '—') },
    { key: 'rentals', label: 'Completed rentals', minWidth: 120, align: 'right', value: (r) => r.friend.completed },
    {
      key: 'reward',
      label: 'Referrer reward',
      minWidth: 190,
      render: (r) =>
        r.rewarded ? <Badge label="Points given" tone="success" /> : <Badge label="After first paid rental" tone="neutral" />,
    },
  ];

  return (
    <View>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label="Friends referred" value={rows.length} tone="primary" icon={(c) => <Users size={16} color={c} />} />
        <StatTile label="Customers who referred" value={referrers} tone="info" icon={(c) => <Share2 size={16} color={c} />} />
        <StatTile label="Rewards given" value={rewarded} hint={`${rewardPoints.toLocaleString('en-IN')} points each`} tone="warm" icon={(c) => <Gift size={16} color={c} />} />
      </Grid>

      <Section title="Referrals" subtitle="Customers who signed up with another customer's code">
        <Card style={{ marginBottom: 12 }}>
          <Text style={styles.meta}>
            Every customer&apos;s own code (for example KG1001) is their referral code. A friend enters it when signing up. When the friend&apos;s first rental is closed and its rent is
            received, KeyGo gives the referrer {rewardPoints.toLocaleString('en-IN')} points and tells them. Change the points in Automation.
          </Text>
        </Card>
        <ListToolbar controls={list} placeholder="Search name or code" filters={<ChipGroup options={FILTERS} value={filter} onChange={setFilter} />} />
        <DataTable
          columns={columns}
          rows={list.pageRows}
          rowKey={(r) => r.friend.customerId}
          empty={<EmptyState title={server === null ? 'Loading…' : 'No referrals yet'} message="Customers who sign up with a friend's code appear here." icon={(c) => <Share2 size={22} color={c} />} compact />}
        />
        <Pager controls={list} />
      </Section>
    </View>
  );
}
