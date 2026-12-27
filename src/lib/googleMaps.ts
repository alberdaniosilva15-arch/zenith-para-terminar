// Integração Google Maps (Places New + Geocoding) via Edge Function.
// A chave fica no servidor (secret GOOGLE_MAPS_API_KEY); o browser só fala
// com o gemini-proxy autenticado. Complementa o Mapbox, não o substitui.
import { supabase, edgeFunctionUrl, SUPABASE_PUBLISHABLE_KEY } from './supabase';
import type { LatLng, LocationResult } from '../types';

async function callGoogle<T>(payload: Record<string, unknown>, timeoutMs = 7000): Promise<T | null> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return null;
    const anon = SUPABASE_PUBLISHABLE_KEY;
    if (!anon) return null;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(edgeFunctionUrl('gemini-proxy'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anon,
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return await res.json() as T;
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export async function googlePlaces(query: string, near?: LatLng | null): Promise<LocationResult[]> {
  if (!query || query.trim().length < 2) return [];
  const res = await callGoogle<{ locations?: LocationResult[] }>({
    action: 'google_places',
    query,
    ...(near ? { near: { lat: near.lat, lng: near.lng } } : {}),
  });
  return Array.isArray(res?.locations) ? res.locations : [];
}

export async function googleGeocode(address: string): Promise<{ name: string; coords: LatLng } | null> {
  if (!address || address.trim().length < 2) return null;
  const res = await callGoogle<{ result?: { name: string; coords: LatLng } | null }>({
    action: 'google_geocode',
    address,
  });
  return res?.result ?? null;
}

export async function googleReverseGeocode(coords: LatLng): Promise<string | null> {
  const res = await callGoogle<{ address?: string | null }>({
    action: 'google_reverse',
    lat: coords.lat,
    lng: coords.lng,
  });
  return res?.address ?? null;
}


export interface GoogleRouteResult {
  polyline: string;
  distanceKm: number;
  durationMin: number;
  source?: string;
}

export async function googleRoute(origin: LatLng, destination: LatLng): Promise<GoogleRouteResult | null> {
  if (!origin || !destination) return null;
  const res = await callGoogle<{ route?: GoogleRouteResult | null }>({
    action: 'google_route',
    origin: { lat: origin.lat, lng: origin.lng },
    destination: { lat: destination.lat, lng: destination.lng },
  }, 9000);
  return res?.route ?? null;
}

export async function googleStaticMap(
  origin: LatLng,
  destination: LatLng,
  polyline?: string | null,
  width = 640,
  height = 340,
): Promise<string | null> {
  if (!origin || !destination) return null;
  const res = await callGoogle<{ imageBase64?: string | null }>({
    action: 'google_static_map',
    origin: { lat: origin.lat, lng: origin.lng },
    destination: { lat: destination.lat, lng: destination.lng },
    polyline: polyline || undefined,
    width,
    height,
  }, 10000);
  return res?.imageBase64 ?? null;
}
