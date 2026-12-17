import { API_URL, ApiError, api, errorFrom, readToken } from '../lib/api';
import type { Customer, IdentityDoc } from '../types';

const enc = encodeURIComponent;
export type OwnerType = 'customer' | 'driver';

export interface IdentityList {
  documents: IdentityDoc[];
  canUpload: boolean;
  /** May open the documents (ID documents & face check: view). */
  canOpen: boolean;
  /** May verify, reject, delete and do the face check (ID documents & face check: edit). */
  canReview: boolean;
  /** Automatic checks (customers; only for people who may open documents). */
  checks?: DocumentChecks;
}

type Match = 'same' | 'partly' | 'different' | 'unknown';

/** Results of the automatic checks the server runs after each upload (Aadhaar QR, licence, face). */
export interface DocumentChecks {
  running: boolean;
  parivahanUrl: string;
  aadhaar?: {
    /** genuine, failed, unverified, not_found, other_qr, old_qr, locked, unreadable */
    status: string;
    checkedAt: string;
    documentKind?: string;
    version?: string;
    last4?: string;
    last4Match?: boolean;
    nameOnCard?: string;
    nameMatch?: Match;
    dobMatch?: Exclude<Match, 'partly'>;
    yearOnly?: boolean;
    gender?: string;
    place?: string;
    mobileMatch?: boolean;
    mobileLinked?: boolean;
    hasPhoto?: boolean;
  };
  licence?: {
    /** ok, problems, unread */
    status: string;
    checkedAt: string;
    number?: string;
    numberFrom?: 'photo' | 'profile';
    numberOk?: boolean;
    state?: string;
    rto?: string;
    issueYear?: number;
    expiry?: string;
    expiryFrom?: 'photo' | 'profile';
    /** A different valid-till date read from the photo (the profile one is shown). */
    expiryOnPhoto?: string;
    stateCode?: string;
    returnDay?: string;
    bookingNo?: string;
    problems: string[];
    pdf?: boolean;
    dob?: string;
  };
  face?: {
    /** same, unsure, different, no_face, not_compared, off */
    status: string;
    checkedAt: string;
    faceKind?: string;
    compared?: { against: string; label: string; score?: number; verdict: string }[];
  };
}

export const listIdentity = (ownerType: OwnerType, ownerId: string) => api<IdentityList>(`/admin/identity/${ownerType}/${enc(ownerId)}`);

/** Uploads a document; the server encrypts it before storing it. */
export async function uploadIdentity(ownerType: OwnerType, ownerId: string, kind: string, file: File): Promise<IdentityDoc> {
  const form = new FormData();
  form.append('file', file);
  const token = readToken();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/admin/identity/${ownerType}/${enc(ownerId)}/documents/${enc(kind)}`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
  } catch {
    throw new ApiError('Cannot reach the KeyGo server. Check your internet connection and try again.', 0);
  }
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

/**
 * Opens a document: the server decrypts it and records who opened it. Returns a temporary address for showing it
 * on this page only (revoke it when done).
 */
export async function openIdentity(docId: string): Promise<{ url: string; type: string }> {
  const token = readToken();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/admin/identity/documents/${enc(docId)}/file`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
  } catch {
    throw new ApiError('Cannot reach the KeyGo server. Check your internet connection and try again.', 0);
  }
  if (!res.ok) throw await errorFrom(res);
  const blob = await res.blob();
  return { url: URL.createObjectURL(blob), type: blob.type };
}

export const reviewIdentity = (docId: string, status: 'Verified' | 'Rejected', reason?: string) =>
  api<IdentityDoc>(`/admin/identity/documents/${enc(docId)}/review`, { method: 'POST', body: { status, reason } });

export const deleteIdentity = (docId: string) => api(`/admin/identity/documents/${enc(docId)}`, { method: 'DELETE' });

export const faceCheck = (customerId: string, result: 'match' | 'no_match', note?: string) =>
  api<{ faceVerification: string }>(`/admin/identity/customer/${enc(customerId)}/face-check`, { method: 'POST', body: { result, note } });

export interface FacePosition {
  available: boolean;
  width: number;
  height: number;
  faces: { x: number; y: number; w: number; h: number; score: number; points: [number, number][] }[];
  brightness: number;
}

