import { CheckCircle2, MessageCircle, MessageSquare, Play, Send, XCircle } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { ThemedText as Text } from '../../components/kit';
import { Badge, Button, Card, ChipGroup, DataTable, EmptyState, Field, PhoneField, FormRow, FormSheet, Grid, Section, StatTile, ToggleRow, type Column } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { api } from '../../lib/api';
import { ListToolbar, Pager, useListControls } from './listControls';

/** Level 12: the server's messages — wording, channels and timing for each, the delivery log, tests and "send now". */
export type MessageKind = 'booking_confirmed' | 'booking_request' | 'pickup_reminder' | 'return_reminder' | 'overdue' | 'payment_due' | 'balance_due' | 'emi_due' | 'fleet_alerts' | 'daily_summary' | 'custom';
export interface MessageRule {
  enabled: boolean;
  app: boolean;
  whatsapp: boolean;
  sms: boolean;
  smsTemplateId: string;
  text: string;
  hoursBefore?: number;
  daysBefore?: number;
  everyDays?: number;
  maxTimes?: number;
  /** Daily summary: the time it goes out each day (24-hour, India time). */
  at?: string;
}
interface KindInfo {
  kind: MessageKind;
  label: string;
  description: string;
  audience: 'customer' | 'staff';
  blanks: string[];
}
interface MessageSettings {
  rules: Record<MessageKind, MessageRule>;
  kinds: KindInfo[];
  status: { sms: { provider: string; configured: boolean }; whatsapp: { connected: boolean } };
}
export interface Delivery {
  id: string;
  channel: 'WhatsApp' | 'SMS';
  kind: MessageKind;
  label: string;
  title: string;
  recipient: string;
  preview: string;
  status: 'Sent' | 'Failed' | 'Skipped';
  reason?: string;
  ref?: string;
  time: string;
  at: string;
}

/** Message settings from the server; reloads when settings change (live updates). */
export function useMessageSettings() {
  const { notifications } = useApp();
  const [data, setData] = useState<MessageSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<MessageSettings>('/admin/messages/settings')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
  }, [load, notifications.length]);
  const save = async (rules: Partial<Record<MessageKind, Partial<MessageRule>>>) => {
    const d = await api<MessageSettings>('/admin/messages/settings', { method: 'PUT', body: { rules } });
    setData(d);
    return d;
  };
  return { data, error, reload: load, save };
}

/** Sends one booking message now (staff "Send" buttons). Returns a sentence for the toast. */
export async function sendBookingMessage(kind: MessageKind, bookingId: string) {
  const r = await api<{ channels: string[]; failed: { channel: string; reason: string }[] }>('/admin/messages/send', { method: 'POST', body: { kind, bookingId } });
  const names = r.channels.map((c) => (c === 'app' ? 'the app' : c === 'whatsapp' ? 'WhatsApp' : 'SMS'));
  const failed = r.failed.map((f) => `${f.channel}: ${f.reason}`);
  return `${names.length ? `Sent by ${names.join(', ')}` : 'Not sent'}${failed.length ? ` · ${failed.join(' · ')}` : ''}`;
}

const channelText = (r: MessageRule) => [r.app ? 'App' : '', r.whatsapp ? 'WhatsApp' : '', r.sms ? 'SMS' : ''].filter(Boolean).join(' + ') || 'No channel';
const timingText = (k: MessageKind, r: MessageRule) =>
  k === 'return_reminder'
    ? `${r.hoursBefore} h before return`
    : k === 'payment_due'
      ? `${r.daysBefore} day(s) before pickup`
      : k === 'emi_due'
        ? `${r.daysBefore} day(s) before the due date`
        : k === 'balance_due'
          ? `Every ${r.everyDays} day(s), up to ${r.maxTimes} times`
          : k === 'pickup_reminder'
            ? 'Settings → Bookings'
            : k === 'overdue'
              ? 'After the grace minutes'
              : k === 'fleet_alerts'
                ? 'Daily check'
                : k === 'daily_summary'
                  ? `Every day at ${r.at ?? '21:00'}`
                : k === 'custom'
                  ? 'When staff send one'
                  : k === 'booking_request'
                    ? 'When a customer sends a request'
                    : 'When confirmed';

