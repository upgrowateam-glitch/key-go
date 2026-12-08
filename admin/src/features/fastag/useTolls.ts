import { useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { formatDate } from '../../lib/format';
import { isManualToll, loadManualTolls } from '../../services/fastag';
import { useResource } from '../../services/mockClient';
import type { FASTagLog, Vehicle } from '../../types';

export const LOW_BALANCE = 500;
export const FASTAG_STATUSES: NonNullable<Vehicle['fastagStatus']>[] = ['Active', 'Low Balance', 'Blacklisted', 'Inactive'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type BillingState = 'Billed' | 'Unbilled' | 'Company';
export const billingState = (l: FASTagLog): BillingState => (!l.bookingId ? 'Company' : l.billedToCustomer ? 'Billed' : 'Unbilled');
export const logDateLabel = (l: FASTagLog) => `${formatDate(l.dateTime.slice(0, 10), false)} · ${l.dateTime.slice(11)}`;
export const sumTolls = (ls: FASTagLog[]) => ls.reduce((s, l) => s + l.amount, 0);
export const monthLabel = (ym: string) => `${MONTHS[parseInt(ym.slice(5, 7), 10) - 1]} ${ym.slice(0, 4)}`;

export const lowThresholdOf = (v: Pick<Vehicle, 'fastagLowThreshold'>) => v.fastagLowThreshold ?? LOW_BALANCE;

export const fastagAccountStatus = (v: Pick<Vehicle, 'fastagId' | 'fastagBalance' | 'fastagStatus' | 'fastagLowThreshold'>): NonNullable<Vehicle['fastagStatus']> => {
  if (!v.fastagId.trim()) return 'Inactive';
  if (v.fastagStatus === 'Blacklisted' || v.fastagStatus === 'Inactive') return v.fastagStatus;
  return v.fastagBalance < lowThresholdOf(v) ? 'Low Balance' : 'Active';
};

/** Toll entries from the workspace plus the ones added by hand, and billing that works for both. */
export function useTolls() {
  const { fastagLogs, billTollToCustomer } = useApp();
  const manual = useResource(loadManualTolls);
  const logs = useMemo(() => [...(manual.data ?? []), ...fastagLogs], [manual.data, fastagLogs]);
  // Billing is done by the server: the rental's toll charges while it is open, the balance due once it is closed
  const bill = async (id: string) => {
    const saved = await billTollToCustomer(id);
    if (saved && isManualToll(id)) manual.setData((manual.data ?? []).map((l) => (l.id === id ? saved : l)));
  };
  return { logs, bill, manual };
}
