import React, { useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  CheckCircle2,
  IdCard,
  Paperclip,
  ShieldCheck,
} from "lucide-react-native";
import { api } from "../../lib/api";
import {
  boxShadow,
  useThemeColors,
  useThemedStyles,
  type ThemeColors,
} from "../../theme";

/**
 * After the form is sent (and when the link is opened again): thanks. Send request needs the documents, so normally
 * they are already in and the page just says so. Only an older request that is still missing a required document
 * shows the button to KeyGo's upload page (each tap makes a fresh 30-minute page).
 */
export function RequestSent({
  token,
  name,
  phone,
  docsMissing = false,
}: {
  token: string;
  name?: string;
  phone?: string;
  docsMissing?: boolean;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const first = (name ?? "").split(/\s+/)[0];

  const open = async () => {
    setBusy(true);
    setProblem("");
    try {
      const { url } = await api<{ url: string }>(
        `/public/booking-forms/${encodeURIComponent(token)}/upload-link`,
        { method: "POST", auth: false },
      );
      if (Platform.OS === "web") window.location.assign(url);
      else await Linking.openURL(url);
    } catch (e) {
      setProblem((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.tick}>
        <CheckCircle2 size={40} color={colors.success} />
      </View>
      <Text style={styles.title}>Request sent</Text>
      <Text style={styles.text}>
        Thank you{first ? `, ${first}` : ""}! KeyGo will check your request and
        contact you on WhatsApp{phone ? ` (${phone})` : ""}. Your booking is
        confirmed only after KeyGo confirms it.
      </Text>

      {docsMissing ? (
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <View style={styles.cardIcon}>
              <IdCard size={20} color={colors.primaryText} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>Last step: your documents</Text>
              <Text style={styles.cardText}>
                Upload your Aadhaar or ID card, driving licence and a selfie.
                KeyGo needs them before your pickup.
              </Text>
            </View>
          </View>
          {problem ? <Text style={styles.problem}>{problem}</Text> : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => void open()}
            disabled={busy}
            style={({ pressed }) => [
              styles.button,
              (busy || pressed) && { opacity: 0.8 },
            ]}
          >
            {busy ? (
              <ActivityIndicator color={colors.onHighlight} />
            ) : (
              <Paperclip size={18} color={colors.onHighlight} />
            )}
            <Text style={styles.buttonText}>
              {busy ? "Opening…" : "Upload attachments"}
            </Text>
          </Pressable>
          <View style={styles.safe}>
            <ShieldCheck size={14} color={colors.success} />
            <Text style={styles.safeText}>
              The upload page is open for 30 minutes. Closed it? Open this link
              again to upload more.
            </Text>
          </View>
        </View>
      ) : (
        <View style={styles.done}>
          <ShieldCheck size={16} color={colors.success} />
          <Text style={styles.doneText}>
            Your documents and signature are received. Nothing more to do now.
          </Text>
        </View>
      )}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: { alignItems: "center", gap: 10, padding: 24, paddingTop: 32 },
    tick: {
      width: 72,
      height: 72,
      borderRadius: 36,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.successGlow,
    },
    title: { color: colors.txt, fontSize: 22, fontWeight: "800", marginTop: 4 },
    text: {
      color: colors.muted,
      fontSize: 15,
      lineHeight: 22,
      textAlign: "center",
    },
    card: {
      alignSelf: "stretch",
      marginTop: 14,
      backgroundColor: colors.card,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.line,
      padding: 16,
      gap: 12,
      ...boxShadow(colors.shadow, { y: 4, blur: 14, opacity: 0.08 }),
    },
    cardHead: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
    cardIcon: {
      width: 40,
      height: 40,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.primarySoft,
    },
    cardTitle: { color: colors.txt, fontSize: 16, fontWeight: "800" },
    cardText: {
      color: colors.muted,
      fontSize: 13.5,
      lineHeight: 19,
      marginTop: 2,
    },
    problem: { color: colors.danger, fontSize: 13 },
    button: {
      flexDirection: "row",
      gap: 8,
      height: 52,
      borderRadius: 26,
      backgroundColor: colors.highlight,
      alignItems: "center",
      justifyContent: "center",
    },
    buttonText: { color: colors.onHighlight, fontSize: 16, fontWeight: "800" },
    done: {
      flexDirection: "row",
      gap: 8,
      alignItems: "center",
      marginTop: 10,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderRadius: 14,
      backgroundColor: colors.successGlow,
    },
    doneText: {
      flexShrink: 1,
      color: colors.txt,
      fontSize: 13.5,
      lineHeight: 19,
      fontWeight: "600",
    },
    safe: { flexDirection: "row", gap: 6, alignItems: "flex-start" },
    safeText: { flex: 1, color: colors.muted, fontSize: 12.5, lineHeight: 17 },
  });
