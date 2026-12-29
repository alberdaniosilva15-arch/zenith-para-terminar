// =============================================================================
// ZENITH RIDE v3.7 — ActiveRideCard.tsx
// FIX v3.7:
//   - BUG 1 RESOLVIDO: Suporte completo a PICKING_UP — passageiro mantém chat,
//     chamada, Safety Shield e SOS durante toda a fase "a caminho".
//   - BUG 4 RESOLVIDO: ACCEPTED com driver_confirmed=false mostra estado
//     "Aguardando confirmação" em vez de "Confirmado · Em rota".
//   - Safety Shield mantido em ACCEPTED, PICKING_UP e IN_PROGRESS.
// =============================================================================

import React, { Suspense, useState } from 'react';
import type { RideState} from '../../types';
import { RideStatus } from '../../types';
import RideChat from '../RideChat';
import { LiveShareButton } from './LiveShareButton';
import { SafetyCheckPrompt } from './SafetyCheckPrompt';
import ErrorBoundary from '../ErrorBoundary';
import { callPassengerWithAI, describeVoiceCallError } from '../../services/voiceCallService';

const AgoraCall = React.lazy(() => import('../AgoraCall'));

interface ActiveRideCardProps {
  ride:            RideState;
  userId:          string;
  routeInfo:       { distanceKm: number; durationMin: number } | null;
  onCancelRide:    (reason: string) => void;
  emergencyPhone?: string;
  driverName?:     string;
}

