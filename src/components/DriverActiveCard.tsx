// =============================================================================
// ZENITH RIDE v3.2 — DriverActiveCard.tsx
// Cartão de corrida activa do motorista com layout ergonómico e comunicação integrada
// =============================================================================

import React, { Suspense, useState } from 'react';
import RideChat from './RideChat';
import type { RideState, LatLng } from '../types';
import { RideStatus } from '../types';
import { supabase } from '../lib/supabase';
import { useAppStore } from '../store/useAppStore';
import ErrorBoundary from './ErrorBoundary';
import { callPassengerWithAI, describeVoiceCallError } from '../services/voiceCallService';

const AgoraCall = React.lazy(() => import('./AgoraCall'));

interface DriverActiveCardProps {
  ride: RideState;
  driverId: string;
  onAdvanceStatus: (status: RideStatus) => Promise<void>;
  driverCoords?: LatLng | null;
}

const distMeters = (a: LatLng, b: LatLng): number => {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
};

const DriverActiveCard: React.FC<DriverActiveCardProps> = ({ ride, driverId, onAdvanceStatus, driverCoords }) => {
  const showToast = useAppStore((s) => s.showToast);
  const [cancelling, setCancelling] = useState(false);
  const [arrivedLocal, setArrivedLocal] = useState(false);
  const [markingArrived, setMarkingArrived] = useState(false);
  const [aiCalling, setAiCalling] = useState(false);
  const arrived = arrivedLocal || !!(ride as unknown as { pickupAt?: string | null }).pickupAt;
  
  if (!ride.rideId) return null;

  const nextActionMap: Record<string, { label: string; icon: string; next: RideStatus; statusBadge: string }> = {
    [RideStatus.ACCEPTED]:    { label: 'A CAMINHO DO CLIENTE', icon: 'navigation',      next: RideStatus.PICKING_UP, statusBadge: 'Aceite · vai para a recolha' },
    [RideStatus.PICKING_UP]:  { label: 'INICIAR CORRIDA',      icon: 'play_circle',     next: RideStatus.IN_PROGRESS, statusBadge: 'No ponto de recolha' },
    [RideStatus.IN_PROGRESS]: { label: 'CONCLUIR CORRIDA',     icon: 'flag_circle',     next: RideStatus.COMPLETED, statusBadge: 'Corrida em curso' },
  };
  const currentAction = ride.status ? nextActionMap[ride.status] : null;
  const myPos = driverCoords ?? ride.carLocation ?? null;
  const nearPickup = !ride.pickupCoords || !myPos ? null : distMeters(myPos, ride.pickupCoords) <= 100;
  const distanceToPickup = ride.pickupCoords && myPos ? Math.round(distMeters(myPos, ride.pickupCoords)) : null;
  const mustArriveFirst = ride.status === RideStatus.PICKING_UP && !arrived && nearPickup === false;

  if (!currentAction) return null;

  const passengerName = ride.passengerName || 'Passageiro';
  const priceDisplay = ride.priceKz ? `${ride.priceKz.toLocaleString('pt-AO')} Kz` : null;

  return (
    <div className="liquid-glass-card rounded-[28px] p-5 space-y-4 text-white">
      
      {/* 1. Cabeçalho com Info do Passageiro e Preço */}
      <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div className="flex items-center gap-3 overflow-hidden">
          <div className="w-12 h-12 rounded-2xl golden-gradient text-white flex items-center justify-center font-headline font-black text-xl shadow-md flex-shrink-0">
            {passengerName.charAt(0).toUpperCase()}
          </div>
          <div className="overflow-hidden">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold text-primary tracking-wider uppercase">{currentAction.statusBadge}</span>
            </div>
            <h3 className="font-headline font-black text-base text-white truncate">{passengerName}</h3>
          </div>
        </div>

        {priceDisplay && (
          <div className="text-right flex-shrink-0 bg-white/5 px-3 py-1.5 rounded-xl border border-white/10">
            <span className="text-[9px] text-white/50 block font-mono">VALOR</span>
            <span className="font-headline font-black text-sm text-primary">{priceDisplay}</span>
          </div>
        )}
      </div>

      {/* 2. Rota: Origem -> Destino */}
      <div className="bg-black/40 rounded-2xl p-3 border border-white/5 space-y-2 text-xs">
        <div className="flex items-start gap-2">
          <span className="material-symbols-outlined text-emerald-400 text-sm mt-0.5">trip_origin</span>
          <div className="overflow-hidden">
            <span className="text-[9px] text-white/40 block font-mono">RECOLHA</span>
            <span className="font-medium text-white truncate block">{ride.pickup || 'Ponto de recolha'}</span>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <span className="material-symbols-outlined text-primary text-sm mt-0.5">location_on</span>
          <div className="overflow-hidden">
            <span className="text-[9px] text-white/40 block font-mono">DESTINO</span>
            <span className="font-medium text-white truncate block">{ride.destination || 'Destino da corrida'}</span>
          </div>
        </div>
      </div>

      {/* Navegação externa (Google Maps) */}
      {(() => {
        const target = (ride.status === RideStatus.IN_PROGRESS ? ride.destCoords : ride.pickupCoords);
        if (!target) return null;
        const url = `https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lng}&travelmode=driving`;
        return (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="w-full py-3 rounded-2xl liquid-glass-subcard border border-white/15 text-white font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2"
          >
            <span className="material-symbols-outlined text-lg">navigation</span>
            {ride.status === RideStatus.IN_PROGRESS ? 'Navegar até ao destino' : 'Navegar até à recolha'} (Google Maps)
          </a>
        );
      })()}

      {/* 3. Acção Principal do Motorista (Destaque ergonómico) */}
      {ride.status === RideStatus.PICKING_UP && (
        <div className={`rounded-2xl px-3 py-2 text-[11px] font-bold border ${
          arrived ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-300' :
          nearPickup ? 'bg-blue-500/10 border-blue-400/30 text-blue-200' : 'bg-amber-500/10 border-amber-400/30 text-amber-200'
        }`}>
          {arrived ? 'Chegada confirmada. Podes iniciar a corrida.' :
           nearPickup ? 'Estás a menos de 100 m da recolha. Toca em JÁ CHEGUEI.' :
           nearPickup === null ? 'A obter a tua localização para confirmar a chegada…' :
           `Ainda estás a ${distanceToPickup} m do ponto de recolha (máx. 100 m).`}
        </div>
      )}
      {ride.status === RideStatus.PICKING_UP ? (
        arrived ? (
          <button
            onClick={() => void onAdvanceStatus(RideStatus.IN_PROGRESS)}
            className="w-full py-4 px-4 rounded-2xl golden-gradient text-white font-headline font-black text-sm uppercase tracking-wider shadow-glow active:scale-98 luxury-transition flex items-center justify-center gap-2"
          >
            <span className="material-symbols-outlined text-xl">play_circle</span>
            <span>INICIAR CORRIDA</span>
          </button>
        ) : (
          <button
            onClick={async () => {
              if (markingArrived) return;
              if (mustArriveFirst) return;
              setMarkingArrived(true);
              try {
                const { data, error } = await supabase.rpc('mark_driver_arrived', { p_ride_id: ride.rideId });
                const row = Array.isArray(data) ? data[0] : data;
                if (error || !row?.success) {
                  const reason = String(row?.reason ?? error?.message ?? '');
                  if (reason.startsWith('too_far:')) showToast(`Ainda estás a ${reason.split(':')[1]} m da recolha.`, 'error');
                  else showToast('Não foi possível confirmar a chegada. Aproxima-te da recolha.', 'error');
                  return;
                }
                setArrivedLocal(true);
                showToast('Chegada confirmada! Já podes iniciar a corrida.', 'success');
              } finally { setMarkingArrived(false); }
            }}
            disabled={mustArriveFirst || markingArrived}
            style={mustArriveFirst ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
            className="w-full py-4 px-4 rounded-2xl golden-gradient text-white font-headline font-black text-sm uppercase tracking-wider shadow-glow active:scale-98 luxury-transition flex items-center justify-center gap-2"
          >
            <span className="material-symbols-outlined text-xl">pin_drop</span>
            <span>{markingArrived ? 'A confirmar chegada…' : 'JÁ CHEGUEI'}</span>
          </button>
        )
      ) : (
        <button
          onClick={() => void onAdvanceStatus(currentAction.next)}
          className="w-full py-4 px-4 rounded-2xl golden-gradient text-white font-headline font-black text-sm uppercase tracking-wider shadow-glow active:scale-98 luxury-transition flex items-center justify-center gap-2"
        >
          <span className="material-symbols-outlined text-xl">{currentAction.icon}</span>
          <span>{currentAction.label}</span>
        </button>
      )}

      {/* Avisar passageiro por chamada IA (motorista próximo/chegou) */}
      {ride.status === RideStatus.PICKING_UP && ride.rideId && (
        <button
          type="button"
          disabled={aiCalling}
          onClick={async () => {
            if (aiCalling) return;
            setAiCalling(true);
            try {
              const res = await callPassengerWithAI(ride.rideId!, 'driver_near');
              showToast(
                res.success
                  ? 'A Zenith está a ligar ao passageiro com o aviso de chegada.'
                  : describeVoiceCallError(res),
                res.success ? 'success' : 'error',
              );
            } finally {
              setAiCalling(false);
            }
          }}
          className="w-full py-3.5 rounded-2xl liquid-glass-subcard border border-primary/30 text-white font-black text-xs uppercase tracking-wider active:scale-[0.98] transition disabled:opacity-50 flex items-center justify-center gap-2"
        >
          <span className="material-symbols-outlined text-lg">phone_in_talk</span>
          {aiCalling ? 'A ligar ao passageiro...' : 'Avisar passageiro por chamada (Kaze IA)'}
        </button>
      )}

      {/* Cancelar corrida — botão grande, um toque */}
      <button
        type="button"
        disabled={cancelling}
        onClick={async () => {
          if (cancelling) return;
          setCancelling(true);
          try { await onAdvanceStatus(RideStatus.CANCELLED); } finally { setCancelling(false); }
        }}
        className="w-full py-3.5 rounded-2xl border border-red-400/40 bg-red-500/10 text-red-200 font-black text-xs uppercase tracking-wider active:scale-[0.98] transition disabled:opacity-50 flex items-center justify-center gap-2"
      >
        <span className="material-symbols-outlined text-lg">cancel</span>
        <span>{cancelling ? 'A cancelar…' : 'Cancelar corrida'}</span>
      </button>

      {/* 4. Módulo de Comunicação: VoIP + Chat + Partilha */}
      <div className="space-y-2.5 pt-1 border-t border-white/10">
        <p className="text-[9px] font-black uppercase tracking-wider text-white/40 mb-1">
          Comunicação Segura & Ferramentas
        </p>

        {/* VoIP Agora — isolado: falha de WebRTC/microfone não quebra o cockpit */}
        <ErrorBoundary
          name="AgoraCall"
          compact
          fallback={
            <p className="text-[10px] text-white/40 font-bold text-center px-2">
              Chamada de voz indisponível. Usa o chat para contactar o passageiro.
            </p>
          }
        >
          <Suspense fallback={<div className="h-11 bg-white/5 rounded-2xl animate-pulse" />}>
            <AgoraCall
              corridaId={ride.rideId}
              userId={driverId}
              peerName={passengerName}
              onEndCall={() => {}}
            />
          </Suspense>
        </ErrorBoundary>

        {/* Barra de 2 colunas: Chat e Live Share */}
        <div className="grid grid-cols-2 gap-2">
          <RideChat
            rideId={ride.rideId}
            myId={driverId}
            peerName={passengerName}
            phonePrivacyMode={true}
          />
          <button
            onClick={() => {
              void navigator.clipboard.writeText(`${window.location.origin}/track/${ride.rideId}`);
              showToast('Link de localização copiado!', 'success');
            }}
            className="flex items-center justify-center gap-2 py-3 px-3 rounded-2xl bg-surface-container border border-primary/20 hover:border-primary/50 text-on-surface font-bold text-xs luxury-transition active:scale-98 shadow-md"
            title="Copiar link de localização em tempo real"
          >
            <span className="material-symbols-outlined text-primary text-lg">share_location</span>
            <span>Partilhar Rota</span>
          </button>
        </div>
      </div>

    </div>
  );
};

export default DriverActiveCard;
