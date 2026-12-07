import React, { useMemo } from 'react';
import { Text, View } from 'react-native';
import { IndianRupee, Percent, Wallet } from 'lucide-react-native';
import { Badge, Card, DataTable, EmptyState, Grid, Section, StatTile, type Column } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { formatINR, formatINRCompact } from '../../lib/format';
import { fetchDriverPay } from '../../services/driverPay';
import { BASIS_LABELS, calculateCommission, commissionRulesStore, eligibleRentalAmount } from '../../services/marketing';
import { useResource } from '../../services/mockClient';
import { fetchPayouts } from '../../services/people';
import { useThemedStyles } from '../../theme';
import { TotalRow } from '../finance/tableTools';
import { monthCaption, sumCategories } from '../finance/useLedger';
import { makeReportStyles, ReportFrame, useReports } from './reportsShared';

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
  const { staffPunches, commissions, customers, bookings, today } = useApp();
  const { windowFinance, windowLabel } = useReports();
  const month = today.slice(0, 7);

  const payoutsRes = useResource(fetchPayouts);
  const driverPayRes = useResource(() => fetchDriverPay(month));
  const rulesRes = useResource(commissionRulesStore.load);

  const rules = rulesRes.data ?? { basis: 'net' as const, earnOn: 'completed' as const, defaultPercent: 5 };

  const rows = useMemo<PaySummaryRow[]>(() => {
    const out: PaySummaryRow[] = [];
    const paidMap = new Map((payoutsRes.data ?? []).filter((p) => p.month === month).map((p) => [p.personId, p]));

    for (const s of staffPunches) {
      const paid = paidMap.get(s.id);
      const net = paid?.amount ?? s.baseSalary + s.tripAllowance - s.deductions;
      out.push({
        key: `STF-${s.id}`,
        name: `${s.staffName} (${s.role})`,
        group: 'Staff',
        baseOrEligible: s.baseSalary,
        commission: s.tripAllowance,
        deductions: s.deductions,
        netPayable: net,
        status: paid ? `Paid · ${paid.txnRef}` : 'Unpaid',
      });
    }

    for (const d of driverPayRes.data ?? []) {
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

    for (const c of commissions) {
      const codeCustIds = new Set(customers.filter((cu) => cu.customerCode === c.code).map((cu) => cu.id));
      const matched = bookings.filter((b) => {
        if (!b.customerId || !codeCustIds.has(b.customerId)) return false;
        if (rules.earnOn === 'completed' ? b.status !== 'Completed' : b.status === 'Cancelled' || b.status === 'Quoted' || b.status === 'Pending') return false;
        if (c.vehicleIds.length > 0 && !c.vehicleIds.includes(b.vehicleId)) return false;
        return true;
      });
      const eligible = matched.length > 0 ? matched.reduce((sum, b) => sum + eligibleRentalAmount(b, rules.basis), 0) : c.totalRevenueGenerated;
      const calc = calculateCommission(eligible, c.commissionPercent);
      out.push({
        key: `CODE-${c.code}`,
        name: `${c.code} · ${c.ownerName} (${c.commissionPercent}%)`,
        group: 'Customer Code',
        baseOrEligible: eligible,
        commission: calc,
        deductions: 0,
        netPayable: calc,
        status: c.active ? 'Active' : 'Inactive',
      });
    }

    return out;
  }, [staffPunches, payoutsRes.data, driverPayRes.data, commissions, customers, bookings, rules, month]);

  const loading = (payoutsRes.loading && !payoutsRes.data) || (driverPayRes.loading && !driverPayRes.data) || (rulesRes.loading && !rulesRes.data);
  const error = payoutsRes.error ?? driverPayRes.error ?? rulesRes.error;
  if (error || loading) {
    return (
      <ResourceState
        loading={loading}
        error={error}
        onRetry={() => {
          payoutsRes.reload();
          driverPayRes.reload();
          rulesRes.reload();
        }}
      />
    );
  }

  const ledgerSalary = sumCategories(windowFinance, ['Salary']);
  const ledgerCommission = sumCategories(windowFinance, ['Commission']);
  const totalCommissionDue = rows.reduce((s, r) => s + r.commission, 0);
  const totalPayable = rows.reduce((s, r) => s + r.netPayable, 0);

  const columns: Column<PaySummaryRow>[] = [
    { key: 'group', label: 'Type', minWidth: 110, flex: 0.8, render: (r) => <Badge label={r.group} tone={r.group === 'Staff' ? 'primary' : r.group === 'Driver' ? 'info' : 'warm'} /> },
    { key: 'name', label: 'Recipient / Code', flex: 1.8, minWidth: 190, render: (r) => <Text style={styles.cellStrong}>{r.name}</Text> },
    { key: 'base', label: 'Salary / Eligible rental', minWidth: 130, align: 'right', value: (r) => formatINR(r.baseOrEligible) },
    { key: 'commission', label: 'Allowance / Commission', minWidth: 130, align: 'right', value: (r) => formatINR(r.commission) },
    { key: 'deductions', label: 'Deductions / Adv.', minWidth: 110, align: 'right', value: (r) => (r.deductions ? `−${formatINR(r.deductions)}` : '—') },
    { key: 'net', label: 'Net / Payable', minWidth: 115, align: 'right', value: (r) => formatINR(r.netPayable) },
    { key: 'status', label: 'Status', minWidth: 120, value: (r) => r.status },
  ];

  return (
    <ReportFrame
      name="Salary & Commission"
      csv={() => ({
        filename: 'keygo-salary-and-commission-report.csv',
        headers: ['Type', 'Recipient / Code', 'Salary or Eligible rental (INR)', 'Allowance or Commission (INR)', 'Deductions (INR)', 'Net / Payable (INR)', 'Status'],
        rows: rows.map((r) => [r.group, r.name, r.baseOrEligible, r.commission, r.deductions, r.netPayable, r.status]),
      })}>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label={`Ledger payouts (${windowLabel})`} value={formatINRCompact(ledgerSalary + ledgerCommission)} hint={`Salary ${formatINR(ledgerSalary)} · Comm. ${formatINR(ledgerCommission)}`} tone="primary" icon={(c) => <IndianRupee size={16} color={c} />} />
        <StatTile label={`Commissions & allowances (${monthCaption(month, false)})`} value={formatINRCompact(totalCommissionDue)} hint={`Code rule: ${BASIS_LABELS[rules.basis]}`} tone="info" icon={(c) => <Percent size={16} color={c} />} />
        <StatTile label="Combined payable" value={formatINRCompact(totalPayable)} hint={`${rows.length} staff, drivers & codes`} tone="warm" icon={(c) => <Wallet size={16} color={c} />} />
      </Grid>

      <Section title={`Salary & commission breakdown · ${monthCaption(month, true)}`} subtitle="Staff salaries, driver trip pay & referral code commissions">
        <Card padded={false}>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.key}
            empty={<EmptyState compact title="No payroll or commission rows" message="Staff, drivers, or customer commission codes will appear here." />}
            footer={
              rows.length ? (
                <TotalRow
                  columns={columns}
                  cells={{
                    group: 'Total',
                    base: formatINR(rows.reduce((s, r) => s + r.baseOrEligible, 0)),
                    commission: formatINR(totalCommissionDue),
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