const ActiveRideCard: React.FC<ActiveRideCardProps> = ({
  ride,
  userId,
  routeInfo,
  onCancelRide,
  emergencyPhone,
}) => {
  const [aiCalling, setAiCalling] = useState(false);
  const [aiCallMsg, setAiCallMsg] = useState<string | null>(null);

  // FIX BUG 1: Agora inclui PICKING_UP no guard (depois dos hooks)
  if (
    ride.status !== RideStatus.SEARCHING &&
    ride.status !== RideStatus.ACCEPTED  &&
    ride.status !== RideStatus.PICKING_UP &&
    ride.status !== RideStatus.IN_PROGRESS
  ) {
    return null;
  }

  const resolvedDriverName = ride.driverName ?? 'Motorista';
  const resolvedRideId     = ride.rideId     ?? '';
  const handleAiCall = async () => {
    if (!resolvedRideId || aiCalling) return;
    setAiCalling(true);
    setAiCallMsg(null);
    const result = await callPassengerWithAI(resolvedRideId, 'manual');
    setAiCallMsg(
      result.success
        ? 'A Zenith vai ligar-te agora com o aviso do motorista (Kaze IA). Atende o telefone.'
        : describeVoiceCallError(result),
    );
    setAiCalling(false);
  };
  const confirmCancelRide = () => {
    onCancelRide('Cancelado pelo passageiro após aceitação');
  };

  // FIX BUG 4: Determinar se o motorista já confirmou (leilão vs fluxo normal)
  const isDriverConfirmed = ride.driverConfirmed !== false; // undefined = true (fluxo normal)
  // Determinar se estamos na fase "a caminho" (ACCEPTED confirmado OU PICKING_UP)
  const isEnRoute = (ride.status === RideStatus.ACCEPTED && isDriverConfirmed) ||
                     ride.status === RideStatus.PICKING_UP;

  // Progresso visual: ACCEPTED aguardando = 1/6, ACCEPTED confirmado = 1/3, PICKING_UP = 2/3, IN_PROGRESS = full
  const progressWidth =
    ride.status === RideStatus.ACCEPTED && !isDriverConfirmed ? 'w-1/6' :
    ride.status === RideStatus.ACCEPTED && isDriverConfirmed  ? 'w-1/3' :
    ride.status === RideStatus.PICKING_UP                     ? 'w-2/3' :
    'w-full';

  return (
    <div className="space-y-4">
      {/* ── AgoraCall já é renderizado dentro das seções isEnRoute e IN_PROGRESS
           abaixo com UI completa — o listener silencioso aqui era redundante e
           a sua condição (!isEnRoute && !IN_PROGRESS) significava que SÓ funcionava
           durante SEARCHING (sem motorista), onde chamadas não fazem sentido. ── */}

      {/* ── SEARCHING ─────────────────────────────────────────────────────── */}
      {ride.status === RideStatus.SEARCHING && (
        <div className="bg-surface-container-low p-6 rounded-[2.5rem] shadow-2xl border border-outline-variant/20">
          <div className="flex flex-col items-center gap-4">
            <div className="relative">
              <div className="w-16 h-16 border-4 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="absolute inset-0 flex items-center justify-center"><span className="material-symbols-outlined text-2xl">local_taxi</span></span>
            </div>
            <p className="font-black text-on-surface uppercase tracking-widest text-sm">À procura de motorista</p>
            <p className="text-[10px] text-on-surface-variant/70 font-bold text-center">
              O pedido está activo e será notificado quando houver disponibilidade.
            </p>
            <button
              onClick={() => onCancelRide('Cancelado pelo passageiro')}
              className="text-[10px] font-black text-red-500 uppercase hover:bg-red-500/10 px-6 py-2 rounded-full transition-all"
            >
              Cancelar pedido
            </button>
          </div>
        </div>
      )}

      {/* ── ACCEPTED (driver_confirmed=false) — Aguardando confirmação do motorista ── */}
      {ride.status === RideStatus.ACCEPTED && !isDriverConfirmed && (
        <div className="bg-surface-container-low border border-yellow-500/30 p-6 rounded-[2.5rem] vault-shadow space-y-4">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-12 h-12 bg-yellow-500/20 rounded-2xl flex items-center justify-center vault-shadow">
              <span className="material-symbols-outlined text-2xl text-yellow-500 animate-pulse">hourglass_top</span>
            </div>
            <div>
              <p className="font-black text-on-surface text-sm">{resolvedDriverName}</p>
              <p className="text-[10px] font-label text-yellow-500/80 uppercase tracking-widest">Aguardando confirmação</p>
            </div>
          </div>

          {/* Barra de progresso */}
          <div className="vault-indicator-track">
            <div className={`vault-indicator-fill ${progressWidth}`} style={{ backgroundColor: 'var(--warning, #dfdfdf)' }} />
          </div>

          <p className="text-[10px] text-on-surface-variant/60 font-bold text-center">
            O motorista selecionado foi notificado. Aguarde a confirmação…
          </p>

          <button
            onClick={() => onCancelRide('Cancelado pelo passageiro — motorista não confirmou')}
            className="zr-button zr-button--block zr-button--secondary"
            style={{ color: 'var(--danger-soft)', borderColor: 'rgba(239, 68, 68, 0.35)' }}
          >
            Cancelar e escolher outro
          </button>
        </div>
      )}

      {/* ── ACCEPTED (confirmado) / PICKING_UP — motorista confirmou e está a caminho ── */}
      {isEnRoute && (
        <div className="bg-surface-container-low border border-primary/20 p-6 rounded-[2.5rem] vault-shadow space-y-4">
          {/* Header — motorista */}
          <div className="flex items-center gap-3 mb-2">
            <div className="w-12 h-12 golden-gradient rounded-2xl flex items-center justify-center text-2xl font-headline font-bold vault-shadow">
              {resolvedDriverName.charAt(0)}
            </div>
            <div>
              <p className="font-black text-on-surface text-sm">
                {ride.pickupAt ? `${resolvedDriverName} chegou ao local` : `${resolvedDriverName} a caminho`}
              </p>
              <p className={`text-[10px] font-label uppercase tracking-widest ${ride.pickupAt ? 'text-emerald-400' : 'text-primary/70'}`}>
                {ride.pickupAt ? 'Motorista no ponto de recolha — prepara-te' : ride.status === RideStatus.PICKING_UP ? 'A caminho · Recolha' : 'Confirmado · Em rota'}
              </p>
            </div>
          </div>

          {/* Barra de progresso */}
          <div className="vault-indicator-track">
            <div className={`vault-indicator-fill ${progressWidth}`} />
          </div>

          {/* 🛡️ SAFETY SHIELD — partilha ao vivo */}
          {resolvedRideId && (
            <div className="border-t border-outline-variant/10 pt-4">
              <p className="text-[9px] font-black uppercase tracking-widest text-on-surface-variant/50 mb-2"><span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>shield</span> Safety Shield</p>
              <LiveShareButton
                rideId={resolvedRideId}
                userId={userId}
                driverName={resolvedDriverName}
                emergencyPhone={emergencyPhone}
                pickup={ride.pickup}
                destination={ride.destination}
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <a
              href="tel:113"
              className="zr-button zr-button--danger zr-button--block"
              style={{ padding: '10px 0', fontSize: '10px' }}
            >
              <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>call</span> Ligar 113
            </a>
            <a
              href="tel:112"
              className="zr-button zr-button--secondary zr-button--block"
              style={{ padding: '10px 0', fontSize: '10px', color: 'var(--danger-soft)', borderColor: 'var(--danger-soft)' }}
            >
              <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>call</span> Ligar 112
            </a>
          </div>

          {/* Chamada IA da Zenith (aviso do motorista + orientação de segurança) */}
          {resolvedRideId && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => void handleAiCall()}
                disabled={aiCalling}
                className="zr-button zr-button--block liquid-glass-subcard border border-primary/30 text-white"
                style={{ fontSize: '11px' }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 'inherit', verticalAlign: 'middle' }}>
                  phone_in_talk
                </span>{' '}
                {aiCalling ? 'A ligar...' : 'Ligar-me · aviso Kaze (IA)'}
              </button>
              {aiCallMsg && (
                <p className="text-[10px] font-bold text-center text-white/70 px-2">{aiCallMsg}</p>
              )}
            </div>
          )}

          {/* Chamada Agora */}
          {resolvedRideId && (
            <ErrorBoundary
              name="AgoraCall"
              compact
              fallback={
                <p className="text-[10px] text-white/40 font-bold text-center px-2">
                  Chamada de voz indisponível. Podes continuar a acompanhar a corrida.
                </p>
              }
            >
              <Suspense fallback={<div className="text-white/50 text-xs p-2 text-center">A iniciar chamada...</div>}>
                <AgoraCall
                  corridaId={resolvedRideId}
                  userId={userId}
                  peerName={resolvedDriverName}
                  onEndCall={() => {}}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* Chat directo */}
          {resolvedRideId && (
            <RideChat
              rideId={resolvedRideId}
              myId={userId}
              peerName={resolvedDriverName}
              phonePrivacyMode={true}
            />
          )}

          <button
            onClick={confirmCancelRide}
            className="zr-button zr-button--block zr-button--secondary"
            style={{ color: 'var(--danger-soft)', borderColor: 'rgba(239, 68, 68, 0.35)' }}
          >
            Cancelar corrida
          </button>
        </div>
      )}

      {/* ── IN_PROGRESS — corrida em curso ────────────────────────────────── */}
      {ride.status === RideStatus.IN_PROGRESS && (
        <div className="bg-surface-container-lowest border border-primary/20 p-5 rounded-[2.5rem] vault-shadow space-y-4">
          {/* Status */}
          <div className="flex items-center gap-3">
            <div className="w-3 h-3 bg-primary rounded-full animate-pulse-gold" />
            <div>
              <p className="font-black text-on-surface text-sm uppercase tracking-widest">Em corrida</p>
              <p className="text-on-surface-variant text-xs font-label">{ride.pickup} → {ride.destination}</p>
              {routeInfo && (
                <p className="text-[9px] text-primary/70 font-bold mt-0.5">
                  <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>straighten</span> {routeInfo.distanceKm.toFixed(1)} km · ~{routeInfo.durationMin} min
                </p>
              )}
            </div>
          </div>

          {/* 🛡️ AVISO DE SEGURANÇA — "Está tudo bem?" durante a corrida.
              Aparece sozinho quando o motor da escada abre a pergunta
              (corrida longa) e desaparece quando o passageiro responde.
              Isolado num ErrorBoundary: se falhar, a corrida continua. */}
          {resolvedRideId && (
            <ErrorBoundary name="SafetyCheckPrompt" compact fallback={null}>
              <SafetyCheckPrompt rideId={resolvedRideId} />
            </ErrorBoundary>
          )}

          {/* 🛡️ SAFETY SHIELD — partilha + SOS */}
          {resolvedRideId && (
            <div className="border border-outline-variant/10 rounded-2xl p-4 space-y-3">
              <p className="text-[9px] font-black uppercase tracking-widest text-on-surface-variant/50"><span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>shield</span> Kaze Safety Shield</p>
              <LiveShareButton
                rideId={resolvedRideId}
                userId={userId}
                driverName={resolvedDriverName}
                emergencyPhone={emergencyPhone}
                pickup={ride.pickup}
                destination={ride.destination}
              />
              <div className="grid grid-cols-2 gap-2">
                <a
                  href="tel:113"
                  className="zr-button zr-button--danger zr-button--block"
                  style={{ padding: '10px 0', fontSize: '10px' }}
                >
                  <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>call</span> Ligar 113
                </a>
                <a
                  href="tel:112"
                  className="zr-button zr-button--secondary zr-button--block"
                  style={{ padding: '10px 0', fontSize: '10px', color: 'var(--danger-soft)', borderColor: 'var(--danger-soft)' }}
                >
                  <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>call</span> Ligar 112
                </a>
              </div>
            </div>
          )}

          {/* Chamada Agora */}
          {resolvedRideId && (
            <ErrorBoundary
              name="AgoraCall"
              compact
              fallback={
                <p className="text-[10px] text-white/40 font-bold text-center px-2">
                  Chamada de voz indisponível. Podes continuar a acompanhar a corrida.
                </p>
              }
            >
              <Suspense fallback={<div className="text-white/50 text-xs p-2 text-center">A iniciar chamada...</div>}>
                <AgoraCall
                  corridaId={resolvedRideId}
                  userId={userId}
                  peerName={resolvedDriverName}
                  onEndCall={() => {}}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* Chat directo */}
          {resolvedRideId && (
            <RideChat
              rideId={resolvedRideId}
              myId={userId}
              peerName={resolvedDriverName}
              phonePrivacyMode={true}
            />
          )}
        </div>
      )}
    </div>
  );
};

export default ActiveRideCard;
