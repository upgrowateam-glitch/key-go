import { api } from '../lib/api';

/**
 * Booking form links: staff send a customer a link to a short chat form (no app or sign-in needed), then accept the
 * request (which makes a quotation) or decline it. The server keeps the links; see server booking-forms.service.ts.
 */

/** Documents: the customer sent the answers and is adding a live photo and documents. */
export type FormStatus = 'Open' | 'Documents' | 'Submitted' | 'Accepted' | 'Declined' | 'Cancelled' | 'Expired';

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
  /** Shared by the customer with "Share my location" on the form. */
  pickupLocation?: { lat: number; lng: number; accuracy?: number };
  vehicleId?: string;
  vehicleName?: string;
  withDriver: boolean;
  purpose: string;
  tripReason: string;
  hasLicence: 'Yes' | 'No';
  notes?: string;
  fatherName?: string;
  bloodGroup?: string;
  altPhone?: string;
  address?: string;
  presentAddress?: string;
  pinCode?: string;
  category?: 'Regional' | 'Abroad';
  dlNumber?: string;
  dlExpiry?: string;
  careOfName?: string;
  careOfRelation?: string;
  careOfPhone?: string;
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
  /** When the answers came (before the documents). */
  answeredAt?: string;
  submittedAt?: string;
  decidedAt?: string;
  decidedBy?: string;
  declineReason?: string;
  bookingId?: string;
  customerId?: string;
  /** The customer's ID, licence and selfie: how many are needed, uploaded, verified and rejected. */
  docs?: { needed: number; uploaded: number; verified: number; rejected: number };
  customerAdded?: boolean;
  assignedVehicleName?: string;
  /** The customer's e-signature (the list carries who and when; the picture comes from formSignature). */
  signature?: { kind: 'drawn' | 'image'; signedBy?: string; signedAt?: string; device?: string; ip?: string };
}

/** The signature itself: drawn lines (SVG path in a width × height box) or an uploaded picture, with its signing record. */
export interface FormSignatureFull {
  kind: 'drawn' | 'image';
  path?: string;
  width?: number;
  height?: number;
  image?: string;
  signedBy?: string;
  signedAt?: string;
  statement?: string;
  termsVersion?: number;
  device?: string;
  ip?: string;
  hash?: string;
}

export interface FreeCar {
  id: string;
  name: string;
  type: string;
  seats: number;
  transmission: string;
  fuel: string;
  photo?: string;
  /** Stock picture of the model (public/images/fleet/<photoKey>.png), used when no photo was uploaded. */
  photoKey?: string;
  pricePerDay: number;
  driverPerDay: number;
  estimate: number;
  term: string;
}

/** The customer website the link opens on, when set for this build (the server checks it is a known KeyGo site). */
const SITE = process.env.NEXT_PUBLIC_CUSTOMER_URL || undefined;

export const listForms = () => api<BookingForm[]>('/admin/booking-forms');
export const createForm = (body: { name?: string; phone?: string }) => api<BookingForm>('/admin/booking-forms', { method: 'POST', body: { ...body, siteUrl: SITE, adminUrl: typeof window !== 'undefined' ? window.location.origin : undefined } });
/** Sends the link from KeyGo's WhatsApp number (System → Reminders & Notifications → WhatsApp & SMS Settings); the phone is saved on the link. */
export const sendFormOnWhatsApp = (id: string, phone?: string) =>
  api<{ to: string; form: BookingForm }>(`/admin/booking-forms/${encodeURIComponent(id)}/whatsapp`, { method: 'POST', body: { phone } });
export const cancelForm = (id: string) => api<BookingForm>(`/admin/booking-forms/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
export const carsForForm = (id: string) => api<FreeCar[]>(`/admin/booking-forms/${encodeURIComponent(id)}/cars`);
export const acceptForm = (id: string, vehicleId: string) =>
  api<{ form: BookingForm; bookingId: string; customerId: string; customerAdded: boolean }>(`/admin/booking-forms/${encodeURIComponent(id)}/accept`, { method: 'POST', body: { vehicleId } });
export const formSignature = (id: string) => api<FormSignatureFull>(`/admin/booking-forms/${encodeURIComponent(id)}/signature`);
export const declineForm = (id: string, reason: string) => api<BookingForm>(`/admin/booking-forms/${encodeURIComponent(id)}/decline`, { method: 'POST', body: { reason } });
