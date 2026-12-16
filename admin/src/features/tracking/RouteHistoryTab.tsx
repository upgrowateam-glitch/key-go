'use client';

import { useRouter } from '@/shims/expo-router';
import { useSearchParams } from 'next/navigation';
import { Pause, Play, RefreshCw, Route as RouteIcon, X } from 'lucide-react-native';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Badge, Button, Card, Column, DataTable, EmptyState, Grid, Section, SegmentedControl, StatTile } from '../../components/kit';
import { DateField } from '../../components/ui/DateField';
import { RouteMap, type MapRoute } from '../../components/portal/RouteMap';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { useThemeColors } from '../../theme';
import { fetchAllRoutes, fetchBookingRoute, fetchCarRoute, istDay, istLabel, istToday, minutesLabel, type CarRoute, type RoutePoint, type RouteTrip } from '../../services/routes';
import { useCommonStyles } from '../agreements/listTools';

const PERIODS = ['Today', 'Yesterday', 'Last 7 days', 'Custom'] as const;
type Period = (typeof PERIODS)[number];
const SPEEDS = ['60', '300', '1200'] as const;
type Speed = (typeof SPEEDS)[number];
const ALL = '__all__';
/** Line colours for the all-cars view (one per car). */
const PALETTE = ['#1565C0', '#C62828', '#2E7D32', '#6A1B9A', '#EF6C00', '#00838F', '#AD1457', '#4E342E', '#283593', '#558B2F'];

const toRoute = (r: CarRoute, color: string): MapRoute => ({
  id: r.vehicle?.id ?? 'car',
  label: r.vehicle ? `${r.vehicle.registrationNo} · ${r.vehicle.name}` : 'Car',
  color,
  segments: r.segments ?? [],
  points: r.points ?? [],
  stops: r.stops,
});

/**
 * Route History (Owner, Admin and Manager): where a car went, drawn along the real roads from the points Traccar
 * stored, with a replay that moves through the real recorded times, the trips and the stops. Opens a booking's route
 * with ?booking=ID and a car's with ?vehicle=ID.
 */
