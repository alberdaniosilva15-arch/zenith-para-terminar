-- ============================================================================
-- Hardening de segurança (pentest 29/12/2026)
--
-- Fecha os achados confirmados em produção com a chave publishable:
--   * anon escrevia/lia tabelas de IA e fazia PATCH em spatial_ref_sys
--   * RPCs internas/financeiras executáveis por anon/authenticated
--   * ratings com INSERT sem posse da corrida
--   * driver_notifications com INSERT livre para authenticated
--   * fleet_subscriptions com ALL para o dono da frota (auto-ELITE)
--   * profiles com UPDATE em colunas de gamificação/plano (auto-PASS/VIP)
--   * contracts com INSERT de créditos/estado de pagamento arbitrários
--   * funções com search_path mutável
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. spatial_ref_sys (PostGIS, owner supabase_admin): bloquear escritas do
--    PostgREST. A tabela é propriedade de supabase_admin (extensão), pelo que
--    `postgres` não pode activar RLS nem revogar GRANTs; um trigger BEFORE
--    faz o mesmo efeito prático sem tocar na extensão.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.block_spatial_ref_sys_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $function$
begin
  if current_user in ('anon', 'authenticated') then
    raise exception 'spatial_ref_sys é somente leitura.' using errcode = '42501';
  end if;
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION public.block_spatial_ref_sys_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_block_spatial_ref_sys_writes ON public.spatial_ref_sys;
CREATE TRIGGER trg_block_spatial_ref_sys_writes
  BEFORE INSERT OR UPDATE OR DELETE ON public.spatial_ref_sys
  FOR EACH ROW EXECUTE FUNCTION public.block_spatial_ref_sys_writes();

-- ----------------------------------------------------------------------------
-- 2. Tabelas internas de IA: remover anon_all e fechar privilégios
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS anon_all ON public.conversation_memory;
DROP POLICY IF EXISTS anon_all ON public.user_profiles;
DROP POLICY IF EXISTS anon_all ON public.elevenlabs_usage;
DROP POLICY IF EXISTS anon_all ON public.message_dedup;
DROP POLICY IF EXISTS anon_all ON public.rate_limit_log;

REVOKE ALL ON TABLE public.conversation_memory FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_profiles      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.elevenlabs_usage   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.message_dedup      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.rate_limit_log     FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.conversation_memory TO service_role;
GRANT ALL ON TABLE public.user_profiles      TO service_role;
GRANT ALL ON TABLE public.elevenlabs_usage   TO service_role;
GRANT ALL ON TABLE public.message_dedup      TO service_role;
GRANT ALL ON TABLE public.rate_limit_log     TO service_role;

-- ----------------------------------------------------------------------------
-- 3. ratings: só quem participou na corrida concluída pode avaliar o outro
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "ratings: criar" ON public.ratings;
CREATE POLICY "ratings: criar"
  ON public.ratings
  FOR INSERT
  TO authenticated
  WITH CHECK (
    from_user = auth.uid()
    AND score BETWEEN 1 AND 5
    AND EXISTS (
      SELECT 1
      FROM public.rides r
      WHERE r.id = ratings.ride_id
        AND r.status = 'completed'
        AND (
          (r.passenger_id = auth.uid() AND r.driver_id = ratings.to_user)
          OR (r.driver_id = auth.uid() AND r.passenger_id = ratings.to_user)
        )
    )
  );

-- ----------------------------------------------------------------------------
-- 4. driver_notifications: notificações só entram pelo servidor/triggers
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "dn: service insere" ON public.driver_notifications;
REVOKE INSERT, DELETE, TRUNCATE ON TABLE public.driver_notifications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.driver_notifications FROM anon;
GRANT SELECT, UPDATE ON TABLE public.driver_notifications TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. fleet_subscriptions: dono só lê e cria plano free; mudar plano só via RPC
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "fleet owner manage subscriptions" ON public.fleet_subscriptions;

CREATE POLICY "fleet owner reads subscription"
  ON public.fleet_subscriptions
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.fleets f
      WHERE f.id = fleet_subscriptions.fleet_id
        AND f.owner_id = auth.uid()
    )
  );

CREATE POLICY "fleet owner starts free plan"
  ON public.fleet_subscriptions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    plan = 'free'
    AND max_cars <= 2
    AND coalesce(price_per_car_kz, 0) = 0
    AND EXISTS (
      SELECT 1 FROM public.fleets f
      WHERE f.id = fleet_subscriptions.fleet_id
        AND f.owner_id = auth.uid()
    )
  );

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.fleet_subscriptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.fleet_subscriptions FROM anon;

