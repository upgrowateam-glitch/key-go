import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** A recorded GPS point (real instant). */
export interface TrackPoint {
  lat: number;
  lng: number;
  at: string;
  speedKmh?: number;
}

/**
 * A piece of a drawn route:
 * - road: snapped onto real roads by OSRM;
 * - raw: straight lines between the recorded points (road snapping off, or the place is outside the road map);
 * - gap: no GPS points for 10 minutes or more while the car moved (phone off, no signal): drawn dashed between the
 *   last and next point, never guessed.
 */
export interface RouteSegment {
  kind: 'road' | 'raw' | 'gap';
  /** [lat, lng] pairs */
  coords: [number, number][];
}

/** No point for this long while the car moved more than GAP_METRES = a signal gap (a parked car is not a gap). */
const GAP_SECONDS = 10 * 60;
const GAP_METRES = 300;
/** Points closer than this to the last kept one add nothing (a parked car). */
const SAME_SPOT_M = 8;
/** Points per OSRM match request (the server is started with --max-matching-size 100). */
const CHUNK = 100;
/** Most points sent for snapping in one request; longer periods are thinned evenly in time first. */
const MAX_MATCH_POINTS = 20_000;
/** How far a recorded point may be from the road it is snapped to (metres): phone GPS is often 10–30 m off. */
const RADIUS_M = 30;

