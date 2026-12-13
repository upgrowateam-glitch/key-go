import { useEffect, useState } from 'react';
import { api, ApiError } from './api';

/**
 * A temporary reservation while the customer books, like choosing a seat: the server keeps one car (one physical
 * vehicle) for the customer's dates for 10 minutes from their last step, 30 minutes at most. The server decides
 * everything; the app only shows the time left and asks again at each step.
 */
export interface CarHold {
  id: string;
  /** The car kept for the customer: may be another identical car than the one tapped */
  vehicleId: string;
  expiresAt: string;
  maxUntil: string;
  minutes: number;
}

export interface HoldTrip {
  vehicleId: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  /** This exact car only (paying for a booking already made) */
  exact?: boolean;
}

export const acquireHold = (trip: HoldTrip) => api<CarHold>('/me/holds', { method: 'POST', body: trip });
export const refreshHold = (id: string) => api<CarHold>(`/me/holds/${encodeURIComponent(id)}/refresh`, { method: 'POST' });
/** Gives the car back at once (never fails: an unanswered release simply runs out on the server). */
export const releaseHold = (id: string) => api(`/me/holds/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
/** The server says the reservation is over (ran out, or the car was booked meanwhile). */
export const holdEnded = (e: unknown) => e instanceof ApiError && e.status === 410;

/** Seconds left on the reservation, ticking every second (0 when it has run out; null without one). */
export function useHoldSecondsLeft(hold: CarHold | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hold) return;
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [hold]);
  if (!hold) return null;
  return Math.max(0, Math.round((Date.parse(hold.expiresAt) - now) / 1000));
}

/** "4:07" */
export const clockLeft = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
