import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pencil, SendHorizontal } from 'lucide-react-native';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

/** KeyGo's message, with its round "K" avatar. */
export function Bot({ children }: { children: React.ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.botRow}>
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>K</Text>
      </View>
      <View style={styles.botBubble}>{typeof children === 'string' ? <Text style={styles.botText}>{children}</Text> : children}</View>
    </View>
  );
}

/** The customer's answer; tapping it lets them change it. */
export function Me({ text, onEdit }: { text: string; onEdit?: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable accessibilityRole={onEdit ? 'button' : undefined} accessibilityLabel={onEdit ? `${text}. Change this answer` : text} onPress={onEdit} disabled={!onEdit} style={styles.meBubble}>
      <Text style={styles.meText}>{text}</Text>
      {onEdit ? <Pencil size={12} color={colors.onPrimary} style={{ opacity: 0.7 }} /> : null}
    </Pressable>
  );
}

export function Typing() {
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

/** Ready-made answers to tap. */
export function Chips({ options, onPick }: { options: { label: string; value?: string }[]; onPick: (value: string, label: string) => void }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.chips}>
      {options.map((o) => (
        <Pressable key={o.label} accessibilityRole="button" onPress={() => onPick(o.value ?? o.label, o.label)} style={styles.chip}>
          <Text style={styles.chipText}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** A typed answer with a round Send button. */
export function AnswerBox({
  value,
  onChangeText,
  onSend,
  placeholder,
  label,
  keyboardType,
  inputRef,
  multiline,
  autoCapitalize,
}: {
  value: string;
  onChangeText: (t: string) => void;
  onSend: () => void;
  placeholder: string;
  label: string;
  keyboardType?: React.ComponentProps<typeof TextInput>['keyboardType'];
  inputRef?: React.RefObject<TextInput | null>;
  multiline?: boolean;
  autoCapitalize?: React.ComponentProps<typeof TextInput>['autoCapitalize'];
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.inputRow}>
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSend}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        returnKeyType="send"
        blurOnSubmit={!multiline}
        accessibilityLabel={label}
        style={styles.input}
      />
      <Pressable accessibilityRole="button" accessibilityLabel="Send answer" onPress={onSend} disabled={!value.trim()} style={[styles.send, !value.trim() && { opacity: 0.45 }]}>
        <SendHorizontal size={18} color={colors.onPrimary} />
      </Pressable>
    </View>
  );
}

export const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    botRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, maxWidth: '90%' },
    avatar: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    avatarText: { color: colors.onPrimary, fontSize: 13, fontWeight: '800' },
    botBubble: { flexShrink: 1, backgroundColor: colors.card, borderRadius: 16, borderBottomLeftRadius: 4, paddingHorizontal: 13, paddingVertical: 10, borderWidth: 1, borderColor: colors.line },
    botText: { color: colors.txt, fontSize: 15, lineHeight: 21 },
    meBubble: { alignSelf: 'flex-end', maxWidth: '85%', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.primary, borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 13, paddingVertical: 10 },
    meText: { color: colors.onPrimary, fontSize: 15, lineHeight: 21, flexShrink: 1 },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.muted },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginLeft: 36 },
    chip: { borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.card, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
    chipText: { color: colors.primaryText, fontSize: 14, fontWeight: '700' },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 36 },
    input: { flex: 1, minHeight: 46, borderWidth: 1, borderColor: colors.line, borderRadius: 23, paddingHorizontal: 15, color: colors.txt, fontSize: 15, backgroundColor: colors.card },
    send: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  });
