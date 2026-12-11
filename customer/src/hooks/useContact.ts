import { useEffect, useState } from 'react';
import { api } from '../lib/api';

export interface CompanyContact {
  name: string;
  phone: string;
  email: string;
  address: string;
  supportHours: string;
  website: string;
  /** 24/7 roadside helpline (Settings → Company profile, or KeyGo's temporary number). */
  roadsidePhone?: string;
  /** True only when Razorpay online payment is switched on. */
  onlinePayments?: boolean;
  /** Where customers collect their car: the active branches from Settings → Branches. */
  branches?: PickupBranch[];
}

export interface PickupBranch {
  id: string;
  name: string;
  city: string;
  address: string;
  phone: string;
  /** Google Maps share link set in the admin portal; empty when not set. */
  mapsUrl: string;
}

/** What a booking keeps as its pickup location: "Kannur Main, Kannur". */
export const branchLabel = (b: PickupBranch) => (b.city && !b.name.toLowerCase().includes(b.city.toLowerCase()) ? `${b.name}, ${b.city}` : b.name);

/** The branch in Google Maps: the link set by KeyGo, or a search for its name and address. */
export const branchMapsUrl = (b: { name: string; address: string; city?: string; mapsUrl?: string }) =>
  b.mapsUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([b.name, b.address, b.city].filter(Boolean).join(', '))}`;

let cached: CompanyContact | null = null;

/** KeyGo's phone, email and support hours, as entered in the admin portal's company settings. */
export function useContact() {
  const [contact, setContact] = useState<CompanyContact | null>(cached);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (cached) return;
    let alive = true;
    api<CompanyContact>('/public/contact', { auth: false })
      .then((c) => {
        cached = c;
        if (alive) setContact(c);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);
  return { contact, loading: !contact && !failed, failed };
}

/** Digits for wa.me / tel: links; a 10-digit Indian number gets the 91 country code. */
export function phoneDigits(phone: string) {
  const d = phone.replace(/\D/g, '');
  return d.length === 10 ? `91${d}` : d;
}