/** Where the face is in one small camera frame (counter camera auto-capture). The server keeps nothing. */
export async function facePosition(frame: Blob): Promise<FacePosition> {
  const form = new FormData();
  form.append('file', frame, 'frame.jpg');
  const token = readToken();
  const res = await fetch(`${API_URL}/admin/identity/face-position`, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: form });
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

/** Runs the automatic checks again and returns the new results. */
export const rerunChecks = (customerId: string) => api<DocumentChecks>(`/admin/identity/customer/${enc(customerId)}/checks`, { method: 'POST' });

/** The photo stored inside the Aadhaar QR code (recorded in the audit log). Revoke the address when done. */
export async function openAadhaarPhoto(customerId: string): Promise<string> {
  const token = readToken();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/admin/identity/customer/${enc(customerId)}/aadhaar-photo`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
  } catch {
    throw new ApiError('Cannot reach the KeyGo server. Check your internet connection and try again.', 0);
  }
  if (!res.ok) throw await errorFrom(res);
  return URL.createObjectURL(await res.blob());
}

export interface AuditEntry {
  id: string;
  at: string;
  actorId?: string | null;
  actorName: string;
  actorRole?: string | null;
  action: string;
  subjectName?: string | null;
  detail: Record<string, unknown>;
}

export const identityHistory = (ownerType: OwnerType, ownerId: string) => api<AuditEntry[]>(`/admin/identity/${ownerType}/${enc(ownerId)}/history`);

export const openIdentityLink = (ownerType: OwnerType, ownerId: string) =>
  api<{ token: string; url: string; expiresAt: string }>(`/admin/identity/${ownerType}/${enc(ownerId)}/link`, { method: 'POST', body: { baseUrl: window.location.origin } });

export const closeIdentityLink = (ownerType: OwnerType, ownerId: string) => api(`/admin/identity/${ownerType}/${enc(ownerId)}/link`, { method: 'DELETE' });

export const fetchCustomer = (id: string) => api<Customer>(`/admin/customers/${enc(id)}`);

/** Stores the full Aadhaar number (encrypted on the server); the portal keeps only the masked form. */
export const saveAadhaar = (customerId: string, aadhaarNo: string) => api<{ aadhaarNo: string }>(`/admin/customers/${enc(customerId)}/aadhaar`, { method: 'PUT', body: { aadhaarNo } });

// ---------------------------------------------------------------- phone page (no sign-in)

export interface IdentityLinkInfo {
  ownerType: OwnerType;
  firstName: string;
  via: 'staff-phone' | 'customer-link' | 'booking-form';
  expiresAt: string;
  /** A line to show on the page (e.g. go back to the booking form). */
  hint?: string;
  slots: { kind: string; label: string; photoOnly: boolean; camera: 'user' | 'environment'; status: string; rejectReason?: string }[];
}

export const fetchIdentityLink = (token: string) => api<IdentityLinkInfo>(`/public/id-links/${enc(token)}`, { auth: false });

/** found / found_unsigned / not_found / other_qr / old_qr / locked: could KeyGo read the Aadhaar QR on an ID side just uploaded? */
export type QuickQr = 'found' | 'found_unsigned' | 'not_found' | 'other_qr' | 'old_qr' | 'locked';

export async function uploadViaIdentityLink(token: string, kind: string, file: File): Promise<{ kind: string; label: string; status: string; check?: { qr: QuickQr } }> {
  const form = new FormData();
  form.append('file', file);
  let res: Response;
  try {
    res = await fetch(`${API_URL}/public/id-links/${enc(token)}/documents/${enc(kind)}`, { method: 'POST', body: form });
  } catch {
    throw new ApiError('No internet connection. Check your signal and try again.', 0);
  }
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

/** Labels for audit log actions. */
export const ACTION_LABELS: Record<string, string> = {
  'document.uploaded': 'Uploaded',
  'document.replaced': 'Replaced',
  'document.viewed': 'Opened',
  'document.verified': 'Verified',
  'document.rejected': 'Rejected',
  'document.deleted': 'Deleted',
  'face.match': 'Face check: Match',
  'face.no_match': 'Face check: Not a match',
  'face.reset': 'Face check needed again',
  'licence.details_changed': 'Licence details changed',
  'aadhaar.updated': 'Aadhaar number updated',
  'aadhaar.viewed': 'Full Aadhaar number viewed',
  'profile.filled_from_documents': 'Profile filled in from the documents',
};
