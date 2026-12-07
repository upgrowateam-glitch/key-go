import { useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { formatDate } from '../../lib/format';
import { billManualToll, isManualToll, loadManualTolls } from '../../services/fastag';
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
  const { fastagLogs, billTollToCustomer, addTollChargeToBooking, showToast } = useApp();
  const manual = useResource(loadManualTolls);
  const logs = useMemo(() => [...(manual.data ?? []), ...fastagLogs], [manual.data, fastagLogs]);
  const bill = (id: string) => {
    if (!isManualToll(id)) {
      billTollToCustomer(id);
      return;
    }
    const target = (manual.data ?? []).find((l) => l.id === id);
    billManualToll(id).then(
      (d) => {
        manual.setData(d);
        if (target && !target.billedToCustomer && target.bookingId) {
          addTollChargeToBooking(target.bookingId, target.amount);
        }
        showToast('Toll added to customer bill');
      },
      (e: Error) => showToast(e.message)
    );
  };
  return { logs, bill, manual };
}
