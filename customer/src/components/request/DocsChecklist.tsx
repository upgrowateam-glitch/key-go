import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CircleAlert, CheckCircle2, Circle, ExternalLink, Paperclip, ShieldCheck } from 'lucide-react-native';
import { api } from '../../lib/api';
import { boxShadow, useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { SignCard, type FormSignature, type FormTerms } from './SignatureSheet';

/** One document the form asks for, and whether the customer has uploaded it (from the server). */
export interface DocSlot {
  kind: string;
  label: string;
  required: boolean;
  added: boolean;
  /** Already checked by KeyGo: nothing to send. */
  checked: boolean;
  photoOnly: boolean;
  /** The Aadhaar was uploaded but KeyGo could not read its QR code: the QR side must be uploaded again. */
  qrNotRead?: boolean;
}

/** Every required document is uploaded. */
export const docsUploaded = (slots: DocSlot[] | null) => !!slots?.length && slots.every((s) => !s.required || s.added);
/** The Aadhaar QR code could not be read. */
export const aadhaarQrBad = (slots: DocSlot[] | null) => !!slots?.some((s) => s.qrNotRead);
/** Uploaded, and the Aadhaar QR code was read: the customer can sign and send. */
export const docsReady = (slots: DocSlot[] | null) => docsUploaded(slots) && !aadhaarQrBad(slots);

export const DOCS_FIRST = 'Please complete your documents upload first.';
export const QR_AGAIN = "We can't read your Aadhaar QR code. Please re-upload a clear photo of the Aadhaar side with the big QR code (or your e-Aadhaar PDF).";

/** What stops Send request on the documents side, or '' when the documents are fine. */
export const docsProblem = (slots: DocSlot[] | null) => (!docsUploaded(slots) ? DOCS_FIRST : aadhaarQrBad(slots) ? QR_AGAIN : '');
/** A documents message that is no longer true (the documents arrived, or the QR was read): it is not shown. */
export const staleDocsMessage = (slots: DocSlot[] | null, message: string) => (message.startsWith('Please complete your documents') && docsUploaded(slots)) || (message.startsWith("We can't read your Aadhaar") && !aadhaarQrBad(slots));

/**
 * Opens KeyGo's upload page (/verify) in a new tab, so the chat stays open in this one. The tab is opened straight
 * away (browsers block tabs opened later), then sent to the page once the server has made it.
 */
export async function openUploadPage(make: () => Promise<{ url: string }>): Promise<{ url: string; opened: boolean }> {
  const tab = Platform.OS === 'web' ? window.open('', '_blank') : null;
  try {
    tab?.document.write('<p style="font-family:system-ui,sans-serif;padding:24px;color:#1F2421">Opening KeyGo’s upload page…</p>');
  } catch {
    // some browsers do not allow writing to the new tab: it still opens the page below
  }
  try {
    const { url } = await make();
    if (tab) tab.location.href = url;
    else if (Platform.OS !== 'web') await Linking.openURL(url);
    return { url, opened: !!tab || Platform.OS !== 'web' };
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/**
 * The checklist refreshed from the server: when the customer comes back to this tab from the upload page, and every
 * few seconds while something is still missing.
 */
export function useDocSlots(token: string, initial: DocSlot[] | null, active: boolean) {
  const [slots, setSlots] = useState<DocSlot[] | null>(initial);
  const refresh = useCallback(() => {
    api<{ documents: DocSlot[] }>(`/public/booking-forms/${encodeURIComponent(token)}/documents`, { auth: false }).then(
      (r) => r.documents.length && setSlots(r.documents),
      () => undefined
    );
  }, [token]);
  const waiting = active && !!slots?.length && !docsReady(slots);
  useEffect(() => {
    if (!waiting || Platform.OS !== 'web') return;
    const back = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    const t = setInterval(() => document.visibilityState === 'visible' && refresh(), 5000);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      clearInterval(t);
    };
  }, [waiting, refresh]);
  return { slots, setSlots, refresh };
}

/** The documents card: what is needed (✓ when uploaded) and the button to the upload page. */
export function DocsCard({ slots, busy, problem, url, onUpload }: { slots: DocSlot[] | null; busy: boolean; problem: string; url: string; onUpload: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const needed = slots?.filter((s) => s.required) ?? [];
  const ready = docsReady(slots);
  const qrBad = docsUploaded(slots) && aadhaarQrBad(slots);
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Your documents</Text>
      {needed.length ? (
        <View style={{ gap: 7 }}>
          {needed.map((s) => {
            const bad = s.added && s.qrNotRead;
            return (
              <View key={s.kind} style={styles.row} accessibilityLabel={`${s.label}: ${bad ? 'QR code not read, upload again' : s.added ? 'uploaded' : 'not uploaded yet'}`}>
                {bad ? <CircleAlert size={18} color={colors.danger} /> : s.added ? <CheckCircle2 size={18} color={colors.success} /> : <Circle size={18} color={colors.muted} />}
                <Text style={[styles.rowText, s.added && { color: colors.txt }]}>{s.label}</Text>
                <Text style={[styles.state, { color: bad ? colors.danger : s.checked ? colors.success : s.added ? colors.primaryText : colors.muted }]}>{bad ? 'QR not read' : s.checked ? 'Checked' : s.added ? 'Uploaded' : 'Needed'}</Text>
              </View>
            );
          })}
        </View>
      ) : (
        <Text style={styles.text}>Your Aadhaar or ID card, driving licence (if you drive) and a selfie.</Text>
      )}
      {qrBad ? (
        <View style={styles.qrBox}>
          <CircleAlert size={17} color={colors.danger} />
          <Text style={styles.qrText}>{QR_AGAIN} Hold the phone close and crop close around the QR code.</Text>
        </View>
      ) : null}
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      <Pressable accessibilityRole="button" onPress={onUpload} disabled={busy} style={({ pressed }) => [ready ? styles.buttonSoft : styles.button, (busy || pressed) && { opacity: 0.8 }]}>
        {busy ? <ActivityIndicator color={ready ? colors.primaryText : colors.onPrimary} /> : <Paperclip size={17} color={ready ? colors.primaryText : colors.onPrimary} />}
        <Text style={ready ? styles.buttonSoftText : styles.buttonText}>{busy ? 'Opening…' : qrBad ? 'Re-upload Aadhaar QR side' : ready ? 'Upload more documents' : 'Upload documents'}</Text>
      </Pressable>
      {url && Platform.OS === 'web'
        ? // the new tab was blocked: a plain link the customer can tap
          React.createElement(
            'a',
            { href: url, target: '_blank', rel: 'noopener', style: { color: colors.primaryText, fontWeight: 700, fontSize: 14, display: 'flex', gap: 6, alignItems: 'center', textDecoration: 'none' } },
            React.createElement(ExternalLink, { size: 15, color: colors.primaryText }),
            'Open the upload page'
          )
        : null}
      <View style={styles.safe}>
        <ShieldCheck size={14} color={colors.success} />
        <Text style={styles.safeText}>
          {ready ? 'All documents uploaded. Now sign below, then tap Send request.' : 'The upload page opens in a new tab. Upload your documents there, then come back to this tab: the list updates by itself.'}
        </Text>
      </View>
    </View>
  );
}

/**
 * Opened again after tapping Upload documents, before sending: the answers are saved, so only the documents and
 * Send request are left.
 */
export function FinishDocs({ token, name, initial, terms, onSent }: { token: string; name: string; initial: DocSlot[]; terms?: FormTerms; onSent: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { slots } = useDocSlots(token, initial, true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [url, setUrl] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [signature, setSignature] = useState<FormSignature | null>(null);
  const [signing, setSigning] = useState(false);
  const ready = docsReady(slots);
  // once the documents arrive, "complete your documents" is no longer shown
  const sendProblem = staleDocsMessage(slots, sendError) ? '' : sendError;

  const upload = async () => {
    setBusy(true);
    setProblem('');
    try {
      const r = await openUploadPage(() => api<{ url: string }>(`/public/booking-forms/${encodeURIComponent(token)}/upload-link`, { method: 'POST', auth: false }));
      if (!r.opened) setUrl(r.url);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    setSendError('');
    const docsStop = docsProblem(slots);
    if (docsStop) return setSendError(docsStop);
    if (!signature) {
      setSendError('Please sign first: tap Sign here.');
      return setSigning(true);
    }
    setSending(true);
    try {
      await api(`/public/booking-forms/${encodeURIComponent(token)}/finish`, { method: 'POST', auth: false, body: { signature } });
      onSent();
    } catch (e) {
      setSendError((e as Error).message);
      setSending(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.finish}>
      <Text style={styles.finishTitle}>Almost done{name ? `, ${name.split(/\s+/)[0]}` : ''}!</Text>
      <Text style={styles.finishText}>Your answers are saved. Upload your documents, sign, then tap Send request.</Text>
      <DocsCard slots={slots} busy={busy} problem={problem} url={url} onUpload={() => void upload()} />
      {ready ? <SignCard name={name} terms={terms} value={signature} onChange={(s) => (setSignature(s), setSendError(''))} open={signing} onOpenChange={setSigning} /> : null}
      {sendProblem ? <Text style={styles.problem}>{sendProblem}</Text> : null}
      <Pressable accessibilityRole="button" onPress={() => void send()} disabled={sending} style={[styles.send, (!ready || !signature || sending) && styles.sendOff]}>
        {sending ? <ActivityIndicator color={colors.onHighlight} /> : <Text style={[styles.sendText, (!ready || !signature) && { color: colors.muted }]}>Send request</Text>}
      </Pressable>
    </ScrollView>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.line,
      padding: 14,
      gap: 12,
      ...boxShadow(colors.shadow, { y: 2, blur: 8, opacity: 0.07 }),
    },
    title: { color: colors.txt, fontSize: 15.5, fontWeight: '800' },
    text: { color: colors.muted, fontSize: 13.5, lineHeight: 19 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 9 },
    rowText: { flex: 1, color: colors.muted, fontSize: 14, fontWeight: '600' },
    state: { fontSize: 12.5, fontWeight: '800' },
    problem: { color: colors.danger, fontSize: 13 },
    qrBox: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', borderWidth: 1, borderColor: colors.danger, borderRadius: 12, padding: 10 },
    qrText: { flex: 1, color: colors.danger, fontSize: 13, lineHeight: 18, fontWeight: '600' },
    button: { flexDirection: 'row', gap: 8, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    buttonText: { color: colors.onPrimary, fontSize: 15, fontWeight: '800' },
    buttonSoft: { flexDirection: 'row', gap: 8, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
    buttonSoftText: { color: colors.primaryText, fontSize: 14, fontWeight: '800' },
    safe: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
    safeText: { flex: 1, color: colors.muted, fontSize: 12.5, lineHeight: 17 },
    finish: { padding: 18, gap: 12 },
    finishTitle: { color: colors.txt, fontSize: 22, fontWeight: '800', marginTop: 8 },
    finishText: { color: colors.muted, fontSize: 15, lineHeight: 21 },
    send: { height: 52, borderRadius: 26, backgroundColor: colors.highlight, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
    sendOff: { backgroundColor: colors.bg2 },
    sendText: { color: colors.onHighlight, fontSize: 16, fontWeight: '800' },
  });
