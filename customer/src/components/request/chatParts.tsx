import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Animated, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pencil, SendHorizontal } from 'lucide-react-native';
import { KeyGoMark } from '../ui/KeyGoLogo';
import { boxShadow, useThemeColors, useThemedStyles, withAlpha, type ThemeColors } from '../../theme';

/** True inside the answer bar at the bottom of the chat (quick answers there scroll sideways in one row). */
export const InDock = createContext(false);

/** KeyGo's message, with the key logo as its picture. */
export function Bot({ children }: { children: React.ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.botRow}>
      <View style={styles.avatar}>
        <KeyGoMark size={28} />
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

function Dot({ delay }: { delay: number }) {
  const styles = useThemedStyles(makeStyles);
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const native = Platform.OS !== 'web';
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.timing(v, { toValue: 1, duration: 280, useNativeDriver: native }),
        Animated.timing(v, { toValue: 0, duration: 280, useNativeDriver: native }),
        Animated.delay(480 - delay),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [v, delay]);
  return <Animated.View style={[styles.dot, { opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }), transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -4] }) }] }]} />;
}

export function Typing() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.botRow} accessibilityLabel="KeyGo is typing">
      <View style={styles.avatar}>
        <KeyGoMark size={28} />
      </View>
      <View style={[styles.botBubble, { flexDirection: 'row', gap: 5, paddingVertical: 14 }]}>
        <Dot delay={0} />
        <Dot delay={160} />
        <Dot delay={320} />
      </View>
    </View>
  );
}

/** Ready-made answers to tap. In the answer bar they sit in one row that scrolls sideways. */
export function Chips({ options, onPick }: { options: { label: string; value?: string }[]; onPick: (value: string, label: string) => void }) {
  const styles = useThemedStyles(makeStyles);
  const inDock = useContext(InDock);
  const items = options.map((o) => (
    <Pressable key={o.label} accessibilityRole="button" onPress={() => onPick(o.value ?? o.label, o.label)} style={({ pressed }) => [styles.chip, pressed && styles.chipPressed]}>
      {({ pressed }) => <Text style={[styles.chipText, pressed && styles.chipTextPressed]}>{o.label}</Text>}
    </Pressable>
  ));
  if (inDock) {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.dockChipsScroll} contentContainerStyle={styles.dockChips}>
        {items}
      </ScrollView>
    );
  }
  return <View style={styles.chips}>{items}</View>;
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
  const ready = !!value.trim();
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
      <Pressable accessibilityRole="button" accessibilityLabel="Send answer" onPress={onSend} disabled={!ready} style={[styles.send, !ready && styles.sendOff]}>
        <SendHorizontal size={18} color={ready ? colors.onHighlight : colors.muted} />
      </Pressable>
    </View>
  );
}

/** A faint pattern of KeyGo keys behind the chat. */
export function ChatBackdrop() {
  const colors = useThemeColors();
  const uri = useMemo(() => {
    const key = (x: number, y: number, turn: number) =>
      `<g transform='translate(${x} ${y}) rotate(${turn} 50 50) scale(0.26)'><circle cx='33' cy='50' r='14' stroke-width='9'/><path d='M46 50H79M55 50V62' stroke-width='9'/><path d='M67 36L81 50L67 64' stroke-width='9'/></g>`;
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120' viewBox='0 0 120 120'><g fill='none' stroke='${colors.primaryText}' stroke-linecap='round' stroke-linejoin='round'>${key(6, 8, -20)}${key(64, 66, 25)}</g></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }, [colors.primaryText]);
  // the booking form is a web page; a page element repeats the picture as a background
  if (Platform.OS !== 'web') return null;
  return React.createElement('div', {
    'aria-hidden': true,
    style: { position: 'absolute', inset: 0, backgroundImage: `url("${uri}")`, backgroundRepeat: 'repeat', opacity: 0.08, pointerEvents: 'none' },
  });
}

export const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    botRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, maxWidth: '90%' },
    avatar: { width: 28, height: 28, borderRadius: 9, overflow: 'hidden' },
    botBubble: {
      flexShrink: 1,
      backgroundColor: colors.card,
      borderRadius: 18,
      borderBottomLeftRadius: 5,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderWidth: 1,
      borderColor: colors.line,
      ...boxShadow(colors.shadow, { y: 2, blur: 8, opacity: 0.07 }),
    },
    botText: { color: colors.txt, fontSize: 15, lineHeight: 21.5 },
    meBubble: {
      alignSelf: 'flex-end',
      maxWidth: '85%',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.primary,
      borderRadius: 18,
      borderBottomRightRadius: 5,
      borderWidth: 1,
      borderColor: withAlpha(colors.highlight, 0.6),
      paddingHorizontal: 14,
      paddingVertical: 10,
      ...boxShadow(colors.shadow, { y: 2, blur: 8, opacity: 0.1 }),
    },
    meText: { color: colors.onPrimary, fontSize: 15, lineHeight: 21, flexShrink: 1, fontWeight: '600' },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primaryText },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginLeft: 36 },
    dockChipsScroll: { flexGrow: 0, marginHorizontal: -12 },
    dockChips: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingVertical: 2 },
    chip: { borderWidth: 1, borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft, borderRadius: 999, paddingHorizontal: 15, paddingVertical: 9 },
    chipPressed: { backgroundColor: colors.highlight, borderColor: colors.highlight },
    chipText: { color: colors.primaryText, fontSize: 14, fontWeight: '700' },
    chipTextPressed: { color: colors.onHighlight },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    input: { flex: 1, minWidth: 0, minHeight: 48, borderWidth: 1, borderColor: colors.lineStrong, borderRadius: 24, paddingHorizontal: 16, color: colors.txt, fontSize: 15.5, backgroundColor: colors.bg },
    send: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.highlight, alignItems: 'center', justifyContent: 'center' },
    sendOff: { backgroundColor: colors.bg2 },
  });