export default function RouteHistoryTab() {
  const styles = useCommonStyles();
  const colors = useThemeColors();
  const router = useRouter();
  const params = useSearchParams();
  const { isPhone } = useResponsive();
  const { vehicles } = useApp();
  const bookingId = params.get('booking');

  const tracked = useMemo(() => vehicles.filter((v) => v.status !== 'Sold' && v.gpsDeviceId), [vehicles]);
  const [vehicleId, setVehicleId] = useState<string>(params.get('vehicle') ?? '');
  const [period, setPeriod] = useState<Period>('Today');
  const [fromDay, setFromDay] = useState(istToday());
  const [toDay, setToDay] = useState(istToday());
  const [result, setResult] = useState<{ cars: CarRoute[]; booking?: CarRoute['booking'] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!vehicleId && tracked[0]) setVehicleId(tracked[0].id);
  }, [tracked, vehicleId]);

  const allCars = vehicleId === ALL;
  const range = useMemo(() => {
    if (period === 'Today') return { from: istDay(istToday()), to: new Date().toISOString() };
    if (period === 'Yesterday') return { from: istDay(istToday(-1)), to: istDay(istToday(-1), true) };
    if (period === 'Last 7 days') return { from: istDay(istToday(-6)), to: new Date().toISOString() };
    return { from: istDay(fromDay), to: istDay(toDay < fromDay ? fromDay : toDay, true) };
  }, [period, fromDay, toDay]);
  const tooLong = allCars && (period === 'Last 7 days' || (period === 'Custom' && toDay !== fromDay));

  const load = React.useCallback(() => {
    if (!bookingId && (!vehicleId || tooLong)) return;
    setLoading(true);
    setError('');
    const job: Promise<{ cars: CarRoute[]; booking?: CarRoute['booking'] }> = bookingId
      ? fetchBookingRoute(bookingId).then((r) => ({ cars: [r], booking: r.booking }))
      : allCars
        ? fetchAllRoutes(range.from, range.to).then((r) => ({ cars: r.cars }))
        : fetchCarRoute(vehicleId, range.from, range.to).then((r) => ({ cars: [r] }));
    job.then(setResult, (e: Error) => setError(e.message)).finally(() => setLoading(false));
  }, [bookingId, vehicleId, allCars, range, tooLong]);

  useEffect(() => {
    load();
  }, [load]);

  const shown = useMemo(() => (result?.cars ?? []).filter((c) => c.available && (c.points?.length ?? 0) > 0), [result]);
  const routes = useMemo(() => shown.map((c, i) => toRoute(c, shown.length > 1 ? PALETTE[i % PALETTE.length] : colors.primary)), [shown, colors.primary]);

  // Replay: moves through the real recorded times, sped up
  const timeline = useMemo(() => {
    const items: { p: RoutePoint; car: number }[] = [];
    shown.forEach((c, i) => (c.points ?? []).forEach((p) => items.push({ p, car: i })));
    return items.sort((a, b) => a.p.at.localeCompare(b.p.at));
  }, [shown]);
  const startMs = timeline.length ? Date.parse(timeline[0].p.at) : 0;
  const endMs = timeline.length ? Date.parse(timeline[timeline.length - 1].p.at) : 0;
  const [clock, setClock] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>('300');
  const clockRef = useRef(0);
  useEffect(() => {
    clockRef.current = startMs;
    setClock(startMs);
    setPlaying(false);
  }, [startMs, endMs]);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      clockRef.current = Math.min(endMs, clockRef.current + 200 * Number(speed));
      setClock(clockRef.current);
      if (clockRef.current >= endMs) setPlaying(false);
    }, 200);
    return () => clearInterval(t);
  }, [playing, speed, endMs]);
  const seek = (ms: number) => {
    clockRef.current = ms;
    setClock(ms);
  };

  // Where each car was at the replay time (last recorded point at or before it)
  const cursorOf = (carIdx: number) => {
    const pts = shown[carIdx]?.points ?? [];
    let lo = 0;
    let hi = pts.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (Date.parse(pts[mid].at) <= clock) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found >= 0 ? pts[found] : null;
  };
  const [replayPick, setReplayCar] = useState(0);
  const replayCar = replayPick < shown.length ? replayPick : 0;
  const here = timeline.length && clock > startMs ? cursorOf(replayCar) : null;
  const cursor = here && routes[replayCar] ? { lat: here.lat, lng: here.lng, color: routes[replayCar].color, title: `${istLabel(here.at)} · ${here.speedKmh ?? 0} km/h` } : null;

  const single = shown.length === 1 ? shown[0] : null;
  const trips: (RouteTrip & { car: string; carIdx: number })[] = useMemo(
    () => shown.flatMap((c, carIdx) => (c.trips ?? []).map((t) => ({ ...t, car: c.vehicle?.registrationNo ?? '', carIdx }))).sort((a, b) => a.start.localeCompare(b.start)),
    [shown]
  );
  const unavailable = (result?.cars ?? []).filter((c) => !c.available);
  const notes = Array.from(new Set(shown.flatMap((c) => c.notes ?? [])));
  const totals = shown.reduce((s, c) => ({ km: s.km + (c.summary?.km ?? 0), drive: s.drive + (c.summary?.driveMinutes ?? 0), stops: s.stops + (c.summary?.stopCount ?? 0), max: Math.max(s.max, c.summary?.maxSpeedKmh ?? 0) }), { km: 0, drive: 0, stops: 0, max: 0 });

  type TripRow = RouteTrip & { car: string; carIdx: number };
  const tripColumns: Column<TripRow>[] = [
    ...(shown.length > 1 ? [{ key: 'car', label: 'Car', flex: 0.9, minWidth: 110, value: (t: TripRow) => t.car }] : []),
    { key: 'start', label: 'Started', flex: 1, minWidth: 130, value: (t) => istLabel(t.start) },
    { key: 'end', label: 'Ended', flex: 1, minWidth: 130, value: (t) => istLabel(t.end) },
    { key: 'km', label: 'Distance', flex: 0.6, minWidth: 80, align: 'right', value: (t) => `${t.km} km` },
    { key: 'time', label: 'Drive time', flex: 0.7, minWidth: 90, align: 'right', value: (t) => minutesLabel(t.minutes) },
    { key: 'speed', label: 'Top speed', flex: 0.6, minWidth: 90, align: 'right', value: (t) => `${t.maxSpeedKmh} km/h` },
  ];

  const selectStyle: React.CSSProperties = { padding: '8px 10px', borderRadius: 10, border: `1px solid ${colors.lineStrong}`, background: colors.card, color: colors.txt, fontSize: 14, minWidth: 220 };

  return (
    <View>
      {bookingId ? (
        <Card style={{ marginBottom: 12 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <View style={{ flexShrink: 1 }}>
              <Text style={styles.title}>Trip route of booking {bookingId}</Text>
              <Text style={styles.sub}>
                {result?.booking ? `${result.booking.customerName} · ` : ''}from handover to return{single?.from ? ` · ${istLabel(single.from)} – ${istLabel(single.to!)}` : ''}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button label="Open booking" size="sm" variant="outline" onPress={() => router.push(`/bookings/${encodeURIComponent(bookingId)}` as never)} />
              <Button label="Pick a car instead" size="sm" variant="ghost" icon={(c) => <X size={14} color={c} />} onPress={() => router.push('/tracking?tab=route-history' as never)} />
            </View>
          </View>
        </Card>
      ) : (
        <View style={{ gap: 10, marginBottom: 12 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <select aria-label="Car" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} style={selectStyle}>
              {tracked.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.vehicleNumber} · {v.name}
                </option>
              ))}
              {tracked.length > 1 ? <option value={ALL}>All cars (one day)</option> : null}
            </select>
            <SegmentedControl options={PERIODS} value={period} onChange={setPeriod} />
            <Button label="Refresh" size="sm" variant="outline" icon={(c) => <RefreshCw size={14} color={c} />} onPress={load} />
          </View>
          {period === 'Custom' ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <DateField label="From" value={fromDay} onChange={setFromDay} max={istToday() as never} style={{ minWidth: 180 }} />
              <DateField label="To" value={toDay} onChange={setToDay} min={fromDay as never} max={istToday() as never} rangeFrom={fromDay as never} style={{ minWidth: 180 }} />
            </View>
          ) : null}
          {tooLong ? <Text style={[styles.sub, { color: colors.warning }]}>All cars can be shown one day at a time. Pick Today, Yesterday or one custom day.</Text> : null}
        </View>
      )}

      {!tracked.length && !bookingId ? (
        <Card>
          <EmptyState title="No cars with a GPS device" message="Add the GPS device ID on a car (Fleet → the car → GPS) to see where it went." icon={(c) => <RouteIcon size={22} color={c} />} />
        </Card>
      ) : error ? (
        <Card>
          <EmptyState title="Could not load the route" message={error} action={<Button label="Try again" size="sm" variant="outline" onPress={load} />} />
        </Card>
      ) : (
        <>
          <RouteMap routes={routes} cursor={cursor} height={isPhone ? 300 : 480} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6, alignItems: 'center' }}>
            {loading ? <Badge label="Loading…" tone="info" /> : null}
            <Text style={styles.sub}>Solid line: on roads · dotted: as recorded · grey dashed: no signal · green start, red end, amber stops</Text>
          </View>
          {shown.length > 1 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 6 }}>
              {routes.map((r, i) => (
                <Pressable key={r.id} onPress={() => setReplayCar(i)} accessibilityRole="button" accessibilityLabel={`Replay ${r.label}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View style={{ width: 14, height: 4, borderRadius: 2, backgroundColor: r.color }} />
                  <Text style={[styles.sub, i === replayCar ? { fontWeight: '700' } : null]}>{r.label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {timeline.length > 1 ? (
            <Card style={{ marginTop: 12 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                <Button
                  label={playing ? 'Pause' : clock >= endMs ? 'Replay again' : 'Replay'}
                  size="sm"
                  icon={(c) => (playing ? <Pause size={14} color={c} /> : <Play size={14} color={c} />)}
                  onPress={() => {
                    if (!playing && clock >= endMs) seek(startMs);
                    setPlaying(!playing);
                  }}
                />
                <SegmentedControl options={SPEEDS} value={speed} onChange={setSpeed} labels={{ '60': '1 min/s', '300': '5 min/s', '1200': '20 min/s' }} />
                <Text style={styles.title}>{istLabel(new Date(clock || startMs).toISOString())}</Text>
                {here ? <Text style={styles.sub}>{here.speedKmh ?? 0} km/h</Text> : null}
              </View>
              <input
                type="range"
                aria-label="Replay time"
                min={startMs}
                max={endMs}
                step={1000}
                value={clock || startMs}
                onChange={(e) => seek(Number(e.target.value))}
                style={{ width: '100%', marginTop: 10, accentColor: colors.primary }}
              />
              <Text style={styles.sub}>
                {shown.length > 1 ? `The moving dot follows ${routes[replayCar]?.label} (tap a car name above to follow another). ` : ''}The dot moves through the times the GPS really recorded; between two points it waits at the last one.
              </Text>
            </Card>
          ) : null}

          {shown.length ? (
            <Grid cols={isPhone ? 2 : 4} style={{ marginTop: 12 }}>
              <StatTile label="Distance" value={`${Math.round(totals.km * 10) / 10} km`} hint={shown.length > 1 ? `${shown.length} cars` : undefined} />
              <StatTile label="Drive time" value={minutesLabel(totals.drive)} tone="info" />
              <StatTile label="Stops" value={totals.stops} tone="warning" />
              <StatTile label="Top speed" value={`${totals.max} km/h`} tone={totals.max > 100 ? 'danger' : 'success'} />
            </Grid>
          ) : null}

          {notes.length || unavailable.length || (!loading && result && !shown.length) ? (
            <Card tone="soft" style={{ marginTop: 12 }}>
              {!loading && result && !shown.length && !unavailable.length ? <Text style={styles.sub}>No GPS points were recorded in this period.</Text> : null}
              {unavailable.map((c, i) => (
                <Text key={`u${i}`} style={styles.sub}>
                  {c.vehicle ? `${c.vehicle.registrationNo}: ` : ''}
                  {c.message}
                </Text>
              ))}
              {notes.map((n) => (
                <Text key={n} style={styles.sub}>
                  {n}
                </Text>
              ))}
            </Card>
          ) : null}

          {shown.length ? (
            <Section title="Trips" subtitle={`${trips.length} drive${trips.length === 1 ? '' : 's'} · tap one to jump the replay to it`}>
              <DataTable columns={tripColumns} rows={trips} rowKey={(t) => `${t.car}${t.start}`} onRowPress={(t) => { setPlaying(false); setReplayCar(t.carIdx); seek(Date.parse(t.start)); }} empty={<EmptyState compact title="No drives" message="The car did not move in this period." />} />
            </Section>
          ) : null}
        </>
      )}
    </View>
  );
}
