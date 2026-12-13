/** A customer temporarily holding a car while they finish booking it (up to 10 minutes at a time, 30 at most). */
export interface CarHold {
  customerId: string;
  customerName: string;
  /** ISO time the hold ends unless the customer keeps going */
  until: string;
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

/** "Amal Nair is booking this car right now (held until 10:42 am). Confirming ends their hold." — '' when nobody holds it. */
export function holdWarning(holds: CarHold[] | undefined | null): string {
  if (!holds?.length) return '';
  const who = holds.map((h) => `${h.customerName} (held until ${clock(h.until)})`).join(', ');
  return `${holds.length === 1 ? `${who} is` : `${who} are`} booking this car in the app right now. You can still go ahead; confirming ends their hold and they are told the car is no longer free.`;
}
