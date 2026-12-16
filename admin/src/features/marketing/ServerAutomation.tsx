import { BellRing, CheckCircle2, MessageCircle, Play } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { ThemedText as Text } from '../../components/kit';
import { Badge, Button, Card, ChipGroup, DataTable, EmptyState, Field, FormRow, FormScope, FormSheet, Grid, Section, StatTile, ToggleRow, type Column } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { FormActions, isWholeNumber } from '../settings/formParts';
import { createStore, WithStore } from '../notifications/listControls';

/** Level 11: the rules the server's marketing automation follows (Settings stored as marketing.automation). */
export interface AutomationSetting {
  pointsPerHundred: number;
  pointValue: number;
  maxRedeemPercent: number;
  referralRewardPoints: number;
  giftMilestones: number[];
  giftVoucherAmount: number;
  giftVoucherValidDays: number;
  feedbackFollowUp: boolean;
  winBackDays: number;
  winBackEnabled: boolean;
  winBackOfferCode: string;
  whatsappDailyLimit: number;
}
export const DEFAULT_AUTOMATION: AutomationSetting = {
  pointsPerHundred: 1,
  pointValue: 1,
  maxRedeemPercent: 20,
  referralRewardPoints: 200,
  giftMilestones: [3, 5, 10],
  giftVoucherAmount: 500,
  giftVoucherValidDays: 90,
  feedbackFollowUp: true,
  winBackDays: 60,
  winBackEnabled: true,
  winBackOfferCode: '',
  whatsappDailyLimit: 50,
};
export const automationStore = createStore<AutomationSetting>('marketing.automation', DEFAULT_AUTOMATION);

export type Segment = 'New' | 'Repeat' | 'Loyal' | 'Inactive';
export const SEGMENT_OPTIONS = ['All', 'New', 'Repeat', 'Loyal', 'Inactive'] as const;
export interface MarketingCustomer {
  customerId: string;
  name: string;
  phone: string;
  code: string;
  completed: number;
  lastRental: string | null;
  segment: Segment;
  points: number;
  tier: string;
  whatsappOptIn: boolean;
  referredBy?: string;
  referredOn?: string;
  referralRewarded?: boolean;
}

/** Customers as the server sees them (segment, rentals, points, consent). */
export function useMarketingCustomers(version?: unknown) {
  const [rows, setRows] = useState<MarketingCustomer[] | null>(null);
  const load = useCallback(() => {
    api<MarketingCustomer[]>('/admin/marketing/customers')
      .then(setRows)
      .catch(() => setRows([]));
  }, []);
  useEffect(() => {
    load();
  }, [load, version]);
  return { rows, reload: load };
}

/** A one-off message to a customer: app notification, and WhatsApp only if they agreed (queued). */
export async function messageCustomer(customerId: string, title: string, message: string) {
  return api<{ whatsappQueued: boolean }>('/admin/marketing/message', { method: 'POST', body: { customerId, title, message } });
}

// ---------------------------------------------------------------- rules

export function AutomationRulesSection() {
  return <WithStore store={automationStore}>{(value, save) => <RulesForm value={value} save={save} />}</WithStore>;
}

type NumKey = 'pointsPerHundred' | 'pointValue' | 'maxRedeemPercent' | 'referralRewardPoints' | 'giftVoucherAmount' | 'giftVoucherValidDays' | 'winBackDays' | 'whatsappDailyLimit';

