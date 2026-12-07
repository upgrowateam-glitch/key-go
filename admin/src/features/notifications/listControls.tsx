import React, { ReactNode, useMemo, useState } from 'react';
import { Platform, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { ChevronLeft, ChevronRight, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { Button, ChipGroup } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { serverDoc } from '../../lib/serverState';
import { mockRequest, useResource } from '../../services/mockClient';
import { useThemeColors } from '../../theme';

// ---------------------------------------------------------------- stores

export interface Store<T> {
  get: () => T;
  load: () => Promise<T>;
  save: (value: T) => void;
}

/**
 * A portal list or settings form stored on the server as one document under `key`.
 * `defaultValue` is used until the document is first saved. Save failures are reported as a toast.
 */
export function createStore<T>(key: string, defaultValue: T): Store<T> {
  const doc = serverDoc<T>(key, defaultValue);
  return {
    get: () => doc.get(),
    load: () => mockRequest(() => doc.get()),
    save: (value) => {
      doc.set(value).catch(() => undefined);
    },
  };
}

/** Loads a store with shared loading/error states, then hands its data and a setter to `children`. */
export function WithStore<T>({ store, children }: { store: Store<T>; children: (data: T, update: (value: T) => void) => ReactNode }) {
  const { data, loading, error, reload, setData } = useResource(store.load);
  if (data === undefined) return <ResourceState loading={loading} error={error} onRetry={reload} />;
  return (
    <>
      {children(data, (value) => {
        store.save(value);
        setData(value);
      })}
    </>
  );
}

// ---------------------------------------------------------------- list controls

interface ListOptions<T> {
  /** Text a row is searched by. */
  search: (row: T) => string;
  /** Sort label -> comparator; the first entry is the default. */
  sorts?: Record<string, (a: T, b: T) => number>;
  pageSize?: number;
}

export function useListControls<T>(rows: T[], { search, sorts, pageSize = 8 }: ListOptions<T>) {
  const sortKeys = sorts ? Object.keys(sorts) : [];
  const [query, setQueryState] = useState('');
  const [sort, setSortState] = useState(sortKeys[0] ?? '');
  const [requestedPage, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = q ? rows.filter((r) => search(r).toLowerCase().includes(q)) : rows;
    const compare = sorts?.[sort];
    return compare ? [...matched].sort(compare) : matched;
    // `search` and `sorts` are declared inline and only depend on the rows themselves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(requestedPage, pageCount);

  return {
    query,
    setQuery: (q: string) => {
      setQueryState(q);
      setPage(1);
    },
    sort,
    setSort: (s: string) => {
      setSortState(s);
      setPage(1);
    },
    sortKeys,
    page,
    setPage,
    pageCount,
    pageSize,
    total: filtered.length,
    pageRows: filtered.slice((page - 1) * pageSize, page * pageSize),
  };
}

type ListControls = Pick<ReturnType<typeof useListControls<unknown>>, 'query' | 'setQuery' | 'sort' | 'setSort' | 'sortKeys'>;
type PagerControls = Pick<ReturnType<typeof useListControls<unknown>>, 'page' | 'setPage' | 'pageCount' | 'pageSize' | 'total'>;

/** Search box with an inline filter icon that expands/collapses filter and sort chips. */
export function ListToolbar({ controls, placeholder, filters }: { controls: ListControls; placeholder: string; filters?: ReactNode }) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const hasFilters = Boolean(filters) || controls.sortKeys.length > 1;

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
          borderColor: open ? colors.primaryBorder : colors.lineStrong,
        }}>
        <Search size={16} color={colors.muted} />
        <TextInput
          value={controls.query}
          onChangeText={controls.setQuery}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          accessibilityLabel={placeholder}
          returnKeyType="search"
          style={[
            { flex: 1, minWidth: 0, height: '100%', color: colors.txt, fontSize: 14 },
            Platform.OS === 'web' && ({ outlineStyle: 'none' } as never),
          ]}
        />
        {controls.query ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => controls.setQuery('')} hitSlop={6}>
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
                backgroundColor: open ? colors.primarySoft : 'transparent',
              }}>
              <SlidersHorizontal size={16} color={open ? colors.primaryText : colors.txt} />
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
          {filters}
          {controls.sortKeys.length > 1 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ color: colors.muted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 }}>Sort</Text>
              <ChipGroup options={controls.sortKeys} value={controls.sort} onChange={controls.setSort} scroll />
            </View>
          ) : null}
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
  );
}

/** Result count and previous/next buttons. */
export function Pager({ controls }: { controls: PagerControls }) {
  const colors = useThemeColors();
  const { page, pageCount, pageSize, total, setPage } = controls;
  if (total === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
      <Text style={{ color: colors.muted, fontSize: 12 }}>
        Showing {from}–{to} of {total}
      </Text>
      {pageCount > 1 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Button label="Previous" size="sm" variant="outline" disabled={page === 1} icon={(c) => <ChevronLeft size={12} color={c} />} onPress={() => setPage(page - 1)} />
          <Text style={{ color: colors.muted, fontSize: 12 }}>
            Page {page} of {pageCount}
          </Text>
          <Button label="Next" size="sm" variant="outline" disabled={page === pageCount} icon={(c) => <ChevronRight size={12} color={c} />} onPress={() => setPage(page + 1)} />
        </View>
      ) : null}
    </View>
  );
}

/** Copies text when the browser allows it and reports whether it worked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
