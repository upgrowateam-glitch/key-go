import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CircleAlert } from 'lucide-react-native';
import { KeyGoLogo } from '../../components/ui/KeyGoLogo';
import { RequestChat, type FormInfo } from '../../components/request/RequestChat';
import { api } from '../../lib/api';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

/**
 * The booking form KeyGo sends a customer as a link (no app or sign-in needed). The link works for 7 days and can be
 * sent once; KeyGo staff then accept or decline the request.
 */
export default function BookingRequestPage() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const { token } = useLocalSearchParams<{ token: string }>();
  const [info, setInfo] = useState<FormInfo | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    api<FormInfo>(`/public/booking-forms/${encodeURIComponent(token)}`, { auth: false }).then(setInfo, (e: Error) => setError(e.message));
  }, [token]);

  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      <View style={styles.frame}>
        <View style={styles.header}>
          <KeyGoLogo size={34} showText textColor={colors.txt} />
          <Text style={styles.title}>Book a car</Text>
          <Text style={styles.subtitle}>Answer a few quick questions. Tap an answer or type your own.</Text>
        </View>
        {error ? (
          <View style={styles.center}>
            <CircleAlert size={36} color={colors.danger} />
            <Text style={styles.errorTitle}>Link not available</Text>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : !info ? (
          <ActivityIndicator color={colors.primary} style={{ marginTop: 60 }} />
        ) : (
          <RequestChat token={token!} info={info} />
        )}
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.bg },
    frame: { flex: 1, width: '100%', maxWidth: 620, alignSelf: 'center' },
    header: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12, gap: 4 },
    title: { color: colors.txt, fontSize: 24, fontWeight: '800', marginTop: 10 },
    subtitle: { color: colors.muted, fontSize: 14 },
    center: { alignItems: 'center', gap: 10, padding: 28 },
    errorTitle: { color: colors.txt, fontSize: 18, fontWeight: '800' },
    errorText: { color: colors.muted, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  });
