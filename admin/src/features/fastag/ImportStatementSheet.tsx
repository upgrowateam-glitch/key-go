import { FileUp } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Badge, Button, ChipGroup, DataTable, EmptyState, FormSheet, type Column } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { api } from '../../lib/api';
import { pickFile } from '../../lib/filePicker';
import { formatINR } from '../../lib/format';
import { useCommonStyles } from '../agreements/listTools';
import { FIELD_LABELS, guessColumns, readStatementFile, STATEMENT_FIELDS, statementRows, type ColumnMap, type StatementField, type StatementTable } from './statementFile';

interface PreviewRow {
  line: number;
  status: 'new' | 'duplicate' | 'problem' | 'skip';
  reason?: string;
  kind?: 'toll' | 'recharge';
  ref?: string;
  dateTime?: string;
  plaza?: string;
  amount?: number;
  vehicleNumber?: string;
  bookingId?: string;
  customerName?: string;
  rentalClosed?: boolean;
  companyTrip?: boolean;
}
interface Preview {
  rows: PreviewRow[];
  totals: { rows: number; newTolls: number; newRecharges: number; duplicates: number; problems: number; skipped: number };
}
interface ImportResult {
  tolls: number;
  recharges: number;
  billedToClosedRentals: number;
  duplicates: number;
  problems: number;
  skipped: number;
  failed: { line: number; reason: string }[];
}

const STATUS_LABEL: Record<PreviewRow['status'], string> = { new: 'New', duplicate: 'Already recorded', problem: 'Problem', skip: 'Skipped' };
const STATUS_TONE: Record<PreviewRow['status'], 'success' | 'neutral' | 'danger' | 'warning'> = { new: 'success', duplicate: 'neutral', problem: 'danger', skip: 'warning' };
const FILTERS = ['All', 'New', 'Already recorded', 'Problem', 'Skipped'] as const;
const NONE = '-1';
/** Columns that must be chosen before the rows can be checked. */
const NEEDED: StatementField[] = ['date'];

/**
 * Upload the FASTag statement downloaded from the bank's fleet portal (CSV or Excel). KeyGo matches each row to the
 * car (tag ID or car number) and to the rental the car was on, skips rows already recorded, and saves the rest.
 */
