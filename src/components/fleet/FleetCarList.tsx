import React from 'react';
import type { FleetCarRecord, FleetDriverAgreementRecord } from '../../types';

interface FleetCarListProps {
  cars: FleetCarRecord[];
  driverNames: Record<string, string>;
  agreementByCarId: Record<string, FleetDriverAgreementRecord | undefined>;
  onTrackCar?: (carId: string) => void;
  onToggleActive?: (car: FleetCarRecord) => void;
  onUnassign?: (car: FleetCarRecord) => void;
  busyCarId?: string | null;
}

const FleetCarList: React.FC<FleetCarListProps> = ({ cars, driverNames, agreementByCarId, onTrackCar, onToggleActive, onUnassign, busyCarId }) => {
  if (cars.length === 0) {
    return (
      <div className="rounded-[2rem] border border-white/10 bg-surface-container p-5 text-sm text-white/60">
        Ainda nao tens carros registados nesta frota.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {cars.map((car) => {
        const agreement = agreementByCarId[car.id];
        const driverName = car.driver_id ? driverNames[car.driver_id] ?? 'Motorista associado' : 'Sem motorista';

        return (
          <div key={car.id} className="rounded-[2rem] border border-white/10 bg-surface-container p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-black text-white">{car.plate}</p>
                <p className="text-[11px] text-white/60">{car.model ?? 'Modelo por definir'}{car.year ? ` · ${car.year}` : ''}</p>
              </div>
              <span className={`text-[10px] font-black px-3 py-1 rounded-full ${
                car.active ? 'bg-green-500/15 text-green-300' : 'bg-surface-2 text-white/50'
              }`}>
                {car.active ? 'ACTIVO' : 'INACTIVO'}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-[11px]">
              <div className="rounded-2xl bg-surface-2 p-3">
                <p className="text-white/40 uppercase tracking-widest text-[9px] font-black">Motorista</p>
                <p className="text-white font-bold mt-1">{driverName}</p>
              </div>
              <div className="rounded-2xl bg-surface-2 p-3">
                <p className="text-white/40 uppercase tracking-widest text-[9px] font-black">Acordo</p>
                <p className="text-white font-bold mt-1">
                  {agreement ? `${agreement.agreement_type} · ${agreement.status}` : 'Ainda sem acordo'}
                </p>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              {onTrackCar && (
                <button
                  onClick={() => onTrackCar(car.id)}
                  className="flex-1 min-w-[130px] rounded-2xl bg-surface-container border border-white/10 px-4 py-2.5 text-[10px] font-black uppercase tracking-widest hover:bg-surface-2 transition-colors"
                >
                  <span className="material-symbols-outlined" style={{fontSize: 'inherit', verticalAlign: 'middle'}}>location_on</span> Rastrear
                </button>
              )}
              {onToggleActive && (
                <button
                  onClick={() => onToggleActive(car)}
                  disabled={busyCarId === car.id}
                  className="flex-1 min-w-[130px] rounded-2xl bg-surface-container border border-white/10 px-4 py-2.5 text-[10px] font-black uppercase tracking-widest hover:bg-surface-2 transition-colors disabled:opacity-40"
                >
                  {car.active ? 'Desactivar' : 'Activar'}
                </button>
              )}
              {onUnassign && car.driver_id && (
                <button
                  onClick={() => onUnassign(car)}
                  disabled={busyCarId === car.id}
                  className="flex-1 min-w-[130px] rounded-2xl bg-red-500/10 border border-red-500/20 px-4 py-2.5 text-[10px] font-black uppercase tracking-widest text-red-300 hover:bg-red-500/20 transition-colors disabled:opacity-40"
                >
                  Remover motorista
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default FleetCarList;
