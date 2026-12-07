import React, { Children, ReactNode, useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Search, SlidersHorizontal, X } from 'lucide-react-native';
import { Button } from '../../components/kit';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Parses a typed rupee or km amount; NaN when the field is empty or has no digits. */
export const parseAmount = (s: string) => (/\d/.test(s) ? parseFloat(s.replace(/[^\d.]/g, '')) : NaN);

/** Text styles shared by the operations tabs. */
export const makeCommonStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    strong: { color: colors.txt, fontSize: 13, fontWeight: '700' },
    title: { color: colors.txt, fontSize: 14, fontWeight: '700' },
    sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
    cardTitle: { color: colors.txt, fontSize: 15, fontWeight: '800' },
    chartTitle: { color: colors.txt, fontSize: 15, fontWeight: '800', marginBottom: 14 },
    kvLabel: { color: colors.muted, fontSize: 11, fontWeight: '600', marginBottom: 2 },
    label: { color: colors.txt, fontSize: 12, fontWeight: '700', marginBottom: 6 },
    link: { color: colors.primaryText, fontSize: 12, fontWeight: '700', marginTop: 2 },
    error: { color: colors.danger, fontSize: 11, fontWeight: '600', marginTop: 4 },
    body: { color: colors.txt, fontSize: 13, lineHeight: 19 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  });

export const useCommonStyles = () => useThemedStyles(makeCommonStyles);

/** Client-side pagination. The page returns to 1 whenever `resetKey` changes (search, filter or sort). */
export function usePaged<T>(rows: T[], resetKey: string, pageSize = 10) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [resetKey]);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const start = (current - 1) * pageSize;
  return { pageRows: rows.slice(start, start + pageSize), page: current, pages, setPage, start, total: rows.length, pageSize };
}

export function Pager({ paged }: { paged: Pick<ReturnType<typeof usePaged>, 'page' | 'pages' | 'setPage' | 'start' | 'total' | 'pageSize'> }) {
  const styles = useCommonStyles();
  const { page, pages, setPage, start, total, pageSize } = paged;
  if (total === 0) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
      <Text style={styles.sub}>
        Showing {start + 1}–{Math.min(start + pageSize, total)} of {total}
      </Text>
      {pages > 1 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Button label="Previous" size="sm" variant="outline" disabled={page <= 1} onPress={() => setPage(page - 1)} />
          <Text style={styles.sub}>
            Page {page} of {pages}
          </Text>
          <Button label="Next" size="sm" variant="outline" disabled={page >= pages} onPress={() => setPage(page + 1)} />
        </View>
      ) : null}
    </View>
  );
}

/** Search box with an inline filter icon that expands/collapses filter and sort options. */
export function ListToolbar({
  query,
  onQuery,
  placeholder,
  onReset,
  children,
}: {
  query: string;
  onQuery: (q: string) => void;
  placeholder: string;
  onReset?: () => void;
  children?: ReactNode;
}) {
  const colors = useThemeColors();
  const styles = useCommonStyles();
  const [open, setOpen] = useState(false);
  const hasFilters = Children.toArray(children).length > 0;
  const filtersActive = Boolean(onReset);

  return (
    <View style={{ marginBottom: 12 }}>
      <View
        style={{
          height: 44,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingLeft: 14,
          paddingRight: hasFilters ? 6 : 12,
          borderRadius: 11,
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: open || filtersActive ? colors.primaryBorder : colors.lineStrong,
        }}>
        <Search size={16} color={colors.muted} />
        <TextInput
          value={query}
          onChangeText={onQuery}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          accessibilityLabel={placeholder}
          returnKeyType="search"
          style={[
            { flex: 1, minWidth: 0, height: '100%', color: colors.txt, fontSize: 14 },
            Platform.OS === 'web' && ({ outlineStyle: 'none' } as never),
          ]}
        />
        {query ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onQuery('')} hitSlop={6}>
            <X size={15} color={colors.muted} />
          </TouchableOpacity>
        ) : null}
        {hasFilters ? (
          <>
            <View style={{ width: 1, height: 22, backgroundColor: colors.line }} />
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Toggle filters"
              onPress={() => setOpen((v) => !v)}
              style={{
                height: 32,
                minWidth: 34,
                paddingHorizontal: 9,
                borderRadius: 8,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                backgroundColor: open || filtersActive ? colors.primarySoft : 'transparent',
              }}>
              <SlidersHorizontal size={16} color={open || filtersActive ? colors.primaryText : colors.txt} />
              {filtersActive ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primary }} /> : null}
            </TouchableOpacity>
          </>
        ) : null}
      </View>

      {open && hasFilters ? (
        <View
          style={{
            marginTop: 10,
            padding: 16,
            borderRadius: 14,
            backgroundColor: colors.card,
            borderWidth: 1,
            borderColor: colors.line,
            gap: 12,
          }}>
          {children}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: onReset ? 'space-between' : 'flex-end', paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.line }}>
            {onReset ? (
              <TouchableOpacity accessibilityRole="button" onPress={onReset}>
                <Text style={[styles.sub, { marginTop: 0, fontWeight: '600' }]}>Clear all</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => setOpen(false)}
              style={{ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 9, backgroundColor: colors.primary }}>
              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>Done</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  const styles = useCommonStyles();
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

/** Saves text as a real file in the browser. */
export function downloadFile(filename: string, content: string, mime = 'text/plain') {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  downloadFile(filename, rows.map((r) => r.map(cell).join(',')).join('\n'), 'text/csv');
}
