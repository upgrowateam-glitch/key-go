import { useRouter } from '@/shims/expo-router';
import { Ban, CalendarCheck, Car, CheckCircle2, Copy, Download, FileText, Link2, MapPin, MessageCircle, PenLine, Plus, QrCode, RefreshCw, Share2, X } from 'lucide-react-native';
import Svg, { Path } from 'react-native-svg';
import QRCode from 'qrcode';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, ChipGroup, ConfirmDialog, EmptyState, Field, FormSheet, PhoneField, type Tone } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { API_URL } from '../../lib/api';
import { formatDate, formatINR } from '../../lib/format';
import { joinPhone, splitPhone } from '../../lib/phone';
import { qrCardPng, shareOrDownload } from './qrCard';
import { acceptForm, sendFormOnWhatsApp, cancelForm, carsForForm, createForm, declineForm, formSignature, listForms, type BookingForm, type FormSignatureFull, type FormStatus, type FreeCar } from '../../services/bookingForms';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

const FILTERS = ['Waiting for you', 'Sent links', 'Done', 'All'] as const;
type Filter = (typeof FILTERS)[number];
const IN_FILTER: Record<Filter, (s: FormStatus) => boolean> = {
  'Waiting for you': (s) => s === 'Submitted',
  'Sent links': (s) => s === 'Open' || s === 'Documents',
  Done: (s) => s === 'Accepted' || s === 'Declined' || s === 'Cancelled' || s === 'Expired',
  All: () => true,
};
const STATUS_LABEL: Record<FormStatus, string> = {
  Open: 'Waiting for customer',
  Documents: 'Adding documents',
  Submitted: 'New request',
  Accepted: 'Accepted',
  Declined: 'Declined',
  Cancelled: 'Link cancelled',
  Expired: 'Link expired',
};
const STATUS_TONE: Record<FormStatus, Tone> = { Open: 'info', Documents: 'violet', Submitted: 'warning', Accepted: 'success', Declined: 'danger', Cancelled: 'neutral', Expired: 'neutral' };

