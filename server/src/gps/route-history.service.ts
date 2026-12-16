import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { StoreService } from '../domain/store.service';
import { PrismaService } from '../prisma/prisma.service';
import { metres, OsrmService, type RouteSegment, type TrackPoint } from './osrm.service';
import { TraccarService } from './traccar.service';

const DAY = 86_400_000;
/** Traccar keeps 6 months of points (database.historyDays = 183 in traccar.xml); saved drawings follow the same rule. */
const KEEP_DAYS = 183;
const MAX_DAYS_ONE_CAR = 7;
const MAX_DAYS_BOOKING = 31;
const MAX_DAYS_ALL_CARS = 1;
/** Points sent to the browser for the replay (evenly thinned in time; the drawn line keeps its full shape). */
const MAX_REPLAY_POINTS = 5000;
const MAX_REPLAY_POINTS_ALL = 1500;
/** Saved road drawings (only for periods that have ended, so they never change). */
const MAX_SAVED = 200;
/** Booking times are stored as India wall-clock time. */
const IST_MS = 330 * 60_000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

export interface RouteResult {
  available: boolean;
  message?: string;
  vehicle?: { id: string; name: string; registrationNo: string };
  from?: string;
  to?: string;
  /** all / some / none of the drive is snapped to roads; off = road snapping not set up */
  snapping?: 'all' | 'some' | 'none' | 'off';
  segments?: RouteSegment[];
  points?: TrackPoint[];
  trips?: Awaited<ReturnType<TraccarService['history']>>['trips'];
  stops?: Awaited<ReturnType<TraccarService['history']>>['stops'];
  summary?: { km: number; maxSpeedKmh: number; driveMinutes: number; stopCount: number; pointCount: number };
  notes?: string[];
}

/** Evenly thins a list in time, always keeping the first and last point. */
function thinEvenly<T>(list: T[], max: number): T[] {
  if (list.length <= max) return list;
  const step = (list.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => list[Math.round(i * step)]);
}

/**
 * Where a car went, from the points Traccar actually stored (never made-up points): the drive drawn along real roads
 * by KeyGo's own OSRM, each trip and stop, and the points with their times for the replay. For Owner, Admin and
 * Manager (permission area routeHistory); customers only ever see their own car's live position, not this.
 */
