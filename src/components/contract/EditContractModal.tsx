import React, { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAppStore } from '../../store/useAppStore';
import { mapService } from '../../services/mapService';
import { googleRoute } from '../../lib/googleMaps';
import { Toggle } from './ContractUi';
import type { Contract, ContractPause } from './ContractUi';
import GoogleLocationPicker from './GoogleLocationPicker';

export interface DriverOption {
  id: string;
  name: string;
  phone?: string | null;
  vehicle?: string | null;
  plate?: string | null;
}

interface EditContractModalProps {
  contract: Contract;
  drivers: DriverOption[];
  onClose: () => void;
  onSaved: (updated: Contract) => void;
}

const EditContractModal: React.FC<EditContractModalProps> = ({ contract, drivers, onClose, onSaved }) => {
  const showToast = useAppStore((s) => s.showToast);
  const [title, setTitle] = useState(contract.title);
  const [origin, setOrigin] = useState(contract.origin_address ?? '');
  const [dest, setDest] = useState(contract.dest_address ?? contract.address ?? '');
  const [timeStart, setTimeStart] = useState(contract.time_start?.slice(0, 5) ?? '07:30');
  const [timeEnd, setTimeEnd] = useState(contract.time_end?.slice(0, 5) ?? '13:00');
  const [contactName, setContactName] = useState(contract.contact_name ?? '');
  const [contactPhone, setContactPhone] = useState(contract.contact_phone ?? '');
  const [startDate, setStartDate] = useState(contract.start_date ?? '');
  const [endDate, setEndDate] = useState(contract.end_date ?? '');
  const [renewal, setRenewal] = useState(!!contract.renewal_enabled);
  const [driverId, setDriverId] = useState(contract.driver_id ?? '');
  const [price, setPrice] = useState(contract.price_per_trip_kz != null ? String(contract.price_per_trip_kz) : '');
  const [notes, setNotes] = useState(contract.notes ?? '');
  const [originLat, setOriginLat] = useState<number | undefined>(contract.origin_lat);
  const [originLng, setOriginLng] = useState<number | undefined>(contract.origin_lng);
  const [destLat, setDestLat] = useState<number | undefined>(contract.dest_lat);
  const [destLng, setDestLng] = useState<number | undefined>(contract.dest_lng);
  const [pauses, setPauses] = useState<ContractPause[]>(contract.pauses ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addPause = () => setPauses((p) => [...p, { start: '', end: '', label: 'Férias' }]);
  const updatePause = (i: number, patch: Partial<ContractPause>) =>
    setPauses((p) => p.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  const removePause = (i: number) => setPauses((p) => p.filter((_, idx) => idx !== i));

  const save = async () => {
    setError(null);
    if (!title.trim() || !origin.trim() || !dest.trim()) {
      setError('Preenche título, recolha e destino.');
      return;
    }
    if (!timeStart || !timeEnd || timeStart >= timeEnd) {
      setError('A hora de ida tem de ser anterior à hora de volta.');
      return;
    }
    if (startDate && endDate && endDate < startDate) {
      setError('A data de fim tem de ser posterior à data de início.');
      return;
    }
    const cleanPauses = pauses.filter((p) => p.start && p.end);
    if (cleanPauses.some((p) => p.end < p.start)) {
      setError('Há uma pausa com data de fim anterior ao início.');
      return;
    }
    setSaving(true);
    try {
      let newDestLat = destLat ?? contract.dest_lat;
      let newDestLng = destLng ?? contract.dest_lng;
      if (newDestLat == null || newDestLng == null) {
        const coords = await mapService.geocodeAddress(dest.trim());
        if (coords) { newDestLat = coords.lat; newDestLng = coords.lng; }
      }
      let newOriginLat = originLat ?? contract.origin_lat;
      let newOriginLng = originLng ?? contract.origin_lng;
      if (newOriginLat == null || newOriginLng == null) {
        const coords = await mapService.geocodeAddress(origin.trim());
        if (coords) { newOriginLat = coords.lat; newOriginLng = coords.lng; }
      }

      let routePolyline = contract.route_polyline ?? null;
      let routeDistanceKm = contract.route_distance_km ?? null;
      let routeDurationMin = contract.route_duration_min ?? null;
      if (newDestLat != null && newDestLng != null && newOriginLat != null && newOriginLng != null) {
        try {
          const route = await googleRoute({ lat: newOriginLat, lng: newOriginLng }, { lat: newDestLat, lng: newDestLng });
          if (route) {
            routePolyline = route.polyline || null;
            routeDistanceKm = route.distanceKm;
            routeDurationMin = route.durationMin;
          }
        } catch { /* mantém rota anterior */ }
      }

      const { data, error: dbErr } = await supabase
        .from('contracts')
        .update({
          title: title.trim(),
          address: dest.trim(),
          origin_address: origin.trim(),
          dest_address: dest.trim(),
          origin_lat: newOriginLat,
          origin_lng: newOriginLng,
          dest_lat: newDestLat,
          dest_lng: newDestLng,
          time_start: timeStart,
          time_end: timeEnd,
          contact_name: contactName.trim() || null,
          contact_phone: contactPhone.trim() || null,
          start_date: startDate || null,
          end_date: endDate || null,
          renewal_enabled: renewal,
          driver_id: driverId || null,
          price_per_trip_kz: price.trim() ? Number(price) : null,
          notes: notes.trim() || null,
          pauses: cleanPauses,
          route_polyline: routePolyline,
          route_distance_km: routeDistanceKm,
          route_duration_min: routeDurationMin,
        })
        .eq('id', contract.id)
        .select()
        .single();

      if (dbErr) throw new Error(dbErr.message);
      showToast('Contrato actualizado!', 'success');
      onSaved(data as Contract);
      onClose();
    } catch (e: any) {
      setError(e?.message ?? 'Não foi possível guardar.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="zr-modal is-open" onClick={onClose}>
      <div className="zr-modal-card" style={{ maxHeight: '88vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="zr-modal-head">
          <div>
            <p className="zr-kicker">Editar contrato</p>
            <h3 className="zr-section-title">{contract.title}</h3>
          </div>
          <button onClick={onClose} className="zr-icon-button" aria-label="Fechar">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <div style={{ padding: '16px 20px 22px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {error && <div className="zr-alert-box zr-alert-box--danger"><p className="zr-note" style={{ color: '#fda4af' }}>{error}</p></div>}
          <div>
            <label className="zr-label">Título</label>
            <input className="zr-input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <label className="zr-label">Ponto de recolha</label>
            <input className="zr-input" value={origin} onChange={(e) => setOrigin(e.target.value)} />
          </div>
          <div>
            <label className="zr-label">Ponto de destino</label>
            <input className="zr-input" value={dest} onChange={(e) => setDest(e.target.value)} />
          </div>
          <GoogleLocationPicker
            label="Confirmar recolha no mapa"
            value={{ address: origin, lat: originLat, lng: originLng }}
            onChange={(v) => { setOrigin(v.address); setOriginLat(v.lat); setOriginLng(v.lng); }}
          />
          <GoogleLocationPicker
            label="Confirmar destino no mapa"
            value={{ address: dest, lat: destLat, lng: destLng }}
            onChange={(v) => { setDest(v.address); setDestLat(v.lat); setDestLng(v.lng); }}
          />
          <div style={{ display: 'flex', gap: '12px' }}>
            <div style={{ flex: 1 }}>
              <label className="zr-label">Hora ida</label>
              <input type="time" className="zr-input" value={timeStart} onChange={(e) => setTimeStart(e.target.value)} />
            </div>
            <div style={{ flex: 1 }}>
              <label className="zr-label">Hora volta</label>
              <input type="time" className="zr-input" value={timeEnd} onChange={(e) => setTimeEnd(e.target.value)} />
            </div>
          </div>
          <div style={{ display: 'flex', gap: '12px' }}>
            <div style={{ flex: 1 }}>
              <label className="zr-label">Data de início</label>
              <input type="date" className="zr-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div style={{ flex: 1 }}>
              <label className="zr-label">Data de fim</label>
              <input type="date" className="zr-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </div>
          </div>
          <Toggle label="Renovação automática (renova +30 dias no fim)" value={renewal} onChange={setRenewal} />

          <div>
            <div className="zr-inline zr-inline--between" style={{ marginBottom: '8px' }}>
              <label className="zr-label" style={{ margin: 0 }}>Pausas / férias</label>
              <button type="button" onClick={addPause} className="zr-chip zr-chip--gold">
                <span className="material-symbols-outlined" style={{ fontSize: '14px' }}>add</span> Pausa
              </button>
            </div>
            {pauses.length === 0 && <p className="zr-meta">Sem pausas. O contrato corre todos os dias úteis/agendados.</p>}
            {pauses.map((p, i) => (
              <div key={i} style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' }}>
                <input type="date" className="zr-input" value={p.start} onChange={(e) => updatePause(i, { start: e.target.value })} />
                <input type="date" className="zr-input" value={p.end} onChange={(e) => updatePause(i, { end: e.target.value })} />
                <input className="zr-input" style={{ maxWidth: '90px' }} placeholder="Motivo" value={p.label ?? ''} onChange={(e) => updatePause(i, { label: e.target.value })} />
                <button type="button" className="zr-icon-button" onClick={() => removePause(i)} aria-label="Remover pausa">
                  <span className="material-symbols-outlined">delete</span>
                </button>
              </div>
            ))}
          </div>

          <div>
            <label className="zr-label">Motorista atribuído</label>
            <select className="zr-select" value={driverId} onChange={(e) => setDriverId(e.target.value)}>
              <option value="">Sem motorista fixo</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}{d.plate ? ` · ${d.plate}` : ''}{d.vehicle ? ` · ${d.vehicle}` : ''}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', gap: '12px' }}>
            <div style={{ flex: 1 }}>
              <label className="zr-label">Responsável</label>
              <input className="zr-input" value={contactName} onChange={(e) => setContactName(e.target.value)} />
            </div>
            <div style={{ flex: 1 }}>
              <label className="zr-label">Telemóvel</label>
              <input className="zr-input" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
            </div>
          </div>

          <div>
            <label className="zr-label">Preço por viagem (Kz)</label>
            <input type="number" className="zr-input" placeholder="Opcional" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
          <div>
            <label className="zr-label">Notas</label>
            <textarea className="zr-textarea" placeholder="Instruções para o motorista..." value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>

          <div className="zr-inline" style={{ gap: '8px', marginTop: '4px' }}>
            <button type="button" onClick={onClose} className="zr-button zr-button--secondary" style={{ flex: 1 }}>Cancelar</button>
            <button type="button" onClick={save} disabled={saving} className="zr-button" style={{ flex: 2 }}>
              {saving ? 'A guardar...' : 'Guardar alterações'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EditContractModal;
