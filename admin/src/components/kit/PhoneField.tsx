import React, { useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ChevronDown, Search, X } from 'lucide-react-native';
import { SvgXml } from 'react-native-svg';
import * as FLAGS from 'country-flag-icons/string/3x2';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { COUNTRIES, joinPhone, splitPhone, type Country } from '../../lib/phone';
import { Field } from './controls';

/**
 * The country of a phone value, kept while the number is edited (so choosing Canada (+1) is not turned back into the
 * USA, or an empty number back into India). `value` is "+91 9847527321", or an old number without a code (read as +91).
 */
export function usePhoneValue(value: string, onChangeText: (v: string) => void) {
  const parsed = splitPhone(value);
  const [picked, setPicked] = useState<Country>(parsed.country);
  // the code in the value wins (a number loaded from the server); the picked country only chooses between countries
  // sharing that code, or applies while the number is still empty
  const coded = value.trim().startsWith('+');
  const country = coded && picked.dial !== parsed.country.dial ? parsed.country : picked;
  const national = value.trim() ? parsed.national : '';
  return {
    country,
    national,
    setNational: (t: string) => onChangeText(joinPhone(country, t)),
    setCountry: (c: Country) => {
      setPicked(c);
      onChangeText(joinPhone(c, national));
    },
  };
}

/** A country's flag (country-flag-icons, MIT), 3:2; nothing when the set has no flag for it. */
export function CountryFlag({ iso, height = 14 }: { iso: string; height?: number }) {
  const xml = (FLAGS as Record<string, string>)[iso];
  if (!xml) return null;
  const width = Math.round(height * 1.5);
  return (
    <View style={{ width, height, borderRadius: 2, overflow: 'hidden' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SvgXml xml={xml} width={width} height={height} />
    </View>
  );
}

/** "🇮🇳 +91 ▾" inside a phone field; opens the searchable list of every country. */
export function CountryCodeButton({ country, onChange, color, disabled }: { country: Country; onChange: (c: Country) => void; color?: string; disabled?: boolean }) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const tint = color ?? colors.txt;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Country code ${country.name} +${country.dial}. Change`}
        disabled={disabled}
        onPress={() => setOpen(true)}
        hitSlop={6}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 8, marginRight: 2, borderRightWidth: 1, borderRightColor: colors.line }}>
        <CountryFlag iso={country.iso} />
        <Text style={{ color: tint, fontSize: 14, fontWeight: '700' }}>+{country.dial}</Text>
        {disabled ? null : <ChevronDown size={14} color={tint} />}
      </Pressable>
      {open ? (
        <CountryPicker
          current={country}
          onClose={() => setOpen(false)}
          onPick={(c) => {
            setOpen(false);
            onChange(c);
          }}
        />
      ) : null}
    </>
  );
}

function CountryPicker({ current, onPick, onClose }: { current: Country; onPick: (c: Country) => void; onClose: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase().replace(/^\+/, '');
    if (!s) return COUNTRIES;
    return COUNTRIES.filter((c) => c.name.toLowerCase().includes(s) || c.dial.startsWith(s) || c.iso.toLowerCase() === s);
  }, [q]);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close country list" style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.head}>
            <Text style={styles.title}>Country code</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8}>
              <X size={18} color={colors.muted} />
            </Pressable>
          </View>
          <View style={styles.search}>
            <Search size={16} color={colors.muted} />
            <TextInput
              autoFocus
              value={q}
              onChangeText={setQ}
              placeholder="Search country or code"
              placeholderTextColor={colors.muted}
              accessibilityLabel="Search country or code"
              style={[styles.searchInput, Platform.OS === 'web' && ({ outlineStyle: 'none' } as never)]}
            />
          </View>
          <ScrollView style={{ maxHeight: 420 }} keyboardShouldPersistTaps="handled">
            {list.length ? null : <Text style={styles.empty}>No country matches “{q}”.</Text>}
            {list.map((item) => {
              const on = item.iso === current.iso;
              return (
                <Pressable key={item.iso} accessibilityRole="button" accessibilityLabel={`${item.name} +${item.dial}`} onPress={() => onPick(item)} style={[styles.row, on && { backgroundColor: colors.line }]}>
                  <View style={{ marginRight: 10 }}>
                    <CountryFlag iso={item.iso} height={16} />
                  </View>
                  <Text style={[styles.name, on && { fontWeight: '800' }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.dial}>+{item.dial}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** A phone number field with a country-code picker (+91 India by default). Hands the form "+91 9847527321". */
export function PhoneField({
  label,
  value,
  onChangeText,
  placeholder,
  hint,
  error,
  required,
  editable = true,
  style,
  returnKeyType,
  onSubmitEditing,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  editable?: boolean;
  style?: React.ComponentProps<typeof Field>['style'];
  returnKeyType?: React.ComponentProps<typeof Field>['returnKeyType'];
  onSubmitEditing?: () => void;
}) {
  const phone = usePhoneValue(value, onChangeText);
  return (
    <Field
      label={label}
      value={phone.national}
      onChangeText={phone.setNational}
      keyboardType="phone-pad"
      placeholder={placeholder ?? (phone.country.iso === 'IN' ? '98765 43210' : 'Phone number')}
      hint={hint}
      error={error}
      required={required}
      editable={editable}
      style={style}
      returnKeyType={returnKeyType}
      onSubmitEditing={onSubmitEditing}
      left={<CountryCodeButton country={phone.country} onChange={phone.setCountry} disabled={!editable} />}
    />
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'center', alignItems: 'center', padding: 16 },
    sheet: { width: '100%', maxWidth: 420, backgroundColor: colors.card, borderRadius: 18, padding: 14 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
    title: { color: colors.txt, fontSize: 16, fontWeight: '800' },
    search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.lineStrong, borderRadius: 12, paddingHorizontal: 12, marginBottom: 8 },
    searchInput: { flex: 1, color: colors.txt, fontSize: 14, paddingVertical: 10 },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, paddingHorizontal: 10, borderRadius: 10 },
    name: { flex: 1, color: colors.txt, fontSize: 14 },
    dial: { color: colors.muted, fontSize: 14, fontWeight: '700', marginLeft: 12 },
    empty: { color: colors.muted, fontSize: 13, padding: 12, textAlign: 'center' },
  });
