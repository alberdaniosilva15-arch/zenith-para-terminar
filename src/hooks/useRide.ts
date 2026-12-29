// =============================================================================
// ZENITH RIDE v3.0 — useRide.ts (CORRIGIDO)
// ✅ Integrado com Zustand store (useAppStore)
// ✅ Toast de erro em todas as acções
// ✅ subscribeToRide + subscribeToDriverLocation robustos
// ✅ Cleanup correcto em todos os casos
// ✅ SECURITY FIX: RPCs usam auth.uid() — sem params client-controlled
// =============================================================================

import { useState, useEffect, useCallback, useRef } from 'react';
import { rideService, checkRouteDeviation } from '../services/rideService';
import { mapService } from '../services/mapService';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useAppStore } from '../store/useAppStore';
import type { RideState, DbRide, AppError, LatLng, AuctionDriver, AuctionState, PostRideState } from '../types';
import { RideStatus } from '../types';
import { showRideNotification, vibrate } from '../services/localNotifications';

interface UseRideReturn {
  ride:     RideState;
  auction:  AuctionState;
  postRide: PostRideState;
  loading:  boolean;
  error:    AppError | null;
  startAuction:    (pickupCoords: LatLng) => Promise<void>;
  selectDriver:    (driver: AuctionDriver) => void;
  cancelAuction:   () => void;
  requestRide:     (
    pickup: string,
    pickupCoords: LatLng,
    dest: string,
    destCoords: LatLng,
    proposedPrice?: number,
    distanceKm?: number,
    durationMin?: number,
    vehicleType?: 'standard' | 'moto' | 'comfort' | 'xl'
  ) => Promise<void>;
  cancelRide:      (reason?: string) => Promise<void>;
  acceptRide:      (rideId: string) => Promise<void>;
  confirmRide:     (rideId: string) => Promise<void>;
  declineRide:     (rideId: string) => Promise<void>;
  advanceStatus:   (status: RideStatus) => Promise<void>;
  submitReview:    (score: number, comment?: string) => Promise<void>;
  dismissPostRide: () => void;
  clearError: () => void;
}

