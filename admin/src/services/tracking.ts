import { useCallback, useEffect, useState } from 'react';
import { newId } from '../config/defaults';
import { api } from '../lib/api';
import { serverDoc } from '../lib/serverState';
import { TODAY } from '../lib/today';
import type { CarPosition } from './gps';

// ---------------------------------------------------------------- overdue contact log (Rental tracking → Overdue)

export type ContactOutcome = 'Reached' | 'No answer' | 'Promised return' | 'Escalated';

export interface ContactAttempt {
  id: string;
  bookingId: string;
  outcome: ContactOutcome;
  note: string;
  by: string;
  date: string;
}

/** Calls and messages to customers with overdue rentals, newest first. */
const contactsDoc = serverDoc<ContactAttempt[]>('tracking.contacts', []);

export const loadContactLog = async () => contactsDoc.get();

export const logContact = (input: Omit<ContactAttempt, 'id' | 'date'>) => contactsDoc.set([{ ...input, id: newId('CL'), date: TODAY }, ...contactsDoc.get()]);

// ---------------------------------------------------------------- Level 8 tracking from the server

export type TrackingTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/** Level 8 tracking for one booking, worked out by the server. */
export interface RentalTracking {
  bookingId: string;
  vehicleId: string;
  status: string;
  plannedStart: string;
  plannedEnd: string;
  /** Real handover / return times (from the inspections), e.g. "8 Dec, 10:32 AM". */
  startedAt: string | null;
  returnedAt: string | null;
  bookedHours: number;
  bookedLabel: string;
  usedHours: number;
  usedLabel: string;
  hoursLeft: number | null;
  progress: number;
  lateMinutes: number;
  lateHoursCharged: number;
  lateFee: number;
  graceMinutes: number;
  lateFeePerHour: number;
  kmSoFar: number | null;
  kmSource: 'return inspection' | 'gps' | 'odometer update' | 'pickup' | 'none';
  kmAllowed: number | null;
  extraKm: number;
  extraKmCharge: number;
  extraKmRate: number;
  returnStatus: { label: string; tone: TrackingTone };
  overdueAlertedAt: string | null;
  gps?: { linked: boolean; connected: boolean; position: Omit<CarPosition, 'vehicleId'> | null };
}

export interface UtilizationRow {
  vehicleId: string;
  name: string;
  vehicleNumber: string;
  windowHours: number;
  usedHours: number;
  usedDays: number;
  /** Hours booked but the car was never handed over. */
  idleBookedHours: number;
  pct: number;
  trips: number;
  km: number;
  income: number;
}

export interface Utilization {
  days: number;
  windowStart: string;
  windowEnd: string;
  fleetAvg: number;
  totals: { usedHours: number; trips: number; km: number; income: number };
  rows: UtilizationRow[];
}

const enc = encodeURIComponent;

/** "about 3 h left", "2 days 4 h left" */
export const leftLabel = (h: number) => {
  if (h < 1) return `${Math.max(0, Math.round(h * 60))} min left`;
  const d = Math.floor(h / 24);
  const rest = Math.round(h - d * 24);
  return `${d ? `${d} day${d === 1 ? '' : 's'}${rest ? ` ${rest} h` : ''}` : `${Math.round(h)} h`} left`;
};

/** Polls a server resource while the screen is open; `deps` reload it (e.g. when bookings change). */
function usePolled<T>(load: () => Promise<T>, everyMs: number, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(() => {
    run().then(
      (d) => {
        setData(d);
        setError('');
      },
      (e: Error) => setError(e.message)
    );
  }, [run]);
  useEffect(() => {
    reload();
    if (!everyMs) return;
    const t = setInterval(reload, everyMs);
    return () => clearInterval(t);
  }, [reload, everyMs]);
  return { data, error, reload };
}

/** Every rental on the road, refreshed every 30 seconds. */
export const useActiveTracking = (version: unknown) =>
  usePolled(() => api<{ gpsConnected: boolean; rentals: RentalTracking[] }>('/admin/tracking/active'), 30_000, [version]);

/** One booking's tracking (late fee, extra km…), refreshed every minute. */
export const useBookingTracking = (bookingId: string, version: unknown) =>
  usePolled(() => api<RentalTracking>(`/admin/tracking/bookings/${enc(bookingId)}`), 60_000, [bookingId, version]);

/** Real use of each car over the last `days` days (ending on `end`, default today). */
export const useUtilization = (days: number, end?: string, version?: unknown) =>
  usePolled(() => api<Utilization>(`/admin/tracking/utilization?days=${days}${end ? `&end=${enc(end)}` : ''}`), 0, [days, end, version]);
