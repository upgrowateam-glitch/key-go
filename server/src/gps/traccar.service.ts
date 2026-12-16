import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface GpsPosition {
  /** The device identifier as set in Traccar (and on the car as "GPS device ID"). */
  deviceId: string;
  name: string;
  /** online / offline / unknown, as Traccar reports it. */
  status: string;
  lat: number | null;
  lng: number | null;
  speedKmh: number | null;
  /** When the device last reported (ISO time). */
  at: string | null;
  ignition: boolean | null;
  /** Total distance the device has measured (km), from Traccar's totalDistance (or the vehicle odometer it reports). */
  totalKm: number | null;
}

/** Traccar reports distance in metres (totalDistance, or odometer from the vehicle). */
const totalKmOf = (attrs: Record<string, unknown> | undefined) => {
  const m = Number(attrs?.totalDistance ?? attrs?.odometer);
  return Number.isFinite(m) && m > 0 ? Math.round(m / 100) / 10 : null;
};

const KNOTS_TO_KMH = 1.852;

/**
 * Reads live car locations from Traccar (the GPS tracking server KeyGo runs next to the API).
 * Phones with the Traccar Client app and GPS devices send their location to Traccar; KeyGo matches a device to a
 * car through the car's "GPS device ID". Settings: TRACCAR_URL, TRACCAR_EMAIL, TRACCAR_PASSWORD.
 */
@Injectable()
export class TraccarService {
  private readonly log = new Logger('Traccar');
  private readonly url: string;
  private readonly auth: string;
  private cache: { at: number; positions: GpsPosition[] } | null = null;

  constructor(config: ConfigService) {
    this.url = (config.get<string>('TRACCAR_URL') ?? '').replace(/\/$/, '');
    const email = config.get<string>('TRACCAR_EMAIL') ?? '';
    const password = config.get<string>('TRACCAR_PASSWORD') ?? '';
    this.auth = email && password ? `Basic ${Buffer.from(`${email}:${password}`).toString('base64')}` : '';
  }

  get configured() {
    return !!this.url && !!this.auth;
  }

  private async get<T>(path: string, timeoutMs = 8000): Promise<T> {
    const res = await fetch(`${this.url}${path}`, { headers: { Authorization: this.auth, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401) throw new Error('Traccar refused the sign-in. Check TRACCAR_EMAIL and TRACCAR_PASSWORD.');
    if (!res.ok) throw new Error(`Traccar answered ${res.status}.`);
    return (await res.json()) as T;
  }

  /** Latest position of every device, cached for 10 seconds so many screens do not flood Traccar. */
  async positions(): Promise<GpsPosition[]> {
    if (!this.configured) return [];
    if (this.cache && Date.now() - this.cache.at < 10_000) return this.cache.positions;
    try {
      const [devices, fixes] = await Promise.all([
        this.get<{ id: number; uniqueId: string; name: string; status: string; positionId?: number; lastUpdate?: string }[]>('/api/devices'),
        this.get<{ deviceId: number; latitude: number; longitude: number; speed: number; fixTime: string; attributes?: Record<string, unknown> }[]>('/api/positions'),
      ]);
      const byDevice = new Map(fixes.map((p) => [p.deviceId, p]));
      const positions = devices.map((d) => {
        const p = byDevice.get(d.id);
        return {
          deviceId: d.uniqueId,
          name: d.name,
          status: d.status ?? 'unknown',
          lat: p?.latitude ?? null,
          lng: p?.longitude ?? null,
          speedKmh: p ? Math.round(p.speed * KNOTS_TO_KMH) : null,
          at: p?.fixTime ?? d.lastUpdate ?? null,
          ignition: typeof p?.attributes?.ignition === 'boolean' ? (p.attributes.ignition as boolean) : null,
          totalKm: totalKmOf(p?.attributes),
        };
      });
      this.cache = { at: Date.now(), positions };
      return positions;
    } catch (e) {
      this.log.warn(`Could not read positions: ${(e as Error).message}`);
      throw e;
    }
  }

  /** Traccar's own number for a device, from the identifier staff type on the car (null when no such device). */
  async deviceNumber(identifier: string): Promise<number | null> {
    const key = identifier.trim().toLowerCase();
    if (!key) return null;
    const devices = await this.get<{ id: number; uniqueId: string }[]>('/api/devices');
    return devices.find((d) => d.uniqueId.trim().toLowerCase() === key)?.id ?? null;
  }

  /**
   * Stored history from Traccar's reports, exactly as recorded: every saved point (route), each drive (trips) and
   * each time the car stood still (stops). Times are real instants.
   */
  async history(device: number, from: Date, to: Date) {
    const q = `deviceId=${device}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
    const [route, trips, stops] = await Promise.all([
      this.get<TraccarPoint[]>(`/api/reports/route?${q}`, 30_000),
      this.get<TraccarTrip[]>(`/api/reports/trips?${q}`, 30_000),
      this.get<TraccarStop[]>(`/api/reports/stops?${q}`, 30_000),
    ]);
    const kmh = (knots: unknown) => Math.round((Number(knots) || 0) * KNOTS_TO_KMH);
    return {
      points: route
        .filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && (p.valid ?? true))
        .map((p) => ({ lat: p.latitude, lng: p.longitude, at: p.fixTime, speedKmh: kmh(p.speed) }))
        .sort((a, b) => a.at.localeCompare(b.at)),
      trips: trips.map((t) => ({
        start: t.startTime,
        end: t.endTime,
        km: Math.round((Number(t.distance) || 0) / 100) / 10,
        minutes: Math.round((Number(t.duration) || 0) / 60000),
        maxSpeedKmh: kmh(t.maxSpeed),
        avgSpeedKmh: kmh(t.averageSpeed),
        from: { lat: t.startLat, lng: t.startLon, address: t.startAddress ?? null },
        to: { lat: t.endLat, lng: t.endLon, address: t.endAddress ?? null },
      })),
      stops: stops.map((s) => ({
        start: s.startTime,
        end: s.endTime,
        minutes: Math.round((Number(s.duration) || 0) / 60000),
        lat: s.latitude,
        lng: s.longitude,
        address: s.address ?? null,
      })),
    };
  }
}

interface TraccarPoint {
  latitude: number;
  longitude: number;
  fixTime: string;
  speed: number;
  valid?: boolean;
}
interface TraccarTrip {
  startTime: string;
  endTime: string;
  distance: number;
  duration: number;
  maxSpeed: number;
  averageSpeed: number;
  startLat: number;
  startLon: number;
  endLat: number;
  endLon: number;
  startAddress?: string | null;
  endAddress?: string | null;
}
interface TraccarStop {
  startTime: string;
  endTime: string;
  duration: number;
  latitude: number;
  longitude: number;
  address?: string | null;
}
