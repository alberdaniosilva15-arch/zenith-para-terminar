import React, { useEffect, useRef, useState } from 'react';
import { loadGoogleMaps, GOOGLE_DARK_STYLES } from '../../lib/googleMapInstance';
import { mapService } from '../../services/mapService';

interface PickerValue { address: string; lat?: number; lng?: number }
interface Props {
  label: string;
  value: PickerValue;
  onChange: (v: PickerValue) => void;
  placeholder?: string;
}

const LUANDA = { lat: -8.8383, lng: 13.2344 };

const GoogleLocationPicker: React.FC<Props> = ({ label, value, onChange, placeholder }) => {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const markerRef = useRef<google.maps.Marker | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [query, setQuery] = useState(value.address || '');
  const [results, setResults] = useState<Array<{ name: string; coords: { lat: number; lng: number }; description?: string }>>([]);
  const [ready, setReady] = useState(false);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => { setQuery(value.address || ''); }, [value.address]);

  useEffect(() => {
    let mounted = true;
    loadGoogleMaps().then((g) => {
      if (!mounted || !g?.maps || !mapEl.current) return;
      const pos = value.lat != null && value.lng != null ? { lat: value.lat, lng: value.lng } : LUANDA;
      const map = new g.maps.Map(mapEl.current, {
        center: pos, zoom: value.lat != null ? 15 : 12,
        disableDefaultUI: true, gestureHandling: 'greedy', clickableIcons: false,
        styles: GOOGLE_DARK_STYLES,
      });
      const marker = new g.maps.Marker({ map, position: pos, draggable: true });
      const pick = async (latLng: google.maps.LatLng) => {
        setLocating(true);
        const coords = { lat: latLng.lat(), lng: latLng.lng() };
        marker.setPosition(latLng);
        let address: string;
        try { address = (await mapService.reverseGeocode(coords)) || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`; } catch { address = `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`; }
        setLocating(false);
        setQuery(address);
        onChangeRef.current({ address, lat: coords.lat, lng: coords.lng });
      };
      map.addListener('click', (e: google.maps.MapMouseEvent) => { if (e.latLng) { map.panTo(e.latLng); void pick(e.latLng); } });
      marker.addListener('dragend', (e: google.maps.MapMouseEvent) => { if (e.latLng) void pick(e.latLng); });
      mapRef.current = map; markerRef.current = marker; setReady(true);
    }).catch(() => {});
    return () => { mounted = false; try { markerRef.current?.setMap(null); } catch { /* ignore */ } mapRef.current = null; markerRef.current = null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!markerRef.current || value.lat == null || value.lng == null) return;
    const pos = { lat: value.lat, lng: value.lng };
    markerRef.current.setPosition(pos);
    mapRef.current?.panTo(pos);
  }, [value.lat, value.lng]);

  const search = async (q: string) => {
    setSearching(true);
    try {
      const res = await mapService.searchPlaces(q);
      setResults(res.slice(0, 6).map((r) => ({ name: r.name, coords: r.coords, description: r.description })));
    } catch { setResults([]); }
    setSearching(false);
  };

  const choose = (r: { name: string; coords: { lat: number; lng: number }; description?: string }) => {
    const pos = { lat: r.coords.lat, lng: r.coords.lng };
    setResults([]); setQuery(r.name);
    markerRef.current?.setPosition(pos);
    mapRef.current?.panTo(pos); mapRef.current?.setZoom(15);
    onChangeRef.current({ address: r.description || r.name, lat: pos.lat, lng: pos.lng });
  };

  return (
    <div>
      <label className="zr-label">{label}</label>
      <div style={{ position: 'relative', marginBottom: '8px' }}>
        <input
          className="zr-input"
          placeholder={placeholder || 'Pesquisar local em Luanda...'}
          value={query}
          onChange={(e) => { setQuery(e.target.value); if (e.target.value.trim().length >= 2) void search(e.target.value); else setResults([]); }}
        />
        {searching && <span className="zr-meta" style={{ position: 'absolute', right: 12, top: 16 }}>...</span>}
        {results.length > 0 && (
          <div className="liquid-glass-card" style={{ position: 'absolute', zIndex: 60, left: 0, right: 0, top: '100%', marginTop: 6, borderRadius: 14, maxHeight: 220, overflowY: 'auto', padding: 6 }}>
            {results.map((r, i) => (
              <button key={i} type="button" onClick={() => choose(r)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', borderRadius: 10, background: 'transparent', color: '#fff', border: 0, cursor: 'pointer' }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 700 }}>{r.name}</span>
                {r.description && <span style={{ display: 'block', fontSize: 10, color: 'rgba(255,255,255,0.55)' }}>{r.description}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      <div ref={mapEl} style={{ width: '100%', height: 190, borderRadius: 16, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.14)', background: '#0b0b0d' }} />
      <p className="zr-meta" style={{ marginTop: 6 }}>
        {locating ? 'A obter endereço...' : value.lat != null ? `Pin guardado: ${value.lat.toFixed(5)}, ${value.lng?.toFixed(5)}` : ready ? 'Toca no mapa ou arrasta o pin para escolher o local exacto.' : 'A carregar mapa...'}
      </p>
    </div>
  );
};

export default GoogleLocationPicker;