/** "Fri 11 Dec, 2:14 pm" in India time. */
const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const first = (name?: string) => (name ?? '').trim().split(/\s+/)[0] || 'there';
const waLink = (phone: string | undefined, text: string) => `https://wa.me/${(phone ?? '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
const formName = (f: BookingForm) => f.answers?.name || f.prefill?.name || 'Customer not named yet';
/** "+91 98765 43210" style, for reading. */
const showPhone = (p?: string) => {
  if (!p) return '';
  const s = splitPhone(p);
  return joinPhone(s.country, s.national);
};
const formPhone = (f: BookingForm) => showPhone(f.answers?.phone || f.prefill?.phone);
/**
 * A sheet that is added to the page already open does not show (react-native-web Modal), so the sheets below mount
 * closed and open a moment later.
 */
function useOpenAfterMount() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(t);
  }, []);
  return open;
}

const inviteText = (f: BookingForm) =>
  [
    `Hi ${first(formName(f) === 'Customer not named yet' ? '' : formName(f))} 👋`,
    '',
    '*Book your KeyGo car* 🚗',
    'Answer a few quick questions, choose a car that is free on your dates and add your documents. We confirm on WhatsApp.',
    '',
    `👉 ${f.url}`,
    '',
    '_The link is only for you and works for 7 days._',
    '— Team KeyGo',
  ].join('\n');

/**
 * Booking form links: staff make a link for one customer and send it; the customer answers a short chat (no app or
 * sign-in) and chooses a free car; staff then accept (a quotation is made, the customer added if new) or decline.
 */
export function BookingFormsTab() {
  const styles = useThemedStyles(makeStyles);
  const { showToast } = useApp();
  const [forms, setForms] = useState<BookingForm[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState<Filter>('Waiting for you');
  const [creating, setCreating] = useState(false);
  const [sharing, setSharing] = useState<BookingForm | null>(null);
  const [accepting, setAccepting] = useState<BookingForm | null>(null);
  const [declining, setDeclining] = useState<BookingForm | null>(null);
  const [cancelling, setCancelling] = useState<BookingForm | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setForms(await listForms());
      setLoadError('');
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load the booking forms.');
    }
  }, []);

  useEffect(() => {
    // first load, then every minute so new requests appear without pressing Refresh
    const first = setTimeout(load, 0);
    const timer = setInterval(load, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  const replace = (f: BookingForm) => setForms((all) => (all ?? []).map((x) => (x.id === f.id ? f : x)));
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((k) => [k, (forms ?? []).filter((f) => IN_FILTER[k](f.status)).length])) as Record<Filter, number>, [forms]);
  const shown = useMemo(
    () =>
      (forms ?? [])
        .filter((f) => IN_FILTER[filter](f.status))
        .sort((a, b) => (b.submittedAt ?? b.answeredAt ?? b.createdAt).localeCompare(a.submittedAt ?? a.answeredAt ?? a.createdAt)),
    [forms, filter],
  );

  const cancel = async () => {
    if (!cancelling) return;
    setBusy(true);
    try {
      replace(await cancelForm(cancelling.id));
      showToast('Link cancelled. It no longer opens.');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not cancel the link.');
    }
    setBusy(false);
    setCancelling(null);
  };

  return (
    <View style={{ gap: 14 }}>
      <Card>
        <Text style={styles.lead}>Send a customer a link instead of asking them to use the app. They answer a short chat on their phone and choose a car that is free on their dates. You then accept (a quotation is made) or decline here.</Text>
        <View style={styles.actions}>
          <Button label="New form link" icon={(c) => <Plus size={16} color={c} />} onPress={() => setCreating(true)} />
          <Button label="Refresh" variant="outline" icon={(c) => <RefreshCw size={15} color={c} />} onPress={load} />
        </View>
      </Card>

      <ChipGroup options={FILTERS} value={filter} onChange={setFilter} labels={Object.fromEntries(FILTERS.map((k) => [k, `${k} (${counts[k]})`])) as Record<Filter, string>} scroll />

      {loadError ? <Text style={styles.error}>{loadError}</Text> : null}
      {forms === null && !loadError ? <ActivityIndicator /> : null}
      {forms && !shown.length ? (
        <EmptyState
          compact
          title={filter === 'Waiting for you' ? 'No new requests' : 'Nothing here'}
          message={filter === 'Waiting for you' ? 'When a customer sends their form it appears here.' : 'Press “New form link” to make a link for a customer.'}
          icon={(c) => <FileText size={22} color={c} />}
        />
      ) : null}

      {shown.map((f) => (
        <FormCard
          key={f.id}
          form={f}
          onShare={() => setSharing(f)}
          onCancel={() => setCancelling(f)}
          onAccept={() => setAccepting(f)}
          onDecline={() => setDeclining(f)}
        />
      ))}

      {creating ? (
        <NewLinkSheet
          onClose={() => setCreating(false)}
          onCreated={(f) => {
            setForms((all) => [f, ...(all ?? [])]);
            setCreating(false);
            setFilter('Sent links');
            setSharing(f);
          }}
        />
      ) : null}
      {sharing ? <ShareSheet form={sharing} onClose={() => setSharing(null)} /> : null}
      {accepting ? (
        <AcceptSheet
          form={accepting}
          onClose={() => setAccepting(null)}
          onDone={(f) => {
            replace(f);
            setAccepting(null);
          }}
        />
      ) : null}
      {declining ? (
        <DeclineSheet
          form={declining}
          onClose={() => setDeclining(null)}
          onDone={(f) => {
            replace(f);
            setDeclining(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        visible={!!cancelling}
        title="Cancel this link?"
        message={cancelling ? `The link for ${formName(cancelling)} stops working. You can make a new one later.` : ''}
        confirmLabel={busy ? 'Cancelling…' : 'Cancel link'}
        cancelLabel="Keep link"
        danger
        onConfirm={cancel}
        onCancel={() => setCancelling(null)}
      />
    </View>
  );
}

function FormCard({ form: f, onShare, onCancel, onAccept, onDecline }: { form: BookingForm; onShare: () => void; onCancel: () => void; onAccept: () => void; onDecline: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const colors = useThemeColors();
  const router = useRouter();
  const a = f.answers;
  const docs = f.docs && f.status !== 'Cancelled' && f.status !== 'Declined' ? docsLine(f.docs, colors) : null;
  const opt = (label: string, v?: string): [string, string][] => (v ? [[label, v]] : []);
  const rows: [string, string][] = a
    ? [
        ['Phone', showPhone(a.phone)],
        ...opt('Alternate phone', showPhone(a.altPhone)),
        ['Email', a.email || '—'],
        ['Date of birth', formatDate(a.dob)],
        ...opt("Father's name", a.fatherName),
        ...opt('Blood group', a.bloodGroup),
        ...opt('Category', a.category),
        ...opt('Address', a.address && `${a.address}${a.pinCode ? ` – ${a.pinCode}` : ''}`),
        ...opt('Present address', a.presentAddress && (a.presentAddress === 'Same as address' ? 'Same as address' : a.presentAddress)),
        ['Pickup', `${formatDate(a.pickupDate)}, ${a.pickupTime}`],
        ['Return', `${formatDate(a.returnDate)}, ${a.returnTime}`],
        ['Pickup place', a.pickupLocation ? `Customer's location on the map${a.pickupLocation.accuracy ? ` (about ${a.pickupLocation.accuracy} m)` : ''}` : a.branch],
        ['Car', a.vehicleName || 'Any car (KeyGo to choose)'],
        ['Driver', a.withDriver ? 'With a KeyGo driver' : 'Self-drive'],
        ['Purpose', a.purpose],
        ['Trip', a.tripReason],
        ['Driving licence', a.hasLicence === 'Yes' ? (a.dlNumber ? `${a.dlNumber}${a.dlExpiry ? ` · valid till ${formatDate(a.dlExpiry)}` : ''}` : 'Has a licence') : 'No licence yet'],
        ...opt('Care of', a.careOfName && [a.careOfName, a.careOfRelation, showPhone(a.careOfPhone)].filter(Boolean).join(' · ')),
        ...(a.notes ? ([['Notes', a.notes]] as [string, string][]) : []),
      ]
    : [];
  return (
    <Card>
      <View style={styles.cardHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.name} numberOfLines={2}>{formName(f)}</Text>
          <Text style={styles.sub}>
            {f.id}
            {formPhone(f) && !a ? ` · ${formPhone(f)}` : ''}
          </Text>
        </View>
        <Badge label={STATUS_LABEL[f.status]} tone={STATUS_TONE[f.status]} />
      </View>

      <Text style={styles.sub}>
        {f.submittedAt ? `Sent by the customer ${when(f.submittedAt)}` : f.answeredAt ? `Answers sent ${when(f.answeredAt)}` : `Link made ${when(f.createdAt)}${f.createdBy ? ` by ${f.createdBy}` : ''}`}
        {f.status === 'Open' ? ` · works until ${when(f.expiresAt)}` : ''}
      </Text>

      {rows.length ? (
        <View style={styles.answers}>
          {rows.map(([k, v]) => (
            <View key={k} style={styles.answerRow}>
              <Text style={styles.answerKey}>{k}</Text>
              <Text style={styles.answerValue}>{v}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {f.signature ? <SignatureBlock form={f} /> : null}

      {f.status === 'Accepted' ? (
        <Text style={styles.note}>
          Quotation {f.bookingId} made for {f.assignedVehicleName}
          {f.customerAdded ? ' · new customer added' : ''}
          {f.decidedBy ? ` · by ${f.decidedBy}` : ''}. Verify their documents, then confirm it in Quotes.
        </Text>
      ) : null}
      {docs ? (
        <View style={[styles.docs, { backgroundColor: docs.bg, borderColor: docs.border }]}>
          <FileText size={15} color={docs.color} />
          <Text style={[styles.docsText, { color: docs.color }]}>{docs.text}</Text>
        </View>
      ) : null}
      {f.status === 'Documents' ? <Text style={styles.note}>The customer answered the questions and is uploading their documents, but has not tapped Send request yet. You can already accept or decline.</Text> : null}
      {f.status === 'Declined' ? <Text style={styles.note}>Declined{f.decidedBy ? ` by ${f.decidedBy}` : ''}: {f.declineReason}</Text> : null}

      <View style={styles.actions}>
        {a?.pickupLocation ? (
          <Button label="Open in Google Maps" variant="outline" icon={(c) => <MapPin size={15} color={c} />} onPress={() => Linking.openURL(`https://www.google.com/maps?q=${a.pickupLocation!.lat},${a.pickupLocation!.lng}`)} />
        ) : null}
        {f.status === 'Open' ? (
          <>
            <Button label="Send link" icon={(c) => <Link2 size={15} color={c} />} onPress={onShare} />
            <Button label="Cancel link" variant="outline" icon={(c) => <Ban size={15} color={c} />} onPress={onCancel} />
          </>
        ) : null}
        {f.status === 'Submitted' || f.status === 'Documents' ? (
          <>
            <Button label="Accept" icon={(c) => <CheckCircle2 size={15} color={c} />} onPress={onAccept} />
            <Button label="Decline" variant="outline" icon={(c) => <X size={15} color={c} />} onPress={onDecline} />
            {a ? <Button label="WhatsApp" variant="ghost" icon={(c) => <MessageCircle size={15} color={c} />} onPress={() => Linking.openURL(waLink(a.phone, `Hi ${first(a.name)}, this is KeyGo about your booking request.`))} /> : null}
          </>
        ) : null}
        {f.customerId && f.status !== 'Cancelled' ? (
          <Button label="Customer & documents" variant="outline" icon={(c) => <FileText size={15} color={c} />} onPress={() => router.push(`/customers/${encodeURIComponent(f.customerId!)}` as any)} />
        ) : null}
        {f.status === 'Accepted' && f.bookingId ? (
          <Button label="Open quotation" icon={(c) => <CalendarCheck size={15} color={c} />} onPress={() => router.push(`/bookings/${encodeURIComponent(f.bookingId!)}` as any)} />
        ) : null}
        {f.status === 'Declined' && a ? (
          <Button
            label="Tell the customer on WhatsApp"
            variant="outline"
            icon={(c) => <MessageCircle size={15} color={c} />}
            onPress={() => Linking.openURL(waLink(a.phone, `Hi ${first(a.name)}, thank you for your KeyGo booking request. Sorry, we cannot take it: ${f.declineReason}`))}
          />
        ) : null}
      </View>
    </Card>
  );
}

function NewLinkSheet({ onClose, onCreated }: { onClose: () => void; onCreated: (f: BookingForm) => void }) {
  const colors = useThemeColors();
  const shown = useOpenAfterMount();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      onCreated(await createForm({ name: name.trim() || undefined, phone: phone.replace(/^\+\d+\s*$/, '').trim() || undefined }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the link.');
      setSaving(false);
    }
  };
  return (
    <FormSheet visible={shown} title="New form link" onClose={onClose} onSubmit={save} submitDisabled={saving} footer={<Button label={saving ? 'Making link…' : 'Make link'} onPress={save} disabled={saving} />}>
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 19, marginBottom: 12 }}>
        One link is for one customer. It works for 7 days and can be sent once. Name and phone are optional: they help you find the request, and the phone lets you send the link on WhatsApp.
      </Text>
      <Field label="Customer name" value={name} onChangeText={setName} placeholder="e.g. Amal Raj" />
      <PhoneField label="WhatsApp number" value={phone} onChangeText={setPhone} placeholder="98765 43210" />
      {error ? <Text style={{ color: colors.danger, fontSize: 13, marginTop: 6 }}>{error}</Text> : null}
    </FormSheet>
  );
}

function ShareSheet({ form: initial, onClose }: { form: BookingForm; onClose: () => void }) {
  const colors = useThemeColors();
  const shown = useOpenAfterMount();
  const { showToast } = useApp();
  const [form, setForm] = useState(initial);
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState('');
  const [showQr, setShowQr] = useState(false);
  const [phone, setPhone] = useState(initial.prefill?.phone ?? '');
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [waError, setWaError] = useState('');
  const [cardBusy, setCardBusy] = useState(false);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(form.url, { margin: 1, width: 480, errorCorrectionLevel: 'M', color: { dark: '#0C3B2E', light: '#FFFFFF' } })
      .then((d) => live && setQr(d))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [form.url]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(form.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  /** Sent by KeyGo's own WhatsApp number from the server: nothing opens on this computer. */
  const sendWhatsApp = async () => {
    if (sending) return;
    setSending(true);
    setWaError('');
    try {
      const res = await sendFormOnWhatsApp(form.id, phone.replace(/^\+\d+\s*$/, '').trim() || undefined);
      setForm(res.form);
      setSentTo(res.to);
      showToast(`Link sent on WhatsApp to ${res.to}.`);
    } catch (e) {
      setWaError(e instanceof Error ? e.message : 'Could not send on WhatsApp.');
    }
    setSending(false);
  };
  const card = async (share: boolean) => {
    setCardBusy(true);
    try {
      const until = new Date(form.expiresAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
      const blob = await qrCardPng(form.url, form.prefill?.name || undefined, until);
      const how = await shareOrDownload(blob, `KeyGo-booking-QR-${form.id}.png`, share);
      if (how === 'downloaded') showToast('QR card saved. Attach it in WhatsApp, or print it.');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not make the QR card.');
    }
    setCardBusy(false);
  };
  return (
    <FormSheet visible={shown} title={`Form link${form.prefill?.name ? ` for ${form.prefill.name}` : ''}`} onClose={onClose} onSubmit={onClose} footer={<Button label="Done" onPress={onClose} />}>
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 19, marginBottom: 12 }}>
        Send this link to the customer. They open it on their phone, answer a few questions and choose a free car. It works for 7 days and can be sent once. Anyone with the link can fill it, so send it only to them.
      </Text>
      <Field label="Link" value={form.url} editable={false} />
      <PhoneField label="Customer's WhatsApp number" value={phone} onChangeText={(v) => { setPhone(v); setWaError(''); setSentTo(''); }} placeholder="98765 43210" />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button
          label={sending ? 'Sending…' : sentTo ? 'Sent ✓ Send again' : 'Send on WhatsApp'}
          icon={(c) => <MessageCircle size={15} color={c} />}
          onPress={sendWhatsApp}
          disabled={sending}
        />
        <Button label={copied ? 'Copied' : 'Copy link'} variant="outline" icon={(c) => <Copy size={15} color={c} />} onPress={copy} />
        <Button label={showQr ? 'Hide QR code' : 'QR code'} variant="outline" icon={(c) => <QrCode size={15} color={c} />} onPress={() => setShowQr((v) => !v)} />
      </View>
      {sentTo ? <Text style={{ color: colors.success, fontSize: 13, marginTop: 8 }}>Sent from KeyGo&apos;s WhatsApp to {sentTo}.</Text> : null}
      {waError ? (
        <View style={{ marginTop: 8, gap: 6 }}>
          <Text style={{ color: colors.danger, fontSize: 13 }}>Not sent: {waError}</Text>
          <Button label="Open WhatsApp instead" variant="ghost" icon={(c) => <MessageCircle size={15} color={c} />} onPress={() => Linking.openURL(waLink(phone || form.prefill?.phone, inviteText(form)))} />
        </View>
      ) : null}
      {showQr && qr ? (
        <View style={{ alignItems: 'center', marginTop: 14, gap: 8 }}>
          <Image source={{ uri: qr }} style={{ width: 220, height: 220 }} accessibilityLabel="QR code of the form link" />
          <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center' }}>The customer scans this with their phone camera. Download or share it as a KeyGo card to send on WhatsApp or print.</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
            <Button label={cardBusy ? 'Making card…' : 'Share QR'} icon={(c) => <Share2 size={15} color={c} />} onPress={() => void card(true)} disabled={cardBusy} />
            <Button label="Download QR" variant="outline" icon={(c) => <Download size={15} color={c} />} onPress={() => void card(false)} disabled={cardBusy} />
          </View>
        </View>
      ) : null}
    </FormSheet>
  );
}

function AcceptSheet({ form, onClose, onDone }: { form: BookingForm; onClose: () => void; onDone: (f: BookingForm) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { showToast, refreshWorkspace } = useApp();
  const shown = useOpenAfterMount();
  const a = form.answers!;
  const [cars, setCars] = useState<FreeCar[] | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(a.vehicleId ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    carsForForm(form.id)
      .then((list) => {
        if (!live) return;
        // the customer's choice first, if it is still free
        const mine = list.find((c) => c.id === a.vehicleId);
        setCars(mine ? [mine, ...list.filter((c) => c !== mine)] : list);
        if (!mine) setPicked('');
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not load the free cars.'));
    return () => {
      live = false;
    };
  }, [form.id, a.vehicleId]);

  const takenNote = a.vehicleId && cars && !cars.some((c) => c.id === a.vehicleId) ? `${a.vehicleName} is no longer free on these dates. Choose another car.` : '';

  const accept = async () => {
    if (!picked || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await acceptForm(form.id, picked);
      showToast(`Quotation ${res.bookingId} made${res.customerAdded ? ' and customer added' : ''}.`);
      await refreshWorkspace();
      onDone(res.form);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not accept the request.');
      setSaving(false);
    }
  };

  return (
    <FormSheet
      visible={shown}
      title={`Accept ${first(a.name)}'s request`}
      onClose={onClose}
      onSubmit={accept}
      submitDisabled={!picked || saving}
      footer={<Button label={saving ? 'Making quotation…' : 'Accept and make quotation'} onPress={accept} disabled={!picked || saving} />}
    >
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 19, marginBottom: 10 }}>
        {formatDate(a.pickupDate)} {a.pickupTime} → {formatDate(a.returnDate)} {a.returnTime}
        {a.withDriver ? ' · with a driver' : ''}. Choose the car. A quotation is made (the customer is added if new); confirm it after their documents are verified.
      </Text>
      {takenNote ? <Text style={[styles.error, { marginBottom: 8 }]}>{takenNote}</Text> : null}
      {!a.vehicleId ? <Text style={[styles.note, { marginBottom: 8 }]}>The customer asked KeyGo to choose a car.</Text> : null}
      {cars === null && !error ? <ActivityIndicator /> : null}
      {cars && !cars.length ? <Text style={styles.error}>No car is free on these dates. Decline the request or suggest other dates.</Text> : null}
      <View style={{ gap: 8 }}>
        {(cars ?? []).map((c) => {
          const on = picked === c.id;
          return (
            <Pressable
              key={c.id}
              onPress={() => setPicked(c.id)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              style={[styles.carRow, on && { borderColor: colors.primary, backgroundColor: colors.primarySoft }]}
            >
              {c.photo || c.photoKey ? (
                <Image source={{ uri: c.photo ? `${API_URL}${c.photo}` : `/images/fleet/${c.photoKey}.png` }} style={styles.carPhoto} resizeMode="cover" />
              ) : (
                <View style={[styles.carPhoto, { alignItems: 'center', justifyContent: 'center' }]}>
                  <Car size={22} color={colors.muted} />
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.carName} numberOfLines={2}>
                  {c.name}
                  {c.id === a.vehicleId ? '  · customer’s choice' : ''}
                </Text>
                <Text style={styles.sub} numberOfLines={1}>{[c.type, `${c.seats} seats`, c.transmission, c.fuel].filter(Boolean).join(' · ')}</Text>
                <Text style={styles.sub}>
                  {formatINR(c.pricePerDay)}/day · quotation about {formatINR(c.estimate)} ({c.term})
                </Text>
              </View>
              <View style={[styles.radio, on && { borderColor: colors.primary }]}>{on ? <View style={[styles.radioDot, { backgroundColor: colors.primary }]} /> : null}</View>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text style={[styles.error, { marginTop: 8 }]}>{error}</Text> : null}
    </FormSheet>
  );
}

function DeclineSheet({ form, onClose, onDone }: { form: BookingForm; onClose: () => void; onDone: (f: BookingForm) => void }) {
  const colors = useThemeColors();
  const shown = useOpenAfterMount();
  const { showToast } = useApp();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const decline = async () => {
    if (saving) return;
    if (reason.trim().length < 3) {
      setError('Enter a reason for the customer.');
      return;
    }
    setSaving(true);
    try {
      onDone(await declineForm(form.id, reason.trim()));
      showToast('Request declined. Use “Tell the customer on WhatsApp” to let them know.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not decline the request.');
      setSaving(false);
    }
  };
  return (
    <FormSheet visible={shown} title={`Decline ${first(form.answers?.name)}'s request`} onClose={onClose} onSubmit={decline} footer={<Button label={saving ? 'Declining…' : 'Decline request'} variant="danger" onPress={decline} disabled={saving} />}>
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 19, marginBottom: 10 }}>The reason is kept with the request and goes into the WhatsApp message you can send the customer.</Text>
      <Field label="Reason" value={reason} onChangeText={setReason} placeholder="e.g. No car is free on those dates" multiline error={error} required />
    </FormSheet>
  );
}

/** "Android phone · Chrome", from the browser description saved with the signature. */
function deviceName(ua?: string) {
  if (!ua) return '';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : /Windows/.test(ua) ? 'Windows computer' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux computer' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, browser].filter(Boolean).join(' · ');
}

/** The customer's e-signature on the request (drawn or an uploaded picture), with who signed, when and on what device. */
function SignatureBlock({ form }: { form: BookingForm }) {
  const styles = useThemedStyles(makeStyles);
  const colors = useThemeColors();
  const [sig, setSig] = useState<FormSignatureFull | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    formSignature(form.id).then(
      (s) => live && setSig(s),
      (e: Error) => live && setError(e.message)
    );
    return () => {
      live = false;
    };
  }, [form.id]);
  const meta = form.signature!;
  const device = deviceName(sig?.device ?? meta.device);
  return (
    <View style={styles.sigWrap}>
      <View style={styles.sigHead}>
        <PenLine size={15} color={colors.primaryText} />
        <Text style={styles.sigTitle}>E-signature</Text>
        <Text style={styles.sigKind}>{meta.kind === 'image' ? 'Uploaded picture' : 'Drawn by the customer'}</Text>
      </View>
      <View style={[styles.sigBox, meta.kind === 'image' && { backgroundColor: '#FFFFFF' }]}>
        {sig?.kind === 'drawn' && sig.path && sig.width && sig.height ? (
          <Svg width="100%" height="100%" viewBox={`0 0 ${sig.width} ${sig.height}`} accessibilityLabel={`Signature of ${meta.signedBy ?? 'the customer'}`}>
            <Path d={sig.path} stroke={colors.txt} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </Svg>
        ) : sig?.kind === 'image' && sig.image ? (
          <Image source={{ uri: sig.image }} style={{ width: '100%', height: '100%' }} resizeMode="contain" accessibilityLabel={`Signature of ${meta.signedBy ?? 'the customer'}`} />
        ) : error ? (
          <Text style={styles.sigMeta}>{error}</Text>
        ) : (
          <ActivityIndicator color={colors.primaryText} />
        )}
      </View>
      <Text style={styles.sigMeta}>
        Signed by {meta.signedBy || 'the customer'}
        {meta.signedAt ? ` on ${when(meta.signedAt)}` : ''}
        {device ? ` · ${device}` : ''}
        {sig?.termsVersion ? ` · agreed to rental terms v${sig.termsVersion}` : ''}
      </Text>
    </View>
  );
}

/** How far the customer is with their documents (they upload them on KeyGo's upload page after sending the form). */
function docsLine(d: NonNullable<BookingForm['docs']>, colors: ThemeColors) {
  const tone = (c: string, bg: string) => ({ color: c, bg, border: c });
  if (d.rejected) return { text: `${d.rejected} document${d.rejected === 1 ? '' : 's'} rejected · the customer must send ${d.rejected === 1 ? 'it' : 'them'} again`, ...tone(colors.danger, colors.dangerGlow) };
  if (d.verified >= d.needed) return { text: `Documents verified (${d.verified} of ${d.needed})`, ...tone(colors.success, colors.successGlow) };
  if (d.uploaded >= d.needed) return { text: `Documents uploaded (${d.uploaded} of ${d.needed}) · open Customer & documents to verify them`, ...tone(colors.info, colors.infoGlow) };
  if (d.uploaded) return { text: `Documents: ${d.uploaded} of ${d.needed} uploaded · waiting for the rest`, ...tone(colors.warning, colors.warningGlow) };
  return { text: `Documents: none uploaded yet (${d.needed} needed)`, ...tone(colors.warning, colors.warningGlow) };
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    lead: { color: colors.muted, fontSize: 13, lineHeight: 19 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
    error: { color: colors.danger, fontSize: 13 },
    note: { color: colors.txt, fontSize: 13, lineHeight: 19, marginTop: 10 },
    docs: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
    docsText: { flex: 1, fontSize: 13, fontWeight: '700' },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 4 },
    name: { color: colors.txt, fontSize: 16, fontWeight: '700' },
    sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    sigWrap: { marginTop: 10, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 10, gap: 8 },
    sigHead: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    sigTitle: { color: colors.txt, fontSize: 13.5, fontWeight: '800' },
    sigKind: { color: colors.muted, fontSize: 12.5 },
    sigBox: { height: 110, maxWidth: 420, width: '100%', borderRadius: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg, padding: 8, alignItems: 'center', justifyContent: 'center' },
    sigMeta: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
    answers: { marginTop: 10, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8, gap: 4 },
    answerRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    answerKey: { color: colors.muted, fontSize: 13, width: 112 },
    answerValue: { color: colors.txt, fontSize: 13, flex: 1, minWidth: 160 },
    carRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
    carPhoto: { width: 72, height: 44, borderRadius: 8, backgroundColor: colors.bg },
    carName: { color: colors.txt, fontSize: 14, fontWeight: '600' },
    radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
    radioDot: { width: 10, height: 10, borderRadius: 5 },
  });