@Injectable()
export class RouteHistoryService {
  private readonly log = new Logger('RouteHistory');

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly traccar: TraccarService,
    private readonly osrm: OsrmService,
  ) {}

  /** One car between two real times (at most 7 days). */
  async vehicleRoute(vehicleId: string, fromIso: string, toIso: string): Promise<RouteResult> {
    const { from, to } = this.window(fromIso, toIso, MAX_DAYS_ONE_CAR);
    const vehicle = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { id: true, name: true, registrationNo: true, gpsDeviceId: true } });
    if (!vehicle) throw new NotFoundException('Car not found');
    return this.route(vehicle, from, to, MAX_REPLAY_POINTS);
  }

  /** The car of one booking, from handover to return (or now while the rental is on). */
  async bookingRoute(bookingId: string): Promise<RouteResult & { booking?: Json }> {
    const row = await this.prisma.booking.findUnique({ where: { id: bookingId }, include: { vehicle: { select: { id: true, name: true, registrationNo: true, gpsDeviceId: true } } } });
    if (!row) throw new NotFoundException('Booking not found');
    const booking = { id: row.id, customerName: row.customerName, status: row.status };
    if (row.status !== 'ACTIVE' && row.status !== 'COMPLETED') {
      return { available: false, booking, message: 'The trip route shows once the car is handed over.' };
    }
    const d = obj(row.details);
    const recorded = async (id: unknown) => {
      if (!id) return null;
      const insp = await this.store.get('inspections', String(id));
      const t = typeof insp?.recordedAt === 'string' ? Date.parse(insp.recordedAt) : NaN;
      return Number.isFinite(t) ? new Date(t) : null;
    };
    // Real handover and return times from the inspections; older rentals use the booked times (India time → real)
    const start = (await recorded(d.pickupInspectionId)) ?? new Date(row.pickupAt.getTime() - IST_MS);
    const now = new Date();
    let end = (await recorded(d.returnInspectionId)) ?? (row.status === 'ACTIVE' ? now : new Date((row.completedAt ?? row.returnAt).getTime() - (row.completedAt ? 0 : IST_MS)));
    if (end > now) end = now;
    const notes: string[] = [];
    let from = start;
    if (end.getTime() - from.getTime() > MAX_DAYS_BOOKING * DAY) {
      from = new Date(end.getTime() - MAX_DAYS_BOOKING * DAY);
      notes.push(`This rental is longer than ${MAX_DAYS_BOOKING} days: the last ${MAX_DAYS_BOOKING} days are shown. Pick earlier days in Route History.`);
    }
    const oldest = new Date(now.getTime() - KEEP_DAYS * DAY);
    if (end < oldest) return { available: false, booking, message: 'GPS points are kept for 6 months; this rental is older than that.' };
    if (from < oldest) {
      from = oldest;
      notes.push('GPS points are kept for 6 months: the earlier part of this rental is no longer stored.');
    }
    if (end <= from) return { available: false, booking, message: 'The rental has not run long enough to show a route yet.' };
    const result = await this.route(row.vehicle, from, end, MAX_REPLAY_POINTS);
    return { ...result, booking, notes: [...notes, ...(result.notes ?? [])] };
  }

  /** Every car with a GPS device, for one period of at most a day. */
  async allCars(fromIso: string, toIso: string) {
    const { from, to } = this.window(fromIso, toIso, MAX_DAYS_ALL_CARS);
    const vehicles = await this.prisma.vehicle.findMany({
      where: { status: { not: 'SOLD' }, gpsDeviceId: { not: null } },
      select: { id: true, name: true, registrationNo: true, gpsDeviceId: true },
      orderBy: { name: 'asc' },
    });
    const cars: RouteResult[] = [];
    // One car at a time: keeps the load on Traccar and OSRM small on the shared server
    for (const v of vehicles.filter((v) => key(v.gpsDeviceId))) cars.push(await this.route(v, from, to, MAX_REPLAY_POINTS_ALL));
    return { from: from.toISOString(), to: to.toISOString(), cars };
  }

  private window(fromIso: string, toIso: string, maxDays: number) {
    const from = new Date(fromIso);
    const to = new Date(toIso);
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) throw new BadRequestException('Pick a start and end time.');
    if (to <= from) throw new BadRequestException('The end time must be after the start time.');
    if (to.getTime() - from.getTime() > maxDays * DAY + 60_000) throw new BadRequestException(`Pick at most ${maxDays} day${maxDays === 1 ? '' : 's'} at a time.`);
    const now = new Date();
    return { from, to: to > now ? now : to };
  }

  private async route(vehicle: { id: string; name: string; registrationNo: string; gpsDeviceId: string | null }, from: Date, to: Date, maxPoints: number): Promise<RouteResult> {
    const base = { vehicle: { id: vehicle.id, name: vehicle.name, registrationNo: vehicle.registrationNo }, from: from.toISOString(), to: to.toISOString() };
    if (!this.traccar.configured) return { ...base, available: false, message: 'The GPS tracking server is not set up yet.' };
    if (!key(vehicle.gpsDeviceId)) return { ...base, available: false, message: 'This car has no GPS device ID. Add it in Fleet → the car → GPS.' };
    let history: Awaited<ReturnType<TraccarService['history']>>;
    try {
      const device = await this.traccar.deviceNumber(vehicle.gpsDeviceId!);
      if (device == null) return { ...base, available: false, message: `No device "${vehicle.gpsDeviceId}" in Traccar. Check the GPS device ID on the car.` };
      history = await this.traccar.history(device, from, to);
    } catch (e) {
      return { ...base, available: false, message: `Could not read the GPS history: ${(e as Error).message}` };
    }
    const { points, trips, stops } = history;
    if (!points.length) return { ...base, available: true, snapping: this.osrm.configured ? 'none' : 'off', segments: [], points: [], trips, stops, summary: { km: 0, maxSpeedKmh: 0, driveMinutes: 0, stopCount: stops.length, pointCount: 0 }, notes: ['No GPS points were recorded in this period.'] };

    const drawing = await this.drawing(vehicle.gpsDeviceId!, from, to, points);
    const tripKm = trips.reduce((s, t) => s + t.km, 0);
    let pathKm = 0;
    for (let i = 1; i < points.length; i++) pathKm += metres(points[i - 1], points[i]) / 1000;
    const notes: string[] = [];
    if (drawing.snapping === 'off') notes.push('Road snapping is not set up yet: lines are drawn straight between the recorded points.');
    if (drawing.snapping === 'some') notes.push('Some parts could not be matched to a road and are drawn as recorded.');
    if (drawing.snapping === 'none') notes.push('These points could not be matched to roads (or the road server did not answer): drawn as recorded.');
    if (drawing.segments.some((s) => s.kind === 'gap')) notes.push('Dashed lines: no GPS signal for 10 minutes or more there, so the real path is not known.');
    return {
      ...base,
      available: true,
      snapping: drawing.snapping,
      segments: drawing.segments,
      points: thinEvenly(points, maxPoints),
      trips,
      stops,
      summary: {
        km: Math.round((tripKm || pathKm) * 10) / 10,
        // Traccar's trip report also counts points it filtered out, so its top speed is included
        maxSpeedKmh: Math.max(points.reduce((m, p) => Math.max(m, p.speedKmh ?? 0), 0), ...trips.map((t) => t.maxSpeedKmh)),
        driveMinutes: trips.reduce((s, t) => s + t.minutes, 0),
        stopCount: stops.length,
        pointCount: points.length,
      },
      notes,
    };
  }

  /** The drawn line: from the saved copy when this period has ended and was fully snapped before, else drawn now. */
  private async drawing(deviceId: string, from: Date, to: Date, points: TrackPoint[]) {
    const ended = to.getTime() < Date.now() - 10 * 60_000;
    const cacheKey = `${key(deviceId)}|${from.toISOString()}|${to.toISOString()}|${points.length}`;
    if (ended && this.osrm.configured) {
      const saved = await this.prisma.gpsRouteCache.findUnique({ where: { key: cacheKey } }).catch(() => null);
      if (saved && Array.isArray(saved.segments)) return { segments: saved.segments as unknown as RouteSegment[], snapping: 'all' as const };
    }
    const drawn = await this.osrm.draw(points);
    // Saved only when every part was snapped, so a later visit never keeps a worse drawing
    if (ended && drawn.snapping === 'all') {
      await this.prisma.gpsRouteCache
        .upsert({ where: { key: cacheKey }, create: { key: cacheKey, segments: drawn.segments as unknown as Prisma.InputJsonValue }, update: {} })
        .then(() => this.prune())
        .catch((e) => this.log.warn(`Could not save the route drawing: ${(e as Error).message}`));
    }
    return drawn;
  }

  private async prune() {
    await this.prisma.gpsRouteCache.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_DAYS * DAY) } } });
    const extra = (await this.prisma.gpsRouteCache.count()) - MAX_SAVED;
    if (extra > 0) {
      const oldest = await this.prisma.gpsRouteCache.findMany({ orderBy: { createdAt: 'asc' }, take: extra, select: { key: true } });
      await this.prisma.gpsRouteCache.deleteMany({ where: { key: { in: oldest.map((o) => o.key) } } });
    }
  }
}
