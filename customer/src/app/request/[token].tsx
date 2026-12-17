import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import Head from 'expo-router/head';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CircleAlert, Moon, Sun } from 'lucide-react-native';
import { KeyGoMark } from '../../components/ui/KeyGoLogo';
import { RequestChat, type FormInfo } from '../../components/request/RequestChat';
import { RequestSent } from '../../components/request/RequestSent';
import { joinPhone, splitPhone } from '../../lib/phone';
import { api } from '../../lib/api';
import { buildDarkTheme, ColorsOverride, useThemeColors, useThemedStyles, useThemeSettings, type ThemeColors } from '../../theme';

const DARK_KEY = 'keygo.form.dark';

// The light/dark choice, remembered on this phone. Pages built ahead of time start light, then switch if dark was chosen.
let chosenNow: boolean | null = null;
const darkListeners = new Set<() => void>();
const readDark = () => {
  if (chosenNow !== null) return chosenNow;
  try {
    return globalThis.localStorage?.getItem(DARK_KEY) === '1';
  } catch {
    return false;
  }
};
const watchDark = (l: () => void) => {
  darkListeners.add(l);
  return () => {
    darkListeners.delete(l);
  };
};
function setDarkChoice(dark: boolean) {
  chosenNow = dark;
  try {
    globalThis.localStorage?.setItem(DARK_KEY, dark ? '1' : '0');
  } catch {
    // storage blocked: the choice lasts for this visit
  }
  darkListeners.forEach((l) => l());
}

/**
 * The booking form KeyGo sends a customer as a link (no app or sign-in needed). The link works for 7 days and can be
 * sent once; KeyGo staff then accept or decline the request. Light by default, with a light/dark switch.
 */
export default function BookingRequestPage() {
  const { seed, colors: light } = useThemeSettings();
  const dark = useSyncExternalStore(watchDark, readDark, () => false);
  const darkColors = useMemo(() => buildDarkTheme(seed), [seed]);
  const toggle = () => setDarkChoice(!dark);

  const colors = dark ? darkColors : light;
  // the browser around the page (overscroll, Android's top bar, form controls) follows the theme too
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.body.style.backgroundColor = colors.bg;
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? colors.card : '#0C3B2E');
  }, [colors.bg, colors.card, dark]);

  return (
    <ColorsOverride colors={colors}>
      <FormPage dark={dark} onToggle={toggle} />
    </ColorsOverride>
  );
}

/**
 * Keeps the page still on phones. The page itself never scrolls (only the chat does), so iPhone Safari cannot bounce
 * or shift it. When the keyboard is open, the page is fitted to the part of the screen still visible, so the answer
 * bar sits right on top of the keyboard. The page element is moved directly (no re-render), so it never lags behind.
 */
function useStillPage(ref: React.RefObject<View | null>) {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const el = ref.current as unknown as HTMLElement | null;
    if (!el?.style) return;
    const style = document.createElement('style');
    style.textContent =
      'html,body{height:100%;overflow:hidden;overscroll-behavior:none}body{position:fixed;inset:0;width:100%}' +
      // a scrolled-to-the-end chat must not pass the swipe on to the page
      '#root *{overscroll-behavior:contain}';
    document.head.appendChild(style);
    const vv = window.visualViewport;
    let frame = 0;
    const fit = () => {
      frame = 0;
      const full = document.documentElement.clientHeight;
      // the keyboard is open (and the page is not zoomed): fit to the visible part
      const keyboard = !!vv && vv.scale < 1.05 && full - vv.height > 100;
      el.style.height = keyboard ? `${vv!.height}px` : '';
      el.style.bottom = keyboard ? 'auto' : '0px';
      el.style.transform = keyboard && vv!.offsetTop ? `translateY(${vv!.offsetTop}px)` : '';
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    fit();
    vv?.addEventListener('resize', soon);
    vv?.addEventListener('scroll', soon);
    window.addEventListener('resize', soon);
    return () => {
      cancelAnimationFrame(frame);
      vv?.removeEventListener('resize', soon);
      vv?.removeEventListener('scroll', soon);
      window.removeEventListener('resize', soon);
      style.remove();
    };
  }, [ref]);
}

function FormPage({ dark, onToggle }: { dark: boolean; onToggle: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const page = useRef<View>(null);
  useStillPage(page);
  const { token } = useLocalSearchParams<{ token: string }>();
  const [info, setInfo] = useState<FormInfo | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    api<FormInfo>(`/public/booking-forms/${encodeURIComponent(token)}`, { auth: false }).then(setInfo, (e: Error) => setError(e.message));
  }, [token]);

  return (
    <View ref={page} style={[styles.page, Platform.OS === 'web' ? styles.pinned : { flex: 1 }]}>
      <Head>
        <title>Book your car · KeyGo</title>
        {/* the WhatsApp link preview is written into this page when it is built: scripts/add-link-preview.mjs */}
      </Head>
      <View style={[styles.headerBar, { paddingTop: insets.top + 10 }]}>
        <View style={styles.header}>
          <View style={styles.avatar}>
            <KeyGoMark size={42} />
            <View style={styles.onlineDot} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.name} numberOfLines={1}>
              KeyGo <Text style={styles.nameSoft}>Assistant</Text>
            </Text>
            <Text style={styles.status} numberOfLines={1}>
              Online · book your car in a few taps
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            onPress={onToggle}
            hitSlop={6}
            style={({ pressed }) => [styles.mode, pressed && { opacity: 0.7 }]}>
            {dark ? <Sun size={19} color={colors.highlight} /> : <Moon size={18} color={colors.primaryText} />}
          </Pressable>
        </View>
      </View>
      <View style={styles.frame}>
        {error ? (
          <View style={styles.center}>
            <CircleAlert size={36} color={colors.danger} />
            <Text style={styles.errorTitle}>Link not available</Text>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : !info ? (
          <ActivityIndicator color={colors.primaryText} style={{ marginTop: 60 }} />
        ) : info.status === 'Sent' ? (
          // opened again after sending (the upload button only while a required document is missing)
          <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
            <RequestSent token={token!} docsMissing={info.docsMissing === true} name={info.name} phone={info.phone ? joinPhone(splitPhone(info.phone).country, splitPhone(info.phone).national) || info.phone : undefined} />
          </ScrollView>
        ) : (
          <RequestChat token={token!} info={info} />
        )}
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    page: { backgroundColor: colors.bg },
    // react-native-web understands position "fixed"
    pinned: { position: 'fixed' as ViewStyle['position'], top: 0, left: 0, right: 0, bottom: 0 },
    frame: { flex: 1, width: '100%', maxWidth: 620, alignSelf: 'center' },
    headerBar: { backgroundColor: colors.card, paddingBottom: 10, paddingHorizontal: 14 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 11, width: '100%', maxWidth: 592, alignSelf: 'center' },
    avatar: { width: 42, height: 42 },
    onlineDot: { position: 'absolute', right: -2, bottom: -2, width: 13, height: 13, borderRadius: 7, backgroundColor: '#2ECC71', borderWidth: 2, borderColor: colors.card },
    name: { color: colors.txt, fontSize: 17, fontWeight: '800' },
    nameSoft: { color: colors.primaryText, fontWeight: '700' },
    status: { color: colors.muted, fontSize: 12.5, marginTop: 1 },
    mode: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.line },
    center: { alignItems: 'center', gap: 10, padding: 28 },
    errorTitle: { color: colors.txt, fontSize: 18, fontWeight: '800' },
    errorText: { color: colors.muted, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  });
