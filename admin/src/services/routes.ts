import { api } from '../lib/api';

/** A drawn piece of a route: road = snapped to real roads, raw = straight between recorded points, gap = no signal. */
export interface RouteSegment {
  kind: 'road' | 'raw' | 'gap';
  /** [lat, lng] pairs */
  coords: [number, number][];
}

export interface RoutePoint {
  lat: number;
  lng: number;
  /** Real time (ISO) the GPS recorded this point */
  at: string;
  speedKmh?: number;
}

export interface RouteTrip {
  start: string;
  end: string;
  km: number;
  minutes: number;
  maxSpeedKmh: number;
  avgSpeedKmh: number;
  from: { lat: number; lng: number; address: string | null };
  to: { lat: number; lng: number; address: string | null };
}

export interface RouteStop {
  start: string;
  end: string;
  minutes: number;
  lat: number;
  lng: number;
  address: string | null;
}

export interface CarRoute {
  available: boolean;
  message?: string;
  vehicle?: { id: string; name: string; registrationNo: string };
  from?: string;
  to?: string;
  snapping?: 'all' | 'some' | 'none' | 'off';
  segments?: RouteSegment[];
  points?: RoutePoint[];
  trips?: RouteTrip[];
  stops?: RouteStop[];
  summary?: { km: number; maxSpeedKmh: number; driveMinutes: number; stopCount: number; pointCount: number };
  notes?: string[];
  booking?: { id: string; customerName: string; status: string };
}

const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

export const fetchCarRoute = (vehicleId: string, from: string, to: string) => api<CarRoute>(`/admin/gps/route?${q({ vehicleId, from, to })}`);
export const fetchAllRoutes = (from: string, to: string) => api<{ from: string; to: string; cars: CarRoute[] }>(`/admin/gps/route/all?${q({ from, to })}`);
export const fetchBookingRoute = (bookingId: string) => api<CarRoute>(`/admin/bookings/${encodeURIComponent(bookingId)}/route`);

/** "16 Dec, 10:05 AM" in India time */
export const istLabel = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase().replace(/^(\d+) ([A-Z]{3})/, (_, d, m) => `${d} ${m[0]}${m.slice(1).toLowerCase()}`);

/** "1 h 25 min", "40 min" */
export const minutesLabel = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** A day "YYYY-MM-DD" in India time as a real instant (start of day, or end with end = true). */
export const istDay = (ymd: string, end = false) => new Date(`${ymd}T${end ? '23:59:59' : '00:00:00'}+05:30`).toISOString();

/** Today's date in India "YYYY-MM-DD". */
export const istToday = (offsetDays = 0) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
