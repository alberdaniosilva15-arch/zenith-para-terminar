// =============================================================================
// ZENITH RIDE — Contract.tsx
// Contratos IA: Escolar · Familiar · Empresarial
// Gestão completa: edição, datas, renovação, pausas, motorista, cobrança,
// detalhe com viagens/PDF/partilha, vista do motorista e execução diária.
// =============================================================================

import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useAppStore } from '../store/useAppStore';
import { mapService } from '../services/mapService';
import { googleRoute } from '../lib/googleMaps';
import { UserRole } from '../types';
import SkeletonCard from './SkeletonCard';
import ContractCard from './contract/ContractCard';
import ZenithPassSection from './contract/ZenithPassSection';
import AddContractForm from './contract/AddContractForm';
import EditContractModal, { type DriverOption } from './contract/EditContractModal';
import ContractDetailModal from './contract/ContractDetailModal';
import { PERK_THRESHOLD, EMPTY_CONTRACT_FORM, CONTRACT_LABELS, CONTRACT_ICONS } from './contract/ContractUi';
import type { Contract as ContractRecord, ContractType, KmBonus, ContractFormState, ContractPause } from './contract/ContractUi';

const fmtDate = (v?: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString('pt-AO');
};

// ── Vista do motorista: contratos que lhe foram atribuídos ───────────────────
const DriverContracts: React.FC<{ userId: string }> = ({ userId }) => {
  const [rows, setRows] = useState<Array<ContractRecord & { passenger_name?: string; trips_today?: number }>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoading(true);
      const { data } = await supabase
        .from('contracts')
        .select('*')
        .eq('driver_id', userId)
        .eq('active', true)
        .order('created_at', { ascending: false });
      const contracts = (data ?? []) as ContractRecord[];
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
      const enriched = await Promise.all(contracts.map(async (c) => {
        const [g, countRes] = await Promise.all([
          supabase.rpc('contract_guardian_info', { p_contract_id: c.id }),
          supabase.from('scheduled_rides').select('id', { count: 'exact', head: true })
            .eq('contract_id', c.id)
            .gte('scheduled_at', startOfDay.toISOString())
            .lt('scheduled_at', endOfDay.toISOString()),
        ]);
        const gRow = Array.isArray(g.data) ? g.data[0] : g.data;
        return { ...c, passenger_name: gRow?.passenger_name ?? undefined, trips_today: countRes.count ?? 0 };
      }));
      if (mounted) { setRows(enriched); setLoading(false); }
    })().catch(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [userId]);

  if (loading) {
    return (
      <div className="zr-app" style={{ minHeight: '100vh', padding: '80px 16px 120px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <SkeletonCard /><SkeletonCard />
      </div>
    );
  }

  return (
    <div className="zr-app" style={{ minHeight: '100vh', paddingTop: '80px', paddingBottom: '120px' }}>
      <header className="zr-header">
        <div className="zr-inline zr-inline--between">
          <div>
            <p className="zr-kicker">Motorista · Rotas Fixas</p>
            <h2 className="zr-section-title">Contratos atribuídos</h2>
          </div>
          <span className="zr-chip zr-chip--gold">{rows.length} ACTIVOS</span>
        </div>
      </header>
      <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        {rows.length === 0 && (
          <div className="zr-empty">
            <span className="material-symbols-outlined" style={{ fontSize: '44px', color: 'var(--muted)', marginBottom: '12px' }}>directions_car</span>
            <p className="zr-copy">Ainda não tens contratos atribuídos.</p>
            <p className="zr-meta">Quando um passageiro te escolher como motorista fixo, o contrato aparece aqui.</p>
          </div>
        )}
        {rows.map((c) => (
          <div key={c.id} className="zr-card" style={{ position: 'relative', overflow: 'hidden' }}>
            <div className="zr-inline zr-inline--between" style={{ alignItems: 'flex-start', marginBottom: '12px' }}>
              <div className="zr-inline" style={{ gap: '10px' }}>
                <div style={{ width: '38px', height: '38px', borderRadius: '12px', background: 'var(--surface-3)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <span className="material-symbols-outlined">{CONTRACT_ICONS[c.contract_type]}</span>
                </div>
                <div>
                  <p className="zr-kicker" style={{ margin: 0 }}>{CONTRACT_LABELS[c.contract_type]}</p>
                  <p style={{ margin: '2px 0 0', fontWeight: 700 }}>{c.title}</p>
                </div>
              </div>
              {c.trips_today ? <span className="zr-chip zr-chip--gold">{c.trips_today} viagens hoje</span> : null}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', marginBottom: '12px' }}>
              <p style={{ margin: 0 }}><span className="zr-meta">Passageiro:</span> {c.passenger_name ?? '—'}</p>
              <p style={{ margin: 0 }}><span className="zr-meta">Recolha:</span> {c.origin_address ?? '—'}</p>
              <p style={{ margin: 0 }}><span className="zr-meta">Destino:</span> {c.dest_address ?? c.address}</p>
              <p style={{ margin: 0 }}><span className="zr-meta">Horário:</span> {c.time_start} (ida) · {c.time_end} (volta)</p>
              <p style={{ margin: 0 }}><span className="zr-meta">Vigência:</span> {fmtDate(c.start_date)} a {c.end_date ? fmtDate(c.end_date) : 'sem fim'}</p>
              {c.contact_name && <p style={{ margin: 0 }}><span className="zr-meta">Responsável:</span> {c.contact_name} {c.contact_phone ? `· ${c.contact_phone}` : ''}</p>}
              {c.notes && <p style={{ margin: 0 }}><span className="zr-meta">Notas:</span> {c.notes}</p>}
              {(c.pauses ?? []).length > 0 && (
                <p style={{ margin: 0 }}><span className="zr-meta">Pausas:</span> {(c.pauses ?? []).map((p) => `${p.start}→${p.end}`).join(', ')}</p>
              )}
            </div>

            <div className="zr-inline" style={{ gap: '8px' }}>
              {c.contact_phone && (
                <a href={`tel:${c.contact_phone}`} className="zr-button zr-button--secondary zr-button--sm" style={{ flex: 1, textDecoration: 'none' }}>
                  <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>call</span> Ligar
                </a>
              )}
              {c.contact_phone && (
                <a
                  href={`https://wa.me/${c.contact_phone.replace(/\D/g, '').replace(/^0/, '244')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="zr-button zr-button--sm"
                  style={{ flex: 1, textDecoration: 'none' }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>chat</span> WhatsApp
                </a>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const Contract: React.FC = () => {
  const { dbUser, role } = useAuth();
  const showToast = useAppStore((s) => s.showToast);
  const [contracts, setContracts] = useState<ContractRecord[]>([]);
  const [drivers, setDrivers] = useState<DriverOption[]>([]);
  const [kmBonus, setKmBonus] = useState<KmBonus | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [scheduling, setScheduling] = useState<string | null>(null);
  const [successId, setSuccessId] = useState<string | null>(null);
  const [activeContractType, setActiveContractType] = useState<ContractType>('school');
  const [activeTab, setActiveTab] = useState<'contracts' | 'pass'>('contracts');
  const [editing, setEditing] = useState<ContractRecord | null>(null);
  const [viewing, setViewing] = useState<ContractRecord | null>(null);

  // New contract form state
  const [form, setForm] = useState<ContractFormState>(EMPTY_CONTRACT_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const isDriver = role === UserRole.DRIVER;

  // ── Load data ────────────────────────────────────────────────────────────
  const loadData = useCallback(async () => {
    if (!dbUser?.id || isDriver) return;
    setLoading(true);

    const [contractsRes, profileRes, driversRes] = await Promise.all([
      supabase.from('contracts').select('*').eq('user_id', dbUser.id).order('created_at', { ascending: false }),
      supabase.from('profiles').select('km_total, free_km_available, km_to_next_perk, has_pass, pass_rides_remaining, pass_expires_at').eq('user_id', dbUser.id).single(),
      supabase.rpc('list_available_drivers'),
    ]);

    if (contractsRes.data) setContracts(contractsRes.data as ContractRecord[]);
    if (profileRes.data) setKmBonus(profileRes.data as KmBonus);
    if (Array.isArray(driversRes.data)) setDrivers(driversRes.data as DriverOption[]);
    setLoading(false);
  }, [dbUser?.id, isDriver]);

  useEffect(() => { loadData(); }, [loadData]);

  // Realtime: km updates
  useEffect(() => {
    if (!dbUser?.id || isDriver) return;
    const ch = supabase.channel(`contract-perk:${dbUser.id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `user_id=eq.${dbUser.id}` },
        (p) => setKmBonus(p.new as KmBonus))
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [dbUser?.id, isDriver]);

  // ── Schedule a ride for a contract ──────────────────────────────────────
  const handleSchedule = async (contract: ContractRecord) => {
    if (!dbUser?.id) return;
    const today = new Date().toISOString().split('T')[0] ?? '';
    if (contract.end_date && today > contract.end_date) {
      showToast('Este contrato já terminou. Edita a data de fim ou activa a renovação.', 'info');
      return;
    }
    if ((contract.pauses ?? []).some((p) => p.start <= today && p.end >= today)) {
      showToast('O contrato está em pausa hoje.', 'info');
      return;
    }
    setScheduling(contract.id);
    try {
      const { data: profileData } = await supabase
        .from('profiles')
        .select('last_known_lat, last_known_lng')
        .eq('user_id', dbUser.id)
        .single();

      const originAddr = contract.origin_address || 'Ponto de recolha do contrato';
      const destAddr = contract.dest_address || contract.address;

      if (!contract.dest_lat || !contract.dest_lng) {
        showToast('Este contrato não tem coordenadas de destino válidas. Actualiza o contrato.', 'info');
        return;
      }

      const originLat = contract.origin_lat ?? profileData?.last_known_lat ?? -8.8368;
      const originLng = contract.origin_lng ?? profileData?.last_known_lng ?? 13.2343;

      const { error } = await supabase.from('rides').insert({
        passenger_id: dbUser.id,
        status: 'searching',
        dest_address: destAddr,
        dest_lat: contract.dest_lat,
        dest_lng: contract.dest_lng,
        origin_address: originAddr,
        origin_lat: originLat,
        origin_lng: originLng,
        contract_id: contract.id,
        scheduled_time: contract.time_start,
      });

      if (error) throw new Error('Não foi possível agendar. Verifica a tua ligação.');
      setSuccessId(contract.id);
      setTimeout(() => setSuccessId(null), 4000);
    } catch (err: any) {
      showToast(`${err?.message ?? 'Erro ao agendar corrida. Tenta de novo.'}`, 'error');
    } finally {
      setScheduling(null);
    }
  };

  // ── Save new contract ────────────────────────────────────────────────────
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveDest = (form.dest_address || form.address || '').trim();
    const effectiveOrigin = (form.origin_address || '').trim();
    if (!dbUser?.id || !form.title.trim() || !effectiveDest || !effectiveOrigin) {
      setSaveError('Preenche o título, o ponto de recolha e o ponto de destino.');
      return;
    }
    if (effectiveDest.toLowerCase() === effectiveOrigin.toLowerCase()) {
      setSaveError('O ponto de recolha e o ponto de destino têm de ser diferentes.');
      return;
    }
    if (form.start_date && form.end_date && form.end_date < form.start_date) {
      setSaveError('A data de fim tem de ser posterior à data de início.');
      return;
    }
    setSaving(true); setSaveError(null);
    try {
      let dest_lat = form.dest_lat;
      let dest_lng = form.dest_lng;
      let origin_lat = form.origin_lat;
      let origin_lng = form.origin_lng;

      if (dest_lat == null || dest_lng == null) {
        const destCoords = await mapService.geocodeAddress(effectiveDest);
        dest_lat = destCoords?.lat ?? -8.836;
        dest_lng = destCoords?.lng ?? 13.234;
      }

      if (origin_lat == null || origin_lng == null) {
        const originCoords = await mapService.geocodeAddress(effectiveOrigin);
        origin_lat = originCoords?.lat ?? -8.838;
        origin_lng = originCoords?.lng ?? 13.230;
      }

      let routePolyline: string | null = null;
      let routeDistanceKm: number | null = null;
      let routeDurationMin: number | null = null;
      try {
        const route = await googleRoute(
          { lat: origin_lat, lng: origin_lng },
          { lat: dest_lat, lng: dest_lng },
        );
        if (route) {
          routePolyline = route.polyline || null;
          routeDistanceKm = route.distanceKm;
          routeDurationMin = route.durationMin;
        }
      } catch { /* rota calculada depois no detalhe/PDF */ }

      const insertPayload = {
        user_id: dbUser.id,
        contract_type: activeContractType,
        title: form.title.trim(),
        address: effectiveDest,
        origin_address: effectiveOrigin,
        dest_address: effectiveDest,
        origin_lat,
        origin_lng,
        dest_lat,
        dest_lng,
        time_start: form.time_start,
        time_end: form.time_end,
        parent_monitoring: form.parent_monitoring,
        route_deviation_alert: form.route_deviation_alert,
        max_deviation_km: form.max_deviation_km,
        contact_name: form.contact_name || null,
        contact_phone: form.contact_phone || null,
        start_date: form.start_date || null,
        end_date: form.end_date || null,
        renewal_enabled: form.renewal_enabled,
        price_per_trip_kz: form.price_per_trip_kz ? Number(form.price_per_trip_kz) : null,
        driver_id: form.driver_id || null,
        notes: form.notes || null,
        pauses: form.pauses ?? [],
        route_polyline: routePolyline,
        route_distance_km: routeDistanceKm,
        route_duration_min: routeDurationMin,
        active: true,
        km_accumulated: 0,
        bonus_kz: 0,
      };

      const { data: inserted, error } = await supabase.from('contracts').insert(insertPayload).select().maybeSingle();

      if (error) {
        console.error('[Contract] Insert falhou:', error);
        setSaveError(`Erro: ${error.message || 'Tabela indisponivel. Contacta o suporte.'}`);
        return;
      }

      if (inserted) {
        setContracts(prev => [inserted as ContractRecord, ...prev]);
      } else {
        const localContract = {
          ...insertPayload,
          id: crypto.randomUUID(),
          created_at: new Date().toISOString(),
          monthly_credit_kz: null,
          credit_remaining_kz: null,
          discount_pct: null,
          payment_status: null,
        } as unknown as ContractRecord;
        setContracts(prev => [localContract, ...prev]);
      }

      setShowAddForm(false);
      setForm(EMPTY_CONTRACT_FORM);
      loadData().catch(err => console.warn('[Contract] Background sync falhou:', err));
      showToast('Contrato criado com sucesso!', 'success');
    } catch (err: any) {
      setSaveError(`Erro inesperado: ${err?.message || 'Verifica a ligacao.'}`);
    } finally {
      setSaving(false);
    }
  };

  // ── Deactivate contract ──────────────────────────────────────────────────
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);
  const handleDeactivate = (id: string) => setDeactivatingId(id);
  const confirmDeactivate = async () => {
    if (!deactivatingId) return;
    const { error } = await supabase.from('contracts').update({ active: false }).eq('id', deactivatingId);
    if (error) { showToast('Não foi possível desactivar.', 'error'); return; }
    setContracts(prev => prev.map(c => c.id === deactivatingId ? { ...c, active: false } : c));
    setDeactivatingId(null);
    showToast('Contrato desactivado.', 'success');
  };

  // ── KM Bonus bar ─────────────────────────────────────────────────────────
  const progressPct = kmBonus
    ? Math.min(((PERK_THRESHOLD - kmBonus.km_to_next_perk) / PERK_THRESHOLD) * 100, 100)
    : 0;

  if (isDriver) return <DriverContracts userId={dbUser?.id ?? ''} />;

  if (loading) {
    return (
      <div className="zr-app" style={{ minHeight: '100vh', padding: '80px 16px 120px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <SkeletonCard /><SkeletonCard /><SkeletonCard />
      </div>
    );
  }

  const activeContracts = contracts.filter(c => c.active);
  const archivedContracts = contracts.filter(c => !c.active);

  return (
    <div className="zr-app" style={{ minHeight: '100vh', paddingTop: '80px', paddingBottom: '120px' }}>
      <header className="zr-header">
        <div className="zr-inline zr-inline--between">
          <div>
            <p className="zr-kicker">MFUMU Edition · Rotas Fixas</p>
            <h2 className="zr-section-title">Contratos & Pass</h2>
          </div>
          <span className="zr-chip zr-chip--gold">{activeContracts.length} ATIVOS</span>
        </div>
        <div className="zr-inline" style={{ gap: 8, marginTop: 12 }}>
          <button
            onClick={() => setActiveTab('contracts')}
            className={`zr-chip ${activeTab === 'contracts' ? 'zr-chip--gold' : ''}`}
            style={{ flex: 1, justifyContent: 'center' }}
          >
            <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>description</span> Contratos
          </button>
          <button
            onClick={() => setActiveTab('pass')}
            className={`zr-chip ${activeTab === 'pass' ? 'zr-chip--gold' : ''}`}
            style={{ flex: 1, justifyContent: 'center' }}
          >
            <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>confirmation_number</span> Zenith Pass
          </button>
        </div>
      </header>
      <div style={{ padding: '14px' }}>

        {activeTab === 'pass' && (
          <ZenithPassSection kmBonus={kmBonus} userId={dbUser?.id ?? ''} showToast={showToast} onRefresh={loadData} />
        )}

        {activeTab === 'contracts' && (
          <>
            {kmBonus && (
              <div className="zr-alert-box zr-alert-box--success" style={{ marginBottom: '24px' }}>
                <div className="zr-inline zr-inline--between" style={{ marginBottom: '8px' }}>
                  <div className="zr-inline" style={{ gap: '8px' }}>
                    <span className="material-symbols-outlined" style={{ color: 'var(--gold)' }}>emoji_events</span>
                    <strong style={{ color: 'var(--gold)' }}>Bónus Fidelidade: 70 km</strong>
                  </div>
                  {kmBonus.free_km_available > 0 && (
                    <span className="zr-chip zr-chip--gold"><span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>redeem</span> {kmBonus.free_km_available.toFixed(0)} km GRÁTIS</span>
                  )}
                </div>
                <div className="zr-progress" style={{ margin: '12px 0' }}>
                  <div className="zr-progress-bar" style={{ width: `${progressPct}%` }} />
                </div>
                <div className="zr-inline zr-inline--between" style={{ fontSize: '10px' }}>
                  <span className="zr-meta">{Math.round(kmBonus.km_total % PERK_THRESHOLD)} km percorridos</span>
                  <span className="zr-meta" style={{ color: 'var(--gold-text)' }}>Faltam {Math.ceil(kmBonus.km_to_next_perk)} km → 5 km grátis</span>
                </div>
              </div>
            )}

            {activeContracts.length === 0 ? (
              <div className="zr-empty" style={{ marginBottom: '24px' }}>
                <span className="material-symbols-outlined" style={{ fontSize: '48px', color: 'var(--muted)', marginBottom: '16px' }}>description</span>
                <p className="zr-copy">Nenhum contrato activo.</p>
                <p className="zr-meta">Cria um contrato escolar, familiar ou empresarial.</p>
              </div>
            ) : (
              <div className="zr-stack" style={{ gap: '24px', marginBottom: '24px' }}>
                {activeContracts.map(c => (
                  <ContractCard
                    key={c.id}
                    contract={c}
                    isScheduling={scheduling === c.id}
                    isSuccess={successId === c.id}
                    onSchedule={() => handleSchedule(c)}
                    onDeactivate={() => handleDeactivate(c.id)}
                    onEdit={() => setEditing(c)}
                    onDetail={() => setViewing(c)}
                  />
                ))}
              </div>
            )}

            {showAddForm ? (
              <AddContractForm
                activeContractType={activeContractType}
                onChangeContractType={setActiveContractType}
                form={form}
                onFormChange={setForm}
                saving={saving}
                saveError={saveError}
                onSubmit={handleSave}
                onCancel={() => setShowAddForm(false)}
                drivers={drivers}
              />
            ) : (
              <button onClick={() => setShowAddForm(true)} className="zr-button zr-button--secondary zr-button--block" style={{ borderStyle: 'dashed' }}>
                <span className="material-symbols-outlined" style={{ marginRight: '8px' }}>add_circle</span>
                Adicionar Novo Contrato
              </button>
            )}

            {archivedContracts.length > 0 && (
              <div style={{ marginTop: '24px' }}>
                <button onClick={() => setShowArchived(v => !v)} className="zr-button zr-button--ghost zr-button--block">
                  <span className="material-symbols-outlined" style={{ marginRight: '8px' }}>archive</span>
                  {showArchived ? 'Esconder inactivos' : `Ver contratos inactivos (${archivedContracts.length})`}
                </button>
                {showArchived && (
                  <div className="zr-stack" style={{ gap: '10px', marginTop: '12px' }}>
                    {archivedContracts.map(c => (
                      <div key={c.id} className="zr-card zr-card--soft" style={{ padding: '12px 14px' }}>
                        <div className="zr-inline zr-inline--between">
                          <div>
                            <p style={{ margin: 0, fontWeight: 700 }}>{c.title}</p>
                            <p className="zr-meta" style={{ margin: '2px 0 0' }}>{c.origin_address ?? '—'} → {c.dest_address ?? c.address} · {c.time_start}–{c.time_end}</p>
                          </div>
                          <button
                            onClick={async () => {
                              const { error } = await supabase.from('contracts').update({ active: true }).eq('id', c.id);
                              if (error) { showToast('Não foi possível reactivar.', 'error'); return; }
                              setContracts(prev => prev.map(x => x.id === c.id ? { ...x, active: true } : x));
                              showToast('Contrato reactivado.', 'success');
                            }}
                            className="zr-chip zr-chip--gold"
                          >
                            Reactivar
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {deactivatingId && (
              <div className="zr-modal is-open">
                <div className="zr-modal-card">
                  <div className="zr-modal-head" style={{ justifyContent: 'center', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <span className="material-symbols-outlined" style={{ fontSize: '48px', color: 'var(--danger-soft)' }}>warning</span>
                    <h3 className="zr-section-title">Desactivar Contrato?</h3>
                    <p className="zr-meta">O contrato fica inactivo (podes reactivá-lo depois).</p>
                  </div>
                  <div style={{ padding: '20px' }}>
                    <div className="zr-inline" style={{ gap: '8px' }}>
                      <button onClick={() => setDeactivatingId(null)} className="zr-button zr-button--secondary" style={{ flex: 1 }}>Cancelar</button>
                      <button onClick={confirmDeactivate} className="zr-button zr-button--danger" style={{ flex: 1 }}>Desactivar</button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {editing && (
              <EditContractModal
                contract={editing}
                drivers={drivers}
                onClose={() => setEditing(null)}
                onSaved={(updated) => {
                  setContracts(prev => prev.map(c => c.id === updated.id ? updated : c));
                  setEditing(null);
                }}
              />
            )}

            {viewing && (
              <ContractDetailModal
                contract={contracts.find(c => c.id === viewing.id) ?? viewing}
                drivers={drivers}
                onClose={() => setViewing(null)}
                onEdit={() => { setEditing(contracts.find(c => c.id === viewing.id) ?? viewing); setViewing(null); }}
                onRefresh={() => loadData()}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default Contract;
