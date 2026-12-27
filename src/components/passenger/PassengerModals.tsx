// =============================================================================
// ZENITH RIDE v3.3 — src/components/passenger/PassengerModals.tsx
//
// Renderização condicional dos modais secundários do passageiro:
// ScheduleRide, ReferralModal, PrivateDriverModal, CharterModal e CargoModal.
// Extraído de PassengerHome.tsx (SRP) — comportamento inalterado.
// =============================================================================

import React, { Suspense } from 'react';
import type { PremiumServiceType } from './PassengerQuickAccess';
import type { LatLng } from '../../types';

const ScheduleRide = React.lazy(() => import('./ScheduleRide'));
const ReferralModal = React.lazy(() => import('../ReferralModal').then(m => ({ default: m.ReferralModal })));
const PrivateDriverModal = React.lazy(() => import('./PrivateDriverModal'));
const CharterModal = React.lazy(() => import('./CharterModal'));
const CargoModal = React.lazy(() => import('./CargoModal'));

interface PassengerModalsProps {
  userId: string;
  pickupName: string;
  destName: string;
  pickupCoords: LatLng | null;
  destCoords: LatLng | null;

  showSchedule: boolean;
  scheduleDefaults: { date?: string; time?: string } | null;
  onCloseSchedule: () => void;
  onScheduled: () => void;
  onDestinationSelected: (name: string, coords: LatLng) => void;

  showReferral: boolean;
  onCloseReferral: () => void;

  openPremiumService: PremiumServiceType | null;
  onClosePremiumService: () => void;
}

const PassengerModals: React.FC<PassengerModalsProps> = ({
  userId,
  pickupName,
  destName,
  pickupCoords,
  destCoords,
  showSchedule,
  scheduleDefaults,
  onCloseSchedule,
  onScheduled,
  onDestinationSelected,
  showReferral,
  onCloseReferral,
  openPremiumService,
  onClosePremiumService,
}) => {
  return (
    <>
      {/* Modal de agendamento */}
      {showSchedule && (
        <Suspense fallback={null}>
          <ScheduleRide
            userId={userId}
            pickupName={pickupName}
            destName={destName}
            pickupCoords={pickupCoords}
            destCoords={destCoords}
            defaultDate={scheduleDefaults?.date}
            defaultTime={scheduleDefaults?.time}
            onClose={onCloseSchedule}
            onScheduled={onScheduled}
            onDestinationSelected={onDestinationSelected}
          />
        </Suspense>
      )}

      {/* Modal Traz o Mano */}
      {showReferral && (
        <Suspense fallback={null}>
          <ReferralModal
            userId={userId}
            onClose={onCloseReferral}
          />
        </Suspense>
      )}

      {openPremiumService === 'private_driver' && (
        <PrivateDriverModal
          userId={userId}
          pickupName={pickupName}
          destName={destName}
          pickupCoords={pickupCoords}
          destCoords={destCoords}
          onClose={onClosePremiumService}
        />
      )}

      {openPremiumService === 'charter' && (
        <CharterModal
          userId={userId}
          pickupName={pickupName}
          destName={destName}
          pickupCoords={pickupCoords}
          destCoords={destCoords}
          onClose={onClosePremiumService}
        />
      )}

      {openPremiumService === 'cargo' && (
        <CargoModal
          userId={userId}
          pickupName={pickupName}
          destName={destName}
          pickupCoords={pickupCoords}
          destCoords={destCoords}
          onClose={onClosePremiumService}
        />
      )}
    </>
  );
};

export default PassengerModals;
