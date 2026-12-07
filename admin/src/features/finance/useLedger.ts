import { useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { TODAY } from '../../lib/today';
import { EXPENSE_CATEGORIES, fetchLedgerExtras, INCOME_CATEGORIES, type LedgerCategory, type LedgerEntry } from '../../services/finance';
import { useResource } from '../../services/mockClient';

/** AppContext entries plus records the finance service holds, so every money figure in the portal agrees. */
export function useLedger() {
  const { financeEntries } = useApp();
  const res = useResource(fetchLedgerExtras);
  const entries = useMemo<LedgerEntry[]>(() => [...(res.data ?? []), ...financeEntries], [res.data, financeEntries]);
  return { entries, extrasLoading: res.loading && !res.data, error: res.error, reload: res.reload };
}

export const sumCategories = (entries: { category: LedgerCategory; amount: number }[], cats: LedgerCategory[]) =>
  entries.filter((e) => cats.includes(e.category)).reduce((s, e) => s + e.amount, 0);

/** Operating income only (rental fees + fines/additional charges). Refundable deposits are excluded. */
export const totalIncome = (entries: LedgerEntry[]) => sumCategories(entries, INCOME_CATEGORIES);
export const totalExpense = (entries: LedgerEntry[]) => sumCategories(entries, EXPENSE_CATEGORIES);
/** Non-operating escrow totals: deposits held vs deposits refunded. */
export const totalDepositsCollected = (entries: LedgerEntry[]) => sumCategories(entries, ['Security deposit']);
export const totalDepositsRefunded = (entries: LedgerEntry[]) => sumCategories(entries, ['Deposit refund']);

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