// ---------------------------------------------------------------- Templates tab: wording and channels

export function MessageTemplatesSection() {
  const { data, error, save } = useMessageSettings();
  const [editing, setEditing] = useState<KindInfo | null>(null);
  if (error) return <EmptyState title="Could not load message settings" message={error} />;
  if (!data) return <EmptyState title="Loading…" compact />;
  const columns: Column<KindInfo>[] = [
    {
      key: 'msg',
      label: 'Message',
      flex: 2,
      minWidth: 220,
      render: (k) => (
        <View>
          <Text style={{ fontWeight: '700' }}>{k.label}</Text>
          <Text style={{ fontSize: 12, opacity: 0.7 }}>{k.audience === 'staff' ? "To KeyGo's phone" : 'To the customer'}</Text>
        </View>
      ),
    },
    { key: 'text', label: 'Wording', flex: 3, minWidth: 260, render: (k) => <Text numberOfLines={3}>{data.rules[k.kind].text}</Text> },
    { key: 'ch', label: 'Channels', minWidth: 150, value: (k) => channelText(data.rules[k.kind]) },
    { key: 'sms', label: 'SMS template ID', minWidth: 140, value: (k) => data.rules[k.kind].smsTemplateId || '—' },
    { key: 'edit', label: '', minWidth: 90, align: 'right', render: (k) => <Button label="Edit" size="sm" variant="outline" onPress={() => setEditing(k)} /> },
  ];
  return (
    <View>
      <Section title="Message wording and channels" subtitle="What each message says and where it goes. Blanks like {name} are filled in by KeyGo." style={{ marginTop: 0 }}>
        <DataTable columns={columns} rows={data.kinds} rowKey={(k) => k.kind} />
      </Section>
      {editing ? <EditMessageSheet info={editing} rule={data.rules[editing.kind]} status={data.status} onClose={() => setEditing(null)} onSave={save} /> : null}
    </View>
  );
}

