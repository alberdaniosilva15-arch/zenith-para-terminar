// =============================================================================
// ZENITH RIDE v3.1 — Edge Function: match-driver
//
// H3: usa latLngToCell + gridDisk (h3-js via esm.sh) para substituir
//     find_nearby_drivers (PostGIS ST_DWithin) por find_drivers_h3 (índice).
//
// DISPATCH: insere notificação com notif_status='pending' + expires_at=+15s
//           para o job pg_cron processar timeouts.
// =============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { latLngToCell, gridDisk } from 'https://esm.sh/h3-js@4';
import {
  applyCors,
  corsForbidden,
  resolveCorsHeaders,
} from '../_shared/cors.ts';

const SUPABASE_URL      = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_ROLE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CORS_OPTIONS = {
  methods: 'POST, OPTIONS',
  headers: 'authorization, content-type',
};

// Resoluções H3 (devem ser idênticas às do frontend)
const H3_RES_DRIVER = 9; // ~150m
const H3_RES_ZONE   = 7; // ~5km

// Zenith Ride - Configurações
const LUANDA_SPEED_M_PER_MIN = 250;  // 15 km/h em Luanda
const DRIVER_COOLDOWN_S = 30;         // Cooldown entre notificações

Deno.serve(async (req: Request) => {
  const corsHeaders = resolveCorsHeaders(req, CORS_OPTIONS);
  if (req.headers.get('Origin') && !corsHeaders) {
    return corsForbidden();
  }

  const jsonOk = (data: unknown) =>
    applyCors(
      new Response(JSON.stringify(data), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      }),
      corsHeaders,
    );
  const jsonError = (message: string, status: number) =>
    applyCors(
      new Response(JSON.stringify({ error: true, message }), {
        status,
        headers: {
          'Content-Type': 'application/json',
        },
      }),
      corsHeaders,
    );

  if (req.method === 'OPTIONS') {
    return applyCors(new Response(null, { status: 204 }), corsHeaders);
  }

  try {
    // ── Autenticação ────────────────────────────────────────────────────────
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return jsonError('Não autenticado.', 401);

    const supabaseUser = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user }, error: authErr } = await supabaseUser.auth.getUser();
    if (authErr || !user) return jsonError('Token inválido.', 401);

    const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

    // ── Rate limiting simples por user_id ───────────────────────────────────
    const rlWindow = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
    const { data: rlRow } = await supabaseAdmin
      .from('ai_usage_logs')
      .select('request_count')
      .eq('user_id', user.id)
      .eq('action', 'match_driver')
      .gte('created_at', rlWindow)
      .maybeSingle();

    if (rlRow && rlRow.request_count >= 10) {
      return jsonError('Demasiados pedidos de matching. Aguarda 1 minuto.', 429);
    }

    supabaseAdmin.from('ai_usage_logs').insert({
      user_id: user.id, action: 'match_driver', tokens_used: 0,
    }).then(() => {}).catch(() => {});

    const { ride_id } = await req.json() as { ride_id: string };
    if (!ride_id) return jsonError('ride_id em falta.', 400);

    // ── Buscar a corrida ────────────────────────────────────────────────────
    const { data: ride, error: rideErr } = await supabaseAdmin
      .from('rides')
      .select('*')
      .eq('id', ride_id)
      .eq('passenger_id', user.id)
      .eq('status', 'searching')
      .single();

    if (rideErr || !ride) {
      return jsonError('Corrida não encontrada ou já aceite.', 404);
    }

    // ── H3: calcular hexágonos de vizinhança a partir da origem ────────────
    // k=2 (~19 hexs ≈ 600m), k=4 (~61 hexs ≈ 1.2km), k=7 (~127 hexs ≈ 2km)
    //
    // ⚠️ Chama `find_drivers_h3_with_cooldown`, NÃO `find_drivers_h3`.
    // Há dois contratos diferentes e este ficheiro usa o rico: só a versão
    // `_with_cooldown` devolve `acceptance_rate`, `cancel_rate` e
    // `avg_response_time_s` (lidos abaixo) e uma distância REAL via
    // ST_Distance. A `find_drivers_h3(text[], int)` devolve distance_m = 500
    // fixo e não tem estas colunas.
    // Os nomes têm de ser distintos: com dois overloads do mesmo nome o
    // PostgREST devolvia HTTP 300 (PGRST203) e este bloco caía sempre no
    // fallback PostGIS. Ver migration
    // 20260915233000_fix_find_drivers_h3_overload_ambiguity.sql.
    const centerHex  = latLngToCell(ride.origin_lat, ride.origin_lng, H3_RES_DRIVER);
    let drivers: MatchedDriver[] = [];

    for (const k of [2, 4, 7]) {
      const hexes = gridDisk(centerHex, k);

      const { data: h3Drivers, error: h3Err } = await supabaseAdmin.rpc(
        'find_drivers_h3_with_cooldown',
        {
          p_h3_indexes: hexes,
          // A origem é obrigatória: é o que permite à função medir a distância
          // REAL até ao ponto de recolha. Sem ela não há proximidade no score.
          p_origin_lat: ride.origin_lat,
          p_origin_lng: ride.origin_lng,
          p_limit: 8,
          p_cooldown_s: DRIVER_COOLDOWN_S,
        }
      );

      if (h3Err) {
        console.warn(`[match-driver] find_drivers_h3_with_cooldown error (k=${k}):`, h3Err.message);
        continue;
      }

      if (h3Drivers && h3Drivers.length > 0) {
        drivers = (h3Drivers as RawDriver[]).map(d => ({
          driver_id:           d.driver_id,
          driver_name:         d.driver_name,
          rating:              typeof d.rating === 'number' ? d.rating : 5.0,
          distance_m:          Math.round(d.distance_m),
          eta_min:             Math.ceil(d.distance_m / LUANDA_SPEED_M_PER_MIN),
          acceptance_rate:     d.acceptance_rate     ?? 0.85,
          cancel_rate:         d.cancel_rate         ?? 0.05,
          avg_response_time_s: d.avg_response_time_s ?? 8.0,
          _score:              computeScore(d),
        }));
        console.log(`[match-driver] ${drivers.length} motoristas em k=${k}`);
        break;
      }

      console.log(`[match-driver] 0 motoristas em k=${k} — expandindo`);
    }

    // ── Fallback PostGIS se H3 não encontrou nada ──────────────────────────
    if (drivers.length === 0) {
      console.warn('[match-driver] H3 sem resultado — fallback PostGIS 7km');

      const { data: pgDrivers, error: pgErr } = await supabaseAdmin.rpc(
        'find_nearby_drivers',
        { p_lat: ride.origin_lat, p_lng: ride.origin_lng, p_radius_km: 7.0, p_limit: 8 }
      );

      if (pgErr) {
        console.error('[match-driver] PostGIS fallback error:', pgErr);
        return jsonOk({ matched: false, message: 'Nenhum motorista disponível.', drivers: [] });
      }

      if (!pgDrivers || pgDrivers.length === 0) {
        return jsonOk({ matched: false, message: 'Nenhum motorista disponível na tua zona. Tenta em breve.', drivers: [] });
      }

      drivers = (pgDrivers as RawDriver[]).map(d => ({
        driver_id:           d.driver_id,
        driver_name:         d.driver_name,
        rating:              d.rating ?? 5,
        distance_m:          Math.round(d.distance_m),
        eta_min:             Math.ceil(d.distance_m / LUANDA_SPEED_M_PER_MIN),
        acceptance_rate:     0.85,
        cancel_rate:         0.05,
        avg_response_time_s: 8.0,
        _score:              computeScore(d),
      }));
    }

    // O passageiro nunca pode receber a própria corrida como motorista
    drivers = drivers.filter(d => d.driver_id !== ride.passenger_id);
    if (drivers.length === 0) {
      return jsonOk({ matched: false, message: 'Nenhum motorista disponível na tua zona. Tenta em breve.', drivers: [] });
    }

    // ── Ordenar por score ───────────────────────────────────────────────────
    drivers.sort((a, b) => a._score - b._score);

    const matchedDrivers = drivers.map(d => ({
      driver_id:   d.driver_id,
      driver_name: d.driver_name,
      rating:      d.rating,
      distance_m:  d.distance_m,
      eta_min:     d.eta_min,
    }));

    // ── Buscar perfil do passageiro para exibição detalhada no motorista ──────
    let passengerName = 'Passageiro Zenith';
    let passengerAvatarUrl: string | null = null;
    let passengerRating = 5.0;

    if (ride.passenger_id) {
      const { data: passProfile } = await supabaseAdmin
        .from('profiles')
        .select('name, avatar_url, rating')
        .eq('user_id', ride.passenger_id)
        .maybeSingle();

      if (passProfile) {
        if (passProfile.name) passengerName = passProfile.name;
        if (passProfile.avatar_url) passengerAvatarUrl = passProfile.avatar_url;
        if (typeof passProfile.rating === 'number') passengerRating = passProfile.rating;
      }
    }

    // ── Notificar top-3 motoristas com notif_status e expires_at ──────────
    const notificationPayload = {
      ride_id:              ride.id,
      passenger_id:         ride.passenger_id,
      passenger_name:       passengerName,
      passenger_avatar_url: passengerAvatarUrl,
      passenger_rating:     passengerRating,
      origin_address:       ride.origin_address,
      origin_lat:           ride.origin_lat,
      origin_lng:           ride.origin_lng,
      dest_address:         ride.dest_address,
      dest_lat:             ride.dest_lat,
      dest_lng:             ride.dest_lng,
      price_kz:             ride.price_kz,
      distance_km:          ride.distance_km,
      duration_min:         ride.duration_min,
      // H3 do ponto de origem para o motorista poder visualizar no mapa
      origin_h3:            latLngToCell(ride.origin_lat, ride.origin_lng, H3_RES_ZONE),
    };

    const topDrivers = matchedDrivers.slice(0, 3);
    const expiresAt  = new Date(Date.now() + 90_000).toISOString(); // 90 segundos (resiliente para mobile)

    await Promise.all(topDrivers.map(async (driver, i) => {
      try {
        const { error: notifErr } = await supabaseAdmin
          .from('driver_notifications')
          .insert({
            driver_id:    driver.driver_id,
            ride_id:      ride.id,
            type:         'new_ride',
            payload:      notificationPayload,
            notif_status: 'pending',
            expires_at:   expiresAt,
            attempt_num:  i + 1,
          });

        if (notifErr) {
          // Fallback broadcast se a tabela tiver problema
          console.warn(`[match-driver] INSERT notif falhou para ${driver.driver_id}:`, notifErr.message);
          try {
            await supabaseAdmin
              .channel(`driver:${driver.driver_id}`)
              .send({ type: 'broadcast', event: 'new_ride_nearby', payload: notificationPayload });
          } catch (e) {
            console.warn(`[match-driver] broadcast fallback falhou:`, e);
          }
        } else {
          console.log(`[match-driver] Notificação persistida para driver ${driver.driver_id} (attempt ${i + 1})`);
        }
      } catch (err) {
        console.warn(`[match-driver] Erro ao notificar ${driver.driver_id}:`, err);
      }
    }));

    return jsonOk({
      matched: true,
      count:   matchedDrivers.length,
      drivers: matchedDrivers,
    });

  } catch (err) {
    console.error('[match-driver] Erro inesperado:', err);
    return jsonError('Erro interno.', 500);
  }
});

