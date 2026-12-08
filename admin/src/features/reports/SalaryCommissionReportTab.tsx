import React, { useMemo } from 'react';
import { Text } from 'react-native';
import { IndianRupee, Percent, Wallet } from 'lucide-react-native';
import { Badge, Card, DataTable, EmptyState, Grid, Section, StatTile, type Column } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useResponsive } from '../../hooks/useResponsive';
import { formatINR, formatINRCompact } from '../../lib/format';
import type { DriverPay } from '../../services/driverPay';
import { useThemedStyles } from '../../theme';
import { TotalRow } from '../finance/tableTools';
import { monthCaption, sumCategories } from '../finance/useLedger';
import type { CommissionRow } from '../marketing/CustomerCommissionTab';
import { makeReportStyles, ReportFrame, useReports } from './reportsShared';
import { useServerData } from './useServerData';

/** One person's pay for a month, as the server works it out from attendance (see People → Payroll). */
interface ServerPayrollRow {
  staffId: string;
  staffName: string;
  role: string;
  base: number;
  allowance: number;
  overtimeHours: number;
  overtimePay: number;
  deductions: number;
  net: number;
  paid: { amount: number; txnRef: string; paidOn: string } | null;
}

interface PaySummaryRow {
  key: string;
  name: string;
  group: 'Staff' | 'Driver' | 'Customer Code';
  baseOrEligible: number;
  commission: number;
  deductions: number;
  netPayable: number;
  status: string;
}

