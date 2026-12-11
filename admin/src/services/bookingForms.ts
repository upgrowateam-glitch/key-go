import { api } from '../lib/api';

/**
 * Booking form links: staff send a customer a link to a short chat form (no app or sign-in needed), then accept the
 * request (which makes a quotation) or decline it. The server keeps the links; see server booking-forms.service.ts.
 */

export type FormStatus = 'Open' | 'Submitted' | 'Accepted' | 'Declined' | 'Cancelled' | 'Expired';

export interface FormAnswers {
  name: string;
  phone: string;
  email?: string;
  dob: string;
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
  branch: string;
  vehicleId?: string;
  vehicleName?: string;
  withDriver: boolean;
  purpose: string;
  tripReason: string;
  hasLicence: 'Yes' | 'No';
  notes?: string;
}

export interface BookingForm {
  id: string;
  url: string;
  status: FormStatus;
  createdAt: string;
  createdBy?: string;
  expiresAt: string;
  prefill?: { name?: string; phone?: string };
  answers?: FormAnswers;
  submittedAt?: string;
  decidedAt?: string;
  decidedBy?: string;
  declineReason?: string;
  bookingId?: string;
  customerId?: string;
  customerAdded?: boolean;
  assignedVehicleName?: string;
}

export interface FreeCar {
  id: string;
  name: string;
  type: string;
  seats: number;
  transmission: string;
  fuel: string;
  photo?: string;
  pricePerDay: number;
  driverPerDay: number;
  estimate: number;
  term: string;
}

/** The customer website the link opens on, when set for this build (the server checks it is a known KeyGo site). */
const SITE = process.env.NEXT_PUBLIC_CUSTOMER_URL || undefined;

export const listForms = () => api<BookingForm[]>('/admin/booking-forms');
export const createForm = (body: { name?: string; phone?: string }) => api<BookingForm>('/admin/booking-forms', { method: 'POST', body: { ...body, siteUrl: SITE } });
export const cancelForm = (id: string) => api<BookingForm>(`/admin/booking-forms/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
export const carsForForm = (id: string) => api<FreeCar[]>(`/admin/booking-forms/${encodeURIComponent(id)}/cars`);
export const acceptForm = (id: string, vehicleId: string) =>
  api<{ form: BookingForm; bookingId: string; customerId: string; customerAdded: boolean }>(`/admin/booking-forms/${encodeURIComponent(id)}/accept`, { method: 'POST', body: { vehicleId } });
export const declineForm = (id: string, reason: string) => api<BookingForm>(`/admin/booking-forms/${encodeURIComponent(id)}/decline`, { method: 'POST', body: { reason } });