// Score v2 - menor = melhor motorista
function computeScore(d: RawDriver): number {
  const rating     = d.rating              ?? 5.0;
  const acceptance = d.acceptance_rate     ?? 0.85;
  const cancel     = d.cancel_rate         ?? 0.05;
  const response   = d.avg_response_time_s ?? 8.0;
  const zenithScore = d.zenith_score ?? d.motogo_score ?? 500;
  const eliteBonus = d.level === 'Diamante' && zenithScore >= 800 ? -90 : 0;
  const zenithPenalty = (1000 - zenithScore) * 0.08;

  return (d.distance_m        * 0.40)
       + ((5 - rating)        * 400  * 0.20)
       + ((1 - acceptance)    * 1000 * 0.20)
       + (cancel              * 2000 * 0.15)
       + (response            * 8    * 0.05)
       + zenithPenalty
       + eliteBonus;
}

// ─── Tipos ────────────────────────────────────────────────────────────────────
interface RawDriver {
  driver_id:            string;
  driver_name:          string;
  rating:               number;
  distance_m:           number;
  level?:               string;
  heading?:             number | null;
  zenith_score?:        number;
  motogo_score?:        number;
  acceptance_rate?:     number;
  cancel_rate?:         number;
  avg_response_time_s?: number;
}

interface MatchedDriver {
  driver_id:   string;
  driver_name: string;
  rating:      number;
  distance_m:  number;
  eta_min:     number;
  _score:      number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
