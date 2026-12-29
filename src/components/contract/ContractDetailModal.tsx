import React, { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAppStore } from '../../store/useAppStore';
import { buildContractPDF, saveFile, shareFile } from '../../services/pdfService';
import { googleRoute, googleStaticMap } from '../../lib/googleMaps';
import { Directory } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';
import type { Contract, ContractTrip } from './ContractUi';
import type { DriverOption } from './EditContractModal';

interface ContractDetailModalProps {
  contract: Contract;
  drivers: DriverOption[];
  onClose: () => void;
  onEdit: () => void;
  onRefresh: () => void;
}

const STATUS_LABEL: Record<string, string> = {
  completed: 'Concluída',
  cancelled: 'Cancelada',
  in_progress: 'Em curso',
  accepted: 'Aceite',
  picking_up: 'A caminho',
  searching: 'À procura',
  browsing: 'À procura',
  idle: 'Pendente',
};

const fmtDate = (v?: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString('pt-AO');
};

const ContractDetailModal: React.FC<ContractDetailModalProps> = ({ contract, drivers, onClose, onEdit, onRefresh }) => {
  const showToast = useAppStore((s) => s.showToast);
  const [trips, setTrips] = useState<ContractTrip[]>([]);
  const [loadingTrips, setLoadingTrips] = useState(true);
  const [topupAmount, setTopupAmount] = useState('');
  const [topping, setTopping] = useState(false);
  const [guardian, setGuardian] = useState<{ passenger_name?: string; contact_name?: string; contact_phone?: string } | null>(null);
  const [busyPdf, setBusyPdf] = useState(false);
  const [routeInfo, setRouteInfo] = useState<{ polyline: string; distanceKm: number; durationMin: number } | null>(null);
  const [routeMap, setRouteMap] = useState<string | null>(null);
  const [loadingMap, setLoadingMap] = useState(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoadingTrips(true);
      const { data } = await supabase
        .from('rides')
        .select('id, origin_address, dest_address, status, price_kz, created_at, driver_id')
        .eq('contract_id', contract.id)
        .order('created_at', { ascending: false })
        .limit(30);
      if (mounted) { setTrips((data ?? []) as ContractTrip[]); setLoadingTrips(false); }
      const { data: g } = await supabase.rpc('contract_guardian_info', { p_contract_id: contract.id });
      if (mounted && g) {
        const row = Array.isArray(g) ? g[0] : g;
        setGuardian(row ?? null);
      }

      // Mapa realista: rota real recolha -> destino (Google) + imagem estática
      if (mounted) {
        try {
          const origin = { lat: contract.origin_lat ?? contract.dest_lat, lng: contract.origin_lng ?? contract.dest_lng };
          const dest = { lat: contract.dest_lat, lng: contract.dest_lng };
          let route = contract.route_polyline
            ? { polyline: contract.route_polyline, distanceKm: Number(contract.route_distance_km ?? 0), durationMin: Number(contract.route_duration_min ?? 0) }
            : null;
          if (!route?.polyline) {
            const r = await googleRoute(origin, dest);
            if (r?.polyline) route = { polyline: r.polyline, distanceKm: r.distanceKm, durationMin: r.durationMin };
          }
          if (mounted && route) setRouteInfo(route);
          const mapImg = await googleStaticMap(origin, dest, route?.polyline ?? null, 640, 340);
          if (mounted) { setRouteMap(mapImg); setLoadingMap(false); }
        } catch {
          if (mounted) setLoadingMap(false);
        }
      }
    })().catch(() => { if (mounted) { setLoadingTrips(false); setLoadingMap(false); } });
    return () => { mounted = false; };
  }, [contract.id, contract.dest_lat, contract.dest_lng, contract.origin_lat, contract.origin_lng, contract.route_distance_km, contract.route_duration_min, contract.route_polyline]);

  const completed = trips.filter((t) => t.status === 'completed');
  const totalSpent = completed.reduce((sum, t) => sum + (Number(t.price_kz) || 0), 0);
  const driver = drivers.find((d) => d.id === contract.driver_id);

  const handleTopup = async () => {
    const amount = Number(topupAmount);
    if (!amount || amount <= 0) { showToast('Indica um valor válido.', 'info'); return; }
    setTopping(true);
    try {
      const { error } = await supabase.rpc('contract_topup_credit', { p_contract_id: contract.id, p_amount: amount });
      if (error) throw new Error(error.message);
      showToast(`Saldo carregado (+${amount.toLocaleString('pt-AO')} Kz)`, 'success');
      setTopupAmount('');
      onRefresh();
    } catch (e: any) {
      showToast(e?.message ?? 'Não foi possível carregar o saldo.', 'error');
    } finally {
      setTopping(false);
    }
  };

  const makePdf = async (mode: 'save' | 'share') => {
    setBusyPdf(true);
    try {
      const base64 = await buildContractPDF({
        ...(contract as any),
        route_polyline: routeInfo?.polyline ?? contract.route_polyline ?? null,
        route_distance_km: routeInfo?.distanceKm ?? contract.route_distance_km ?? null,
        route_duration_min: routeInfo?.durationMin ?? contract.route_duration_min ?? null,
        trips: trips.map((t) => ({
          date: t.created_at,
          origin: t.origin_address,
          dest: t.dest_address,
          status: t.status,
          price: t.price_kz,
        })),
      });
      const fileName = `zenith_contrato_${contract.id.substring(0, 8)}.pdf`;
      if (mode === 'share') {
        if (Capacitor.isNativePlatform()) {
          const uri = await saveFile(base64, fileName, Directory.Cache);
          await shareFile(uri, fileName, { title: 'Contrato Zenith Ride', dialogTitle: 'Partilhar contrato' });
        } else {
          await shareFile(base64, fileName, { title: 'Contrato Zenith Ride' });
        }
      } else {
        await saveFile(base64, fileName, Directory.Documents);
        showToast('PDF guardado.', 'success');
      }
    } catch (e) {
      console.warn('[ContractDetailModal] PDF falhou:', e);
      showToast('Erro ao gerar o PDF.', 'error');
    } finally {
      setBusyPdf(false);
    }
  };

  const shareWithGuardian = async () => {
    const phoneRaw = guardian?.contact_phone || contract.contact_phone || '';
    const digits = phoneRaw.replace(/\D/g, '');
    const text = `*Zenith Ride — ${contract.title}*\nPassageiro: ${guardian?.passenger_name ?? '—'}\nRecolha: ${contract.origin_address ?? '—'} (${contract.time_start})\nDestino: ${contract.dest_address ?? contract.address} (${contract.time_end})\nVigência: ${contract.start_date ?? '—'} a ${contract.end_date ?? 'sem fim'}\nSaldo: ${(contract.credit_remaining_kz ?? 0).toLocaleString('pt-AO')} Kz`;
    try {
      if (navigator.share) {
        await navigator.share({ title: `Contrato ${contract.title}`, text });
        return;
      }
      const wa = digits ? `https://wa.me/${digits.length === 9 ? '244' + digits : digits}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
      window.open(wa, '_blank');
    } catch { /* utilizador cancelou */ }
  };

  return (
    <div className="zr-modal is-open" onClick={onClose}>
      <div className="zr-modal-card" style={{ maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="zr-modal-head">
          <div>
            <p className="zr-kicker">Detalhe do contrato</p>
            <h3 className="zr-section-title">{contract.title}</h3>
          </div>
          <button onClick={onClose} className="zr-icon-button" aria-label="Fechar">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div style={{ padding: '16px 20px 22px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Vigência e estado */}
          <div className="zr-card zr-card--soft" style={{ padding: '14px' }}>
            <div className="zr-inline zr-inline--between" style={{ marginBottom: '8px' }}>
              <span className="zr-chip zr-chip--gold">{STATUS_LABEL[contract.payment_status ?? 'pending'] ?? (contract.payment_status ?? 'Pendente')}</span>
              <span className="zr-meta">{contract.renewal_enabled ? 'Renovação automática' : 'Sem renovação'}</span>
            </div>
            <div className="zr-grid zr-grid--2" style={{ gap: '8px', fontSize: '12px' }}>
              <div><span className="zr-meta">Início</span><p style={{ margin: 0 }}>{fmtDate(contract.start_date)}</p></div>
              <div><span className="zr-meta">Fim</span><p style={{ margin: 0 }}>{contract.end_date ? fmtDate(contract.end_date) : 'Sem fim'}</p></div>
              <div><span className="zr-meta">Horário</span><p style={{ margin: 0 }}>{contract.time_start} – {contract.time_end}</p></div>
              <div><span className="zr-meta">Preço/viagem</span><p style={{ margin: 0 }}>{contract.price_per_trip_kz != null ? `${Number(contract.price_per_trip_kz).toLocaleString('pt-AO')} Kz` : '—'}</p></div>
            </div>
            {(contract.pauses ?? []).length > 0 && (
              <div style={{ marginTop: '10px' }}>
                <span className="zr-meta">Pausas</span>
                {(contract.pauses ?? []).map((p, i) => (
                  <p key={i} className="zr-note" style={{ margin: '2px 0' }}>{p.start} → {p.end}{p.label ? ` (${p.label})` : ''}</p>
                ))}
              </div>
            )}
          </div>

          {/* Saldo / cobrança */}
          <div className="zr-card zr-card--soft" style={{ padding: '14px' }}>
            <div className="zr-inline zr-inline--between" style={{ marginBottom: '8px' }}>
              <div>
                <p className="zr-meta">Saldo do contrato</p>
                <p style={{ margin: 0, fontSize: '22px', fontWeight: 800 }}>{(contract.credit_remaining_kz ?? 0).toLocaleString('pt-AO')} Kz</p>
              </div>
              <span className="zr-meta">-{contract.discount_pct ?? 25}% desconto</span>
            </div>
            <div className="zr-inline" style={{ gap: '8px' }}>
              <input type="number" className="zr-input" style={{ flex: 1 }} placeholder="Carregar Kz" value={topupAmount} onChange={(e) => setTopupAmount(e.target.value)} />
              <button type="button" onClick={handleTopup} disabled={topping} className="zr-button zr-button--sm">{topping ? '...' : 'Carregar'}</button>
            </div>
          </div>

          {/* Responsável e motorista */}
          <div className="zr-card zr-card--soft" style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div>
              <p className="zr-meta">Passageiro</p>
              <p style={{ margin: 0 }}>{guardian?.passenger_name ?? '—'}</p>
            </div>
            <div>
              <p className="zr-meta">Responsável</p>
              <p style={{ margin: 0 }}>{guardian?.contact_name || contract.contact_name || '—'} {guardian?.contact_phone || contract.contact_phone ? `· ${guardian?.contact_phone || contract.contact_phone}` : ''}</p>
            </div>
            <div>
              <p className="zr-meta">Motorista / veículo</p>
              <p style={{ margin: 0 }}>{driver ? `${driver.name}${driver.plate ? ` · ${driver.plate}` : ''}${driver.vehicle ? ` · ${driver.vehicle}` : ''}` : 'Sem motorista fixo'}</p>
            </div>
            {contract.notes && <div><p className="zr-meta">Notas</p><p style={{ margin: 0 }}>{contract.notes}</p></div>}
          </div>

          {/* Mapa real da rota */}
          {(contract.dest_lat && contract.dest_lng) && (
            <div>
              <div className="zr-inline zr-inline--between" style={{ marginBottom: '8px' }}>
                <p className="zr-label" style={{ margin: 0 }}>Mapa da rota</p>
                {routeInfo && routeInfo.distanceKm > 0 && (
                  <span className="zr-meta">{routeInfo.distanceKm.toFixed(1)} km · ~{Math.round(routeInfo.durationMin)} min</span>
                )}
              </div>
              <div style={{ borderRadius: '18px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(10,10,12,0.6)', minHeight: '150px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {loadingMap ? (
                  <div className="zr-loading-dots"><span></span><span></span><span></span></div>
                ) : routeMap ? (
                  <img src={routeMap} alt="Mapa da rota do contrato" style={{ width: '100%', display: 'block' }} loading="lazy" decoding="async" />
                ) : (
                  <p className="zr-meta" style={{ padding: '18px' }}>Mapa indisponível agora.</p>
                )}
              </div>
            </div>
          )}

          {/* Viagens / breakdown */}
          <div>
            <div className="zr-inline zr-inline--between" style={{ marginBottom: '8px' }}>
              <p className="zr-label" style={{ margin: 0 }}>Viagens do contrato</p>
              <span className="zr-meta">{completed.length} concluídas · {totalSpent.toLocaleString('pt-AO')} Kz</span>
            </div>
            {loadingTrips ? (
              <div className="zr-loading-dots"><span></span><span></span><span></span></div>
            ) : trips.length === 0 ? (
              <p className="zr-meta">Ainda sem viagens registadas para este contrato.</p>
            ) : (
              <div className="zr-stack" style={{ gap: '8px' }}>
                {trips.map((t) => (
                  <div key={t.id} className="liquid-glass-subcard" style={{ borderRadius: '14px', padding: '10px 12px', fontSize: '11px' }}>
                    <div className="zr-inline zr-inline--between">
                      <span className="zr-meta">{fmtDate(t.created_at)}</span>
                      <span className={`zr-chip ${t.status === 'completed' ? 'zr-chip--success' : t.status === 'cancelled' ? 'zr-chip--danger' : 'zr-chip--muted'}`} style={{ minHeight: '22px', fontSize: '9px' }}>
                        {STATUS_LABEL[t.status ?? ''] ?? t.status ?? '—'}
                      </span>
                    </div>
                    <p style={{ margin: '6px 0 0' }}>{t.origin_address ?? '—'} → {t.dest_address ?? '—'}</p>
                    <p className="zr-meta" style={{ margin: '4px 0 0' }}>{t.price_kz != null ? `${Number(t.price_kz).toLocaleString('pt-AO')} Kz` : 'Sem valor'}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Acções */}
          <div className="zr-inline" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => makePdf('share')} disabled={busyPdf} className="zr-button zr-button--sm" style={{ flex: 1 }}>
              <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>picture_as_pdf</span> Partilhar PDF
            </button>
            <button type="button" onClick={() => makePdf('save')} disabled={busyPdf} className="zr-button zr-button--secondary zr-button--sm" style={{ flex: 1 }}>
              <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>download</span> Guardar PDF
            </button>
          </div>
          <div className="zr-inline" style={{ gap: '8px' }}>
            <button type="button" onClick={shareWithGuardian} className="zr-button zr-button--secondary" style={{ flex: 1 }}>
              <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>share</span> Enviar ao responsável
            </button>
            <button type="button" onClick={onEdit} className="zr-button" style={{ flex: 1 }}>
              <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>edit</span> Editar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ContractDetailModal;
