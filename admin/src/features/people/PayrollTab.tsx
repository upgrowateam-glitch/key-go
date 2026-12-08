import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CheckCircle2, Download, IndianRupee, RotateCcw, Timer, Wallet } from 'lucide-react-native';
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Grid, Section, SegmentedControl, StatTile, type Column } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { downloadTablePdf } from '../../lib/documentsPdf';
import { formatINR, formatINRCompact } from '../../lib/format';
import { api } from '../../lib/api';
import { AttendanceRulesSection } from './AttendanceRules';
import { useThemedStyles, type ThemeColors } from '../../theme';
import { monthCaption } from '../finance/useLedger';
import { CsvButton, FilterGroup, ListToolbar, Pager, SearchField, TotalRow, usePaged } from '../finance/tableTools';

const KINDS = ['All', 'Staff'] as const;
const STATUS = ['All', 'Unpaid', 'Paid'] as const;
const SORTS = ['Name', 'Net payable'] as const;

/** A month's salary as the server works it out (overtime from the attendance records). */
interface ServerPayrollRow {
  staffId: string;
  staffName: string;
  role: string;
  base: number;
  allowance: number;
  overtimeHours: number;
  overtimeRate: number;
  overtimePay: number;
  deductions: number;
  net: number;
  present: number;
  absent: number;
  leave: number;
  late: number;
  paid: { amount: number; txnRef: string; paidOn: string } | null;
}

interface PayrollRow {
  id: string;
  name: string;
  role: string;
  kind: 'Staff' | 'Drivers';
  base: number;
  /** Trip allowance for staff, estimated commission for drivers. */
  variable: number;
  otHours: number;
  otEstimate: number;
  deductions: number;
  net: number;
  paidRef?: string;
}

