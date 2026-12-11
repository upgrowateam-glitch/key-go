import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { MessageCircle, RotateCcw, SendHorizontal } from 'lucide-react-native';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

const ASK_WHERE = 'Where are you going, and what is the trip for?';
const ASK_DAYS = 'How many days will you be away?';
const MAX_REASON = 200;

/** "Trip to Hyderabad · 2 days" */
export const tripSummary = (reason?: string, days?: number) =>
  reason ? `${reason}${days ? ` · ${days} day${days === 1 ? '' : 's'}` : ''}` : '';

/**
 * A short chat that asks the customer about their trip before the quote: where they are going (and why), then for
 * how many days. Both answers are required; KeyGo staff see them on the booking.
 */
export function TripChat({
  reason,
  days,
  bookedDays,
  onChange,
  error,
}: {
  reason: string;
  days: number;
  /** Days between the chosen pickup and return dates, offered as a quick answer. */
  bookedDays: number;
  onChange: (answer: { tripReason: string; tripDays: number }) => void;
  /** Shown under the chat after Next is pressed with a question unanswered. */
  error?: string;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  // the chat opens when tapped (or straight away when it already has answers)
  const [open, setOpen] = useState(!!reason);
  // the question KeyGo has finished "typing"; until then the dots show
  const [shown, setShown] = useState<'where' | 'days' | null>(reason ? (days ? null : 'days') : null);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const input = useRef<TextInput>(null);
  const asking: 'where' | 'days' | null = !reason ? 'where' : !days ? 'days' : null;
  const typing = !!asking && shown !== asking;

  // KeyGo "types" for a moment before each question, then the keyboard opens for the answer
  useEffect(() => {
    if (!open || !asking) return;
    const t = setTimeout(() => {
      setShown(asking);
      setTimeout(() => input.current?.focus(), 0);
    }, 550);
    return () => clearTimeout(t);
  }, [open, asking]);

  const send = (value = text) => {
    const v = value.trim();
    if (asking === 'where') {
      if (v.length < 2) return setProblem('Type where you are going, e.g. "Trip to Hyderabad with family".');
      if (v.length > MAX_REASON) return setProblem(`Keep it under ${MAX_REASON} characters.`);
      onChange({ tripReason: v, tripDays: 0 });
    } else if (asking === 'days') {
      const n = Number(v.replace(/days?/i, '').trim());
      if (!Number.isInteger(n) || n < 1 || n > 90) return setProblem('Enter a number of days from 1 to 90.');
      onChange({ tripReason: reason, tripDays: n });
    }
    setText('');
    setProblem('');
  };

  const restart = () => {
    onChange({ tripReason: '', tripDays: 0 });
    setText('');
    setProblem('');
  };

  if (!open) {
    return (
      <View>
        <Pressable accessibilityRole="button" accessibilityLabel="Tell us about your trip" onPress={() => setOpen(true)} style={[styles.start, error ? { borderColor: colors.danger } : null]}>
          <MessageCircle size={18} color={colors.primaryText} />
          <Text style={styles.startText}>Tell us about your trip *</Text>
          <Text style={styles.startHint}>Tap to answer</Text>
        </Pressable>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    );
  }

  return (
    <View>
      <View style={[styles.chat, error && asking ? { borderColor: colors.danger } : null]} accessibilityLiveRegion="polite">
        {asking === 'where' && typing ? <Typing /> : <Bot text={ASK_WHERE} />}
        {reason ? <Me text={reason} /> : null}
        {reason ? asking === 'days' && typing ? <Typing /> : <Bot text={ASK_DAYS} /> : null}
        {days ? <Me text={`${days} day${days === 1 ? '' : 's'}`} /> : null}
        {!asking ? <Bot text={`Thanks! We have noted your trip: ${tripSummary(reason, days)}.`} /> : null}
        {!asking && bookedDays > 0 && days > bookedDays ? (
          <Text style={styles.note}>Your booking is for {bookedDays} day{bookedDays === 1 ? '' : 's'}. Change the return date if you need the car longer.</Text>
        ) : null}

        {asking === 'days' && bookedDays > 0 && !typing ? (
          <Pressable accessibilityRole="button" onPress={() => send(String(bookedDays))} style={styles.quick}>
            <Text style={styles.quickText}>
              {bookedDays} day{bookedDays === 1 ? '' : 's'} (your dates)
            </Text>
          </Pressable>
        ) : null}

        {asking ? (
          <View style={styles.inputRow}>
            <TextInput
              ref={input}
              value={text}
              onChangeText={(t) => {
                setText(asking === 'days' ? t.replace(/[^0-9]/g, '').slice(0, 2) : t.slice(0, MAX_REASON));
                setProblem('');
              }}
              onSubmitEditing={() => send()}
              placeholder={asking === 'where' ? 'e.g. Trip to Hyderabad with family' : 'Number of days'}
              placeholderTextColor={colors.muted}
              keyboardType={asking === 'days' ? 'number-pad' : 'default'}
              returnKeyType="send"
              accessibilityLabel={asking === 'where' ? ASK_WHERE : ASK_DAYS}
              style={styles.input}
            />
            <Pressable accessibilityRole="button" accessibilityLabel="Send answer" onPress={() => send()} disabled={!text.trim()} style={[styles.send, !text.trim() && { opacity: 0.45 }]}>
              <SendHorizontal size={18} color={colors.onPrimary} />
            </Pressable>
          </View>
        ) : (
          <Pressable accessibilityRole="button" onPress={restart} style={styles.change} hitSlop={6}>
            <RotateCcw size={13} color={colors.primaryText} />
            <Text style={styles.changeText}>Change answer</Text>
          </Pressable>
        )}
        {problem ? <Text style={styles.error}>{problem}</Text> : null}
      </View>
      {error && asking ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function Bot({ text }: { text: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.botRow}>
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>K</Text>
      </View>
      <View style={styles.botBubble}>
        <Text style={styles.botText}>{text}</Text>
      </View>
    </View>
  );
}

function Me({ text }: { text: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.meBubble}>
      <Text style={styles.meText}>{text}</Text>
    </View>
  );
}

function Typing() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.botRow} accessibilityLabel="KeyGo is typing">
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>K</Text>
      </View>
      <View style={[styles.botBubble, { flexDirection: 'row', gap: 4, paddingVertical: 13 }]}>
        <View style={styles.dot} />
        <View style={[styles.dot, { opacity: 0.6 }]} />
        <View style={[styles.dot, { opacity: 0.35 }]} />
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    start: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
    startText: { flex: 1, color: colors.txt, fontSize: 14.5, fontWeight: '700' },
    startHint: { color: colors.primaryText, fontSize: 12.5, fontWeight: '700' },
    chat: { gap: 8, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
    botRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, maxWidth: '88%' },
    avatar: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    avatarText: { color: colors.onPrimary, fontSize: 12, fontWeight: '800' },
    botBubble: { flexShrink: 1, backgroundColor: colors.bg, borderRadius: 14, borderBottomLeftRadius: 4, paddingHorizontal: 12, paddingVertical: 9 },
    botText: { color: colors.txt, fontSize: 14, lineHeight: 19 },
    meBubble: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: colors.primary, borderRadius: 14, borderBottomRightRadius: 4, paddingHorizontal: 12, paddingVertical: 9 },
    meText: { color: colors.onPrimary, fontSize: 14, lineHeight: 19 },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.muted },
    quick: { alignSelf: 'flex-start', marginLeft: 34, borderWidth: 1, borderColor: colors.primary, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
    quickText: { color: colors.primaryText, fontSize: 13, fontWeight: '700' },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
    input: { flex: 1, minHeight: 44, borderWidth: 1, borderColor: colors.line, borderRadius: 22, paddingHorizontal: 14, color: colors.txt, fontSize: 14.5, backgroundColor: colors.bg },
    send: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    change: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', marginTop: 2 },
    changeText: { color: colors.primaryText, fontSize: 13, fontWeight: '700' },
    note: { color: colors.muted, fontSize: 12.5, marginLeft: 34 },
    error: { color: colors.danger, fontSize: 12.5, marginTop: 6 },
  });