export default function SalaryCommissionReportTab() {
  const styles = useThemedStyles(makeReportStyles);
  const { cols } = useResponsive();
  const { windowFinance, windowLabel, buckets } = useReports();
  // The month the report window ends in
  const month = buckets[buckets.length - 1].end.slice(0, 7);

  const res = useServerData<[{ rows: ServerPayrollRow[] }, DriverPay[], { rows: CommissionRow[] }]>([
    `/admin/staff/payroll?month=${month}`,
    `/admin/payroll/drivers?month=${month}`,
    '/admin/commission',
  ]);
  const [payroll, driverPay, commission] = res.data ?? [];

  const rows = useMemo<PaySummaryRow[]>(() => {
    const out: PaySummaryRow[] = [];

    for (const s of payroll?.rows ?? []) {
      out.push({
        key: `STF-${s.staffId}`,
        name: `${s.staffName} (${s.role})${s.overtimeHours ? ` · ${s.overtimeHours} h overtime` : ''}`,
        group: 'Staff',
        baseOrEligible: s.base,
        commission: s.allowance + s.overtimePay,
        deductions: s.deductions,
        netPayable: s.paid?.amount ?? s.net,
        status: s.paid ? `Paid · ${s.paid.txnRef}` : 'Not paid yet',
      });
    }

    for (const d of driverPay ?? []) {
      out.push({
        key: `DRV-${d.driverId}`,
        name: `${d.name} (${d.trips.length} trips · ${d.commissionPercent}%)`,
        group: 'Driver',
        baseOrEligible: d.salary + d.bonuses,
        commission: d.commission,
        deductions: d.advances + d.deductions,
        netPayable: d.payable,
        status: d.status,
      });
    }

    // Referral codes: only commission that has been earned (rental closed and rent received) counts
    const byCode = new Map<string, { owner: string; base: number; earned: number; paid: number; rentals: number }>();
    for (const c of commission?.rows ?? []) {
      if (c.state !== 'Earned' && c.state !== 'Paid') continue;
      const g = byCode.get(c.code) ?? { owner: c.ownerName, base: 0, earned: 0, paid: 0, rentals: 0 };
      g.base += c.base;
      g.rentals += 1;
      if (c.state === 'Paid') g.paid += c.commission;
      else g.earned += c.commission;
      byCode.set(c.code, g);
    }
    for (const [code, g] of byCode) {
      out.push({
        key: `CODE-${code}`,
        name: `${code} · ${g.owner} (${g.rentals} rental${g.rentals === 1 ? '' : 's'})`,
        group: 'Customer Code',
        baseOrEligible: g.base,
        commission: g.earned + g.paid,
        deductions: 0,
        netPayable: g.earned,
        status: g.earned ? `To pay ${formatINR(g.earned)}` : 'All paid',
      });
    }
    return out;
  }, [payroll, driverPay, commission]);

  if (res.error || !res.data) return <ResourceState loading={res.loading} error={res.error} onRetry={res.reload} />;

  const ledgerSalary = sumCategories(windowFinance, ['Salary']);
  const ledgerCommission = sumCategories(windowFinance, ['Commission']);
  const totalCommission = rows.reduce((s, r) => s + r.commission, 0);
  const totalPayable = rows.reduce((s, r) => s + r.netPayable, 0);

  const columns: Column<PaySummaryRow>[] = [
    { key: 'group', label: 'Type', minWidth: 110, flex: 0.8, render: (r) => <Badge label={r.group} tone={r.group === 'Staff' ? 'primary' : r.group === 'Driver' ? 'info' : 'warm'} /> },
    { key: 'name', label: 'Recipient / Code', flex: 1.8, minWidth: 190, render: (r) => <Text style={styles.cellStrong}>{r.name}</Text> },
    { key: 'base', label: 'Salary / Rent earned on', minWidth: 130, align: 'right', value: (r) => formatINR(r.baseOrEligible) },
    { key: 'commission', label: 'Allowance + OT / Commission', minWidth: 140, align: 'right', value: (r) => formatINR(r.commission) },
    { key: 'deductions', label: 'Deductions / Adv.', minWidth: 110, align: 'right', value: (r) => (r.deductions ? `−${formatINR(r.deductions)}` : '—') },
    { key: 'net', label: 'Net / To pay', minWidth: 115, align: 'right', value: (r) => formatINR(r.netPayable) },
    { key: 'status', label: 'Status', minWidth: 120, value: (r) => r.status },
  ];

  return (
    <ReportFrame
      name="Salary & Commission"
      csv={() => ({
        filename: `keygo-salary-and-commission-${month}.csv`,
        headers: ['Type', 'Recipient / Code', 'Salary or rent earned on (INR)', 'Allowance + overtime or Commission (INR)', 'Deductions (INR)', 'Net / To pay (INR)', 'Status'],
        rows: rows.map((r) => [r.group, r.name, r.baseOrEligible, r.commission, r.deductions, r.netPayable, r.status]),
      })}>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label={`Paid out (${windowLabel})`} value={formatINRCompact(ledgerSalary + ledgerCommission)} hint={`Salary ${formatINR(ledgerSalary)} · Commission ${formatINR(ledgerCommission)}`} tone="primary" icon={(c) => <IndianRupee size={16} color={c} />} />
        <StatTile label="Allowances, overtime & commission" value={formatINRCompact(totalCommission)} hint={`Staff and drivers for ${monthCaption(month, false)}; codes all time`} tone="info" icon={(c) => <Percent size={16} color={c} />} />
        <StatTile label="Net / to pay" value={formatINRCompact(totalPayable)} hint={`${rows.length} staff, drivers & codes`} tone="warm" icon={(c) => <Wallet size={16} color={c} />} />
      </Grid>

      <Section title={`Salary & commission · ${monthCaption(month, true)}`} subtitle="Staff pay from attendance, driver trip pay, and commission earned by referral codes (closed, paid rentals)">
        <Card padded={false}>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.key}
            empty={<EmptyState compact title="No pay or commission yet" message="Staff, drivers and referral codes with earned commission will appear here." />}
            footer={
              rows.length ? (
                <TotalRow
                  columns={columns}
                  cells={{
                    group: 'Total',
                    base: formatINR(rows.reduce((s, r) => s + r.baseOrEligible, 0)),
                    commission: formatINR(totalCommission),
                    deductions: `−${formatINR(rows.reduce((s, r) => s + r.deductions, 0))}`,
                    net: formatINR(totalPayable),
                  }}
                />
              ) : null
            }
          />
        </Card>
      </Section>
    </ReportFrame>
  );
}
