import React, { ReactNode, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { ArrowUpDown, Check, ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { useThemeColors, useThemedStyles, withAlpha, type ThemeColors } from '../../theme';

export type ActiveFilter = { key: string; label: string; onClear: () => void };

/** Compact list toolbar: search, a Filters button that opens a panel, a Sort menu and removable filter pills. */
export function FilterBar<S extends string>({
  query,
  onQuery,
  placeholder,
  active,
  onClearAll,
  sortOptions,
  sort,
  onSort,
  panel,
}: {
  query: string;
  onQuery: (q: string) => void;
  placeholder: string;
  active: ActiveFilter[];
  onClearAll: () => void;
  sortOptions: readonly S[];
  sort: S;
  onSort: (s: S) => void;
  /** Filter controls shown when the Filters button is pressed. */
  panel: ReactNode;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [panelOpen, setPanelOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <View style={[styles.search, (panelOpen || active.length > 0) && { borderColor: colors.primaryBorder }]}>
          <Search size={16} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={onQuery}
            placeholder={placeholder}
            placeholderTextColor={colors.muted}
            style={styles.searchInput}
            accessibilityLabel={placeholder}
            returnKeyType="search"
          />
          {query ? (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onQuery('')} hitSlop={6}>
              <X size={15} color={colors.muted} />
            </TouchableOpacity>
          ) : null}
          <View style={styles.searchDivider} />
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Filters, ${active.length} active`}
            style={[styles.inlineFilterBtn, (panelOpen || active.length > 0) && { backgroundColor: colors.primarySoft }]}
            onPress={() => {
              setSortOpen(false);
              setPanelOpen((o) => !o);
            }}>
            <SlidersHorizontal size={16} color={panelOpen || active.length > 0 ? colors.primaryText : colors.txt} />
            {active.length ? (
              <View style={styles.countBadge}>
                <Text style={styles.countText}>{active.length}</Text>
              </View>
            ) : null}
          </TouchableOpacity>
        </View>

        <View style={{ zIndex: 30 }}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Sort: ${sort}`}
            style={styles.sortBtn}
            onPress={() => {
              setPanelOpen(false);
              setSortOpen((o) => !o);
            }}>
            <ArrowUpDown size={15} color={colors.muted} />
            <Text style={styles.sortText} numberOfLines={1}>
              {sort}
            </Text>
            <ChevronDown size={15} color={colors.muted} />
          </TouchableOpacity>
          {sortOpen ? (
            <View style={styles.sortMenu}>
              {sortOptions.map((o) => (
                <Pressable
                  key={o}
                  accessibilityRole="button"
                  style={(state) => [styles.sortItem, ((state as { hovered?: boolean }).hovered || o === sort) && { backgroundColor: colors.primarySoft }]}
                  onPress={() => {
                    onSort(o);
                    setSortOpen(false);
                  }}>
                  <Text style={[styles.sortItemText, o === sort && { color: colors.primaryText, fontWeight: '700' }]}>{o}</Text>
                  {o === sort ? <Check size={15} color={colors.primaryText} /> : null}
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      </View>

      {panelOpen ? (
        <View style={styles.panel}>
          {panel}
          <View style={styles.panelFoot}>
            <TouchableOpacity accessibilityRole="button" onPress={onClearAll}>
              <Text style={styles.clearAll}>Clear all</Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" style={styles.doneBtn} onPress={() => setPanelOpen(false)}>
              <Text style={styles.doneText}>Done</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {active.length ? (
        <View style={styles.pills}>
          {active.map((f) => (
            <TouchableOpacity key={f.key} accessibilityRole="button" accessibilityLabel={`Remove ${f.label}`} style={styles.pill} onPress={f.onClear}>
              <Text style={styles.pillText}>{f.label}</Text>
              <X size={13} color={colors.primaryText} strokeWidth={2.6} />
            </TouchableOpacity>
          ))}
          <TouchableOpacity accessibilityRole="button" onPress={onClearAll} style={{ paddingHorizontal: 6, paddingVertical: 6 }}>
            <Text style={styles.clearAll}>Clear all</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

/** One labelled group of single-choice options inside the filter panel. */
export function FilterOptions<T extends string>({ label, options, value, onChange }: { label: string; options: readonly T[]; value: T; onChange: (v: T) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={styles.groupLabel}>{label}</Text>
      <View style={styles.optRow}>
        {options.map((o) => {
          const on = o === value;
          return (
            <TouchableOpacity key={o} accessibilityRole="button" style={[styles.opt, on && { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]} onPress={() => onChange(o)}>
              <Text style={[styles.optText, on && { color: colors.primaryText, fontWeight: '700' }]}>{o}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: { zIndex: 20 },
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
    search: {
      flexGrow: 1,
      flexBasis: 260,
      height: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingLeft: 14,
      paddingRight: 6,
      borderRadius: 11,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.lineStrong,
    },
    searchInput: { flex: 1, minWidth: 0, height: '100%', color: colors.txt, fontSize: 14 },
    searchDivider: { width: 1, height: 22, backgroundColor: colors.line },
    inlineFilterBtn: {
      height: 32,
      minWidth: 34,
      paddingHorizontal: 9,
      borderRadius: 8,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    countBadge: { minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    countText: { color: colors.onPrimary, fontSize: 11, fontWeight: '700' },
    sortBtn: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 14, borderRadius: 11, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.lineStrong },
    sortText: { color: colors.txt, fontSize: 13.5, fontWeight: '600' },
    sortMenu: {
      position: 'absolute',
      top: 50,
      right: 0,
      minWidth: 196,
      padding: 6,
      borderRadius: 12,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.line,
      boxShadow: `0px 14px 30px ${withAlpha(colors.shadow, 0.14)}`,
    } as never,
    sortItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8.5, paddingHorizontal: 10, borderRadius: 8 },
    sortItemText: { color: colors.txt, fontSize: 13.5 },
    panel: { marginTop: 10, padding: 16, borderRadius: 14, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
    panelFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.line },
    doneBtn: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 9, backgroundColor: colors.primary },
    doneText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
    groupLabel: { color: colors.muted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
    optRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    opt: { paddingHorizontal: 12, paddingVertical: 6.5, borderRadius: 999, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
    optText: { color: colors.muted, fontSize: 12.5, fontWeight: '600' },
    pills: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 },
    pill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.primaryBorder },
    pillText: { color: colors.primaryText, fontSize: 12.5, fontWeight: '600' },
    clearAll: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  });
