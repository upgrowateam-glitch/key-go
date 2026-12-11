import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Camera, CheckCircle2, FileUp, ShieldCheck } from 'lucide-react-native';
import { api, API_URL } from '../../lib/api';
import { pickFile, shrinkPhoto } from '../../lib/pickPhoto';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { Bot } from './chatParts';

export interface DocSlot {
  kind: string;
  label: string;
  required: boolean;
  added: boolean;
  /** Already checked by KeyGo: nothing to send. */
  checked: boolean;
  photoOnly: boolean;
}

const HINTS: Record<string, string> = {
  selfie: 'Uses your front camera. Face the camera in good light, no cap or sunglasses.',
  dl_front: 'The side with your photo.',
  dl_back: '',
  id_front: 'Aadhaar or another government ID, the side with your photo.',
  id_back: 'The side with the address.',
  address_proof: 'A bill or bank statement, if your ID does not show your present address.',
};

/**
 * The last part of the booking form: the customer adds a live photo and their papers (stored encrypted with their
 * customer record, as from the app), then sends the request to KeyGo.
 */
export function DocumentsStep({ token, name, slots: initial, onDone }: { token: string; name: string; slots: DocSlot[]; onDone: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [slots, setSlots] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: string; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const first = name.split(/\s+/)[0];
  const missing = slots.filter((s) => s.required && !s.added);

  const add = async (slot: DocSlot, camera: boolean) => {
    setNote(null);
    const file = await pickFile(slot.photoOnly || camera ? 'image/*' : 'image/*,application/pdf', slot.photoOnly ? 'user' : camera ? 'environment' : undefined);
    if (!file) return;
    if (file.type && !file.type.startsWith('image/') && file.type !== 'application/pdf') return setNote({ kind: slot.kind, text: 'Choose a photo or a PDF.' });
    setBusy(slot.kind);
    try {
      const body = new FormData();
      const data = file.type === 'application/pdf' ? file : await shrinkPhoto(file);
      body.append('file', data, file.type === 'application/pdf' ? file.name : `${slot.kind}.jpg`);
      const res = await fetch(`${API_URL}/public/booking-forms/${encodeURIComponent(token)}/documents/${slot.kind}`, { method: 'POST', body });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const m = json?.message;
        throw new Error(Array.isArray(m) ? m.join(' ') : typeof m === 'string' ? m : 'Could not send the file. Try again.');
      }
      setSlots(json.documents);
    } catch (e) {
      setNote({ kind: slot.kind, text: e instanceof Error && e.message !== 'Failed to fetch' ? e.message : 'Could not send the file. Check your internet and try again.' });
    } finally {
      setBusy(null);
    }
  };

  const finish = async () => {
    setSending(true);
    setSendError('');
    try {
      await api(`/public/booking-forms/${encodeURIComponent(token)}/finish`, { method: 'POST', auth: false });
      onDone();
    } catch (e) {
      setSendError((e as Error).message);
      setSending(false);
    }
  };

  if (Platform.OS !== 'web') {
    return (
      <View style={styles.wrap}>
        <Bot>To add your documents, open this link in your phone&apos;s browser (Chrome or Safari).</Bot>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <Bot>
        Thanks{first ? `, ${first}` : ''}! Your answers are saved. Last step: add a live photo and your documents. They are stored securely and only KeyGo staff can see them.
      </Bot>
      <View style={{ gap: 10, marginLeft: 36 }}>
        {slots.map((s) => (
          <View key={s.kind} style={[styles.slot, s.added && { borderColor: colors.success }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.slotTitle}>{s.label}</Text>
              <Text style={[styles.tag, s.required ? styles.tagNeed : null]}>{s.required ? 'Required' : 'Optional'}</Text>
            </View>
            {HINTS[s.kind] ? <Text style={styles.hint}>{HINTS[s.kind]}</Text> : null}
            {s.checked ? (
              <View style={styles.doneRow}>
                <ShieldCheck size={16} color={colors.success} />
                <Text style={styles.doneText}>KeyGo already has this checked</Text>
              </View>
            ) : busy === s.kind ? (
              <View style={styles.doneRow}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.hint}>Sending…</Text>
              </View>
            ) : (
              <>
                {s.added ? (
                  <View style={styles.doneRow}>
                    <CheckCircle2 size={16} color={colors.success} />
                    <Text style={styles.doneText}>Added</Text>
                  </View>
                ) : null}
                <View style={styles.buttons}>
                  <Pressable accessibilityRole="button" onPress={() => void add(s, true)} disabled={!!busy} style={[styles.btn, styles.btnMain]}>
                    <Camera size={16} color={colors.onPrimary} />
                    <Text style={styles.btnMainText}>{s.photoOnly ? (s.added ? 'Take again' : 'Take live photo') : s.added ? 'Take again' : 'Take photo'}</Text>
                  </Pressable>
                  {!s.photoOnly ? (
                    <Pressable accessibilityRole="button" onPress={() => void add(s, false)} disabled={!!busy} style={styles.btn}>
                      <FileUp size={16} color={colors.primaryText} />
                      <Text style={styles.btnText}>Choose file</Text>
                    </Pressable>
                  ) : null}
                </View>
              </>
            )}
            {note?.kind === s.kind ? <Text style={styles.problem}>{note.text}</Text> : null}
          </View>
        ))}
      </View>
      {missing.length ? <Text style={[styles.hint, { marginLeft: 36 }]}>Still needed: {missing.map((m) => m.label).join(', ')}.</Text> : null}
      {sendError ? <Text style={[styles.problem, { marginLeft: 36 }]}>{sendError}</Text> : null}
      <Pressable accessibilityRole="button" onPress={() => void finish()} disabled={sending || !!missing.length || !!busy} style={[styles.submit, (sending || !!missing.length || !!busy) && { opacity: 0.5 }]}>
        {sending ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.submitText}>Send request to KeyGo</Text>}
      </Pressable>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: { gap: 12 },
    slot: { borderWidth: 1, borderColor: colors.line, borderRadius: 16, backgroundColor: colors.card, padding: 12, gap: 6 },
    slotTitle: { color: colors.txt, fontSize: 15, fontWeight: '800', flexShrink: 1 },
    tag: { color: colors.muted, fontSize: 11, fontWeight: '800', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: colors.bg, overflow: 'hidden' },
    tagNeed: { color: colors.primaryText, backgroundColor: colors.primarySoft },
    hint: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
    doneRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    doneText: { color: colors.success, fontSize: 13, fontWeight: '700' },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
    btn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.primary, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9 },
    btnText: { color: colors.primaryText, fontSize: 14, fontWeight: '700' },
    btnMain: { backgroundColor: colors.primary },
    btnMainText: { color: colors.onPrimary, fontSize: 14, fontWeight: '700' },
    problem: { color: colors.danger, fontSize: 13 },
    submit: { marginLeft: 36, backgroundColor: colors.primary, borderRadius: 999, minHeight: 52, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
    submitText: { color: colors.onPrimary, fontSize: 16, fontWeight: '800' },
  });
