import React, { useEffect } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { CheckCircle2, Circle, MapPin, Navigation } from 'lucide-react-native';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { branchLabel, branchMapsUrl, useContact } from '../../hooks/useContact';

/**
 * Where the customer collects the car: one of KeyGo's active branches (Settings → Branches in the admin portal), each
 * with "Open in Google Maps" for directions. With a single branch it is chosen straight away; with none, the KeyGo
 * office address is used. `value` is the text a booking keeps as its pickup location.
 */

/** Chooses the pickup for the customer when there is only one place to collect from (one branch, or the office). */
export function useAutoPickup(value: string, onChange: (location: string) => void) {
  const { contact, loading } = useContact();
  const branches = contact?.branches ?? [];
  const office = contact ? `${contact.name || 'KeyGo'} office` : '';
  const only = branches.length === 1 ? branchLabel(branches[0]) : branches.length === 0 ? office : '';
  useEffect(() => {
    if (only && value !== only) onChange(only);
  }, [only, value, onChange]);
  return { contact, loading, branches, office };
}

export function BranchList({ value, onChange }: { value: string; onChange: (location: string) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { contact, loading, branches, office } = useAutoPickup(value, onChange);

  if (loading) return <Text style={styles.note}>Loading KeyGo branches…</Text>;
  if (!branches.length) {
    return (
      <View style={[styles.row, styles.rowOn]}>
        <MapPin size={18} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text style={styles.name}>Pickup at the {office}</Text>
          {contact?.address ? <Text style={styles.addr}>{contact.address}</Text> : null}
          {contact?.address ? <MapsLink url={branchMapsUrl({ name: contact.name || 'KeyGo', address: contact.address })} /> : null}
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }} accessibilityRole="radiogroup">
      {branches.map((b) => {
        const label = branchLabel(b);
        const on = value === label;
        return (
          <Pressable
            key={b.id || b.name}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={`${label}, ${b.address}`}
            onPress={() => onChange(label)}
            style={[styles.row, on && styles.rowOn]}>
            {on ? <CheckCircle2 size={18} color={colors.primary} /> : <Circle size={18} color={colors.muted} />}
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{label}</Text>
              {b.address ? <Text style={styles.addr}>{b.address}</Text> : null}
              <MapsLink url={branchMapsUrl(b)} />
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function MapsLink({ url }: { url: string }) {
  const colors = useThemeColors();
  return (
    <Pressable accessibilityRole="link" accessibilityLabel="Open in Google Maps" onPress={() => void Linking.openURL(url)} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6, alignSelf: 'flex-start' }}>
      <Navigation size={13} color={colors.primaryText} />
      <Text style={{ color: colors.primaryText, fontSize: 12.5, fontWeight: '700' }}>Open in Google Maps</Text>
    </Pressable>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
    rowOn: { borderColor: colors.primary },
    name: { color: colors.txt, fontSize: 14.5, fontWeight: '700' },
    addr: { color: colors.muted, fontSize: 12.5, marginTop: 2, lineHeight: 17 },
    note: { color: colors.muted, fontSize: 13 },
  });