-- ----------------------------------------------------------------------------
-- 6. profiles: UPDATE apenas em colunas de perfil; estatísticas/plano via RPC
-- ----------------------------------------------------------------------------
REVOKE UPDATE, INSERT, DELETE, TRUNCATE ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE (
  name,
  avatar_url,
  phone,
  last_known_lat,
  last_known_lng,
  referral_code,
  bio,
  phone_privacy,
  emergency_contact_name,
  emergency_contact_phone
) ON TABLE public.profiles TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. contracts: proteger campos de sistema também no INSERT
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_contract_system_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null
       and not public.is_admin_secure()
       and coalesce(current_setting('app.allow_contract_billing', true), '') <> 'on' then
      new.km_accumulated := 0;
      new.bonus_kz := 0;
      new.monthly_credit_kz := 0;
      new.credit_remaining_kz := 0;
      new.payment_status := 'pending';
      new.discount_pct := 25;
    end if;
    new.updated_at := now();
    return new;
  end if;

  if new.km_accumulated is distinct from old.km_accumulated then
    raise exception 'km_accumulated é gerido pelo sistema.';
  end if;
  if new.bonus_kz is distinct from old.bonus_kz then
    raise exception 'bonus_kz é gerido pelo sistema.';
  end if;
  if new.user_id is distinct from old.user_id then
    raise exception 'Não é permitido transferir a propriedade de um contrato.';
  end if;
  if coalesce(current_setting('app.allow_contract_billing', true), '') <> 'on' then
    if new.monthly_credit_kz is distinct from old.monthly_credit_kz
       or new.credit_remaining_kz is distinct from old.credit_remaining_kz
       or new.discount_pct is distinct from old.discount_pct
       or new.payment_status is distinct from old.payment_status then
      raise exception 'Campos de cobrança só podem ser alterados através das acções do app.';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$function$;

DROP TRIGGER IF EXISTS t_contracts_protect_system_fields ON public.contracts;
CREATE TRIGGER t_contracts_protect_system_fields
  BEFORE INSERT OR UPDATE ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION public.protect_contract_system_fields();

-- ----------------------------------------------------------------------------
-- 8. Revogar execução de RPCs internas / perigosas
-- ----------------------------------------------------------------------------
DO $do$
DECLARE
  f text;
  v_internal text[] := ARRAY[
    'public.generate_contract_rides(date)',
    'public.re_dispatch_ride(uuid)',
    'public.update_ride_prediction(uuid,text,double precision,double precision,text,double precision,double precision,numeric,integer)',
    'public.check_rate_limit(uuid,character varying,integer,integer)',
    'public.decrement_chat_quota(uuid)',
    'public.award_free_perk(uuid,numeric)',
    'public.process_ride_payment(uuid,uuid,uuid,numeric)',
    'public.process_ride_payment_v3(uuid,uuid,uuid,numeric,numeric,text,double precision,double precision,text,double precision,double precision)',
    'public.cleanup_gate_attempts()',
    'public.purge_old_ai_logs()'
  ];
  v_auth_only text[] := ARRAY[
    'public.list_available_drivers()',
    'public.contract_guardian_info(uuid)',
    'public.contract_topup_credit(uuid,numeric)',
    'public.mark_driver_arrived(uuid)'
  ];
  v_triggers text[] := ARRAY[
    'public.audit_rides_status()',
    'public.broadcast_ride_change()',
    'public.enforce_fleet_car_limit()',
    'public.enqueue_ride_accepted_notification()',
    'public.proteger_documentos_motorista()',
    'public.proteger_papel_admin()',
    'public.auto_confirm_users()',
    'public.fn_update_driver_acceptance_rate()',
    'public.fn_update_driver_ride_stats()',
    'public.rls_auto_enable()',
    'public.protect_contract_system_fields()',
    'public.validate_contract_coords()',
    'public.mark_notification_accepted()',
    'public.trigger_process_payment_on_complete()',
    'public.set_rides_updated_at()',
    'public.sync_ride_prediction_from_completed_ride()',
    'public.update_user_rating()',
    'public.sync_kaze_chat_quota_live()',
    'public.update_updated_at()',
    'public.touch_ride_safety_checks()',
    'public.bump_ride_version()',
    'public.handle_new_user()',
    'public.handle_new_user_privacy()',
    'public.notify_driver_on_ride()',
    'public.touch_scheduled_ride_updated_at()',
    'public.validate_premium_booking_price()',
    'public.proteger_alertas_panico()'
  ];
BEGIN
  FOREACH f IN ARRAY v_internal LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;

  FOREACH f IN ARRAY v_auth_only LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;

  FOREACH f IN ARRAY v_triggers LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$do$;

DROP FUNCTION IF EXISTS public._test_setup();
DROP FUNCTION IF EXISTS public._test_cleanup();

