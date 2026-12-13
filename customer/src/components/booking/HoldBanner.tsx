import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Timer } from 'lucide-react-native';
import { clockLeft } from '../../lib/holds';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

/** "Temporarily reserved – please complete your booking soon · 8:42 left" */
export function HoldBanner({ secondsLeft, carName }: { secondsLeft: number; carName: string }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const low = secondsLeft <= 120;
  return (
    <View style={[styles.banner, low && styles.bannerLow]} accessibilityRole="alert">
      <Timer size={18} color={low ? colors.danger : colors.warning} />
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>Temporarily reserved – please complete your booking soon</Text>
        <Text style={styles.sub}>
          {carName} is kept for you for these dates. {secondsLeft > 0 ? `${clockLeft(secondsLeft)} left` : 'Time is up'} · each step gives you more time.
        </Text>
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    banner: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, backgroundColor: c.warningGlow, marginBottom: 12 },
    bannerLow: { borderWidth: 1, borderColor: c.danger },
    title: { color: c.txt, fontWeight: '800', fontSize: 14 },
    sub: { color: c.muted, fontSize: 12.5, marginTop: 2 },
  });
