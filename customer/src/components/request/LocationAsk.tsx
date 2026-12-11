import React, { useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { Chips } from './chatParts';

export interface PickupLocation {
  lat: number;
  lng: number;
  accuracy?: number;
}

const SHARE = '__share_location__';

/** A Google Maps link for a shared location (opens the Maps app on phones). */
export const mapsLink = (l: PickupLocation) => `https://www.google.com/maps?q=${l.lat},${l.lng}`;

/**
 * The pickup place: a KeyGo branch, the customer's own location shared from the phone (shown on a Google map to
 * check before using it), or a typed place (children: the answer box).
 */
export function LocationAsk({
  branches,
  onBranch,
  onLocation,
  children,
}: {
  branches: { label: string }[];
  onBranch: (label: string) => void;
  onLocation: (l: PickupLocation) => void;
  children: React.ReactNode;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [loc, setLoc] = useState<PickupLocation | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const share = () => {
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined;
    if (!geo) return setProblem('This browser cannot share your location. Type the place instead.');
    setBusy(true);
    setProblem('');
    geo.getCurrentPosition(
      (p) => {
        setBusy(false);
        setLoc({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
      },
      (e) => {
        setBusy(false);
        setProblem(e.code === 1 ? 'Location is blocked for this page. Allow location in your browser settings, or type the place.' : 'Could not find your location. Try again outdoors, or type the place.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  if (loc) {
    return (
      <View style={{ gap: 8 }}>
        {Platform.OS === 'web'
          ? React.createElement('iframe', {
              title: 'Your location on Google Maps',
              src: `https://maps.google.com/maps?q=${loc.lat},${loc.lng}&z=16&output=embed`,
              loading: 'lazy',
              referrerPolicy: 'no-referrer-when-downgrade',
              style: { border: 0, width: '100%', height: 170, borderRadius: 14, background: colors.bg2 },
            })
          : null}
        <View style={styles.row}>
          <MapPin size={15} color={colors.primaryText} />
          <Text style={styles.hint}>Is the pin where you want the car?{loc.accuracy ? ` (accurate to about ${Math.round(loc.accuracy)} m)` : ''}</Text>
        </View>
        <Chips
          options={[{ label: 'Use this location' }, { label: 'Try again' }, { label: 'Choose a branch instead' }]}
          onPick={(v) => (v === 'Use this location' ? onLocation(loc) : v === 'Try again' ? share() : setLoc(null))}
        />
      </View>
    );
  }
  return (
    <>
      <Chips options={[{ label: '📍 Share my location', value: SHARE }, ...branches]} onPick={(v) => (v === SHARE ? share() : onBranch(v))} />
      {busy ? (
        <View style={styles.row}>
          <ActivityIndicator color={colors.primaryText} />
          <Text style={styles.hint}>Finding your location… allow it if your phone asks.</Text>
        </View>
      ) : null}
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {children}
    </>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 },
    hint: { flex: 1, color: colors.muted, fontSize: 13 },
    problem: { color: colors.danger, fontSize: 13, paddingHorizontal: 4 },
  });
