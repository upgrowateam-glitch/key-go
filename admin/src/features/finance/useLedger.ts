import { useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { TODAY } from '../../lib/today';
import { chargesOutstanding, EXPENSE_CATEGORIES, fetchLedgerExtras, fetchPayments, INCOME_CATEGORIES, outstandingFor, type LedgerCategory, type LedgerEntry } from '../../services/finance';
import { useResource } from '../../services/mockClient';

/** AppContext entries plus records the finance service holds, so every money figure in the portal agrees. */
export function useLedger() {
  const { financeEntries } = useApp();
  const res = useResource(fetchLedgerExtras);
  const entries = useMemo<LedgerEntry[]>(() => [...(res.data ?? []), ...financeEntries], [res.data, financeEntries]);
  return { entries, extrasLoading: res.loading && !res.data, error: res.error, reload: res.reload };
}

/**
 * Money customers still owe (not income until it is received): rent on bookings that went ahead (confirmed, on rent
 * or closed) without a full rent receipt, and return charges above the deposit on closed rentals.
 */
export function useToCollect() {
  const { bookings } = useApp();
  const res = useResource(fetchPayments);
  return useMemo(() => {
    const payments = res.data ?? [];
    const rentRows = bookings.map((b) => ({ b, due: outstandingFor(b, payments) })).filter((r) => r.due > 0);
    const chargeRows = bookings.map((b) => ({ b, due: chargesOutstanding(b, payments) })).filter((r) => r.due > 0);
    return {
      loading: !res.data,
      rent: rentRows.reduce((s, r) => s + r.due, 0),
      rentCount: rentRows.length,
      charges: chargeRows.reduce((s, r) => s + r.due, 0),
      chargesCount: chargeRows.length,
    };
  }, [bookings, res.data]);
}

export const sumCategories = (entries: { category: LedgerCategory; amount: number }[], cats: LedgerCategory[]) =>
  entries.filter((e) => cats.includes(e.category)).reduce((s, e) => s + e.amount, 0);

/** Operating income only (rental fees + fines/additional charges). Refundable deposits are excluded. */
export const totalIncome = (entries: LedgerEntry[]) => sumCategories(entries, INCOME_CATEGORIES);
export const totalExpense = (entries: LedgerEntry[]) => sumCategories(entries, EXPENSE_CATEGORIES);
/** Non-operating escrow totals: deposits held vs deposits refunded. */
export const totalDepositsCollected = (entries: LedgerEntry[]) => sumCategories(entries, ['Security deposit']);
export const totalDepositsRefunded = (entries: LedgerEntry[]) => sumCategories(entries, ['Deposit refund']);
/** Deposit money used to pay return charges at closing (counted as income; no longer held). */
export const totalDepositsApplied = (entries: LedgerEntry[]) => entries.filter((e) => e.depositApplied).reduce((s, e) => s + e.amount, 0);
/** Deposits still held for customers: received − used for charges − refunded. */
export const depositsHeld = (entries: LedgerEntry[]) => totalDepositsCollected(entries) - totalDepositsApplied(entries) - totalDepositsRefunded(entries);

export const PERIODS = ['This month', 'Last month', 'Last 3 months', 'All time'] as const;
export type Period = (typeof PERIODS)[number];

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function shiftMonthKey(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthCaption(ym: string, long = false): string {
  const [y, m] = ym.split('-').map(Number);
  const name = (long ? MONTH_LONG : MONTH_SHORT)[(m || 1) - 1] ?? ym;
  return `${name} ${y}`;
}

const THIS_YM = TODAY.slice(0, 7);
const LAST_YM = shiftMonthKey(THIS_YM, -1);
const PREV2_YM = shiftMonthKey(THIS_YM, -2);

export const PERIOD_MONTHS: Record<Period, string[] | null> = {
  'This month': [THIS_YM],
  'Last month': [LAST_YM],
  'Last 3 months': [PREV2_YM, LAST_YM, THIS_YM],
  'All time': null,
};

export const inSelectedPeriod = (isoDateOrDt: string, period: Period): boolean => {
  const months = PERIOD_MONTHS[period];
  return months === null || months.includes(isoDateOrDt.slice(0, 7));
};

export const PERIOD_CAPTION: Record<Period, string> = {
  'This month': `${monthCaption(THIS_YM, true)} (month to date)`,
  'Last month': monthCaption(LAST_YM, true),
  'Last 3 months': `${monthCaption(PREV2_YM, true)} – ${monthCaption(THIS_YM, true)}`,
  'All time': 'All recorded transactions',
};

export const TREND_MONTHS = [PREV2_YM, LAST_YM, THIS_YM].map((key) => {
  const [year, m] = key.split('-').map(Number);
  return { key, label: MONTH_SHORT[(m || 1) - 1] ?? key, year: String(year) };
});

export const TREND_CAPTION = `${monthCaption(PREV2_YM, true)} – ${monthCaption(THIS_YM, true)}`;