function RulesForm({ value, save }: { value: AutomationSetting; save: (v: AutomationSetting) => void }) {
  const { showToast } = useApp();
  const start = { ...DEFAULT_AUTOMATION, ...(value ?? {}) };
  const toForm = (v: AutomationSetting) => ({
    ...Object.fromEntries((['pointsPerHundred', 'pointValue', 'maxRedeemPercent', 'referralRewardPoints', 'giftVoucherAmount', 'giftVoucherValidDays', 'winBackDays', 'whatsappDailyLimit'] as NumKey[]).map((k) => [k, String(v[k])])),
    giftMilestones: v.giftMilestones.join(', '),
    winBackOfferCode: v.winBackOfferCode,
    feedbackFollowUp: v.feedbackFollowUp,
    winBackEnabled: v.winBackEnabled,
  }) as Record<NumKey, string> & { giftMilestones: string; winBackOfferCode: string; feedbackFollowUp: boolean; winBackEnabled: boolean };
  const [form, setForm] = useState(toForm(start));
  const [tried, setTried] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(toForm(start));
  const milestones = form.giftMilestones.split(/[\s,]+/).filter(Boolean).map(Number);
  const errors: Partial<Record<string, string>> = {};
  (['pointsPerHundred', 'pointValue', 'maxRedeemPercent', 'referralRewardPoints', 'giftVoucherAmount', 'giftVoucherValidDays', 'winBackDays', 'whatsappDailyLimit'] as NumKey[]).forEach((k) => {
    if (!isWholeNumber(form[k])) errors[k] = 'Whole number';
  });
  if (Number(form.maxRedeemPercent) > 100) errors.maxRedeemPercent = 'At most 100';
  if (!milestones.every((n) => Number.isInteger(n) && n > 0)) errors.giftMilestones = 'Numbers like 3, 5, 10';
  const set = (k: string) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const onSave = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    save({
      pointsPerHundred: Number(form.pointsPerHundred),
      pointValue: Number(form.pointValue),
      maxRedeemPercent: Number(form.maxRedeemPercent),
      referralRewardPoints: Number(form.referralRewardPoints),
      giftMilestones: milestones,
      giftVoucherAmount: Number(form.giftVoucherAmount),
      giftVoucherValidDays: Number(form.giftVoucherValidDays),
      feedbackFollowUp: form.feedbackFollowUp,
      winBackDays: Number(form.winBackDays),
      winBackEnabled: form.winBackEnabled,
      winBackOfferCode: form.winBackOfferCode.trim().toUpperCase(),
      whatsappDailyLimit: Number(form.whatsappDailyLimit),
    });
    showToast('Automation rules saved');
  };
  const err = (k: string) => (tried ? errors[k] : undefined);
  return (
    <Section title="Automation rules" subtitle="KeyGo's server applies these every 6 hours to closed and paid rentals">
      <Card>
        <FormScope onSubmit={onSave}>
          <FormRow>
            <Field label="Points per ₹100 of rent received" value={form.pointsPerHundred} onChangeText={set('pointsPerHundred')} keyboardType="number-pad" error={err('pointsPerHundred')} />
            <Field label="₹ value of 1 point when booking" value={form.pointValue} onChangeText={set('pointValue')} keyboardType="number-pad" error={err('pointValue')} />
            <Field label="Points can pay up to (% of rent)" value={form.maxRedeemPercent} onChangeText={set('maxRedeemPercent')} keyboardType="number-pad" error={err('maxRedeemPercent')} />
          </FormRow>
          <FormRow>
            <Field label="Referral reward (points)" value={form.referralRewardPoints} onChangeText={set('referralRewardPoints')} keyboardType="number-pad" hint="When the friend's first rental is closed and paid" error={err('referralRewardPoints')} />
            <Field label="Gift voucher after rental no." value={form.giftMilestones} onChangeText={set('giftMilestones')} hint="e.g. 3, 5, 10" error={err('giftMilestones')} />
            <Field label="Gift voucher (₹ off)" value={form.giftVoucherAmount} onChangeText={set('giftVoucherAmount')} keyboardType="number-pad" error={err('giftVoucherAmount')} />
          </FormRow>
          <FormRow>
            <Field label="Voucher valid for (days)" value={form.giftVoucherValidDays} onChangeText={set('giftVoucherValidDays')} keyboardType="number-pad" error={err('giftVoucherValidDays')} />
            <Field label="Win-back after (days without a rental)" value={form.winBackDays} onChangeText={set('winBackDays')} keyboardType="number-pad" error={err('winBackDays')} />
            <Field label="Offer code in win-back messages" value={form.winBackOfferCode} onChangeText={set('winBackOfferCode')} placeholder="Optional" />
          </FormRow>
          <Field label="WhatsApp marketing messages per day (at most)" value={form.whatsappDailyLimit} onChangeText={set('whatsappDailyLimit')} keyboardType="number-pad" hint="Only to customers who said yes. Keeps your WhatsApp number safe." error={err('whatsappDailyLimit')} />
          <ToggleRow label="Feedback follow-up after each rental" description="A task for staff the day after a rental is closed" value={form.feedbackFollowUp} onValueChange={(feedbackFollowUp) => setForm((f) => ({ ...f, feedbackFollowUp }))} />
          <ToggleRow label="Win-back for inactive customers" description="A follow-up for staff and a 'we miss you' message" value={form.winBackEnabled} onValueChange={(winBackEnabled) => setForm((f) => ({ ...f, winBackEnabled }))} />
          <FormActions dirty={dirty} onSave={onSave} onReset={() => setForm(toForm(start))} />
        </FormScope>
      </Card>
    </Section>
  );
}

