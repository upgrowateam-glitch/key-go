import React, { Children, createContext, isValidElement, ReactNode, useContext, useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { ChevronLeft, ChevronRight, FileSpreadsheet, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { Button, type Column } from '../../components/kit';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

/** Client-side paging for lists that can grow. Returns to page one whenever the row count changes. */
export function usePaged<T>(rows: T[], pageSize = 10) {
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [rows.length]);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pageCount - 1);
  return { pageRows: rows.slice(current * pageSize, (current + 1) * pageSize), page: current, pageCount, setPage, total: rows.length, pageSize };
}

export function Pager({ paged }: { paged: { page: number; pageCount: number; setPage: (p: number) => void; total: number; pageSize: number } }) {
  const styles = useThemedStyles(makeStyles);
  if (paged.total <= paged.pageSize) return null;
  const from = paged.page * paged.pageSize + 1;
  const to = Math.min(paged.total, (paged.page + 1) * paged.pageSize);
  return (
    <View style={styles.pager}>
      <Text style={styles.muted}>
        {from}–{to} of {paged.total}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label="Previous" size="sm" variant="outline" disabled={paged.page === 0} icon={(c) => <ChevronLeft size={14} color={c} />} onPress={() => paged.setPage(paged.page - 1)} />
        <Button label="Next" size="sm" variant="outline" disabled={paged.page >= paged.pageCount - 1} icon={(c) => <ChevronRight size={14} color={c} />} onPress={() => paged.setPage(paged.page + 1)} />
      </View>
    </View>
  );
}

const ToolbarContext = createContext<{ hasFilters: boolean; open: boolean; active: boolean; toggle: () => void } | null>(null);

export function SearchField({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string; label?: string }) {
  const colors = useThemeColors();
  const toolbar = useContext(ToolbarContext);
  const showBtn = Boolean(toolbar?.hasFilters);
  const highlighted = Boolean(toolbar?.open || toolbar?.active);

  return (
    <View
      style={{
        height: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingLeft: 14,
        paddingRight: showBtn ? 6 : 12,
        borderRadius: 11,
        backgroundColor: colors.card,
        borderWidth: 1,
        borderColor: highlighted ? colors.primaryBorder : colors.lineStrong,
      }}>
      <Search size={16} color={colors.muted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        accessibilityLabel={placeholder}
        returnKeyType="search"
        style={[
          { flex: 1, minWidth: 0, height: '100%', color: colors.txt, fontSize: 14 },
          Platform.OS === 'web' && ({ outlineStyle: 'none' } as never),
        ]}
      />
      {value ? (
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChange('')} hitSlop={6}>
          <X size={15} color={colors.muted} />
        </TouchableOpacity>
      ) : null}
      {showBtn && toolbar ? (
        <>
          <View style={{ width: 1, height: 22, backgroundColor: colors.line }} />
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Toggle filters"
            onPress={toolbar.toggle}
            style={{
              height: 32,
              minWidth: 34,
              paddingHorizontal: 9,
              borderRadius: 8,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              backgroundColor: highlighted ? colors.primarySoft : 'transparent',
            }}>
            <SlidersHorizontal size={16} color={highlighted ? colors.primaryText : colors.txt} />
            {toolbar.active ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primary }} /> : null}
          </TouchableOpacity>
        </>
      ) : null}
    </View>
  );
}

/** Search box with filter controls hidden behind the inline filter icon inside the search bar. */
export function ListToolbar({ search, children }: { search?: ReactNode; children?: ReactNode }) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);

  if (!search) {
    return (
      <View style={{ gap: 12, marginBottom: 12, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        {children}
      </View>
    );
  }

  const actions: ReactNode[] = [];
  const filterItems: ReactNode[] = [];
  let hasReset = false;

  Children.toArray(children).forEach((child) => {
    if (isValidElement(child) && child.type === CsvButton) {
      actions.push(child);
    } else {
      if (isValidElement<{ label?: string }>(child) && child.props?.label === 'Reset') {
        hasReset = true;
      }
      filterItems.push(child);
    }
  });

  const hasFilters = filterItems.length > 0;

  return (
    <ToolbarContext.Provider value={{ hasFilters, open, active: hasReset, toggle: () => setOpen((v) => !v) }}>
      <View style={{ marginBottom: 12 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <View style={{ flexGrow: 1, flexBasis: 240 }}>{search}</View>
          {actions}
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
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
              {filterItems}
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.line }}>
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
    </ToolbarContext.Provider>
  );
}

export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={{ gap: 6, flexShrink: 1 }}>
      <Text style={styles.filterLabel}>{label}</Text>
      {children}
    </View>
  );
}

/** Totals row aligned with DataTable column widths. */
export function TotalRow<T>({ columns, cells }: { columns: Column<T>[]; cells: Record<string, string> }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.totalRow}>
      {columns.map((c) => (
        <View
          key={c.key}
          style={{
            flex: c.flex ?? 1,
            minWidth: c.minWidth ?? 110,
            paddingHorizontal: 12,
            paddingVertical: 12,
            alignItems: c.align === 'right' ? 'flex-end' : c.align === 'center' ? 'center' : 'flex-start',
          }}>
          <Text style={styles.total}>{cells[c.key] ?? ''}</Text>
        </View>
      ))}
    </View>
  );
}

export interface CsvData {
  filename: string;
  headers: string[];
  rows: (string | number)[][];
}

const csvCell = (v: string | number) => {
  const s = String(v);
  // Leading =, +, - or @ would run as a formula when the file is opened in a spreadsheet.
  const safe = typeof v === 'string' && /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Downloads a real CSV file in the browser. Returns false where there is no browser to download into. */
export function downloadCsv({ filename, headers, rows }: CsvData) {
  if (typeof document === 'undefined') return false;
  const body = [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`﻿${body}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

export function CsvButton({ data, label = 'Export CSV' }: { data: () => CsvData; label?: string }) {
  return <Button label={label} variant="outline" size="sm" icon={(c) => <FileSpreadsheet size={16} color={c} />} onPress={() => downloadCsv(data())} />;
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pager: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      marginTop: 10,
    },
    muted: {
      color: colors.muted,
      fontSize: 12,
    },
    filterLabel: {
      color: colors.txt,
      fontSize: 12,
      fontWeight: '700',
    },
    totalRow: {
      flexDirection: 'row',
      backgroundColor: colors.bg2,
    },
    total: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '800',
    },
  });
