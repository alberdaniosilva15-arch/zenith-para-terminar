// Mapa principal Google Maps JavaScript API (passageiro/motorista).
// A chave é pedida ao servidor em runtime (não vai no bundle) e o script é
// carregado dinamicamente. Se falhar, o Map3D cai para o Mapbox existente.
import { supabase, edgeFunctionUrl, SUPABASE_PUBLISHABLE_KEY } from './supabase';
import type { LatLng } from '../types';

type GoogleMapsApi = typeof google;
let googleMap: google.maps.Map | null = null;
let googleNs: GoogleMapsApi | null = null;
let centerMarker: google.maps.Marker | null = null;
let routePolyline: google.maps.Polyline | null = null;
let pendingRoute: GeoJSON.LineString | null = null;
const markers = new Map<string, google.maps.Marker>();
let loadPromise: Promise<GoogleMapsApi | null> | null = null;
let keyPromise: Promise<string | null> | null = null;

const KEY_STORAGE = 'zr-gmap-key-runtime';

export const GOOGLE_DARK_STYLES: google.maps.MapTypeStyle[] = [
  { elementType: 'geometry', stylers: [{ color: '#0b0b0d' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#b4b4bb' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#050506' }] },
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#3a3a42' }] },
  { featureType: 'poi', elementType: 'geometry', stylers: [{ color: '#141418' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#8a8a93' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#2a2a30' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#101014' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#9a9aa3' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0a1a26' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#5b7a8c' }] },
];

async function fetchMapsKey(): Promise<string | null> {
  try {
    const cached = sessionStorage.getItem(KEY_STORAGE);
    if (cached) return cached;
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return null;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(edgeFunctionUrl('gemini-proxy'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ action: 'google_maps_config' }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json() as { apiKey?: string };
      if (data?.apiKey) {
        try { sessionStorage.setItem(KEY_STORAGE, data.apiKey); } catch { /* ignore */ }
        return data.apiKey;
      }
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export function loadGoogleMaps(): Promise<GoogleMapsApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const existing = (window as unknown as { google?: GoogleMapsApi }).google;
  if (existing?.maps) { googleNs = existing; return Promise.resolve(existing); }
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    if (!keyPromise) keyPromise = fetchMapsKey();
    const key = await keyPromise;
    if (!key) { loadPromise = null; return null; }

    return await new Promise<GoogleMapsApi | null>((resolve) => {
      const finish = () => {
        const g = (window as unknown as { google?: GoogleMapsApi }).google;
        if (g?.maps) { googleNs = g; resolve(g); }
        else resolve(null);
      };
      const script = document.createElement('script');
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&language=pt&region=AO&v=weekly`;
      script.async = true;
      script.defer = true;
      script.onload = finish;
      script.onerror = () => { script.remove(); loadPromise = null; resolve(null); };
      const timeout = window.setTimeout(() => {
        if (!googleNs) { loadPromise = null; resolve(null); }
      }, 9000);
      const origOnLoad = script.onload;
      script.onload = (ev) => { window.clearTimeout(timeout); origOnLoad?.call(script, ev); };
      document.head.appendChild(script);
    });
  })();
  return loadPromise;
}

export function isGoogleMapActive(): boolean {
  return googleMap !== null;
}

export function googleMapGet(): google.maps.Map | null {
  return googleMap;
}

export async function initGoogleMap(
  container: HTMLElement,
  opts: { center?: [number, number]; zoom?: number; marker?: boolean },
): Promise<boolean> {
  const g = await loadGoogleMaps();
  if (!g?.maps) return false;
  try {
    destroyGoogleMap();
    const centerArr = opts.center ?? [13.2344, -8.8383];
    const center = { lat: centerArr[1], lng: centerArr[0] };
    const map = new g.maps.Map(container, {
      center,
      zoom: opts.zoom ?? 14,
      disableDefaultUI: true,
      gestureHandling: 'greedy',
      clickableIcons: false,
      fullscreenControl: false,
      streetViewControl: false,
      mapTypeControl: false,
      styles: GOOGLE_DARK_STYLES,
    });
    googleMap = map;
    if (opts.marker !== false) {
      centerMarker = new g.maps.Marker({
        position: center,
        map,
        icon: {
          path: g.maps.SymbolPath.CIRCLE,
          scale: 7,
          fillColor: '#22c55e',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2.5,
        },
      });
    }
    if (pendingRoute) {
      drawRouteInternal(g, pendingRoute);
    }
    return true;
  } catch (err) {
    console.warn('[googleMapInstance] init falhou:', err);
    return false;
  }
}

export function destroyGoogleMap(): void {
  try { routePolyline?.setMap(null); } catch { /* ignore */ }
  try { centerMarker?.setMap(null); } catch { /* ignore */ }
  markers.forEach((m) => { try { m.setMap(null); } catch { /* ignore */ } });
  markers.clear();
  routePolyline = null;
  centerMarker = null;
  googleMap = null;
}

export function googleMapPanTo(coords: LatLng, zoom?: number): boolean {
  if (!googleMap) return false;
  googleMap.panTo({ lat: coords.lat, lng: coords.lng });
  if (typeof zoom === 'number') googleMap.setZoom(zoom);
  centerMarker?.setPosition({ lat: coords.lat, lng: coords.lng });
  return true;
}

export function googleMapZoomIn(): boolean {
  if (!googleMap) return false;
  googleMap.setZoom((googleMap.getZoom() ?? 14) + 1);
  return true;
}

export function googleMapZoomOut(): boolean {
  if (!googleMap) return false;
  googleMap.setZoom((googleMap.getZoom() ?? 14) - 1);
  return true;
}

export function googleMapResize(): void {
  if (!googleMap || !googleNs?.maps) return;
  try { googleNs.maps.event.trigger(googleMap, 'resize'); } catch { /* ignore */ }
}

function drawRouteInternal(g: GoogleMapsApi, geometry: GeoJSON.LineString): void {
  if (!googleMap) { pendingRoute = geometry; return; }
  try { routePolyline?.setMap(null); } catch { /* ignore */ }
  const path = (geometry.coordinates as [number, number][]).map(([lng, lat]) => ({ lat, lng }));
  if (path.length < 2) return;
  routePolyline = new g.maps.Polyline({
    path,
    map: googleMap,
    strokeColor: '#ffffff',
    strokeOpacity: 0.95,
    strokeWeight: 4,
  });
  const bounds = new g.maps.LatLngBounds();
  path.forEach((p) => bounds.extend(p));
  googleMap.fitBounds(bounds, 36);
}

export function googleMapDrawRoute(geometry: GeoJSON.LineString | null | undefined): boolean {
  if (!geometry || !geometry.coordinates || geometry.coordinates.length < 2) {
    pendingRoute = null;
    googleMapClearRoute();
    return false;
  }
  pendingRoute = geometry;
  if (!googleNs || !googleMap) return false;
  drawRouteInternal(googleNs, geometry);
  return true;
}

export function googleMapClearRoute(): void {
  pendingRoute = null;
  try { routePolyline?.setMap(null); } catch { /* ignore */ }
  routePolyline = null;
}


export function googleMapUpsertMarker(
  key: string,
  coords: LatLng,
  opts: { color: string; label?: string; scale?: number },
): boolean {
  if (!googleMap || !googleNs?.maps) return false;
  const pos = { lat: coords.lat, lng: coords.lng };
  let marker = markers.get(key);
  if (!marker) {
    marker = new googleNs.maps.Marker({
      map: googleMap,
      position: pos,
      zIndex: key === 'vehicle' ? 20 : 10,
      icon: {
        path: googleNs.maps.SymbolPath.CIRCLE,
        scale: opts.scale ?? 8,
        fillColor: opts.color,
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 2.5,
      },
      label: opts.label ? { text: opts.label, color: '#000000', fontSize: '10px', fontWeight: '700' } : undefined,
    });
    markers.set(key, marker);
  } else {
    marker.setPosition(pos);
  }
  return true;
}

export function googleMapRemoveMarker(key: string): void {
  const m = markers.get(key);
  if (m) { try { m.setMap(null); } catch { /* ignore */ } markers.delete(key); }
}

export function googleMapSetVehicle(coords: LatLng | null | undefined): boolean {
  if (!coords) { googleMapRemoveMarker('vehicle'); return false; }
  return googleMapUpsertMarker('vehicle', coords, { color: '#ffffff', label: 'Z', scale: 10 });
}

export function googleMapSetRoutePins(pickup?: LatLng | null, dest?: LatLng | null): void {
  if (pickup) googleMapUpsertMarker('pickup', pickup, { color: '#22c55e', label: 'A', scale: 8 });
  else googleMapRemoveMarker('pickup');
  if (dest) googleMapUpsertMarker('dest', dest, { color: '#ef4444', label: 'B', scale: 8 });
  else googleMapRemoveMarker('dest');
}
