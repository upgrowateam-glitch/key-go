import type { Vehicle } from '../types';

/**
 * Identical cars (same model name and daily price) are shown once, like seats of one kind; each is still its own
 * vehicle with its own ID, and the server gives one to each customer when they reserve.
 */
const keyOf = (v: Vehicle) => `${v.name.trim().toLowerCase()}|${v.pricePerDay}`;

export const sameCar = (a: Vehicle, b: Vehicle) => keyOf(a) === keyOf(b);

/** One card per model and price: an available unit stands for the group, with how many units are free now. */
export function groupUnits(vehicles: Vehicle[]): Vehicle[] {
  const groups = new Map<string, Vehicle[]>();
  for (const v of vehicles) {
    const k = keyOf(v);
    groups.set(k, [...(groups.get(k) ?? []), v]);
  }
  return [...groups.values()].map((units) => {
    const free = units.filter((u) => u.status === 'Available');
    const lead = free[0] ?? units[0];
    return units.length === 1 ? lead : { ...lead, unitCount: units.length, availableUnits: free.length };
  });
}
