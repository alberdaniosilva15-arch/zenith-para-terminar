import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAppStore } from '../../store/useAppStore';
import type { FleetCarRecord, FleetDriverAgreementRecord, FleetRecord } from '../../types';
import FleetAddCar from './FleetAddCar';
import FleetAI from './FleetAI';
import FleetBilling from './FleetBilling';
import FleetCarList from './FleetCarList';
import FleetUpgradeModal from './FleetUpgradeModal';
import Map3D from '../Map3D';
import mapboxgl from 'mapbox-gl';
import FleetCarTracker from './FleetCarTracker';

interface FleetDriverStat {
  driver_id: string;
  driver_name: string;
  car_plate: string;
  agreement_status: string;
  agreement_type: string;
  weekly_fee_kz: number;
  rides_count: number;
  gross_kz: number;
  avg_price_kz: number;
  last_ride_at: string | null;
}

interface FleetLocationRow {
  driver_id: string;
  driver_name: string;
  car_plate: string;
  car_active: boolean;
  driver_status: string | null;
  agreement_type: string;
  agreement_status: string;
  blackout: boolean;
  lat: number | null;
  lng: number | null;
  updated_at: string | null;
}

interface FleetDashboardProps {
  ownerId: string;
  ownerName?: string;
}

const FleetDashboard: React.FC<FleetDashboardProps> = ({ ownerId, ownerName }) => {
  const { showToast } = useAppStore();
  const [fleet, setFleet] = useState<FleetRecord | null>(null);
  const [cars, setCars] = useState<FleetCarRecord[]>([]);
  const [agreements, setAgreements] = useState<FleetDriverAgreementRecord[]>([]);
  const [driverNames, setDriverNames] = useState<Record<string, string>>({});
  const [driverLocations, setDriverLocations] = useState<Record<string, { label: string; coords?: [number, number] }>>({});
  const [subscriptionPlan, setSubscriptionPlan] = useState<'free' | 'pro' | 'elite'>('free');
  const [search, setSearch] = useState('');
  const [newFleetName, setNewFleetName] = useState(`${ownerName ?? 'Zenith'} Fleet`);
  const [loading, setLoading] = useState(true);
  const [showAddCar, setShowAddCar] = useState(false);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [activeTab, setActiveTab] = useState<'overview' | 'drivers' | 'billing'>('overview');
  const [driverStats, setDriverStats] = useState<FleetDriverStat[]>([]);
  const [statsLoading, setStatsLoading] = useState(false);
  const [busyCarId, setBusyCarId] = useState<string | null>(null);
  const [trackingCarId, setTrackingCarId] = useState<string | null>(null);
  const [mapObj, setMapObj] = useState<mapboxgl.Map | null>(null);
  const markersRef = React.useRef<Record<string, mapboxgl.Marker>>({});

  const loadFleetData = useCallback(async () => {
    setLoading(true);
    try {
      const { data: fleetRow } = await supabase
        .from('fleets')
        .select('*')
        .eq('owner_id', ownerId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (!fleetRow) {
        setFleet(null);
        setCars([]);
        setAgreements([]);
        setDriverNames({});
        setDriverLocations({});
        return;
      }

      setFleet(fleetRow as FleetRecord);

      const [{ data: carRows }, { data: agreementRows }, { data: subRow }] = await Promise.all([
        supabase.from('fleet_cars').select('*').eq('fleet_id', fleetRow.id).order('created_at', { ascending: false }),
        supabase.from('fleet_driver_agreements').select('*').eq('fleet_id', fleetRow.id).order('created_at', { ascending: false }),
        supabase.from('fleet_subscriptions').select('plan').eq('fleet_id', fleetRow.id).maybeSingle(),
      ]);

      const carsData = (carRows ?? []) as FleetCarRecord[];
      const agreementsData = (agreementRows ?? []) as FleetDriverAgreementRecord[];
      setCars(carsData);
      setAgreements(agreementsData);
      setSubscriptionPlan((subRow?.plan as 'free' | 'pro' | 'elite' | undefined) ?? 'free');
      const { data: locRows } = await supabase.rpc('fleet_get_driver_locations', {
        p_fleet_id: fleetRow.id,
      });

      const profileMap: Record<string, string> = {};
      const locationMap: Record<string, { label: string; coords?: [number, number] }> = {};

      ((locRows ?? []) as FleetLocationRow[]).forEach((row) => {
        profileMap[row.driver_id] = row.driver_name;
        const pretty = row.lat != null && row.lng != null
          ? `${Number(row.lat).toFixed(4)}, ${Number(row.lng).toFixed(4)}`
          : row.blackout
            ? 'Localizacao protegida pelo blackout'
            : row.agreement_status !== 'accepted'
              ? 'Aguarda aceitacao do acordo'
              : row.agreement_type === 'minimal'
                ? row.driver_status === 'available' ? 'Disponivel' : 'Privado pelo acordo minimo'
                : row.driver_status === 'available' ? 'Disponivel sem coordenadas' : 'Privado ou offline';
        locationMap[row.driver_id] = {
          label: pretty,
          coords: row.lat != null && row.lng != null ? [row.lng, row.lat] : undefined,
        };
      });

      setDriverNames(profileMap);
      setDriverLocations(locationMap);
    } finally {
      setLoading(false);
    }
  }, [ownerId]);

  const loadDriverStats = useCallback(async (fleetId: string) => {
    setStatsLoading(true);
    try {
      const from = new Date();
      from.setDate(1);
      from.setHours(0, 0, 0, 0);
      const { data, error } = await supabase.rpc('fleet_driver_stats', {
        p_fleet_id: fleetId,
        p_from: from.toISOString(),
        p_to: new Date().toISOString(),
      });
      if (!error) setDriverStats((data ?? []) as FleetDriverStat[]);
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (fleet?.id && activeTab === 'drivers') {
      void loadDriverStats(fleet.id);
    }
  }, [fleet?.id, activeTab, loadDriverStats]);

  useEffect(() => {
    // Os nomes/localizações são reavaliados no servidor (blackout/privacy) a cada 20s
    const id = setInterval(() => { void loadFleetData(); }, 20000);
    return () => clearInterval(id);
  }, [loadFleetData]);

  useEffect(() => {
    void loadFleetData();
  }, [loadFleetData]);

  useEffect(() => {
    if (!mapObj) return;
    
    // Remover marcadores antigos
    Object.values(markersRef.current).forEach(marker => marker.remove());
    markersRef.current = {};

    let minLng = 180, maxLng = -180, minLat = 90, maxLat = -90;
    let hasCoords = false;

    cars.forEach(car => {
      const loc = car.driver_id ? driverLocations[car.driver_id] : null;
      if (loc && loc.coords) {
        const el = createWhiteCarMarkerElement();
        const marker = new mapboxgl.Marker({ element: el })
          .setLngLat(loc.coords)
          .addTo(mapObj);
        markersRef.current[car.id] = marker;

        minLng = Math.min(minLng, loc.coords[0]);
        maxLng = Math.max(maxLng, loc.coords[0]);
        minLat = Math.min(minLat, loc.coords[1]);
        maxLat = Math.max(maxLat, loc.coords[1]);
        hasCoords = true;
      }
    });

    if (hasCoords && cars.length > 1) {
      mapObj.fitBounds(
        [[minLng, minLat], [maxLng, maxLat]],
        { padding: 40, maxZoom: 15 }
      );
    } else if (hasCoords && cars.length === 1) {
      mapObj.flyTo({ center: [minLng, minLat], zoom: 15 });
    }
  }, [mapObj, cars, driverLocations]);

  const filteredCars = useMemo(() => {
    if (!search.trim()) {
      return cars;
    }

    const normalized = search.toLowerCase();
    return cars.filter((car) => {
      const driverName = car.driver_id ? driverNames[car.driver_id] ?? '' : '';
      return (
        car.plate.toLowerCase().includes(normalized) ||
        (car.model ?? '').toLowerCase().includes(normalized) ||
        driverName.toLowerCase().includes(normalized)
      );
    });
  }, [cars, driverNames, search]);

  const agreementByCarId = useMemo(
    () => Object.fromEntries(agreements.map((agreement) => [agreement.car_id ?? '', agreement])),
    [agreements],
  );

  const activeCars = filteredCars.filter((car) => car.active).length;
  const idleCars = Math.max(filteredCars.length - activeCars, 0);

  const handleToggleCar = async (car: FleetCarRecord) => {
    setBusyCarId(car.id);
    try {
      const { data, error } = await supabase.rpc('fleet_set_car_active', {
        p_car_id: car.id,
        p_active: !car.active,
      });
      if (error) throw error;
      const result = (data ?? {}) as { success?: boolean; reason?: string };
      if (!result.success) {
        showToast(
          result.reason === 'max_cars_exceeded'
            ? 'Limite de viaturas do plano atingido. Faz upgrade para activar mais carros.'
            : 'Não foi possível actualizar a viatura.',
          'error',
        );
        return;
      }
      await loadFleetData();
    } catch (err) {
      console.error('[FleetDashboard] toggle car:', err);
      showToast('Não foi possível actualizar a viatura.', 'error');
    } finally {
      setBusyCarId(null);
    }
  };

  const handleUnassign = async (car: FleetCarRecord) => {
    setBusyCarId(car.id);
    try {
      const { data, error } = await supabase.rpc('fleet_unassign_car', { p_car_id: car.id });
      if (error) throw error;
      const result = (data ?? {}) as { success?: boolean };
      if (!result.success) {
        showToast('Não foi possível remover o motorista.', 'error');
        return;
      }
      await loadFleetData();
    } catch (err) {
      console.error('[FleetDashboard] unassign:', err);
      showToast('Não foi possível remover o motorista.', 'error');
    } finally {
      setBusyCarId(null);
    }
  };

  const handleCreateFleet = async () => {
    if (!newFleetName.trim()) {
      return;
    }

    setLoading(true);
    try {
      // ⚠️ Antes, isto só inseria em `fleets` e mais nada.
      //
      // O plano da frota vive em `fleet_subscriptions`, e nenhuma linha era
      // criada — por isso o painel mostrava sempre 'free' por omissão e a
      // facturação (`fleet_billing_events`) nunca tinha a que se agarrar.
      // Criar a frota passa a criar também a subscrição que lhe dá o plano.
      const { data: novaFrota, error: frotaErr } = await supabase
        .from('fleets')
        .insert({
          owner_id: ownerId,
          name: newFleetName.trim(),
        })
        .select('id')
        .single();

      if (frotaErr) throw frotaErr;

      if (novaFrota?.id) {
        const { error: subErr } = await supabase.from('fleet_subscriptions').insert({
          fleet_id: novaFrota.id,
          plan: 'free',
          max_cars: 2,
          price_per_car_kz: 0,
        });
        // Uma subscrição que não se cria não pode passar em silêncio: é ela que
        // define o plano e o tecto de carros.
        if (subErr) {
          console.error('[FleetDashboard] Subscrição da frota não criada:', subErr);
          showToast('Frota criada, mas a subscrição falhou. Contacta o suporte.', 'error');
        }
      }

      await loadFleetData();
    } catch (err) {
      console.error('[FleetDashboard] Criar frota:', err);
      showToast('Não foi possível criar a frota agora.', 'error');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="zr-app" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
        <div className="zr-loading-dots"><span></span><span></span><span></span></div>
      </div>
    );
  }

  if (!fleet) {
    return (
      <div className="zr-app" style={{ minHeight: '100vh', padding: '20px' }}>
        <section className="zr-card" style={{ textAlign: 'center', padding: '24px 16px' }}>
          <p className="zr-kicker">Modo Dono de Frota</p>
          <h2 className="zr-section-title">Criar a tua primeira frota</h2>
          <p className="zr-copy" style={{ marginBottom: '24px' }}>
            Vamos começar com um nome operacional para o teu painel. Podes mudar isto mais tarde.
          </p>
          <input
            value={newFleetName}
            onChange={(event) => setNewFleetName(event.target.value)}
            className="zr-input"
            style={{ width: '100%', marginBottom: '20px' }}
            placeholder="Nome da Frota"
          />
          <button
            onClick={() => void handleCreateFleet()}
            className="zr-button zr-button--block"
          >
            Criar frota
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="zr-app" style={{ minHeight: '100vh', paddingBottom: '120px' }}>
      <header className="zr-header">
        <div className="zr-inline zr-inline--between">
          <div>
            <p className="zr-kicker">Zenith Fleet</p>
            <h1 className="zr-section-title">{fleet.name}</h1>
          </div>
          <div className="zr-inline">
            <button onClick={() => setShowAddCar(true)} className="zr-button zr-button--sm">
              + Carro
            </button>
            <button onClick={() => setShowUpgrade(true)} className="zr-button zr-button--sm zr-button--ghost">
              Plano {subscriptionPlan}
            </button>
          </div>
        </div>
        <p className="zr-copy" style={{ marginTop: '12px', fontSize: '12px' }}>
          Privacidade com acordo mútuo e controlo operacional avançado.
        </p>
      </header>

      <div style={{ padding: '14px' }}>
        {/* KPI Grid */}
        <div className="zr-kpi-grid" style={{ marginBottom: '24px' }}>
          <div className="zr-kpi-card">
            <p className="zr-meta">Carros</p>
            <h3 className="zr-section-title">{filteredCars.length}</h3>
          </div>
          <div className="zr-kpi-card">
            <p className="zr-meta">Activos</p>
            <h3 className="zr-section-title" style={{ color: 'var(--success)' }}>{activeCars}</h3>
          </div>
          <div className="zr-kpi-card">
            <p className="zr-meta">Parados</p>
            <h3 className="zr-section-title" style={{ color: 'var(--danger)' }}>{idleCars}</h3>
          </div>
        </div>

        {/* Tabs */}
        <div className="zr-scroll-x" style={{ marginBottom: '24px', marginInline: '-14px', paddingInline: '14px' }}>
          <button
            onClick={() => setActiveTab('overview')}
            className={`zr-tab ${activeTab === 'overview' ? 'is-active' : ''}`}
          >
            Operação
          </button>
          <button
            onClick={() => setActiveTab('drivers')}
            className={`zr-tab ${activeTab === 'drivers' ? 'is-active' : ''}`}
          >
            Motoristas
          </button>
          <button
            onClick={() => setActiveTab('billing')}
            className={`zr-tab ${activeTab === 'billing' ? 'is-active' : ''}`}
          >
            Faturação
          </button>
        </div>

        {activeTab === 'overview' && (
          <div className="animate-in fade-in">
            {/* Mapa Operacional */}
            <section className="zr-card" style={{ padding: 0, overflow: 'hidden', marginBottom: '24px' }}>
              <div style={{ padding: '16px', borderBottom: '1px solid var(--line)' }} className="zr-inline zr-inline--between">
                <div>
                  <p className="zr-kicker">Real-time</p>
                  <h3 className="zr-section-title" style={{ fontSize: '14px' }}>Localização da Frota</h3>
                </div>
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Procurar matrícula..."
                  className="zr-input"
                  style={{ width: '150px', fontSize: '12px', padding: '6px 12px' }}
                />
              </div>
              <div style={{ height: '300px', position: 'relative' }}>
                <Map3D
                  center={[13.2344, -8.8383]}
                  zoom={11}
                  mode="admin"
                  onMapReady={(map) => setMapObj(map)}
                />
              </div>
            </section>

            {/* Listagem Rápida / Monitorização */}
            <section className="zr-card" style={{ marginBottom: '24px' }}>
              <p className="zr-kicker">Monitorização</p>
              <h3 className="zr-section-title" style={{ marginBottom: '16px' }}>Estado dos Veículos</h3>
              <div className="zr-list">
                {filteredCars.map((car) => {
                  const locInfo = car.driver_id ? driverLocations[car.driver_id] : null;
                  const label = locInfo?.label ?? 'Sem localização';
                  return (
                    <div key={car.id} className="zr-list-item">
                      <div>
                        <strong style={{ display: 'block' }}>{car.plate}</strong>
                        <span className="zr-meta">
                          {car.driver_id ? driverNames[car.driver_id] ?? 'Motorista associado' : 'Sem motorista'}
                        </span>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <span className={`zr-chip ${car.active ? 'zr-chip--success' : 'zr-chip--muted'}`} style={{ marginBottom: '4px' }}>
                          {car.active ? 'Activo' : 'Inactivo'}
                        </span>
                        <p className="zr-meta" style={{ fontSize: '10px' }}>{label}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <FleetCarList
              cars={filteredCars}
              driverNames={driverNames}
              agreementByCarId={agreementByCarId}
              onTrackCar={(carId) => setTrackingCarId(carId)}
              onToggleActive={(car) => void handleToggleCar(car)}
              onUnassign={(car) => void handleUnassign(car)}
              busyCarId={busyCarId}
            />

            <FleetAI
              totalCars={filteredCars.length}
              activeCars={activeCars}
              idleCars={idleCars}
              driverNames={Object.values(driverNames)}
            />
          </div>
        )}

        {activeTab === 'drivers' && (
          <div className="animate-in fade-in space-y-4">
            <div className="zr-card">
              <p className="zr-kicker">Ranking do mês</p>
              <h3 className="zr-section-title" style={{ marginBottom: '16px' }}>Desempenho por motorista</h3>
              {statsLoading ? (
                <p className="zr-meta">A carregar estatísticas...</p>
              ) : driverStats.length === 0 ? (
                <p className="zr-meta">Sem motoristas associados a esta frota.</p>
              ) : (
                <div className="zr-list">
                  {driverStats.map((stat, index) => (
                    <div key={stat.driver_id} className="zr-list-item" style={{ alignItems: 'flex-start' }}>
                      <div className="flex items-start gap-3">
                        <span className="zr-chip zr-chip--muted">#{index + 1}</span>
                        <div>
                          <strong style={{ display: 'block' }}>{stat.driver_name}</strong>
                          <span className="zr-meta">
                            {stat.car_plate} · acordo {stat.agreement_type} ({stat.agreement_status})
                          </span>
                          {stat.weekly_fee_kz > 0 && (
                            <span className="zr-meta" style={{ display: 'block' }}>
                              Taxa semanal: {Number(stat.weekly_fee_kz).toLocaleString('pt-AO')} Kz
                            </span>
                          )}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <strong style={{ display: 'block' }}>{Number(stat.gross_kz).toLocaleString('pt-AO')} Kz</strong>
                        <span className="zr-meta">
                          {Number(stat.rides_count)} corridas · média {Math.round(Number(stat.avg_price_kz)).toLocaleString('pt-AO')} Kz
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'billing' && (
          <div className="animate-in fade-in">
            <FleetBilling fleetId={fleet.id} />
          </div>
        )}
      </div>

      {/* Modais Overlay */}
      {showAddCar && (
        <FleetAddCar
          fleetId={fleet.id}
          onCreated={loadFleetData}
          onClose={() => setShowAddCar(false)}
        />
      )}

      {showUpgrade && (
        <FleetUpgradeModal
          fleetId={fleet.id}
          onClose={() => setShowUpgrade(false)}
          onSaved={loadFleetData}
        />
      )}

      {trackingCarId && (
        <FleetCarTracker
          car={cars.find(c => c.id === trackingCarId)!}
          driverName={cars.find(c => c.id === trackingCarId)?.driver_id ? driverNames[cars.find(c => c.id === trackingCarId)!.driver_id!] : undefined}
          locationInfo={cars.find(c => c.id === trackingCarId)?.driver_id ? driverLocations[cars.find(c => c.id === trackingCarId)!.driver_id!] : undefined}
          onClose={() => setTrackingCarId(null)}
        />
      )}
    </div>
  );
};

function createWhiteCarMarkerElement() {
  const el = document.createElement('div');
  el.className = 'fleet-car-marker';
  el.style.width = '36px';
  el.style.height = '36px';
  el.style.backgroundColor = '#FFFFFF';
  el.style.borderRadius = '50%';
  el.style.border = '2px solid #f1f1f1';
  el.style.boxShadow = '0 0 15px rgba(255,255,255,0.4)';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  const span = document.createElement('span');
  span.className = 'material-symbols-outlined';
  span.textContent = 'directions_car';
  span.style.fontSize = '18px';
  el.appendChild(span);
  return el;
}

export default FleetDashboard;
