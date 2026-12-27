// =============================================================================
// ZENITH RIDE v3.3 — src/components/contract/AddContractForm.tsx
//
// Formulário de criação de contratos (escolar, familiar, corporativo) com
// validação de campos, seletores de horário e toggles de segurança.
// Extraído de Contract.tsx (SRP) — comportamento inalterado.
// =============================================================================

import React from 'react';
import {
  CONTRACT_ICONS,
  ZField,
  Toggle,
} from './ContractUi';
import type { ContractType, ContractFormState } from './ContractUi';
import type { DriverOption } from './EditContractModal';
import GoogleLocationPicker from './GoogleLocationPicker';

interface AddContractFormProps {
  activeContractType: ContractType;
  onChangeContractType: (type: ContractType) => void;
  form: ContractFormState;
  onFormChange: React.Dispatch<React.SetStateAction<ContractFormState>>;
  saving: boolean;
  saveError: string | null;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
  drivers?: DriverOption[];
}

const AddContractForm: React.FC<AddContractFormProps> = ({
  activeContractType,
  onChangeContractType,
  form,
  onFormChange,
  saving,
  saveError,
  onSubmit,
  onCancel,
  drivers = [],
}) => {
  const showGuardianFields = activeContractType === 'school' || activeContractType === 'family';

  return (
    <div className="zr-card" style={{ marginBottom: '24px' }}>
      <div>
        <p className="zr-label" style={{ marginBottom: '8px' }}>Tipo de Contrato</p>
        <div className="zr-inline" style={{ marginBottom: '16px', gap: '8px' }}>
          {(['school', 'family', 'corporate'] as ContractType[]).map(t => (
            <button
              key={t}
              type="button"
              onClick={() => onChangeContractType(t)}
              className={`zr-chip ${activeContractType === t ? 'zr-chip--gold' : ''}`}
              style={{ flex: 1, justifyContent: 'center' }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: '14px', marginRight: '4px' }}>{CONTRACT_ICONS[t]}</span>
              {t === 'school' ? 'Escola' : t === 'family' ? 'Família' : 'Empresa'}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={onSubmit} className="zr-stack" style={{ gap: '16px' }}>
        <ZField
          label={activeContractType === 'school' ? 'Nome da Escola' : activeContractType === 'family' ? 'Nome da Família' : 'Nome da Empresa'}
          value={form.title}
          onChange={v => onFormChange(p => ({ ...p, title: v }))}
          placeholder="ex: Creche Estrelinhas"
        />
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
            <span className="zr-label" style={{ margin: 0 }}>Ponto de Recolha (Onde vão lhe pegar)</span>
            <button
              type="button"
              onClick={async () => {
                if (!navigator.geolocation) return;
                navigator.geolocation.getCurrentPosition(
                  async (pos) => {
                    const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
                    try {
                      const { mapService } = await import('../../services/mapService');
                      const addr = await mapService.reverseGeocode(coords);
                      onFormChange(p => ({
                        ...p,
                        origin_address: addr || 'Minha localização actual',
                        origin_lat: coords.lat,
                        origin_lng: coords.lng,
                      }));
                    } catch {
                      onFormChange(p => ({
                        ...p,
                        origin_address: `Coordenadas: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`,
                        origin_lat: coords.lat,
                        origin_lng: coords.lng,
                      }));
                    }
                  },
                  (err) => console.warn('[AddContractForm] Geolocation error:', err),
                  { enableHighAccuracy: true, timeout: 8000 }
                );
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#dbdbdb',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: '13px' }}>my_location</span>
              Usar localização actual
            </button>
          </div>
          <input
            className="zr-input"
            value={form.origin_address}
            onChange={e => onFormChange(p => ({ ...p, origin_address: e.target.value }))}
            placeholder="Ex: Rua Direita da Samba, Casa 12, Luanda"
            required
          />
        </div>

        <GoogleLocationPicker
          label="Confirmar recolha no mapa"
          value={{ address: form.origin_address, lat: form.origin_lat, lng: form.origin_lng }}
          onChange={(v) => onFormChange(p => ({ ...p, origin_address: v.address, origin_lat: v.lat, origin_lng: v.lng }))}
        />

        <ZField
          label="Ponto de Destino (Onde vão lhe deixar)"
          value={form.dest_address}
          onChange={v => onFormChange(p => ({ ...p, dest_address: v, address: v }))}
          placeholder="Ex: Colégio São Francisco / Escola Internacional, Talatona"
        />

        <GoogleLocationPicker
          label="Confirmar destino no mapa"
          value={{ address: form.dest_address, lat: form.dest_lat, lng: form.dest_lng }}
          onChange={(v) => onFormChange(p => ({ ...p, dest_address: v.address, address: v.address, dest_lat: v.lat, dest_lng: v.lng }))}
        />

        {showGuardianFields && (
          <ZField
            label="Nome do Responsável"
            value={form.contact_name}
            onChange={v => onFormChange(p => ({ ...p, contact_name: v }))}
            placeholder="Nome do pai/mãe/tutor"
          />
        )}
        {showGuardianFields && (
          <ZField
            label="Telemóvel (+244)"
            value={form.contact_phone}
            onChange={v => onFormChange(p => ({ ...p, contact_phone: v }))}
            placeholder="9XX XXX XXX"
          />
        )}

        <div className="zr-inline" style={{ gap: '16px' }}>
          <div style={{ flex: 1 }}>
            <p className="zr-label">Hora Ida</p>
            <input
              type="time"
              value={form.time_start}
              onChange={e => onFormChange(p => ({ ...p, time_start: e.target.value }))}
              className="zr-input"
            />
          </div>
          <div style={{ flex: 1 }}>
            <p className="zr-label">Hora Volta</p>
            <input
              type="time"
              value={form.time_end}
              onChange={e => onFormChange(p => ({ ...p, time_end: e.target.value }))}
              className="zr-input"
            />
          </div>
        </div>

        <div className="zr-inline" style={{ gap: '16px' }}>
          <div style={{ flex: 1 }}>
            <p className="zr-label">Data de início</p>
            <input
              type="date"
              value={form.start_date}
              onChange={e => onFormChange(p => ({ ...p, start_date: e.target.value }))}
              className="zr-input"
            />
          </div>
          <div style={{ flex: 1 }}>
            <p className="zr-label">Data de fim (opcional)</p>
            <input
              type="date"
              value={form.end_date}
              onChange={e => onFormChange(p => ({ ...p, end_date: e.target.value }))}
              className="zr-input"
            />
          </div>
        </div>

        <Toggle
          label="Renovação automática (renova +30 dias no fim)"
          value={form.renewal_enabled}
          onChange={v => onFormChange(p => ({ ...p, renewal_enabled: v }))}
        />

        <div>
          <label className="zr-label">Motorista fixo (opcional)</label>
          <select
            className="zr-select"
            value={form.driver_id}
            onChange={e => onFormChange(p => ({ ...p, driver_id: e.target.value }))}
          >
            <option value="">Sem motorista fixo</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}{d.plate ? ` · ${d.plate}` : ''}{d.vehicle ? ` · ${d.vehicle}` : ''}
              </option>
            ))}
          </select>
        </div>

        <ZField
          label="Preço por viagem (Kz, opcional)"
          value={form.price_per_trip_kz}
          onChange={v => onFormChange(p => ({ ...p, price_per_trip_kz: v }))}
          placeholder="Ex: 3500"
        />

        {/* Toggles */}
        <div className="zr-stack" style={{ gap: '8px' }}>
          <Toggle
            label="Monitorização Parental em Tempo Real"
            value={form.parent_monitoring}
            onChange={v => onFormChange(p => ({ ...p, parent_monitoring: v }))}
          />
          <Toggle
            label="Alerta de Desvio de Rota"
            value={form.route_deviation_alert}
            onChange={v => onFormChange(p => ({ ...p, route_deviation_alert: v }))}
          />
          {form.route_deviation_alert && (
            <div style={{ paddingLeft: '16px' }}>
              <p className="zr-meta" style={{ marginBottom: '8px' }}>Tolerância de desvio: {form.max_deviation_km} km</p>
              <input
                type="range"
                min={1}
                max={5}
                value={form.max_deviation_km}
                onChange={e => onFormChange(p => ({ ...p, max_deviation_km: +e.target.value }))}
                style={{ width: '100%', accentColor: 'var(--gold)' }}
              />
            </div>
          )}
        </div>

        {saveError && (
          <p className="zr-meta" style={{ color: 'var(--danger)', textAlign: 'center' }}>{saveError}</p>
        )}

        <div className="zr-inline" style={{ gap: '8px', marginTop: '8px' }}>
          <button type="button" onClick={onCancel} className="zr-button zr-button--secondary" style={{ flex: 1 }}>
            Cancelar
          </button>
          <button type="submit" disabled={saving} className="zr-button" style={{ flex: 2 }}>
            {saving ? 'A guardar...' : 'Criar Contrato'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default AddContractForm;
