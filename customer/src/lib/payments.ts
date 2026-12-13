import { Booking } from '../types';

/** The advance already paid with a booking request (part of the rent). */
export const advancePaid = (b: Booking) => (b.request && b.request.method !== 'Test' ? b.request.advance : 0);

/**
 * What the next payment step asks for: to request a booking, the deposit plus the advance; once confirmed, the rest
 * of the rent (the trip total less the advance already paid).
 */
export function amountDue(b: Booking) {
  if (b.status === 'Cancelled' || b.status === 'Completed') return 0;
  if (b.status === 'Quoted' || b.status === 'Pending') return b.request ? 0 : b.depositAmount + (b.advanceAmount ?? 0);
  if (b.paymentStatus === 'Unpaid') return b.depositAmount;
  if (b.paymentStatus === 'Deposit paid') return Math.max(0, b.totalAmount - advancePaid(b));
  return 0;
}