export function useRide(): UseRideReturn {
  const { dbUser, profile } = useAuth();

  // Zustand store
  const { setRide, resetRide, setAuction, resetAuction, setPostRide, resetPostRide, showToast } = useAppStore();
  const ride     = useAppStore(s => s.ride);
  const auction  = useAppStore(s => s.auction);
  const postRide = useAppStore(s => s.postRide);

  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<AppError | null>(null);

  const unsubRef       = useRef<(() => void) | null>(null);
  const driverLocUnsub = useRef<(() => void) | null>(null);
  const prevStatusRef  = useRef<RideStatus>(RideStatus.IDLE);
  const autoSharedRideRef = useRef<string | null>(null);
  const lastDeviationAlertRef = useRef<number>(0);
  const lastVersionRef = useRef<number>(-1);
  const lastNotifKeyRef = useRef<string>('');
  // Ref para guardar distância e duração da corrida activa (para PostRideReview)
  const rideDetailsRef = useRef<{ distanceKm: number | null; durationMin: number | null }>({
    distanceKm:  null,
    durationMin: null,
  });
  const applyDbRideRef = useRef<(ride: DbRide & { driver_name?: string; passenger_name?: string }) => void>(() => {});
  const subscribeToRideRef = useRef<(rideId: string, driverId?: string) => void>(() => {});
  const clearRideDetails = useCallback(() => {
    rideDetailsRef.current = { distanceKm: null, durationMin: null };
  }, []);

  const resolveDriverConfirmed = useCallback((r: DbRide): boolean => {
    if ((r as any).ride_type === 'auction') return r.driver_confirmed === true;
    return r.driver_confirmed !== false;
  }, []);

  // ── Carregar corrida activa ao iniciar sessão ────────────────────────────
  useEffect(() => {
    if (!dbUser?.id) return;
    const syncActiveRide = async () => {
      // SECURITY: get_active_ride usa auth.uid() internamente
      const active = await rideService.getActiveRide();
      if (active) {
        applyDbRideRef.current(active);
        subscribeToRideRef.current(active.id, active.driver_id ?? undefined);
      } else if (!ride.rideId) {
        clearRideDetails();
        resetRide();
      }
    };

    void syncActiveRide();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncActiveRide();
      }
    };

    window.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleVisibility);

    return () => {
      window.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
      unsubRef.current?.();
      driverLocUnsub.current?.();
      clearRideDetails();
    };
  }, [dbUser?.id, clearRideDetails, resetRide, ride.rideId]);

  // ── Detectar transição para COMPLETED → activar review ──────────────────
  // ✅ BUG #5 CORRIGIDO: setTimeout com cleanup e guarda de montagem
  // ✅ BUG #3 CORRIGIDO: Só abre PostRideReview para o PASSAGEIRO.
  //    Motorista limpa o estado imediatamente para receber novas corridas.
  useEffect(() => {
    const prev = prevStatusRef.current;
    const curr = ride.status;

    prevStatusRef.current = curr;

    if (
      prev !== RideStatus.COMPLETED &&
      curr === RideStatus.COMPLETED &&
      ride.rideId &&
      ride.driverId
    ) {
      // FIX BUG 3: Se o utilizador actual é o MOTORISTA, não mostrar auto-review.
      // Limpar estado imediatamente para desbloquear novas corridas.
      const isDriver = dbUser?.id === ride.driverId;
      if (isDriver) {
        if (import.meta.env.DEV) {
          console.debug('[useRide] Corrida concluída — motorista: a limpar estado sem review.');
        }
        // Delay curto para garantir que o realtime propaga o COMPLETED
        const driverTimer = setTimeout(() => {
          clearRideDetails();
          resetRide();
          showToast('Corrida concluída com sucesso! 🌟', 'success');
        }, 1500);
        return () => clearTimeout(driverTimer);
      }

      // É o PASSAGEIRO — activar PostRideReview normalmente
      let isMounted = true;

      const timer = setTimeout(() => {
        if (!isMounted) {
          if (import.meta.env.DEV) {
            console.debug('[useRide] PostRide cancelado — componente desmontado');
          }
          return;
        }

        setPostRide({
          active:       true,
          rideId:       ride.rideId!,
          driverId:     ride.driverId!,
          driverName:   ride.driverName ?? 'o motorista',
          driverRating: ride.driverRating ?? null,
          priceKz:      ride.priceKz ?? null,
          distanceKm:   rideDetailsRef.current.distanceKm,
          durationMin:  rideDetailsRef.current.durationMin,
        });
      }, 2000);

      return () => {
        isMounted = false;
        clearTimeout(timer);
      };
    }
  }, [ride.status, setPostRide, ride.rideId, ride.driverId, ride.driverName, ride.driverRating, ride.priceKz, dbUser?.id, clearRideDetails, resetRide, showToast]);

  useEffect(() => {
    const justStarted =
      prevStatusRef.current === RideStatus.IN_PROGRESS &&
      ride.status === RideStatus.IN_PROGRESS;

    if (!ride.rideId || ride.status !== RideStatus.IN_PROGRESS || !dbUser?.id) {
      return;
    }

    if (ride.passengerId !== dbUser.id) {
      return;
    }

    if (!profile?.emergency_contact_phone) {
      return;
    }

    if (autoSharedRideRef.current === ride.rideId && justStarted) {
      return;
    }

    autoSharedRideRef.current = ride.rideId;

    rideService.autoShareLiveTrackingOnRideStart({
      rideId: ride.rideId,
      ownerUserId: dbUser.id,
      emergencyPhone: profile.emergency_contact_phone,
      driverName: ride.driverName,
      pickup: ride.pickup,
      destination: ride.destination,
    }).catch((shareError) => {
      console.warn('[useRide] Falha na partilha live automatica:', shareError);
    });
  }, [
    dbUser?.id,
    profile?.emergency_contact_phone,
    ride.destination,
    ride.driverName,
    ride.passengerId,
    ride.pickup,
    ride.rideId,
    ride.status,
  ]);

  // ── M1: Detecção de Desvio de Rota ───────────────────────────────────────
  useEffect(() => {
    if (ride.status === RideStatus.IN_PROGRESS && ride.rideId && ride.carLocation && ride.destCoords) {
      const now = Date.now();
      // Throttle de 2 minutos para evitar spam de alertas
      if (now - lastDeviationAlertRef.current > 120_000) {
        checkRouteDeviation(ride.rideId, ride.carLocation, ride.destCoords)
          .then(({ deviated }) => {
            if (deviated) {
              lastDeviationAlertRef.current = Date.now();
              showToast('Alerta Kaze: O motorista desviou-se significativamente da rota original.', 'info');
            }
          })
          .catch(err => console.warn('[useRide] Erro em checkRouteDeviation:', err));
      }
    }
  }, [ride.status, ride.rideId, ride.carLocation, ride.destCoords, showToast]);

  // ── applyDbRide ──────────────────────────────────────────────────────────
  applyDbRideRef.current = useCallback((r: DbRide & { driver_name?: string; passenger_name?: string }) => {
    const incVersion = (r as any).version;
    if (typeof incVersion === 'number' && incVersion <= lastVersionRef.current) {
      return; // evento obsoleto
    }
    if (typeof incVersion === 'number') {
      lastVersionRef.current = Math.max(lastVersionRef.current, incVersion);
    }

    rideDetailsRef.current = {
      distanceKm:  r.distance_km  ?? null,
      durationMin: r.duration_min ?? null,
    };

    let rawStatus = (r.status || '').toLowerCase() as RideStatus;
    if (r.driver_id && rawStatus === RideStatus.SEARCHING) {
      console.error('[useRide] ride_state_impossible detectado em applyDbRide:', { rideId: r.id, version: incVersion });
      rawStatus = RideStatus.ACCEPTED;
    }

    setRide({
      status:          rawStatus,
      rideId:          r.id,
      passengerId:     r.passenger_id,
      pickup:          r.origin_address,
      destination:     r.dest_address,
      pickupCoords:    { lat: r.origin_lat, lng: r.origin_lng },
      destCoords:      { lat: r.dest_lat,   lng: r.dest_lng },
      surgeMultiplier: r.surge_multiplier,
      priceKz:         r.price_kz,
      driverId:        r.driver_id ?? undefined,
      driverConfirmed: resolveDriverConfirmed(r),
      driverName:      r.driver_name    ?? undefined,
      passengerName:   r.passenger_name ?? undefined,
      pickupAt:        (r as unknown as { pickup_at?: string | null }).pickup_at ?? undefined,
    });
  }, [setRide, resolveDriverConfirmed]);

  // ── subscribeToRide ──────────────────────────────────────────────────────
  subscribeToRideRef.current = useCallback((rideId: string, driverId?: string) => {
    unsubRef.current?.();
    driverLocUnsub.current?.();
    driverLocUnsub.current = null;

    unsubRef.current = rideService.subscribeToRide(rideId, async (updated) => {
      const incVersion = (updated as any).version;
      if (typeof incVersion === 'number' && incVersion <= lastVersionRef.current) {
        return; // Evento velho ou duplicado: ignora
      }
      if (typeof incVersion === 'number') {
        lastVersionRef.current = Math.max(lastVersionRef.current, incVersion);
      }

      // BUG 2 FIX: quando motorista é atribuído, buscar o nome do perfil imediatamente
      let resolvedDriverName: string | undefined;
      if (updated.driver_id && !(updated as any).driver_name) {
        try {
          const { data: dp } = await supabase
            .from('profiles')
            .select('name')
            .eq('user_id', updated.driver_id)
            .single();
          resolvedDriverName = dp?.name ?? undefined;
        } catch (err) { console.warn('[useRide] não crítico:', err); }
      } else {
        resolvedDriverName = (updated as any).driver_name ?? undefined;
      }

      let rawStatus = (updated.status || '').toLowerCase() as RideStatus;
      // Rede de segurança: se há driver_id e ainda está 'searching', logar e forçar accepted
      if (updated.driver_id && rawStatus === RideStatus.SEARCHING) {
        console.error('[useRide] ride_state_impossible detectado:', { rideId: updated.id, version: incVersion });
        rawStatus = RideStatus.ACCEPTED;
      }

      const pickupAtValue = (updated as unknown as { pickup_at?: string | null }).pickup_at ?? undefined;

      setRide({
        status:          rawStatus,
        rideId:          updated.id,
        passengerId:     updated.passenger_id,
        pickup:          updated.origin_address,
        destination:     updated.dest_address,
        pickupCoords:    { lat: updated.origin_lat, lng: updated.origin_lng },
        destCoords:      { lat: updated.dest_lat,   lng: updated.dest_lng },
        surgeMultiplier: updated.surge_multiplier,
        priceKz:         updated.price_kz,
        driverId:        updated.driver_id ?? undefined,
        driverConfirmed: resolveDriverConfirmed(updated),
        pickupAt:        pickupAtValue,
        ...(resolvedDriverName ? { driverName: resolvedDriverName } : {}),
      });

      // Aviso local no telemóvel (aceite, chegada, viagem, conclusão/cancelamento)
      if (updated.passenger_id === dbUser?.id) {
        const driverLabel = resolvedDriverName ?? 'O teu motorista';
        const notifKey = `${updated.id}:${rawStatus}${pickupAtValue ? ':chegou' : ''}`;
        if (notifKey !== lastNotifKeyRef.current) {
          lastNotifKeyRef.current = notifKey;
          if (rawStatus === RideStatus.ACCEPTED && !pickupAtValue) {
            showRideNotification(notifKey, 'Motorista a caminho', `${driverLabel} aceitou a tua corrida.`);
            vibrate([120, 60, 120]);
          } else if (rawStatus === RideStatus.PICKING_UP || pickupAtValue) {
            if (!pickupAtValue) {
              showRideNotification(notifKey, 'Motorista a caminho', `${driverLabel} está em rota para a recolha.`);
            } else {
              showRideNotification(`${updated.id}:chegou`, 'Motorista chegou', `${driverLabel} está no ponto de recolha — prepara-te.`);
              vibrate([200, 80, 200]);
            }
          } else if (rawStatus === RideStatus.IN_PROGRESS) {
            showRideNotification(notifKey, 'Viagem em curso', `A caminho de ${updated.dest_address ?? 'destino'}.`);
          } else if (rawStatus === RideStatus.COMPLETED) {
            showRideNotification(notifKey, 'Viagem concluída', 'A tua viagem terminou. Boa chegada!');
            vibrate(150);
          } else if (rawStatus === RideStatus.CANCELLED) {
            showRideNotification(notifKey, 'Viagem cancelada', 'A corrida foi cancelada.');
          }
        }
      }

      // Subscrever localização do motorista quando ele for atribuído
      if (updated.driver_id && !driverLocUnsub.current) {
        driverLocUnsub.current = rideService.subscribeToDriverLocation(
          updated.driver_id,
          (coords) => setRide({ carLocation: coords })
        );
      }

      // Limpar quando termina
      if (updated.status === RideStatus.COMPLETED || updated.status === RideStatus.CANCELLED) {
        driverLocUnsub.current?.();
        driverLocUnsub.current = null;

        if (updated.status === RideStatus.COMPLETED) {
          // Capturar a referência ANTES do timeout para evitar cancelar subscriptions futuras.
          const completedUnsub = unsubRef.current;
          unsubRef.current = null;
          setTimeout(() => {
            completedUnsub?.();
          }, 5000);
        } else {
          // Se for cancelado, limpa IMEDIATAMENTE (sem delay/refresh)
          clearRideDetails();
          resetRide();
          unsubRef.current?.();
          unsubRef.current = null;
        }
      }
    });

    // Subscrever GPS imediatamente se já há motorista
    if (driverId && !driverLocUnsub.current) {
      driverLocUnsub.current = rideService.subscribeToDriverLocation(
        driverId,
        (coords) => setRide({ carLocation: coords })
      );
    }
  }, [clearRideDetails, setRide, resetRide, dbUser?.id, resolveDriverConfirmed]);

  // ── startAuction ─────────────────────────────────────────────────────────
  const startAuction = useCallback(async (pickupCoords: LatLng) => {
    setAuction({ loading: true, drivers: [], selectedDriver: null, error: null });
    try {
      const drivers = await rideService.getDriversForAuction(pickupCoords);
      if (drivers.length === 0) {
        setAuction({ loading: false, drivers: [], selectedDriver: null, error: 'Nenhum motorista disponível na tua zona. Tenta em breve.' });
        return;
      }
      setAuction({ loading: false, drivers, selectedDriver: null, error: null });
      setRide({ status: RideStatus.BROWSING });
    } catch {
      setAuction({ loading: false, drivers: [], selectedDriver: null, error: 'Erro ao buscar motoristas. Verifica a ligação.' });
      showToast('Erro ao buscar motoristas. Verifica a ligação.', 'error');
    }
  }, [setAuction, setRide, showToast]);

  const selectDriver   = useCallback((driver: AuctionDriver) => setAuction({ selectedDriver: driver }), [setAuction]);
  const cancelAuction  = useCallback(() => { resetAuction(); setRide({ status: RideStatus.IDLE }); }, [resetAuction, setRide]);

  // ── requestRide ───────────────────────────────────────────────────────────
  const requestRide = useCallback(async (
    pickup: string, pickupCoords: LatLng, dest: string, destCoords: LatLng,
    proposedPrice?: number, distanceKm?: number, durationMin?: number,
    vehicleType?: 'standard' | 'moto' | 'comfort' | 'xl'
  ) => {
    if (!dbUser?.id) { setError({ code: 'not_auth', message: 'Precisas de fazer login.' }); return; }

    clearRideDetails();
    setLoading(true); setError(null);

    try {
      let rPickup = pickupCoords;
      let rDest   = destCoords;

      // Geocode se não tiver coords válidas
      if (!pickupCoords?.lat) {
        const g = await mapService.geocodeAddress(pickup);
        if (g) rPickup = g;
      }
      if (!destCoords?.lat) {
        const g = await mapService.geocodeAddress(dest);
        if (g) rDest = g;
      }

      const { data, error: e } = await rideService.createRide({
        passenger_id:       dbUser.id,
        origin_address:     pickup,
        origin_lat:         rPickup.lat,
        origin_lng:         rPickup.lng,
        dest_address:       dest,
        dest_lat:           rDest.lat,
        dest_lng:           rDest.lng,
        selected_driver_id: auction.selectedDriver?.driver_id,
        proposed_price:     proposedPrice,
        distance_km:        distanceKm,
        duration_min:       durationMin,
        vehicle_type:       vehicleType ?? 'standard',
      });

      if (e || !data) {
        const msg = e?.message ?? 'Erro ao criar corrida.';
        setError(e ?? { code: 'unknown', message: msg });
        showToast(msg, 'error');
        return;
      }

      resetAuction();
      applyDbRideRef.current(data);
      subscribeToRideRef.current(data.id, data.driver_id ?? undefined);
      showToast('Corrida criada com sucesso!', 'success');
    } finally {
      setLoading(false);
    }
  }, [dbUser?.id, auction.selectedDriver, resetAuction, showToast, clearRideDetails]);

  // ── cancelRide ────────────────────────────────────────────────────────────
  // v3.7: Cancelamento robusto com garantia de 1ª tentativa e retry automático
  const cancelRide = useCallback(async (reason?: string) => {
    const targetRideId = ride.rideId;
    if (!targetRideId) return;

    // Desligar subscrições activas para estancar tráfego
    driverLocUnsub.current?.(); driverLocUnsub.current = null;
    unsubRef.current?.(); unsubRef.current = null;

    try {
      // 1. Sincronizar com o backend (duplo nível: RPC + UPDATE directo)
      let err = await rideService.cancelRide(targetRideId, undefined, reason);

      // Se falhou na 1ª tentativa (ex: latência de rede móvel), retentar de imediato
      if (err) {
        console.warn('[useRide.cancelRide] 1ª tentativa falhou, a retentar:', err.message);
        await new Promise(r => setTimeout(r, 400));
        err = await rideService.cancelRide(targetRideId, undefined, reason);
      }

      if (err) {
        console.error('[useRide.cancelRide] Não foi possível cancelar após retentativa:', err);
        showToast('Não foi possível cancelar a corrida. Tenta de novo.', 'error');
        return;
      }

      // 2. Limpar estado local com confirmação de sucesso real
      clearRideDetails();
      resetRide();
      resetAuction();
      showToast('Corrida cancelada.', 'info');
    } catch (err) {
      console.error('[useRide.cancelRide] Excepção ao cancelar corrida:', err);
      showToast('Erro ao cancelar corrida.', 'error');
    }
  }, [ride.rideId, resetRide, resetAuction, showToast, clearRideDetails]);

  // ── acceptRide ────────────────────────────────────────────────────────────
  // SECURITY: accept_ride_atomic usa auth.uid() internamente — sem p_driver_id
  const acceptRide = useCallback(async (rideId: string) => {
    setLoading(true);
    try {
      const { data, error: e } = await rideService.acceptRide(rideId, dbUser?.id);
      if (e || !data) {
        const msg = e?.message ?? 'Corrida já aceite por outro motorista.';
        setError(e ?? { code: 'accept_fail', message: msg });
        showToast(msg, 'error');
        return;
      }
      applyDbRideRef.current(data);
      subscribeToRideRef.current(data.id, data.driver_id ?? dbUser?.id ?? undefined);
      showToast('Corrida aceite com sucesso! Dirige-te ao passageiro.', 'success');
    } finally {
      setLoading(false);
    }
  }, [dbUser?.id, showToast]);

  // ── confirmRide ───────────────────────────────────────────────────────────
  // SECURITY: confirm_pickup usa auth.uid() internamente
  const confirmRide = useCallback(async (rideId: string) => {
    setLoading(true);
    try {
      const { data, error: e } = await rideService.driverConfirmRide(rideId);
      if (e || !data) {
        showToast(e?.message ?? 'Erro ao confirmar.', 'error');
        return;
      }
      applyDbRideRef.current(data);
      subscribeToRideRef.current(data.id, data.driver_id ?? undefined);
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  // ── declineRide ───────────────────────────────────────────────────────────
  // SECURITY: decline_ride_atomic usa auth.uid() internamente — sem p_driver_id
  const declineRide = useCallback(async (rideId: string) => {
    try {
      const err = await rideService.driverDeclineRide(rideId);
      if (err) { showToast(err.message, 'error'); return; }
      driverLocUnsub.current?.(); driverLocUnsub.current = null;
      unsubRef.current?.(); unsubRef.current = null;
      clearRideDetails();
      resetRide();
    } catch (err) {
      console.warn('[useRide] operação:', err);
      showToast('Erro ao recusar corrida.', 'error');
    }
  }, [resetRide, showToast, clearRideDetails]);

  // ── advanceStatus ─────────────────────────────────────────────────────────
  // SECURITY: usa RPCs (confirm_pickup/start_ride/complete_ride) com auth.uid()
  const advanceStatus = useCallback(async (status: RideStatus) => {
    if (!ride.rideId) return;

    // Se o estado a avançar for CANCELLED, invocar o fluxo de cancelamento robusto
    if (status === RideStatus.CANCELLED) {
      await cancelRide('Cancelado pelo motorista');
      return;
    }

    // Geofence: não deixar iniciar a corrida sem o motorista estar na recolha
    if (status === RideStatus.IN_PROGRESS && ride.pickupCoords && ride.carLocation) {
      const R = 6371000;
      const a = ride.pickupCoords, b = ride.carLocation;
      const dLat = ((b.lat - a.lat) * Math.PI) / 180;
      const dLng = ((b.lng - a.lng) * Math.PI) / 180;
      const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
      const dist = R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
      if (dist > 180) {
        showToast(`Ainda estás a ${Math.round(dist)} m do ponto de recolha. Aproxima-te para iniciar.`, 'error');
        return;
      }
    }

    setLoading(true);
    try {
      const { data, error: e } = await rideService.updateRideStatus(ride.rideId, status);
      if (e || !data) {
        showToast(e?.message ?? 'Erro ao avançar estado.', 'error');
        return;
      }
      applyDbRideRef.current(data);
    } finally {
      setLoading(false);
    }
  }, [ride.rideId, ride.pickupCoords, ride.carLocation, cancelRide, showToast]);

  // ── submitReview ────────────────────────────────────────────────────────────
  const submitReview = useCallback(async (score: number, comment?: string) => {
    if (!dbUser?.id || !postRide.rideId || !postRide.driverId) return;
    // FIX BUG 3: Impedir auto-avaliação (motorista avaliando a si mesmo)
    if (dbUser.id === postRide.driverId) {
      if (import.meta.env.DEV) {
        console.warn('[useRide] submitReview bloqueado: motorista tentou avaliar a si mesmo.');
      }
      resetPostRide();
      clearRideDetails();
      resetRide();
      return;
    }
    try {
      const err = await rideService.submitRating({
        ride_id: postRide.rideId, from_user: dbUser.id, to_user: postRide.driverId, score, comment,
      });
      if (err) { showToast(err.message, 'error'); return; }
      resetPostRide();
      clearRideDetails();
      resetRide();
      showToast('Avaliação enviada. Obrigado!', 'success');
    } catch (err) {
      console.warn('[useRide] cleanup:', err);
      showToast('Erro ao enviar avaliação.', 'error');
    }
  }, [dbUser?.id, postRide, resetPostRide, resetRide, showToast, clearRideDetails]);

  const dismissPostRide = useCallback(() => {
    resetPostRide();
    clearRideDetails();
    resetRide();
  }, [resetPostRide, resetRide, clearRideDetails]);

  return {
    ride, auction, postRide, loading, error,
    startAuction, selectDriver, cancelAuction,
    requestRide, cancelRide, acceptRide, confirmRide, declineRide, advanceStatus,
    submitReview, dismissPostRide,
    clearError: () => setError(null),
  };
}

// ─────────────────────────────────────────────────────────────
// Hook genérico de safe-timeout (reutilizável no projecto)
// ─────────────────────────────────────────────────────────────
export function useSafeTimeout() {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const set = useCallback(
    (fn: () => void, delay: number) => {
      clear();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        fn();
      }, delay);
    },
    [clear],
  );

  useEffect(() => () => clear(), [clear]);

  return { set, clear };
}
