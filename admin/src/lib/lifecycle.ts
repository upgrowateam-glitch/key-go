import { Booking } from '../types';
import { TODAY } from './today';
import { daysBetween } from './format';

/** The rental workflow, in order. Each step maps to a screen in the app. */
export const RENTAL_STEPS = [
  { key: 'quote', label: 'Quote' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'agreement', label: 'Agreement' },
  { key: 'pickup', label: 'Pickup inspection' },
  { key: 'active', label: 'On rent' },
  { key: 'return', label: 'Return inspection' },
  { key: 'completed', label: 'Completed' },
] as const;

export type RentalStepKey = (typeof RENTAL_STEPS)[number]['key'];

/**
 * Index of the step currently in progress; earlier steps are done.
 * Returns RENTAL_STEPS.length once the rental is completed.
 */
export function currentStepIndex(b: Booking): number {
  if (b.status === 'Completed') return RENTAL_STEPS.length;
  if (b.status === 'Quoted' || b.status === 'Pending' || b.status === 'Cancelled') return 0;
  if (!b.agreementId) return 2;
  if (!b.pickupInspectionId) return 3;
  if (!b.returnInspectionId) return 4; // on rent
  return 6; // returned, awaiting settlement
}

/** What the operator should do next, with the route that does it. */
export function nextAction(b: Booking): { label: string; href: string } | null {
  if (b.status === 'Cancelled') return null;
  const id = encodeURIComponent(b.id);
  switch (currentStepIndex(b)) {
    case 0:
      return { label: 'Confirm booking', href: `/bookings/${id}` };
    case 2:
      return { label: 'Sign agreement', href: `/bookings/${id}/agreement` };
    case 3:
      return { label: 'Pickup inspection', href: `/bookings/${id}/inspection?type=Pickup` };
    case 4:
      return { label: 'Return inspection', href: `/bookings/${id}/inspection?type=Return` };
    case 6:
      return { label: 'Settle & complete', href: `/bookings/${id}` };
    default:
      return null;
  }
}

/** Parses 'YYYY-MM-DD' + '10:00 AM' / '18:00' into an IST epoch timestamp (ms). */
export function parseIstDateTime(date: string, time = '10:00 AM'): number {
  const m = time.trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  let hh = m ? parseInt(m[1], 10) : 10;
  const mm = m ? parseInt(m[2], 10) : 0;
  const meridiem = m?.[3]?.toUpperCase();
  if (meridiem === 'PM' && hh < 12) hh += 12;
  if (meridiem === 'AM' && hh === 12) hh = 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  return Date.parse(`${date}T${pad(hh)}:${pad(mm)}:00+05:30`);
}

/** True when an active rental is past its scheduled return date and time. */
export function isOverdue(b: Booking, today = TODAY) {
  if (b.status !== 'Active') return false;
  const dayDiff = daysBetween(b.returnDate, today);
  if (dayDiff > 0) return true;
  if (dayDiff === 0) {
    const dueMs = parseIstDateTime(b.returnDate, b.returnTime);
    return Number.isFinite(dueMs) && Date.now() > dueMs;
  }
  return false;
}

/** Compact overdue string: e.g. 'Overdue 2d' or 'Overdue 4h'. */
export function overdueLabel(b: Booking, today = TODAY): string {
  const dayDiff = daysBetween(b.returnDate, today);
  if (dayDiff > 0) return `Overdue ${dayDiff}d`;
  const hrs = Math.max(1, Math.round((Date.now() - parseIstDateTime(b.returnDate, b.returnTime)) / 3_600_000));
  return `Overdue ${hrs}h`;
}

/** Current return status of a rental. */
export function returnStatusLabel(b: Booking, today = TODAY): { label: string; tone: 'success' | 'warning' | 'danger' | 'info' } {
  if (b.status === 'Completed') return { label: 'Returned · Closed', tone: 'success' };
  if (b.returnInspectionId) return { label: 'Inspected · Ready to settle', tone: 'warning' };
  if (isOverdue(b, today)) return { label: overdueLabel(b, today), tone: 'danger' };
  if (b.returnDate === today) return { label: `Due today · ${b.returnTime}`, tone: 'warning' };
  return { label: 'Out on trip', tone: 'info' };
}

/** Total rental duration string including approved hour extensions. */
export function rentalDurationLabel(b: Booking): string {
  const base = `${b.days} day${b.days === 1 ? '' : 's'}`;
  return b.extraHours ? `${base} + ${b.extraHours}h` : base;
}

/** Days of the rental elapsed so far (for active rentals). */
export function elapsedDays(b: Booking, today = TODAY) {
  return Math.max(0, Math.min(b.days + 30, daysBetween(b.pickupDate, today)));
}

/** Whether the T-2 pickup reminder is scheduled/sent for a booking. */
export function reminderState(b: Booking, today = TODAY): 'sent' | 'scheduled' | 'none' {
  if (!b.reminderScheduledFor || b.status === 'Cancelled' || b.status === 'Completed') {
    return b.reminderSent ? 'sent' : 'none';
  }
  if (b.reminderSent) return 'sent';
  return daysBetween(today, b.reminderScheduledFor) >= 0 ? 'scheduled' : 'none';
}
