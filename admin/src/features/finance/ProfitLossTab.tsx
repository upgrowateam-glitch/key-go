import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, Download } from 'lucide-react-native';
import { Button, Card, DataTable, Divider, Section, type Column } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { downloadTablePdf } from '../../lib/documentsPdf';
import { formatINR } from '../../lib/format';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { makeFinanceStyles, PeriodBar } from './financeShared';
import { CsvButton } from './tableTools';
import {
  inSelectedPeriod,
  PERIOD_CAPTION,
  sumCategories,
  depositsHeld,
  totalDepositsApplied,
  totalDepositsCollected,
  totalDepositsRefunded,
  useToCollect,
  totalExpense,
  totalIncome,
  TREND_CAPTION,
  TREND_MONTHS,
  useLedger,
  type Period,
} from './useLedger';

const EXPENSE_LINES = ['Maintenance', 'Loan EMI', 'Fuel', 'Toll', 'Salary', 'Commission', 'Other'] as const;

interface MonthRow {
  key: string;
  label: string;
  year: string;
  income: number;
  expense: number;
  net: number;
}

export default function ProfitLossTab() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeFinanceStyles);
  const local = useThemedStyles(makeStyles);
  const { fastagLogs, showToast } = useApp();
  const { entries, extrasLoading, error, reload } = useLedger();
  const [period, setPeriod] = useState<Period>('This month');

  const inPeriod = useMemo(() => entries.filter((e) => inSelectedPeriod(e.date, period)), [entries, period]);
  const income = totalIncome(inPeriod);
  const expense = totalExpense(inPeriod);
  const net = income - expense;
  const depositsIn = totalDepositsCollected(inPeriod);
  const depositsOut = totalDepositsRefunded(inPeriod);
  const depositsUsed = totalDepositsApplied(inPeriod);
  const heldNow = depositsHeld(entries);
  const toCollect = useToCollect();
  const unbilled = fastagLogs.filter((l) => !l.billedToCustomer && inSelectedPeriod(l.dateTime, period)).reduce((s, l) => s + l.amount, 0);

  const months: MonthRow[] = TREND_MONTHS.map((m) => {
    const list = entries.filter((e) => e.date.startsWith(m.key));
    const i = totalIncome(list);
    const x = totalExpense(list);
    return { key: m.key, label: m.label, year: m.year, income: i, expense: x, net: i - x };
  });

  const columns: Column<MonthRow>[] = [
    { key: 'label', label: 'Month', minWidth: 90, value: (r) => `${r.label} ${r.year}` },
    { key: 'income', label: 'Income', minWidth: 120, align: 'right', value: (r) => formatINR(r.income) },
    { key: 'expense', label: 'Expenses', minWidth: 120, align: 'right', value: (r) => formatINR(r.expense) },
    {
      key: 'net',
      label: 'Net',
      minWidth: 120,
      align: 'right',
      render: (r) => <Text style={[styles.cellStrong, { color: r.net < 0 ? colors.danger : colors.success, textAlign: 'right' }]}>{formatINR(r.net, { sign: true })}</Text>,
    },
    { key: 'margin', label: 'Margin', minWidth: 90, align: 'right', value: (r) => (r.income > 0 ? `${((r.net / r.income) * 100).toFixed(1)}%` : 'n/a') },
  ];

  if (error || extrasLoading) return <ResourceState loading={extrasLoading} error={error} onRetry={reload} />;

  return (
    <View>
      <PeriodBar period={period} onChange={setPeriod} />
      <Section
        title="Profit & loss statement"
        subtitle={PERIOD_CAPTION[period]}
        action={
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <CsvButton
              data={() => ({
                filename: `keygo-profit-and-loss-${period.toLowerCase().replace(/ /g, '-')}.csv`,
                headers: ['Line', 'Amount (INR)'],
                rows: [
                  ['Rental income (received)', sumCategories(inPeriod, ['Rental income'])],
                  ['Additional charges & fines (damage, fuel, late fee, extra km, penalties)', sumCategories(inPeriod, ['Fine collection'])],
                  ['Tolls charged to customers', sumCategories(inPeriod, ['Toll recovery'])],
                  ['Total income', income],
                  ...EXPENSE_LINES.map((c): [string, number] => [c, -sumCategories(inPeriod, [c])]),
                  ['Total expenses', -expense],
                  [net < 0 ? 'Net loss' : 'Net profit', net],
                  ['Security deposits received (held for customers, excluded)', depositsIn],
                  ['Deposits used for return charges (counted in income above)', depositsUsed],
                  ['Security deposits refunded (excluded)', depositsOut],
                  ['Deposits held now (all time)', heldNow],
                  ['To collect: rent not yet received', toCollect.rent],
                  ['To collect: return charges due', toCollect.charges],
                ],
              })}
            />
            <Button
              label="Download PDF"
              size="sm"
              variant="outline"
              icon={(c) => <Download size={14} color={c} />}
              onPress={() => {
                downloadTablePdf({
                  filename: `keygo-profit-and-loss-${period.toLowerCase().replace(/ /g, '-')}.pdf`,
                  title: `Profit & loss statement · ${PERIOD_CAPTION[period]}`,
                  subtitle: `Refundable deposits (${formatINR(depositsIn)} in / ${formatINR(depositsOut)} refunded) excluded from P&L`,
                  stats: [
                    { label: 'Operating income', value: formatINR(income) },
                    { label: 'Operating expenses', value: formatINR(expense) },
                    { label: net < 0 ? 'Net loss' : 'Net profit', value: formatINR(net, { sign: true }) },
                  ],
                  headers: ['Line item', 'Section', 'Amount'],
                  rows: [
                    ['Rental income (received)', 'Income', formatINR(sumCategories(inPeriod, ['Rental income']))],
                    ['Additional charges & fines', 'Income', formatINR(sumCategories(inPeriod, ['Fine collection']))],
                    ['Tolls charged to customers', 'Income', formatINR(sumCategories(inPeriod, ['Toll recovery']))],
                    ...EXPENSE_LINES.map((c) => [c, 'Expense', `−${formatINR(sumCategories(inPeriod, [c]))}`]),
                    [net < 0 ? 'Net loss' : 'Net profit', 'Result', formatINR(net, { sign: true })],
                    ['Security deposits received', 'Deposits (not income)', formatINR(depositsIn)],
                    ['Used for return charges', 'Deposits (not income)', formatINR(depositsUsed)],
                    ['Refunded', 'Deposits (not income)', formatINR(depositsOut)],
                    ['Held now (all time)', 'Deposits (not income)', formatINR(heldNow)],
                    ['Rent not yet received', 'To collect', formatINR(toCollect.rent)],
                    ['Return charges due', 'To collect', formatINR(toCollect.charges)],
                  ],
                  weights: [1.6, 1, 1],
                });
                showToast('Profit & Loss PDF downloaded');
              }}
            />
          </View>
        }>
        <Card>
          <Text style={local.group}>Income</Text>
          <Line label="Rental income (received)" value={sumCategories(inPeriod, ['Rental income'])} />
          <Line label="Additional charges & fines (damage, fuel, late fee, extra km, penalties)" value={sumCategories(inPeriod, ['Fine collection'])} />
          <Line label="Tolls charged to customers" value={sumCategories(inPeriod, ['Toll recovery'])} />
          <Line label="Total income" value={income} strong />
          <Divider />
          <Text style={local.group}>Expenses</Text>
          {EXPENSE_LINES.map((c) => (
            <Line key={c} label={c} value={sumCategories(inPeriod, [c])} negative />
          ))}
          <Line label="Total expenses" value={expense} negative strong />
          <Divider />
          <View style={local.netRow}>
            <View style={{ flex: 1 }}>
              <Text style={local.netLabel}>{net < 0 ? 'Net loss' : 'Net profit'}</Text>
              <Text style={styles.cardSub}>Margin {income > 0 ? `${((net / income) * 100).toFixed(1)}%` : 'n/a'} of total income</Text>
            </View>
            <Text style={[local.netValue, { color: net < 0 ? colors.danger : colors.success }]}>{formatINR(net, { sign: true })}</Text>
          </View>
          <Divider />
          <Text style={local.group}>Security deposits (held for customers, not income)</Text>
          <Line label="Received" value={depositsIn} />
          <Line label="Used for return charges (now income above)" value={depositsUsed} negative />
          <Line label="Refunded" value={depositsOut} negative />
          <Line label="Held now (all time)" value={heldNow} strong />
          <Divider />
          <Text style={local.group}>To collect (not income until received)</Text>
          <Line label={`Rent not yet received (${toCollect.rentCount} booking${toCollect.rentCount === 1 ? '' : 's'})`} value={toCollect.rent} />
          <Line label={`Return charges due (${toCollect.chargesCount} booking${toCollect.chargesCount === 1 ? '' : 's'})`} value={toCollect.charges} />
          {unbilled > 0 ? (
            <View style={styles.notice}>
              <AlertTriangle size={14} color={colors.warmText} />
              <Text style={styles.noticeText}>{formatINR(unbilled)} of FASTag tolls in this period are not yet billed to customers (recoverable).</Text>
            </View>
          ) : null}
          <Text style={[styles.cardSub, { marginTop: 12 }]}>Income is money actually received. A security deposit is held for the customer and is never income; only the part used to pay return charges becomes income, and the rest is refunded. Unpaid rent and charges are under "To collect".</Text>
        </Card>
      </Section>

      <Section title="Month by month" subtitle={TREND_CAPTION}>
        <DataTable columns={columns} rows={months} rowKey={(r) => r.key} />
      </Section>
    </View>
  );
}

function Line({ label, value, negative, strong }: { label: string; value: number; negative?: boolean; strong?: boolean }) {
  const local = useThemedStyles(makeStyles);
  return (
    <View style={local.line}>
      <Text style={[local.lineLabel, strong && local.strong]}>{label}</Text>
      <Text style={[local.lineValue, strong && local.strong]}>
        {negative && value > 0 ? '−' : ''}
        {formatINR(value)}
      </Text>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    group: {
      color: colors.secondaryText,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1,
      textTransform: 'uppercase',
      marginBottom: 6,
    },
    line: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 6,
    },
    lineLabel: {
      color: colors.txt,
      fontSize: 13,
      flex: 1,
    },
    lineValue: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '600',
    },
    strong: {
      fontWeight: '800',
    },
    netRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    netLabel: {
      color: colors.txt,
      fontSize: 16,
      fontWeight: '800',
    },
    netValue: {
      fontSize: 22,
      fontWeight: '800',
      letterSpacing: -0.5,
    },
  });