export function ImportStatementSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const styles = useCommonStyles();
  const { showToast } = useApp();
  const [file, setFile] = useState<{ name: string; table: StatementTable } | null>(null);
  const [map, setMap] = useState<ColumnMap | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('All');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reset = () => {
    setFile(null);
    setMap(null);
    setPreview(null);
    setFilter('All');
    setError('');
  };
  const close = () => {
    reset();
    onClose();
  };

  const choose = async () => {
    const f = await pickFile('.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (!f) return;
    setBusy(true);
    setError('');
    setPreview(null);
    try {
      const table = await readStatementFile(f);
      setFile({ name: f.name, table });
      setMap(guessColumns(table.headers));
    } catch (e) {
      setFile(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const hasAmount = map ? map.amount >= 0 || map.debit >= 0 || map.credit >= 0 : false;
  const hasCar = map ? map.tag >= 0 || map.vehicle >= 0 : false;
  const ready = !!map && NEEDED.every((f) => map[f] >= 0) && hasAmount;

  const check = async () => {
    if (!file || !map) return;
    setBusy(true);
    setError('');
    try {
      setPreview(await api<Preview>('/admin/fastag/statement/preview', { method: 'POST', body: { rows: statementRows(file.table, map) } }));
      setFilter('All');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!file || !map) return;
    setBusy(true);
    try {
      const r = await api<ImportResult>('/admin/fastag/statement/import', { method: 'POST', body: { rows: statementRows(file.table, map) } });
      const parts = [`${r.tolls} toll${r.tolls === 1 ? '' : 's'}`, `${r.recharges} recharge${r.recharges === 1 ? '' : 's'} saved`];
      if (r.billedToClosedRentals) parts.push(`${r.billedToClosedRentals} added to closed rentals' balance due`);
      if (r.duplicates) parts.push(`${r.duplicates} already recorded`);
      if (r.failed.length) parts.push(`${r.failed.length} not saved (row ${r.failed[0].line}: ${r.failed[0].reason})`);
      showToast(parts.join(' · '));
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shown = useMemo(() => (preview?.rows ?? []).filter((r) => filter === 'All' || STATUS_LABEL[r.status] === filter), [preview, filter]);
  const columns: Column<PreviewRow>[] = [
    { key: 'line', label: 'Row', minWidth: 50, flex: 0.4, value: (r) => r.line },
    { key: 'status', label: 'Status', minWidth: 130, render: (r) => <Badge label={STATUS_LABEL[r.status]} tone={STATUS_TONE[r.status]} /> },
    { key: 'kind', label: 'Type', minWidth: 80, flex: 0.6, value: (r) => (r.kind === 'recharge' ? 'Recharge' : r.kind === 'toll' ? 'Toll' : '—') },
    { key: 'when', label: 'Date & time', minWidth: 150, value: (r) => r.dateTime ?? '—' },
    { key: 'car', label: 'Car', minWidth: 120, value: (r) => r.vehicleNumber ?? '—' },
    { key: 'plaza', label: 'Plaza', minWidth: 150, flex: 1.2, value: (r) => r.plaza || '—' },
    { key: 'amount', label: 'Amount', minWidth: 90, align: 'right', value: (r) => (r.amount !== undefined ? formatINR(r.amount) : '—') },
    {
      key: 'goes',
      label: 'Goes to / reason',
      minWidth: 220,
      flex: 1.6,
      value: (r) =>
        r.reason ??
        (r.kind === 'recharge'
          ? 'FASTag balance (and a Toll expense)'
          : r.bookingId
            ? `${r.bookingId} · ${r.customerName ?? ''}${r.rentalClosed ? ' (closed: added to balance due)' : ''}`
            : 'Company trip (no rental at that time)'),
    },
  ];
  const fresh = preview ? preview.totals.newTolls + preview.totals.newRecharges : 0;

  return (
    <FormSheet
      visible={visible}
      title="Upload bank FASTag statement"
      onClose={close}
      footer={
        <>
          <Button label="Cancel" variant="outline" onPress={close} />
          {preview ? (
            <Button label={busy ? 'Saving…' : `Save ${fresh} new row${fresh === 1 ? '' : 's'}`} disabled={busy || fresh === 0} onPress={() => void save()} />
          ) : (
            <Button label={busy ? 'Checking…' : 'Check rows'} disabled={busy || !ready} onPress={() => void check()} />
          )}
        </>
      }>
      <Text style={styles.sub}>
        Download the statement from your bank&apos;s FASTag fleet portal as CSV or Excel (.xlsx). KeyGo matches each toll to the car and the rental it was on, records recharges on the balance, and
        skips anything already recorded, so the same statement can be uploaded again safely. Nothing is saved until you press Save.
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
        <Button label={file ? 'Choose another file' : 'Choose file'} variant={file ? 'outline' : 'primary'} icon={(c) => <FileUp size={14} color={c} />} disabled={busy} onPress={() => void choose()} />
        {file ? <Text style={styles.sub}>{`${file.name} · ${file.table.rows.length} rows`}</Text> : null}
      </View>
      {error ? <Text style={[styles.error, { marginTop: 10 }]}>{error}</Text> : null}

      {file && map && !preview ? (
        <View style={{ marginTop: 16 }}>
          <Text style={styles.label}>Which column is which?</Text>
          <Text style={[styles.sub, { marginBottom: 10 }]}>KeyGo has guessed from the headings. Check them, then press Check rows. You need the date, an amount (or debit/credit), and the tag ID or vehicle number.</Text>
          {STATEMENT_FIELDS.map((f) => (
            <View key={f} style={{ marginBottom: 10 }}>
              <Text style={[styles.sub, { fontWeight: '600', marginBottom: 4 }]}>{`${FIELD_LABELS[f]}${NEEDED.includes(f) ? ' *' : ''}`}</Text>
              <ChipGroup
                options={[NONE, ...file.table.headers.map((_, i) => String(i))]}
                value={String(map[f])}
                onChange={(v) => {
                  setMap({ ...map, [f]: Number(v) });
                  setPreview(null);
                }}
                labels={{ [NONE]: 'Not in file', ...Object.fromEntries(file.table.headers.map((h, i) => [String(i), `${h}${file.table.rows[0]?.[i] ? `: ${file.table.rows[0][i].slice(0, 24)}` : ''}`])) }}
                scroll
              />
            </View>
          ))}
          {!hasAmount ? <Text style={styles.error}>Choose the amount column, or the debit and credit columns.</Text> : null}
          {!hasCar ? <Text style={styles.sub}>No tag ID or vehicle number column: KeyGo will look for a car number inside the description.</Text> : null}
        </View>
      ) : null}

      {preview ? (
        <View style={{ marginTop: 16 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <Badge label={`${preview.totals.newTolls} new tolls`} tone="success" />
            <Badge label={`${preview.totals.newRecharges} new recharges`} tone="success" />
            <Badge label={`${preview.totals.duplicates} already recorded`} tone="neutral" />
            <Badge label={`${preview.totals.problems} problems`} tone={preview.totals.problems ? 'danger' : 'neutral'} />
            {preview.totals.skipped ? <Badge label={`${preview.totals.skipped} skipped`} tone="warning" /> : null}
          </View>
          <ChipGroup options={FILTERS} value={filter} onChange={setFilter} scroll />
          <View style={{ marginTop: 8 }}>
            <DataTable columns={columns} rows={shown.slice(0, 300)} rowKey={(r) => String(r.line)} empty={<EmptyState compact title="No rows" message="Nothing in this filter." />} />
            {shown.length > 300 ? <Text style={styles.sub}>{`Showing the first 300 of ${shown.length} rows.`}</Text> : null}
          </View>
          <View style={{ flexDirection: 'row', marginTop: 10 }}>
            <Button label="Change columns" size="sm" variant="ghost" onPress={() => setPreview(null)} />
          </View>
        </View>
      ) : null}
    </FormSheet>
  );
}