export const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Douglas–Peucker: drops points that add less than `tol` metres of shape (keeps saved routes small). */
export function simplify(coords: [number, number][], tol = 4): [number, number][] {
  if (coords.length < 3) return coords;
  const toXY = (c: [number, number]) => [c[1] * 111320 * Math.cos((c[0] * Math.PI) / 180), c[0] * 110540];
  const pts = coords.map(toXY);
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack: [number, number][] = [[0, coords.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const [x1, y1] = pts[s];
    const [x2, y2] = pts[e];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    let best = -1;
    let bestD = tol;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / len;
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best > 0) {
      keep[best] = 1;
      stack.push([s, best], [best, e]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

/**
 * Road snapping with OSRM (free, open source) running on KeyGo's own VPS: recorded points go in, the same journey
 * comes back drawn along the real roads. Only real Traccar points are used; when OSRM is not set up, is busy, or the
 * place is outside its road map, the recorded points are drawn as they are. Setting: OSRM_URL.
 */
@Injectable()
export class OsrmService {
  private readonly log = new Logger('OSRM');
  private readonly url: string;

  constructor(config: ConfigService) {
    this.url = (config.get<string>('OSRM_URL') ?? '').replace(/\/$/, '');
  }

  get configured() {
    return !!this.url;
  }

  /** Is the road-snapping server answering? (for Settings → Integrations) */
  async healthy() {
    if (!this.url) return false;
    try {
      // A tiny route inside Kerala: any answer from OSRM (even "no route") means it is running
      const res = await fetch(`${this.url}/nearest/v1/driving/76.2711,9.9312`, { signal: AbortSignal.timeout(3000) });
      return res.status < 500;
    } catch {
      return false;
    }
  }

  /** The route as drawn pieces, plus whether road snapping was used for all, some or none of it. */
  async draw(points: TrackPoint[]): Promise<{ segments: RouteSegment[]; snapping: 'all' | 'some' | 'none' | 'off' }> {
    const runs = this.runs(this.thin(points));
    const segments: RouteSegment[] = [];
    let snapped = 0;
    let raw = 0;
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      if (i > 0) {
        const prev = runs[i - 1][runs[i - 1].length - 1];
        segments.push({ kind: 'gap', coords: [[prev.lat, prev.lng], [run[0].lat, run[0].lng]] });
      }
      if (run.length < 2) continue;
      const pieces = this.url ? await this.matchRun(run) : null;
      if (pieces?.length) {
        snapped++;
        segments.push(...pieces);
      } else {
        raw++;
        segments.push({ kind: 'raw', coords: run.map((p) => [p.lat, p.lng]) });
      }
    }
    const snapping = !this.url ? 'off' : raw === 0 && snapped > 0 ? 'all' : snapped > 0 ? 'some' : runs.length ? 'none' : 'off';
    // 6 decimals = about 10 cm: plenty for a map, and the same numbers come back from the saved copy
    const round = (c: [number, number][]) => c.map(([lat, lng]) => [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6] as [number, number]);
    return { segments: segments.map((s) => ({ ...s, coords: round(s.kind === 'gap' ? s.coords : simplify(s.coords)) })), snapping };
  }

  /** Drops repeat points of a parked car, and thins very long periods evenly in time. */
  private thin(points: TrackPoint[]) {
    const out: TrackPoint[] = [];
    for (const p of points) {
      const last = out[out.length - 1];
      if (!last || metres(last, p) >= SAME_SPOT_M) out.push(p);
    }
    if (out.length <= MAX_MATCH_POINTS) return out;
    const step = out.length / MAX_MATCH_POINTS;
    const thinned: TrackPoint[] = [];
    for (let i = 0; i < out.length; i += step) thinned.push(out[Math.floor(i)]);
    if (thinned[thinned.length - 1] !== out[out.length - 1]) thinned.push(out[out.length - 1]);
    return thinned;
  }

  /** Splits at signal gaps: no point for 10 minutes or more and the car is somewhere else (over 300 m) after it. */
  private runs(points: TrackPoint[]) {
    const runs: TrackPoint[][] = [];
    for (const p of points) {
      const run = runs[runs.length - 1];
      const last = run?.[run.length - 1];
      if (!last || ((Date.parse(p.at) - Date.parse(last.at)) / 1000 >= GAP_SECONDS && metres(last, p) > GAP_METRES)) runs.push([p]);
      else run.push(p);
    }
    return runs;
  }

  /** Snaps one gap-free run in chunks of 100 points (each chunk starts on the last point of the one before). */
  private async matchRun(run: TrackPoint[]): Promise<RouteSegment[] | null> {
    const pieces: RouteSegment[] = [];
    let matchedAny = false;
    for (let start = 0; start < run.length - 1; start += CHUNK - 1) {
      const chunk = run.slice(start, start + CHUNK);
      if (chunk.length < 2) break;
      const result = await this.match(chunk);
      if (result === 'down') return null; // OSRM not answering: draw this run as recorded
      if (!result.length) {
        pieces.push({ kind: 'raw', coords: chunk.map((p) => [p.lat, p.lng]) });
        continue;
      }
      matchedAny = true;
      result.forEach((coords, i) => {
        // OSRM split the chunk (a point it could not place): join the pieces with a plain line, never a guessed road
        const prev = i > 0 ? result[i - 1][result[i - 1].length - 1] : null;
        if (prev) pieces.push({ kind: 'raw', coords: [prev, coords[0]] });
        pieces.push({ kind: 'road', coords });
      });
    }
    return matchedAny ? pieces : null;
  }

  /** One OSRM /match call: the matched lines, [] when OSRM could not place the points, 'down' when it did not answer. */
  private async match(chunk: TrackPoint[]): Promise<[number, number][][] | 'down'> {
    const coords = chunk.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    let last = 0;
    // OSRM needs rising whole-second timestamps
    const stamps = chunk.map((p) => (last = Math.max(last + 1, Math.floor(Date.parse(p.at) / 1000)))).join(';');
    const radiuses = chunk.map(() => RADIUS_M).join(';');
    const url = `${this.url}/match/v1/driving/${coords}?geometries=geojson&overview=full&gaps=ignore&tidy=true&timestamps=${stamps}&radiuses=${radiuses}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      const body = (await res.json().catch(() => null)) as { code?: string; matchings?: { geometry: { coordinates: [number, number][] } }[] } | null;
      if (body?.code === 'Ok' && body.matchings?.length) {
        return body.matchings.map((m) => m.geometry.coordinates.map(([lng, lat]) => [lat, lng] as [number, number])).filter((c) => c.length > 1);
      }
      // NoMatch / NoSegment: these points are not near roads on the map (e.g. outside Kerala)
      if (res.status < 500 && body?.code) return [];
      return 'down';
    } catch (e) {
      this.log.warn(`Road snapping did not answer: ${(e as Error).message}`);
      return 'down';
    }
  }
}
