import type { Layer, Map as LeafletMap } from 'leaflet';
import { API_URL } from './api';

/**
 * The map under KeyGo's car dots and routes. When KeyGo's server has its own map file of Kerala (made from
 * OpenStreetMap and kept on KeyGo's VPS), it is drawn from there, so the admin does not load map pictures from the
 * public OpenStreetMap servers. Without the file it falls back to the standard OpenStreetMap map, as before.
 */
type MapStatus = { selfHosted: boolean; updatedAt: string | null };
let status: Promise<MapStatus> | null = null;

const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

function mapStatus(): Promise<MapStatus> {
  status ??= fetch(`${API_URL}/public/map/status`)
    .then((r) => (r.ok ? (r.json() as Promise<MapStatus>) : { selfHosted: false, updatedAt: null }))
    .catch(() => ({ selfHosted: false, updatedAt: null }));
  return status;
}

/** Adds the base map to a Leaflet map and returns the layer. */
export async function addBaseMap(L: typeof import('leaflet'), map: LeafletMap): Promise<Layer> {
  const { selfHosted, updatedAt } = await mapStatus();
  if (selfHosted) {
    try {
      const { leafletLayer } = await import('protomaps-leaflet');
      const layer = leafletLayer({
        // The date makes browsers fetch the new file after the map is updated
        url: `${API_URL}/public/map/tiles.pmtiles${updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : ''}`,
        flavor: 'light',
        lang: 'en',
        maxDataZoom: 15,
        maxZoom: 19,
        attribution: OSM_ATTRIBUTION,
      }) as unknown as Layer;
      layer.addTo(map);
      return layer;
    } catch {
      // fall through to the public map
    }
  }
  return L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTRIBUTION }).addTo(map);
}