function EditMessageSheet({
  info,
  rule,
  status,
  onClose,
  onSave,
}: {
  info: KindInfo;
  rule: MessageRule;
  status: MessageSettings['status'];
  onClose: () => void;
  onSave: (rules: Partial<Record<MessageKind, Partial<MessageRule>>>) => Promise<unknown>;
}) {
  const { showToast } = useApp();
  const [text, setText] = useState(rule.text);
  const [app, setApp] = useState(rule.app);
  const [whatsapp, setWhatsapp] = useState(rule.whatsapp);
  const [sms, setSms] = useState(rule.sms);
  const [smsId, setSmsId] = useState(rule.smsTemplateId);
  const [testPhone, setTestPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const unknown = useMemo(() => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((b) => !info.blanks.includes(b) && !(info.kind === 'custom' && b === 'message')), [text, info]);
  const textError = !text.trim() ? 'Write the message' : unknown.length ? `Unknown blank: {${unknown[0]}}` : undefined;

  const submit = async () => {
    if (textError || busy) return;
    setBusy(true);
    try {
      await onSave({ [info.kind]: { text: text.trim(), app, whatsapp, sms, smsTemplateId: smsId.trim() } });
      showToast(`${info.label} saved`);
      onClose();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onSave({ [info.kind]: { text: text.trim(), app, whatsapp, sms, smsTemplateId: smsId.trim() } });
      const r = await api<{ results: { channel: string; status: string; reason?: string }[] }>('/admin/messages/test', { method: 'POST', body: { kind: info.kind, phone: testPhone } });
      showToast(r.results.map((x) => `${x.channel}: ${x.status}${x.reason ? ` (${x.reason})` : ''}`).join(' · '));
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormSheet
      visible
      title={info.label}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label={busy ? 'Saving…' : 'Save'} disabled={busy} onPress={() => void submit()} />
        </>
      }>
      <Text style={{ fontSize: 12, opacity: 0.75, marginBottom: 10 }}>{info.description}</Text>
      <Field label="Wording" required multiline value={text} onChangeText={setText} error={textError} hint={`Blanks you can use: ${info.blanks.map((b) => `{${b}}`).join(' ')}`} />
      <ToggleRow label={info.audience === 'staff' ? 'In the admin portal' : 'In the Customer App'} value={app} onValueChange={setApp} />
      <ToggleRow label="WhatsApp" description={status.whatsapp.connected ? "From KeyGo's linked number" : 'KeyGo’s WhatsApp is not linked yet (WhatsApp & SMS tab)'} value={whatsapp} onValueChange={setWhatsapp} />
      <ToggleRow label="SMS" description={status.sms.configured ? 'Through MSG91' : 'SMS is not set up yet (WhatsApp & SMS tab)'} value={sms} onValueChange={setSms} />
      {sms ? (
        <Field
          label="SMS template ID (MSG91 / DLT)"
          value={smsId}
          onChangeText={setSmsId}
          placeholder="e.g. 6650a1b2c3d4e5f6a7b8c9d0"
          hint="The approved template's ID from MSG91. In the template use ##name##, ##booking##, ##car##, ##pickup##, ##return##, ##amount##, ##date## or ##message##."
        />
      ) : null}
      <FormRow>
        <PhoneField label="Send a test to" value={testPhone} onChangeText={setTestPhone} />
        <View style={{ justifyContent: 'flex-end', paddingBottom: 14 }}>
          <Button label="Save and send test" variant="outline" disabled={busy || testPhone.replace(/\D/g, '').length < 10} icon={(c) => <Send size={13} color={c} />} onPress={() => void test()} />
        </View>
      </FormRow>
    </FormSheet>
  );
}

// ---------------------------------------------------------------- Automation tab: what is sent by itself

export function MessageAutomationSection() {
  const { data, error, save } = useMessageSettings();
  const { showToast } = useApp();
  const { cols } = useResponsive();
  const [draft, setDraft] = useState<Record<MessageKind, MessageRule> | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data && !draft) setDraft(data.rules);
  }, [data, draft]);
  if (error) return <EmptyState title="Could not load message settings" message={error} />;
  if (!data || !draft) return <EmptyState title="Loading…" compact />;
  const set = (k: MessageKind, patch: Partial<MessageRule>) => setDraft({ ...draft, [k]: { ...draft[k], ...patch } });
  const num = (k: MessageKind, field: 'hoursBefore' | 'daysBefore' | 'everyDays' | 'maxTimes', label: string) => (
    <Field label={label} value={String(draft[k][field] ?? '')} keyboardType="number-pad" onChangeText={(t) => set(k, { [field]: Number(t.replace(/\D/g, '')) || 0 })} />
  );
  const auto = data.kinds.filter((k) => k.kind !== 'custom');
  const onCount = auto.filter((k) => draft[k.kind].enabled).length;

  const submit = async () => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.daily_summary?.at ?? '21:00')) {
      showToast('Daily summary time: use 24-hour time such as 21:00');
      return;
    }
    setBusy(true);
    try {
      const d = await save(draft);
      setDraft(d.rules);
      showToast('Automatic messages saved');
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const runNow = async () => {
    setBusy(true);
    try {
      const r = await api<{ returns: number; payments: number; balances: number; emis: number }>('/admin/messages/run', { method: 'POST' });
      showToast(`Checked now · ${r.returns} return, ${r.payments} payment, ${r.balances} balance and ${r.emis} EMI reminder(s) sent`);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const summaryNow = async () => {
    setBusy(true);
    try {
      const r = await api<{ sent: boolean; channels: string[]; failed: { channel: string; reason: string }[] }>('/admin/messages/daily-summary', { method: 'POST' });
      showToast(r.sent ? `Today's summary sent (${r.channels.join(', ')})${r.failed.length ? ` · ${r.failed.map((f) => `${f.channel}: ${f.reason}`).join(' · ')}` : ''}` : `Not sent · ${r.failed.map((f) => `${f.channel}: ${f.reason}`).join(' · ')}`);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label="Automatic messages on" value={`${onCount}/${auto.length}`} tone="primary" icon={(c) => <Play size={16} color={c} />} />
        <StatTile label="WhatsApp" value={data.status.whatsapp.connected ? 'Linked' : 'Not linked'} tone={data.status.whatsapp.connected ? 'success' : 'warning'} icon={(c) => <MessageCircle size={16} color={c} />} />
        <StatTile label="SMS (MSG91)" value={data.status.sms.configured ? 'Set up' : 'Not set up'} tone={data.status.sms.configured ? 'success' : 'warning'} icon={(c) => <MessageSquare size={16} color={c} />} />
      </Grid>
      <Section
        title="Automatic messages"
        subtitle="KeyGo's server checks every 5 minutes and sends each message once. Wording and channels are in Templates."
        action={<Button label={busy ? 'Working…' : 'Check now'} size="sm" variant="outline" disabled={busy} onPress={() => void runNow()} />}>
        <Card>
          {auto.map((k) => (
            <View key={k.kind} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(127,127,127,0.15)' }}>
              <ToggleRow label={k.label} description={`${k.description} · ${channelText(draft[k.kind])} · ${timingText(k.kind, draft[k.kind])}`} value={draft[k.kind].enabled} onValueChange={(v) => set(k.kind, { enabled: v })} />
              {draft[k.kind].enabled && k.kind === 'return_reminder' ? <FormRow>{num(k.kind, 'hoursBefore', 'Hours before the return time')}<View /></FormRow> : null}
              {draft[k.kind].enabled && k.kind === 'payment_due' ? <FormRow>{num(k.kind, 'daysBefore', 'Days before pickup')}<View /></FormRow> : null}
              {draft[k.kind].enabled && k.kind === 'emi_due' ? <FormRow>{num(k.kind, 'daysBefore', 'Days before the EMI due date')}<View /></FormRow> : null}
              {k.kind === 'daily_summary' ? (
                <FormRow>
                  {draft[k.kind].enabled ? <Field label="Send at (24-hour, India time)" value={draft[k.kind].at ?? ''} placeholder="21:00" onChangeText={(t) => set(k.kind, { at: t.replace(/[^\d:]/g, '').slice(0, 5) })} /> : <View />}
                  <View style={{ justifyContent: 'flex-end' }}>
                    <Button label="Send today's summary now" size="sm" variant="outline" disabled={busy} onPress={() => void summaryNow()} />
                  </View>
                </FormRow>
              ) : null}
              {draft[k.kind].enabled && k.kind === 'balance_due' ? (
                <FormRow>
                  {num(k.kind, 'everyDays', 'Days between reminders')}
                  {num(k.kind, 'maxTimes', 'At most (times)')}
                </FormRow>
              ) : null}
            </View>
          ))}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
            <Button label="Undo changes" variant="ghost" onPress={() => setDraft(data.rules)} />
            <Button label={busy ? 'Saving…' : 'Save'} disabled={busy} onPress={() => void submit()} />
          </View>
        </Card>
      </Section>
    </View>
  );
}

// ---------------------------------------------------------------- Delivery history: the server's log

const STATUS_FILTERS = ['All', 'Sent', 'Failed', 'Skipped'] as const;
const CHANNEL_FILTERS = ['All', 'WhatsApp', 'SMS'] as const;

export function DeliveryLogSection() {
  const { notifications } = useApp();
  const { cols } = useResponsive();
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [status, setStatus] = useState<(typeof STATUS_FILTERS)[number]>('All');
  const [channel, setChannel] = useState<(typeof CHANNEL_FILTERS)[number]>('All');
  useEffect(() => {
    api<Delivery[]>('/admin/messages/deliveries')
      .then(setRows)
      .catch(() => setRows([]));
  }, [notifications.length]);
  const all = rows ?? [];
  const filtered = useMemo(() => all.filter((d) => (status === 'All' || d.status === status) && (channel === 'All' || d.channel === channel)), [all, status, channel]);
  const list = useListControls(filtered, { search: (d) => `${d.recipient} ${d.label} ${d.preview} ${d.ref ?? ''} ${d.reason ?? ''}`, pageSize: 12 });
  const columns: Column<Delivery>[] = [
    { key: 'time', label: 'When', minWidth: 150, value: (d) => d.time },
    { key: 'channel', label: 'Channel', minWidth: 100, render: (d) => <Badge label={d.channel} tone={d.channel === 'WhatsApp' ? 'success' : 'info'} /> },
    {
      key: 'msg',
      label: 'Message',
      flex: 2,
      minWidth: 240,
      render: (d) => (
        <View>
          <Text style={{ fontWeight: '700' }}>
            {d.label}
            {d.ref ? ` · ${d.ref}` : ''}
          </Text>
          <Text numberOfLines={2} style={{ fontSize: 12, opacity: 0.75 }}>
            {d.preview}
          </Text>
        </View>
      ),
    },
    { key: 'to', label: 'To', minWidth: 140, value: (d) => d.recipient },
    {
      key: 'status',
      label: 'Status',
      minWidth: 200,
      render: (d) => (
        <View>
          <Badge label={d.status} tone={d.status === 'Sent' ? 'success' : d.status === 'Failed' ? 'danger' : 'neutral'} icon={(c) => (d.status === 'Sent' ? <CheckCircle2 size={11} color={c} /> : <XCircle size={11} color={c} />)} />
          {d.reason ? (
            <Text numberOfLines={2} style={{ fontSize: 12, opacity: 0.75, marginTop: 4 }}>
              {d.reason}
            </Text>
          ) : null}
        </View>
      ),
    },
  ];
  return (
    <View>
      <Grid cols={cols(2, 4, 4)}>
        <StatTile label="Messages" value={all.length} hint="Latest 500" tone="primary" icon={(c) => <Send size={16} color={c} />} />
        <StatTile label="Sent" value={all.filter((d) => d.status === 'Sent').length} tone="success" icon={(c) => <CheckCircle2 size={16} color={c} />} />
        <StatTile label="Failed" value={all.filter((d) => d.status === 'Failed').length} tone="danger" icon={(c) => <XCircle size={16} color={c} />} />
        <StatTile label="Skipped" value={all.filter((d) => d.status === 'Skipped').length} hint="No phone number" tone="neutral" icon={(c) => <XCircle size={16} color={c} />} />
      </Grid>
      <Section title="Delivery history" subtitle="Every WhatsApp and SMS KeyGo tried to send, with the reason when it failed. App notifications are in the Notification center.">
        <ListToolbar
          controls={list}
          placeholder="Search number, message or booking"
          filters={
            <View style={{ gap: 8 }}>
              <ChipGroup options={STATUS_FILTERS} value={status} onChange={setStatus} />
              <ChipGroup options={CHANNEL_FILTERS} value={channel} onChange={setChannel} />
            </View>
          }
        />
        <DataTable columns={columns} rows={list.pageRows} rowKey={(d) => d.id} empty={<EmptyState title={rows === null ? 'Loading…' : 'No messages yet'} message="WhatsApp and SMS messages appear here as KeyGo sends them." compact />} />
        <Pager controls={list} />
      </Section>
    </View>
  );
}

// ---------------------------------------------------------------- SMS setup card

export function SmsSetupCard() {
  const { data } = useMessageSettings();
  const configured = !!data?.status.sms.configured;
  return (
    <Section title="SMS (MSG91)" subtitle="Indian SMS rules (DLT) need a registered sender name and approved message templates">
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <MessageSquare size={18} />
          <Text style={{ fontWeight: '700', flex: 1 }}>MSG91</Text>
          <Badge label={data ? (configured ? 'Set up' : 'Not set up') : '…'} tone={configured ? 'success' : 'warning'} />
        </View>
        <Text style={{ marginBottom: 6 }}>To switch SMS on:</Text>
        <Text style={{ fontSize: 13, lineHeight: 20, opacity: 0.85 }}>
          1. Register KeyGo on a DLT portal (for example Jio or Airtel) with your sender name and message templates.{'\n'}
          2. Create an MSG91 account and add the approved templates there; each gets a template ID.{'\n'}
          3. Put the MSG91 auth key in the server&apos;s settings file on the VPS (MSG91_AUTH_KEY) and restart the API. Never share the key in chat.{'\n'}
          4. In Templates, switch SMS on for a message and paste its template ID, then send a test.
        </Text>
      </Card>
    </Section>
  );
}