-- ----------------------------------------------------------------------------
-- 9. search_path fixo nas funções assinaladas pelos advisors
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.touch_ride_safety_checks() SET search_path = public, pg_temp;
ALTER FUNCTION public.fleet_plan_config(text) SET search_path = public, pg_temp;
ALTER FUNCTION public.bump_ride_version() SET search_path = public, pg_temp;

-- ----------------------------------------------------------------------------
-- 10. Compra do Zenith Pass via RPC atómica (debita carteira + activa pass)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purchase_zenith_pass()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_uid       uuid := auth.uid();
  v_price     numeric := 24000;
  v_balance   numeric;
  v_bal_after numeric;
  v_pass      record;
  v_expires   timestamptz := now() + interval '30 days';
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select has_pass, pass_rides_remaining, pass_expires_at
    into v_pass
    from public.profiles
   where user_id = v_uid
     for update;

  if not found then
    raise exception 'profile_not_found';
  end if;

  if coalesce(v_pass.has_pass, false)
     and coalesce(v_pass.pass_rides_remaining, 0) > 0
     and (v_pass.pass_expires_at is null or v_pass.pass_expires_at > now()) then
    raise exception 'pass_already_active';
  end if;

  select balance
    into v_balance
    from public.wallets
   where user_id = v_uid
     for update;

  if not found then
    raise exception 'wallet_not_found';
  end if;

  if v_balance < v_price then
    raise exception 'Saldo insuficiente. Precisas de % Kz.', v_price;
  end if;

  update public.wallets
     set balance = balance - v_price,
         updated_at = now()
   where user_id = v_uid
   returning balance into v_bal_after;

  insert into public.transactions (user_id, amount, type, description, balance_after)
  values (v_uid, -v_price, 'withdrawal', 'Compra Zenith Pass (10 corridas)', v_bal_after);

  update public.profiles
     set has_pass = true,
         pass_rides_remaining = 10,
         pass_expires_at = v_expires
   where user_id = v_uid;

  return jsonb_build_object(
    'success', true,
    'price_kz', v_price,
    'balance', v_bal_after,
    'pass_rides_remaining', 10,
    'pass_expires_at', v_expires
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.purchase_zenith_pass() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_zenith_pass() TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 11. Bónus de km por corrida concluída via RPC idempotente
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ride_km_awards (
  ride_id    uuid PRIMARY KEY REFERENCES public.rides(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
  km         numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ride_km_awards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ride_km_awards FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ride_km_awards TO service_role;

CREATE OR REPLACE FUNCTION public.apply_ride_km_perk(p_ride_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_uid       uuid := auth.uid();
  v_ride      record;
  v_km        numeric;
  v_now       uuid;
  v_profile   record;
  v_new_total numeric;
  v_new_next  numeric;
  v_inserted  integer;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select passenger_id, driver_id, status,
         coalesce(distance_km, route_distance_km, 0) as km
    into v_ride
    from public.rides
   where id = p_ride_id
     for update;

  if not found then
    raise exception 'ride_not_found';
  end if;

  if v_uid is distinct from v_ride.passenger_id
     and v_uid is distinct from v_ride.driver_id then
    raise exception 'not_your_ride';
  end if;

  if v_ride.status <> 'completed' then
    raise exception 'ride_not_completed';
  end if;

  v_km := coalesce(v_ride.km, 0);
  if v_km <= 0 then
    return jsonb_build_object('success', false, 'reason', 'zero_km');
  end if;

  v_now := v_ride.passenger_id;

  insert into public.ride_km_awards (ride_id, user_id, km)
  values (p_ride_id, v_now, v_km)
  on conflict (ride_id) do nothing;

  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return jsonb_build_object('success', true, 'duplicate', true);
  end if;

  select km_total, km_to_next_perk, free_km_available
    into v_profile
    from public.profiles
   where user_id = v_now
     for update;

  if not found then
    raise exception 'profile_not_found';
  end if;

  v_new_total := coalesce(v_profile.km_total, 0) + v_km;
  v_new_next  := coalesce(v_profile.km_to_next_perk, 70) - v_km;

  if v_new_next <= 0 then
    update public.profiles
       set km_total = v_new_total,
           km_to_next_perk = 70,
           free_km_available = coalesce(v_profile.free_km_available, 0) + 7
     where user_id = v_now
     returning km_total, km_to_next_perk, free_km_available into v_profile;
  else
    update public.profiles
       set km_total = v_new_total,
           km_to_next_perk = v_new_next
     where user_id = v_now
     returning km_total, km_to_next_perk, free_km_available into v_profile;
  end if;

  return jsonb_build_object(
    'success', true,
    'km_total', v_profile.km_total,
    'km_to_next_perk', v_profile.km_to_next_perk,
    'free_km_available', v_profile.free_km_available
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.apply_ride_km_perk(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_ride_km_perk(uuid) TO authenticated, service_role;

COMMIT;
