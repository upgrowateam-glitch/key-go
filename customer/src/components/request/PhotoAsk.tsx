import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Camera, CheckCircle2, FileUp } from 'lucide-react-native';
import { API_URL } from '../../lib/api';
import { pickFile, shrinkPhoto } from '../../lib/pickPhoto';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { Chips } from './chatParts';

/** Details read from the front of a licence or ID card, for the customer to confirm. */
export interface ReadDetails {
  aadhaarNo?: string;
  dob?: string;
  dlNumber?: string;
  dlExpiry?: string;
}

const LABELS: Record<string, string> = {
  dl_back: 'Driving licence (back)',
  id_back: 'Aadhaar / ID card (back)',
  address_proof: 'Address proof',
};

/** Sends one photo (or PDF) to the booking form; the server keeps it encrypted and reads the front of a card. */
async function sendPhoto(token: string, kind: string, file: File): Promise<{ read?: ReadDetails }> {
  const body = new FormData();
  const data = file.type === 'application/pdf' ? file : await shrinkPhoto(file);
  body.append('file', data, file.type === 'application/pdf' ? file.name : `${kind}.jpg`);
  let res: Response;
  try {
    res = await fetch(`${API_URL}/public/booking-forms/${encodeURIComponent(token)}/photos/${kind}`, { method: 'POST', body });
  } catch {
    throw new Error('Could not send the photo. Check your internet and try again.');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const m = json?.message;
    throw new Error(Array.isArray(m) ? m.join(' ') : typeof m === 'string' ? m : 'Could not send the photo. Try again.');
  }
  return json ?? {};
}

const choose = (kind: string, camera: boolean, selfie?: boolean) =>
  pickFile(selfie || camera ? 'image/*' : 'image/*,application/pdf', selfie ? 'user' : camera ? 'environment' : undefined);

/**
 * A chat answer that is a photo: "Take photo" opens the camera (the front camera for a selfie), "Choose file" a photo
 * or PDF already on the phone. For the front of a card, KeyGo reads it and passes on what it found.
 */
export function PhotoAsk({ token, kind, selfie, reading, onDone }: { token: string; kind: string; selfie?: boolean; reading?: boolean; onDone: (read: ReadDetails) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const go = async (camera: boolean) => {
    setProblem('');
    const file = await choose(kind, camera, selfie);
    if (!file) return;
    if (file.type && !file.type.startsWith('image/') && file.type !== 'application/pdf') return setProblem('Choose a photo or a PDF.');
    setBusy(true);
    try {
      const res = await sendPhoto(token, kind, file);
      onDone(res.read ?? {});
    } catch (e) {
      setProblem((e as Error).message);
      setBusy(false);
    }
  };

  if (Platform.OS !== 'web') return <Text style={styles.problem}>Open this link in your phone&apos;s browser (Chrome or Safari) to add photos.</Text>;
  if (busy) {
    return (
      <View style={styles.row}>
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.hint}>{reading ? 'Sending and reading your photo…' : 'Sending your photo…'}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.row}>
        <Pressable accessibilityRole="button" onPress={() => void go(true)} style={[styles.btn, styles.btnMain]}>
          <Camera size={16} color={colors.onPrimary} />
          <Text style={styles.btnMainText}>{selfie ? 'Take selfie' : 'Take photo'}</Text>
        </Pressable>
        {!selfie ? (
          <Pressable accessibilityRole="button" onPress={() => void go(false)} style={styles.btn}>
            <FileUp size={16} color={colors.primaryText} />
            <Text style={styles.btnText}>Choose file</Text>
          </Pressable>
        ) : null}
      </View>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
    </View>
  );
}

/** Optional papers at the end of the chat: each can be added, then "Done" (or "No, that is all"). */
export function MorePapers({ token, kinds, onDone }: { token: string; kinds: string[]; onDone: (added: string[]) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [added, setAdded] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ kind: string; text: string } | null>(null);

  const go = async (kind: string, camera: boolean) => {
    setProblem(null);
    const file = await choose(kind, camera);
    if (!file) return;
    setBusy(kind);
    try {
      await sendPhoto(token, kind, file);
      setAdded((p) => (p.includes(kind) ? p : [...p, kind]));
    } catch (e) {
      setProblem({ kind, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  if (Platform.OS !== 'web') return <Chips options={[{ label: 'No, that is all' }]} onPick={() => onDone([])} />;
  return (
    <View style={{ gap: 8 }}>
      {kinds.map((k) => (
        <View key={k} style={styles.paper}>
          <View style={[styles.row, { marginLeft: 0 }]}>
            <Text style={styles.paperTitle}>{LABELS[k] ?? k}</Text>
            {added.includes(k) ? <CheckCircle2 size={16} color={colors.success} /> : null}
          </View>
          {busy === k ? (
            <View style={[styles.row, { marginLeft: 0 }]}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.hint}>Sending…</Text>
            </View>
          ) : (
            <View style={[styles.row, { marginLeft: 0 }]}>
              <Pressable accessibilityRole="button" onPress={() => void go(k, true)} disabled={!!busy} style={[styles.btn, styles.btnMain]}>
                <Camera size={15} color={colors.onPrimary} />
                <Text style={styles.btnMainText}>{added.includes(k) ? 'Take again' : 'Take photo'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => void go(k, false)} disabled={!!busy} style={styles.btn}>
                <FileUp size={15} color={colors.primaryText} />
                <Text style={styles.btnText}>Choose file</Text>
              </Pressable>
            </View>
          )}
          {problem?.kind === k ? <Text style={[styles.problem, { marginLeft: 0 }]}>{problem.text}</Text> : null}
        </View>
      ))}
      <Chips options={[{ label: added.length ? 'Done' : 'No, that is all' }]} onPick={() => onDone(added)} />
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
    hint: { color: colors.muted, fontSize: 13 },
    problem: { color: colors.danger, fontSize: 13 },
    btn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.primary, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: colors.card },
    btnText: { color: colors.primaryText, fontSize: 14, fontWeight: '700' },
    btnMain: { backgroundColor: colors.primary },
    btnMainText: { color: colors.onPrimary, fontSize: 14, fontWeight: '700' },
    paper: { marginLeft: 36, borderWidth: 1, borderColor: colors.line, borderRadius: 14, backgroundColor: colors.card, padding: 10, gap: 8 },
    paperTitle: { color: colors.txt, fontSize: 14, fontWeight: '800' },
  });
