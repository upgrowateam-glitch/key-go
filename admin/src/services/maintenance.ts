import { newId } from '../config/defaults';
import { serverDoc } from '../lib/serverState';
import { TODAY } from '../lib/today';
import { daysBetween, formatKm } from '../lib/format';
import type { MaintenanceReminder, MaintenanceReminderType, Vehicle } from '../types';

/** Services scheduled from the Maintenance section, stored on the server. */
const scheduledDoc = serverDoc<MaintenanceReminder[]>('maintenance.scheduled', []);

/** Recommended odometer interval (km) by service category. */
export const DEFAULT_INTERVAL_KM: Partial<Record<MaintenanceReminderType, number>> = {
  'Oil change': 5000,
  Service: 10000,
  'Brake pad': 15000,
};

/** Within this many km of `dueKm`, an upcoming distance-based service switches to `Due soon`. */
export const KM_DUE_SOON_WINDOW = 500;

export const statusForDueDate = (dueDate: string, today = TODAY): MaintenanceReminder['status'] => {
  const d = daysBetween(today, dueDate);
  return d < 0 ? 'Overdue' : d <= 30 ? 'Due soon' : 'Scheduled';
};

/** Dynamic status considering date AND vehicle odometer trigger (`dueKm`), while preserving `Done`. */
export const effectiveReminderStatus = (
  r: MaintenanceReminder,
  vehicle?: Pick<Vehicle, 'odometerKm'>,
  today = TODAY,
): MaintenanceReminder['status'] => {
  if (r.status === 'Done') return 'Done';
  const dateStatus = statusForDueDate(r.dueDate, today);
  const kmLeft = r.dueKm && vehicle ? r.dueKm - vehicle.odometerKm : undefined;
  const kmStatus: MaintenanceReminder['status'] =
    kmLeft === undefined ? 'Scheduled' : kmLeft <= 0 ? 'Overdue' : kmLeft <= KM_DUE_SOON_WINDOW ? 'Due soon' : 'Scheduled';
  if (dateStatus === 'Overdue' || kmStatus === 'Overdue') return 'Overdue';
  if (dateStatus === 'Due soon' || kmStatus === 'Due soon') return 'Due soon';
  return 'Scheduled';
};

/** Short human hint comparing the vehicle's current odometer against `dueKm`. */
export const odometerTriggerHint = (dueKm: number | undefined, vehicle?: Pick<Vehicle, 'odometerKm'>): string | null => {
  if (!dueKm || !vehicle) return null;
  const diff = dueKm - vehicle.odometerKm;
  if (diff <= 0) return `${formatKm(Math.abs(diff))} past ${formatKm(dueKm)} target`;
  return `${formatKm(diff)} left to ${formatKm(dueKm)}`;
};

export const loadScheduledServices = async () => scheduledDoc.get();

export const scheduleService = (input: Pick<MaintenanceReminder, 'vehicleId' | 'type' | 'dueDate' | 'dueKm'>) =>
  scheduledDoc.set([{ ...input, id: newId('SCH'), status: statusForDueDate(input.dueDate) }, ...scheduledDoc.get()]);

export const completeScheduledService = (id: string) => scheduledDoc.set(scheduledDoc.get().map((r) => (r.id === id ? { ...r, status: 'Done' as const } : r)));

export const isScheduledService = (id: string) => id.startsWith('SCH-');