// ---------------------------------------------------------------- run now, queue, follow-ups

interface FollowUp {
  id: string;
  kind: 'Feedback' | 'Win-back';
  customerId: string;
  customerName: string;
  phone?: string;
  bookingId?: string;
  due: string;
  task: string;
  done: boolean;
  doneBy?: string;
  note?: string;
}

export function AutomationStatusSection() {
  const { showToast } = useApp();
  const { cols } = useResponsive();
  const [queue, setQueue] = useState<{ waiting: number; sentToday: number; dailyLimit: number } | null>(null);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [running, setRunning] = useState(false);
  const [doneFor, setDoneFor] = useState<FollowUp | null>(null);
  const [note, setNote] = useState('');
  const [show, setShow] = useState<'Open' | 'Done'>('Open');
  const load = useCallback(() => {
    api<{ waiting: number; sentToday: number; dailyLimit: number }>('/admin/marketing/whatsapp-queue').then(setQueue).catch(() => undefined);
    api<FollowUp[]>('/admin/marketing/follow-ups').then(setFollowUps).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const run = async () => {
    setRunning(true);
    try {
      const r = await api<{ points: number; vouchers: number; referrals: number; followUps: number; winBacks: number }>('/admin/marketing/automation/run', { method: 'POST' });
      showToast(`Done · ${r.points} points given · ${r.vouchers} gift voucher(s) · ${r.referrals} referral reward(s) · ${r.followUps + r.winBacks} follow-up(s)`);
      load();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setRunning(false);
    }
  };
  const markDone = async () => {
    if (!doneFor) return;
    try {
      await api(`/admin/marketing/follow-ups/${encodeURIComponent(doneFor.id)}/done`, { method: 'POST', body: { note } });
      showToast('Follow-up done');
      setDoneFor(null);
      setNote('');
      load();
    } catch (e) {
      showToast((e as Error).message);
    }
  };
  const open = followUps.filter((f) => !f.done);
  const rows = followUps.filter((f) => (show === 'Open' ? !f.done : f.done));
  const columns: Column<FollowUp>[] = [
    { key: 'due', label: 'Due', minWidth: 100, value: (f) => formatDate(f.due, false) },
    { key: 'kind', label: 'Type', minWidth: 90, render: (f) => <Badge label={f.kind} tone={f.kind === 'Win-back' ? 'warning' : 'info'} /> },
    { key: 'customer', label: 'Customer', minWidth: 150, render: (f) => <View><Text style={{ fontWeight: '700' }}>{f.customerName}</Text><Text style={{ fontSize: 12, opacity: 0.7 }}>{f.phone ?? ''}</Text></View> },
    { key: 'task', label: 'Task', minWidth: 240, flex: 2, value: (f) => (f.done ? `${f.task}${f.note ? ` · ${f.note}` : ''}` : f.task) },
    { key: 'action', label: '', minWidth: 90, render: (f) => (f.done ? <Badge label="Done" tone="success" /> : <Button label="Done" size="sm" variant="outline" onPress={() => setDoneFor(f)} />) },
  ];
  return (
    <View>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label="Follow-ups open" value={open.length} tone={open.length ? 'warning' : 'success'} icon={(c) => <BellRing size={16} color={c} />} />
        <StatTile label="WhatsApp waiting" value={queue?.waiting ?? '—'} hint={queue ? `${queue.sentToday} of ${queue.dailyLimit} sent today` : undefined} tone="info" icon={(c) => <MessageCircle size={16} color={c} />} />
        <View style={{ justifyContent: 'center' }}>
          <Button label={running ? 'Running…' : 'Run automation now'} disabled={running} icon={(c) => <Play size={14} color={c} />} onPress={() => void run()} />
          <Text style={{ fontSize: 12, opacity: 0.7, marginTop: 6 }}>It also runs by itself every 6 hours.</Text>
        </View>
      </Grid>
      <Section title="Follow-ups" subtitle="Made by the automation: feedback after a rental, win-back for inactive customers">
        <ChipGroup options={['Open', 'Done'] as const} value={show} onChange={setShow} />
        <View style={{ marginTop: 10 }}>
          <DataTable columns={columns} rows={rows} rowKey={(f) => f.id} empty={<EmptyState compact title={show === 'Open' ? 'Nothing to follow up' : 'None done yet'} icon={(c) => <CheckCircle2 size={20} color={c} />} />} />
        </View>
      </Section>
      <FormSheet
        visible={!!doneFor}
        title={doneFor ? `Follow-up · ${doneFor.customerName}` : ''}
        onClose={() => setDoneFor(null)}
        onSubmit={() => void markDone()}
        footer={
          <>
            <Button label="Cancel" variant="ghost" onPress={() => setDoneFor(null)} />
            <Button label="Mark done" onPress={() => void markDone()} />
          </>
        }>
        <Text style={{ marginBottom: 10 }}>{doneFor?.task}</Text>
        <Field label="Note (optional)" value={note} onChangeText={setNote} placeholder="What the customer said" />
      </FormSheet>
    </View>
  );
}

// ---------------------------------------------------------------- campaigns

/** Sends a campaign to a segment through the server (app to all; WhatsApp only to customers who agreed). */
export function CampaignSendSheet({ name, defaultSegment, onClose, onSent }: { name: string | null; defaultSegment: (typeof SEGMENT_OPTIONS)[number]; onClose: () => void; onSent: (r: { appSent: number; whatsappQueued: number }) => void }) {
  const { showToast } = useApp();
  const [segment, setSegment] = useState<(typeof SEGMENT_OPTIONS)[number]>(defaultSegment);
  const [message, setMessage] = useState('');
  const [offerCode, setOfferCode] = useState('');
  const [sending, setSending] = useState(false);
  useEffect(() => setSegment(defaultSegment), [defaultSegment, name]);
  const send = async () => {
    if (!name || sending) return;
    setSending(true);
    try {
      const r = await api<{ appSent: number; whatsappQueued: number }>('/admin/marketing/campaigns/send', { method: 'POST', body: { segment, title: name, message, offerCode: offerCode.trim() || undefined } });
      showToast(`"${name}" sent · ${r.appSent} in the app · ${r.whatsappQueued} WhatsApp queued (only customers who said yes)`);
      setMessage('');
      setOfferCode('');
      onSent(r);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  return (
    <FormSheet
      visible={!!name}
      title={name ? `Send "${name}"` : ''}
      onClose={onClose}
      onSubmit={() => void send()}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label={sending ? 'Sending…' : 'Send now'} disabled={sending} onPress={() => void send()} />
        </>
      }>
      <Text style={{ fontWeight: '700', marginBottom: 6 }}>Who gets it</Text>
      <ChipGroup options={SEGMENT_OPTIONS} value={segment} onChange={setSegment} />
      <Field label="Message" required multiline value={message} onChangeText={setMessage} placeholder="e.g. Weekend special: book a 3-day trip and save." style={{ marginTop: 12 }} />
      <Field label="Offer code (optional)" value={offerCode} onChangeText={setOfferCode} placeholder="An active offer, e.g. WEEKEND10" />
      <Text style={{ fontSize: 12, opacity: 0.75 }}>Everyone in the group gets an app notification. WhatsApp goes only to customers who said yes to offers, at most your daily limit per day.</Text>
    </FormSheet>
  );
}
