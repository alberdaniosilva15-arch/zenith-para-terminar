// =============================================================================
// ZENITH RIDE — Map3D
// Mapa principal: Google Maps JS API (passageiro/motorista).
// Fallback automático para Mapbox GL se o Google falhar (e para tracking/admin/
// fleet, que usam APIs Mapbox específicas).
// =============================================================================
import { useEffect, useRef, forwardRef, useImperativeHandle } from "react";
import type mapboxgl from "mapbox-gl";
import { MapSingleton } from "../lib/mapInstance";
import "mapbox-gl/dist/mapbox-gl.css";
import {
  initGoogleMap,
  destroyGoogleMap,
  googleMapPanTo,
  googleMapResize,
} from "../lib/googleMapInstance";

export { createDriverMarkerElement } from "../lib/driverMarker";

export interface Map3DHandle {
  getMap:    () => mapboxgl.Map | null;
  resize:    () => void;
  flyTo:     (options: Parameters<mapboxgl.Map['flyTo']>[0]) => void;
}

export interface Map3DProps {
  mapboxToken?: string;
  center?:     [number, number];
  zoom?:       number;
  pitch?:      number;
  mode?:       "passenger" | "driver" | "tracking" | "admin";
  onMapReady?: (map: mapboxgl.Map) => void;
  className?: string;
  style?:     React.CSSProperties;
}

const Map3D = forwardRef<Map3DHandle, Map3DProps>(({
  mapboxToken,
  center,
  zoom,
  pitch,
  mode = "passenger",
  onMapReady,
  className = "",
  style: styleProp,
}, ref) => {

  const containerRef = useRef<HTMLDivElement>(null);
  const token = mapboxToken ?? (import.meta.env.VITE_MAPBOX_TOKEN as string | undefined);

  useImperativeHandle(ref, () => ({
    getMap: () => MapSingleton.get(),
    resize: () => {
      googleMapResize();
      MapSingleton.resize();
    },
    flyTo: (options) => {
      const c = options?.center;
      if (Array.isArray(c) && c.length >= 2) {
        const [lng, lat] = c as [number, number];
        if (googleMapPanTo({ lat, lng }, typeof options.zoom === 'number' ? options.zoom : undefined)) return;
      }
      MapSingleton.get()?.flyTo(options);
    },
  }));

  useEffect(() => {
    if (!containerRef.current) return;
    let cancelled = false;
    let fallbackStarted = false;

    const startMapbox = () => {
      if (fallbackStarted || cancelled || !containerRef.current || !token) return;
      fallbackStarted = true;
      try {
        MapSingleton.init(containerRef.current, token, { center, zoom, pitch });
        MapSingleton.onReady((readyMap) => {
          if (!cancelled) onMapReady?.(readyMap);
        });
      } catch (err) {
        console.warn('[Map3D] Mapbox fallback falhou:', err);
      }
    };

    const isMainMap = mode === 'passenger' || mode === 'driver';
    if (isMainMap) {
      initGoogleMap(containerRef.current, { center, zoom, marker: true })
        .then((ok) => {
          if (cancelled) { if (ok) destroyGoogleMap(); return; }
          if (!ok) startMapbox();
        })
        .catch(() => startMapbox());
    } else {
      startMapbox();
    }

    return () => {
      cancelled = true;
      if (isMainMap) destroyGoogleMap();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!center) return;
    const [lng, lat] = center;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    if (googleMapPanTo({ lat, lng }, zoom ?? undefined)) return;
    MapSingleton.get()?.flyTo({ center: [lng, lat], zoom: zoom ?? 14, pitch: pitch ?? 0, duration: 800 });
  }, [center, zoom, pitch]);

  useEffect(() => {
    if (!containerRef.current) return;
    const resizeObserver = new ResizeObserver(() => {
      googleMapResize();
      MapSingleton.resize();
    });
    resizeObserver.observe(containerRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  useEffect(() => {
    const handleExternalResize = () => {
      googleMapResize();
      MapSingleton.resize();
    };
    window.addEventListener('zenith:map-resize', handleExternalResize);
    return () => window.removeEventListener('zenith:map-resize', handleExternalResize);
  }, []);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div
        ref={containerRef}
        className={`map3d-container ${className}`}
        style={{
          width: "100%",
          height: "100%",
          minHeight: "300px",
          position: "relative",
          background: '#0b0b0d',
          ...styleProp,
        }}
      />
    </div>
  );
});

Map3D.displayName = "Map3D";

export default Map3D;
