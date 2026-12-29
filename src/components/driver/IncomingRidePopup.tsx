import React from 'react';
import type { DbRide } from '../../types';

interface IncomingRidePopupProps {
  incomingRide: DbRide | null;
  isAuctionRide: boolean;
  actionLoading: boolean;
  onDeclineAuction: () => void;
  onConfirmAuction: () => void;
  onAcceptSearching: (rideId: string) => void;
  onIgnoreSearching: () => void;
}

const IncomingRidePopup: React.FC<IncomingRidePopupProps> = ({
  incomingRide,
  isAuctionRide,
  actionLoading,
  onDeclineAuction,
  onConfirmAuction,
  onAcceptSearching,
  onIgnoreSearching,
}) => {
  if (!incomingRide) return null;

  if (isAuctionRide) {
    return (
      <div className="liquid-glass-card rounded-[28px] p-6 animate-in slide-in-from-bottom-20 duration-500">
        <div className="flex items-center gap-3 mb-5">
          <span className="material-symbols-outlined" style={{fontSize:'inherit'}}>my_location</span>
          <div>
            <p className="text-[10px] font-black text-primary uppercase tracking-widest">Passageiro escolheu-te!</p>
            <p className="text-[9px] text-on-surface-variant/70 font-bold">Confirma para começar a corrida</p>
          </div>
        </div>
        <InfoRow icon="location_on" label="Origem" value={incomingRide.origin_address} />
        <InfoRow icon="flag" label="Destino" value={incomingRide.dest_address} />
        <div className="flex gap-2 my-4">
          <Pill label={`${incomingRide.price_kz.toLocaleString('pt-AO')} Kz`} blue />
          {(incomingRide as any).distance_km && <Pill label={`${(incomingRide as any).distance_km.toFixed(1)} km`} />}
        </div>
        <div className="grid grid-cols-2 gap-3 mt-4">
          <button
            onClick={onDeclineAuction}
            disabled={actionLoading}
            className="py-4 rounded-2xl zr-button zr-button--secondary flex-1 text-[10px] disabled:opacity-60"
          >
            Recusar
          </button>
          <button
            onClick={onConfirmAuction}
            disabled={actionLoading}
            className="py-4 rounded-2xl zr-button flex-1 text-[10px] active:scale-95 disabled:opacity-60"
          >
            {actionLoading ? <Spinner /> : 'CONFIRMAR'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="liquid-glass-card rounded-[28px] p-6 animate-in slide-in-from-bottom-20 duration-500">
      <div className="flex items-center gap-3 mb-5">
        <div className="w-3 h-3 bg-primary rounded-full animate-ping" />
        <div>
          <p className="text-[10px] font-black text-primary uppercase tracking-widest">
            Nova corrida disponível
          </p>
          <p className="text-[8px] text-on-surface-variant/60 font-bold uppercase">
            Notificação persistente · não se perde
          </p>
        </div>
      </div>
      <InfoRow icon="location_on" label="Origem" value={incomingRide.origin_address} />
      <InfoRow icon="flag" label="Destino" value={incomingRide.dest_address} />
      <div className="flex gap-2 my-4">
        <Pill label={`${incomingRide.price_kz.toLocaleString('pt-AO')} Kz`} blue />
        {(incomingRide as any).distance_km && <Pill label={`${(incomingRide as any).distance_km.toFixed(1)} km`} />}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <button
          onClick={onIgnoreSearching}
          className="py-4 rounded-2xl zr-button zr-button--secondary flex-1 text-[10px]"
        >
          Ignorar
        </button>
        <button
          onClick={() => onAcceptSearching(incomingRide.id)}
          disabled={actionLoading}
          className="py-4 rounded-2xl zr-button flex-1 text-[10px] active:scale-95 disabled:opacity-60"
        >
          {actionLoading ? <Spinner /> : 'ACEITAR'}
        </button>
      </div>
    </div>
  );
};

// ── Sub-componentes ──
const InfoRow: React.FC<{ icon: string; label: string; value: string }> = ({ icon, label, value }) => (
  <div className="flex gap-3 items-start mb-3">
    <span className="material-symbols-outlined shrink-0" style={{ fontSize: '20px' }}>{icon}</span>
    <div className="min-w-0">
      <p className="text-[8px] font-black text-on-surface-variant/70 uppercase">{label}</p>
      <p className="text-sm font-black text-on-surface truncate">{value}</p>
    </div>
  </div>
);

const Pill: React.FC<{ label: string; blue?: boolean }> = ({ label, blue }) => (
  <span
    className={`text-[10px] font-black px-3 py-1.5 rounded-full border ${
      blue ? 'liquid-glass-subcard border-white/40 text-white' : 'bg-white/5 border-white/10 text-white/70'
    }`}
  >
    {label}
  </span>
);

const Spinner = () => (
  <span className="flex items-center justify-center gap-2">
    <span className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
    A processar...
  </span>
);

export default IncomingRidePopup;
