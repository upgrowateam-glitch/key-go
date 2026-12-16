'use client';

import 'leaflet/dist/leaflet.css';
import React, { useEffect, useRef } from 'react';
import type { CircleMarker, LayerGroup, Map as LeafletMap } from 'leaflet';
import { useThemeColors } from '../../theme';
import { addBaseMap } from '../../lib/mapTiles';
import { istLabel, minutesLabel, type RoutePoint, type RouteSegment, type RouteStop } from '../../services/routes';

export interface MapRoute {
  id: string;
  label: string;
  color: string;
  segments: RouteSegment[];
  points: RoutePoint[];
  stops?: RouteStop[];
}

const DEFAULT_CENTER: [number, number] = [11.87, 75.37];

const popupOf = (title: string, lines: string[]) => {
  const el = document.createElement('div');
  const strong = document.createElement('strong');
  strong.textContent = title;
  el.appendChild(strong);
  for (const l of lines) {
    el.appendChild(document.createElement('br'));
    el.appendChild(document.createTextNode(l));
  }
  return el;
};

/**
 * Where cars went: road-snapped lines (solid), parts drawn as recorded (thin dotted), signal gaps (grey dashed),
 * start (green), end (red) and stops (amber). `cursor` is the replay position.
 */
export function RouteMap({ routes, cursor, height = 460 }: { routes: MapRoute[]; cursor?: { lat: number; lng: number; color: string; title: string } | null; height?: number }) {
  const colors = useThemeColors();
  const box = useRef<HTMLDivElement | null>(null);
  const map = useRef<LeafletMap | null>(null);
  const layer = useRef<LayerGroup | null>(null);
  const cursorDot = useRef<CircleMarker | null>(null);
  const Lref = useRef<typeof import('leaflet') | null>(null);

  // Draw the routes (and fit the map to them) whenever they change
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (Lref.current ??= await import('leaflet'));
      if (cancelled || !box.current) return;
      if (!map.current) {
        map.current = L.map(box.current, { zoomControl: true, attributionControl: true }).setView(DEFAULT_CENTER, 9);
        void addBaseMap(L, map.current);
        layer.current = L.layerGroup().addTo(map.current);
      }
      layer.current!.clearLayers();
      const all: [number, number][] = [];
      for (const r of routes) {
        for (const s of r.segments) {
          if (s.coords.length < 2) continue;
          const style =
            s.kind === 'road'
              ? { color: r.color, weight: 4, opacity: 0.9 }
              : s.kind === 'raw'
                ? { color: r.color, weight: 3, opacity: 0.7, dashArray: '2 7' }
                : { color: colors.muted, weight: 3, opacity: 0.8, dashArray: '8 8' };
          const line = L.polyline(s.coords, style);
          line.bindTooltip(s.kind === 'gap' ? `${r.label}: no GPS signal here` : s.kind === 'raw' ? `${r.label}: drawn as recorded` : r.label, { sticky: true });
          line.addTo(layer.current!);
          all.push(...s.coords);
        }
        if (!r.segments.length && r.points.length > 1) {
          // Nothing drawn yet (should not happen): show the recorded points joined up
          L.polyline(r.points.map((p) => [p.lat, p.lng] as [number, number]), { color: r.color, weight: 3, dashArray: '2 7' }).addTo(layer.current!);
        }
        const first = r.points[0];
        const last = r.points[r.points.length - 1];
        for (const s of r.stops ?? []) {
          L.circleMarker([s.lat, s.lng], { radius: 6, color: '#FFFFFF', weight: 2, fillColor: colors.warning, fillOpacity: 1 })
            .bindPopup(popupOf(`Stopped ${minutesLabel(s.minutes)}`, [`${istLabel(s.start)} – ${istLabel(s.end)}`, ...(s.address ? [s.address] : []), r.label]))
            .addTo(layer.current!);
          all.push([s.lat, s.lng]);
        }
        if (first) {
          L.circleMarker([first.lat, first.lng], { radius: 8, color: '#FFFFFF', weight: 2, fillColor: colors.success, fillOpacity: 1 })
            .bindPopup(popupOf('Start', [istLabel(first.at), r.label]))
            .addTo(layer.current!);
          all.push([first.lat, first.lng]);
        }
        if (last && last !== first) {
          L.circleMarker([last.lat, last.lng], { radius: 8, color: '#FFFFFF', weight: 2, fillColor: colors.danger, fillOpacity: 1 })
            .bindPopup(popupOf('End', [istLabel(last.at), r.label]))
            .addTo(layer.current!);
          all.push([last.lat, last.lng]);
        }
      }
      if (all.length) map.current.fitBounds(L.latLngBounds(all).pad(0.15), { maxZoom: 16 });
      cursorDot.current = null;
    })();
    return () => {
      cancelled = true;
    };
  }, [routes, colors]);

  // The replay dot moves without redrawing or refitting
  useEffect(() => {
    const L = Lref.current;
    if (!L || !map.current || !layer.current) return;
    if (!cursor) {
      if (cursorDot.current) layer.current.removeLayer(cursorDot.current);
      cursorDot.current = null;
      return;
    }
    if (!cursorDot.current) {
      cursorDot.current = L.circleMarker([cursor.lat, cursor.lng], { radius: 10, color: '#FFFFFF', weight: 3, fillColor: cursor.color, fillOpacity: 1 }).addTo(layer.current);
    } else cursorDot.current.setLatLng([cursor.lat, cursor.lng]);
    cursorDot.current.setStyle({ fillColor: cursor.color });
    cursorDot.current.bindTooltip(cursor.title, { direction: 'top', offset: [0, -10] });
    cursorDot.current.bringToFront();
  }, [cursor]);

  useEffect(
    () => () => {
      map.current?.remove();
      map.current = null;
    },
    []
  );

  return <div ref={box} style={{ height, width: '100%', borderRadius: 14, overflow: 'hidden', border: `1px solid ${colors.line}`, zIndex: 0 }} role="region" aria-label="Map of car routes" />;
}