export default function PayrollTab() {
  const styles = useThemedStyles(makeStyles);
  const { cols, isPhone } = useResponsive();
  const { staffPunches, today, showToast } = useApp();
  const [data, setData] = useState<{ month: string; rows: ServerPayrollRow[] } | null>(null);
  const [loadError, setLoadError] = useState('');
  const month = today.slice(0, 7);
  const load = useCallback(() => {
    api<{ month: string; rows: ServerPayrollRow[] }>(`/admin/staff/payroll?month=${month}`).then(
      (d) => {
        setData(d);
        setLoadError('');
      },
      (e: Error) => setLoadError(e.message)
    );
  }, [month]);
  const version = staffPunches.map((x) => `${x.id}${x.baseSalary}${x.tripAllowance}${x.deductions}${x.overtimeHours}${(x as { otRatePerHour?: number }).otRatePerHour ?? ''}`).join('|');
  useEffect(() => {
    load();
  }, [load, version]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<(typeof KINDS)[number]>('All');
  const [status, setStatus] = useState<(typeof STATUS)[number]>('All');
  const [sort, setSort] = useState<(typeof SORTS)[number]>('Name');
  const [paying, setPaying] = useState<PayrollRow | null>(null);
  const [actionError, setActionError] = useState<string>();

  const monthName = monthCaption(month, true);

  const all = useMemo<PayrollRow[]>(
    () =>
      (data?.rows ?? []).map((r) => ({
        id: r.staffId,
        name: r.staffName,
        role: `${r.role} · ${r.present} present${r.absent ? ` · ${r.absent} absent` : ''}${r.late ? ` · ${r.late} late` : ''}`,
        kind: 'Staff' as const,
        base: r.base,
        variable: r.allowance,
        otHours: r.overtimeHours,
        otEstimate: r.overtimePay,
        deductions: r.deductions,
        net: r.paid?.amount ?? r.net,
        paidRef: r.paid?.txnRef,
      })),
    [data]
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter((r) => kind === 'All' || r.kind === kind)
      .filter((r) => status === 'All' || (status === 'Paid') === !!r.paidRef)
      .filter((r) => !q || `${r.name} ${r.role} ${r.paidRef ?? ''}`.toLowerCase().includes(q))
      .slice()
      .sort((a, b) => (sort === 'Net payable' ? b.net - a.net : a.name.localeCompare(b.name)));
  }, [all, kind, status, query, sort]);
  const paged = usePaged(rows);

  const total = rows.reduce(
    (t, r) => ({
      base: t.base + r.base,
      variable: t.variable + r.variable,
      otHours: t.otHours + r.otHours,
      otEstimate: t.otEstimate + r.otEstimate,
      deductions: t.deductions + r.deductions,
      net: t.net + r.net,
    }),
    { base: 0, variable: 0, otHours: 0, otEstimate: 0, deductions: 0, net: 0 }
  );
  const netAll = all.reduce((s, r) => s + r.net, 0);
  const paidAll = all.filter((r) => r.paidRef).reduce((s, r) => s + r.net, 0);
  const filtered = !!query.trim() || kind !== 'All' || status !== 'All';
  const reset = () => {
    setQuery('');
    setKind('All');
    setStatus('All');
  };

  const columns: Column<PayrollRow>[] = [
    {
      key: 'name',
      label: 'Person',
      flex: 1.6,
      minWidth: 190,
      render: (r) => (
        <View>
          <Text style={styles.cellStrong}>{r.name}</Text>
          <Text style={styles.sub}>{r.role}</Text>
        </View>
      ),
    },
    { key: 'base', label: 'Base salary', minWidth: 110, align: 'right', value: (r) => formatINR(r.base) },
    { key: 'variable', label: 'Allowance / commission', minWidth: 130, align: 'right', value: (r) => formatINR(r.variable) },
    { key: 'ot', label: 'Overtime pay', minWidth: 130, align: 'right', value: (r) => `${formatINR(r.otEstimate)} · ${r.otHours}h` },
    { key: 'deductions', label: 'Deductions', minWidth: 100, align: 'right', value: (r) => (r.deductions ? `−${formatINR(r.deductions)}` : formatINR(0)) },
    { key: 'net', label: 'Net payable', minWidth: 110, align: 'right', render: (r) => <Text style={[styles.cellStrong, { textAlign: 'right' }]}>{formatINR(r.net)}</Text> },
    {
      key: 'status',
      label: 'Status',
      minWidth: 150,
      render: (r) =>
        r.paidRef ? (
          <View style={{ gap: 2 }}>
            <Badge label="Paid" tone="success" />
            <Text style={styles.sub}>{r.paidRef}</Text>
          </View>
        ) : (
          <Button label="Mark paid" size="sm" variant="outline" onPress={() => setPaying(r)} />
        ),
    },
  ];

  const confirmPay = async () => {
    if (!paying) return;
    const target = paying;
    setPaying(null);
    setActionError(undefined);
    try {
      const r = await api<{ paid: { amount: number; txnRef: string } }>(`/admin/staff/${encodeURIComponent(target.id)}/pay`, { method: 'POST', body: { month } });
      showToast(`${target.name} paid ${formatINR(r.paid.amount)} · ${r.paid.txnRef} · posted to Billing`);
      load();
    } catch (e) {
      setActionError((e as Error).message);
    }
  };

  if (!data) return <ResourceState loading={!loadError} error={loadError || undefined} onRetry={load} />;

  return (
    <View>
      <Grid cols={cols(2, 4, 4)} style={{ marginTop: 8 }}>
        <StatTile emphasis label="Payroll" value={formatINRCompact(netAll)} hint={monthName} icon={(c) => <IndianRupee size={16} color={c} />} />
        <StatTile label="Paid" value={formatINRCompact(paidAll)} hint={`${all.filter((r) => r.paidRef).length} of ${all.length} people`} tone="success" icon={(c) => <CheckCircle2 size={16} color={c} />} />
        <StatTile label="Still to pay" value={formatINRCompact(netAll - paidAll)} tone="warning" icon={(c) => <Wallet size={16} color={c} />} />
        <StatTile label="Overtime" value={`${all.reduce((s, r) => s + r.otHours, 0)} h`} hint={formatINR(all.reduce((s, r) => s + r.otEstimate, 0))} tone="info" icon={(c) => <Timer size={16} color={c} />} />
      </Grid>

      <Section title="Staff salary summary" subtitle="Net payable = base + allowance + overtime pay − deductions. Overtime comes from the attendance records (hours beyond each person's shift). Drivers are paid in the Driver Pay tab.">
        <Card style={{ marginBottom: 12 }}>
          <View style={[{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }, isPhone && { flexDirection: 'column', alignItems: 'stretch' }]}>
            <Text style={[styles.sub, { flex: 1 }]}>
              Base salary, allowance, deductions and each person's overtime rate are set on their staff record (Staff directory → Edit). People without their own rate use the default rate in Attendance rules below. "Mark paid" records the month once, with a reference, and posts it to Billing as Salary. Pay the person by bank or cash as usual; KeyGo does not move the money.
            </Text>
          </View>
        </Card>
        {actionError ? <Text style={styles.error}>{actionError}</Text> : null}
        <ListToolbar search={<SearchField value={query} onChange={setQuery} placeholder="Name, role or reference" />}>
          <FilterGroup label="Type">
            <SegmentedControl options={KINDS} value={kind} onChange={setKind} />
          </FilterGroup>
          <FilterGroup label="Status">
            <SegmentedControl options={STATUS} value={status} onChange={setStatus} />
          </FilterGroup>
          <FilterGroup label="Sort by">
            <SegmentedControl options={SORTS} value={sort} onChange={setSort} />
          </FilterGroup>
          <CsvButton
            data={() => ({
              filename: `keygo-payroll-${month}.csv`,
              headers: ['Name', 'Role', 'Base', 'Allowance or commission', 'Overtime hours', 'Overtime estimate', 'Deductions', 'Net payable', 'Payout ref'],
              rows: rows.map((r) => [r.name, r.role, r.base, r.variable, r.otHours, r.otEstimate, r.deductions, r.net, r.paidRef ?? '']),
            })}
          />
          <Button
            label="Download PDF"
            size="sm"
            variant="outline"
            disabled={!rows.length}
            icon={(c) => <Download size={14} color={c} />}
            onPress={() => {
              downloadTablePdf({
                filename: `keygo-payroll-${month}.pdf`,
                title: `Staff payroll · ${monthName}`,
                subtitle: `${rows.length} staff members · Total payable ${formatINR(total.net)}`,
                headers: ['Name', 'Role', 'Base', 'Allowance', 'OT (est.)', 'Deductions', 'Net payable', 'Status'],
                rows: rows.map((r) => [
                  r.name,
                  r.role,
                  formatINR(r.base),
                  formatINR(r.variable),
                  `${formatINR(r.otEstimate)} (${r.otHours}h)`,
                  r.deductions ? `−${formatINR(r.deductions)}` : formatINR(0),
                  formatINR(r.net),
                  r.paidRef ? `Paid (${r.paidRef})` : 'Unpaid',
                ]),
                weights: [1.3, 1, 0.9, 0.9, 1, 0.8, 0.9, 1.1],
              });
              showToast('Payroll PDF downloaded');
            }}
          />
          {filtered ? <Button label="Reset" variant="ghost" size="sm" icon={(c) => <RotateCcw size={14} color={c} />} onPress={reset} /> : null}
        </ListToolbar>
        <DataTable
          columns={columns}
          rows={paged.pageRows}
          rowKey={(r) => r.id}
          empty={<EmptyState compact title="No payroll" message={filtered ? 'Nothing matches these filters.' : 'Add staff to see payroll.'} />}
          footer={
            rows.length ? (
              <TotalRow
                columns={columns}
                cells={{
                  name: 'Total',
                  base: formatINR(total.base),
                  variable: formatINR(total.variable),
                  ot: `${formatINR(total.otEstimate)} · ${total.otHours}h`,
                  deductions: total.deductions ? `−${formatINR(total.deductions)}` : formatINR(0),
                  net: formatINR(total.net),
                }}
              />
            ) : null
          }
        />
        <Pager paged={paged} />
      </Section>

      <ConfirmDialog
        visible={!!paying}
        title={`Mark ${paying?.name ?? ''} as paid?`}
        message={paying ? `Records ${formatINR(paying.net)} as ${monthName} salary and adds it to Billing as an expense. This cannot be undone in the portal.` : undefined}
        confirmLabel="Mark paid"
        onConfirm={confirmPay}
        onCancel={() => setPaying(null)}
      />
      <AttendanceRulesSection />
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    sub: {
      color: colors.muted,
      fontSize: 12,
      marginTop: 1,
    },
    cellStrong: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '800',
    },
    error: {
      color: colors.danger,
      fontSize: 12,
      fontWeight: '600',
      marginBottom: 10,
    },
  });
