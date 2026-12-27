-- ============================================================================
-- Frota P1: plano pago server-side, limite de viaturas, lookup/convite de
-- motorista, localizações com blackout no servidor, estatísticas/ranking.
-- ============================================================================

ALTER TYPE public.transaction_type ADD VALUE IF NOT EXISTS 'fleet_subscription';

CREATE OR REPLACE FUNCTION public.fleet_plan_config(p_plan text)
RETURNS TABLE(price_per_car_kz integer, max_cars integer)
LANGUAGE sql IMMUTABLE
AS $fn$
  SELECT CASE lower(coalesce(p_plan, ''))
           WHEN 'pro'   THEN 5000
           WHEN 'elite' THEN 12000
           ELSE 0 END,
         CASE lower(coalesce(p_plan, ''))
           WHEN 'pro'   THEN 999
           WHEN 'elite' THEN 999
           ELSE 2 END;
$fn$;

-- Limite de viaturas activas imposto pela subscrição (trigger em fleet_cars)
CREATE OR REPLACE FUNCTION public.enforce_fleet_car_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_max   integer;
  v_count integer;
BEGIN
  IF NEW.active IS DISTINCT FROM true THEN
    RETURN NEW;
  END IF;
  -- Reactivação/edição de um carro que já estava activo na mesma frota: sem efeito
  IF TG_OP = 'UPDATE' AND OLD.active = true AND OLD.fleet_id = NEW.fleet_id THEN
    RETURN NEW;
  END IF;

  SELECT max_cars INTO v_max FROM public.fleet_subscriptions WHERE fleet_id = NEW.fleet_id;
  v_max := COALESCE(v_max, 2);

  SELECT count(*) INTO v_count
  FROM public.fleet_cars
  WHERE fleet_id = NEW.fleet_id
    AND active = true
    AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

  IF v_count >= v_max THEN
    RAISE EXCEPTION 'fleet_car_limit_reached: plano permite % viaturas activas', v_max
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_fleet_car_limit ON public.fleet_cars;
CREATE TRIGGER trg_fleet_car_limit
  BEFORE INSERT OR UPDATE OF active, fleet_id ON public.fleet_cars
  FOR EACH ROW EXECUTE FUNCTION public.enforce_fleet_car_limit();

-- Único ponto de mudança de plano: valida dono, debita carteira, grava
-- subscrição e evento de facturação na mesma transacção.
CREATE OR REPLACE FUNCTION public.fleet_change_plan(p_fleet_id uuid, p_plan text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_owner uuid;
  v_plan  text := lower(coalesce(trim(p_plan), ''));
  v_price integer;
  v_max   integer;
  v_cars  integer;
  v_total numeric := 0;
  v_bal   numeric;
  v_wid   uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_authenticated');
  END IF;

  SELECT owner_id INTO v_owner FROM public.fleets WHERE id = p_fleet_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'reason', 'fleet_not_found');
  END IF;
  IF v_owner <> v_uid AND NOT public.is_admin_secure() THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_owner');
  END IF;
  IF v_plan NOT IN ('free', 'pro', 'elite') THEN
    RETURN jsonb_build_object('success', false, 'reason', 'invalid_plan');
  END IF;

  SELECT c.price_per_car_kz, c.max_cars INTO v_price, v_max FROM public.fleet_plan_config(v_plan) c;
  SELECT count(*) INTO v_cars FROM public.fleet_cars WHERE fleet_id = p_fleet_id AND active = true;

  IF v_cars > v_max THEN
    RETURN jsonb_build_object('success', false, 'reason', 'max_cars_exceeded',
                              'max_cars', v_max, 'active_cars', v_cars);
  END IF;

  v_total := v_price * GREATEST(v_cars, 1);

  IF v_total > 0 THEN
    INSERT INTO public.wallets(user_id, balance, currency)
    VALUES (v_owner, 0, 'AOA')
    ON CONFLICT (user_id) DO NOTHING;

    SELECT id, balance INTO v_wid, v_bal
    FROM public.wallets WHERE user_id = v_owner FOR UPDATE;

    v_bal := COALESCE(v_bal, 0);
    IF v_bal < v_total THEN
      RETURN jsonb_build_object('success', false, 'reason', 'insufficient_funds',
                                'required_kz', v_total, 'balance_kz', v_bal);
    END IF;

    UPDATE public.wallets
    SET balance = balance - v_total, updated_at = now()
    WHERE id = v_wid;

    INSERT INTO public.transactions(user_id, amount, type, description, balance_after)
    VALUES (v_owner, -v_total, 'fleet_subscription'::public.transaction_type,
            format('Assinatura Plano %s para Frota (%s viaturas)', upper(v_plan), v_cars),
            v_bal - v_total);
  END IF;

  INSERT INTO public.fleet_subscriptions(fleet_id, plan, max_cars, price_per_car_kz, started_at)
  VALUES (p_fleet_id, v_plan, v_max, v_price, now())
  ON CONFLICT (fleet_id) DO UPDATE
    SET plan = EXCLUDED.plan,
        max_cars = EXCLUDED.max_cars,
        price_per_car_kz = EXCLUDED.price_per_car_kz,
        started_at = now();

  INSERT INTO public.fleet_billing_events(fleet_id, plan, amount_kz, cars_count, billing_month)
  VALUES (p_fleet_id, v_plan, v_total, v_cars, CURRENT_DATE);

  RETURN jsonb_build_object('success', true, 'plan', v_plan, 'amount_kz', v_total,
                            'cars_count', v_cars, 'max_cars', v_max);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.fleet_set_car_active(p_car_id uuid, p_active boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_car   record;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_authenticated');
  END IF;

  SELECT c.*, f.owner_id INTO v_car
  FROM public.fleet_cars c JOIN public.fleets f ON f.id = c.fleet_id
  WHERE c.id = p_car_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'reason', 'car_not_found');
  END IF;
  IF v_car.owner_id <> v_uid AND NOT public.is_admin_secure() THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_owner');
  END IF;

  BEGIN
    UPDATE public.fleet_cars SET active = p_active WHERE id = p_car_id;
  EXCEPTION WHEN check_violation THEN
    RETURN jsonb_build_object('success', false, 'reason', 'max_cars_exceeded');
  END;

  RETURN jsonb_build_object('success', true, 'car_id', p_car_id, 'active', p_active);
END;
$fn$;

-- Resolve um motorista por email ou telefone sem expor a tabela auth.users.
CREATE OR REPLACE FUNCTION public.fleet_lookup_driver(p_contact text)
RETURNS TABLE(user_id uuid, name text, role text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_contact text := trim(coalesce(p_contact, ''));
  v_digits  text := right(regexp_replace(coalesce(p_contact, ''), '\D', '', 'g'), 9);
BEGIN
  IF NOT public.is_fleet_owner() AND NOT public.is_admin_secure() THEN
    RAISE EXCEPTION 'not_a_fleet_owner' USING ERRCODE = '42501';
  END IF;
  IF v_contact = '' THEN
    RETURN;
  END IF;

  IF position('@' in v_contact) > 0 THEN
    RETURN QUERY
      SELECT u.id, COALESCE(p.name, u.raw_user_meta_data->>'name', split_part(u.email, '@', 1)),
             COALESCE(pu.role::text, 'passenger')
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.user_id = u.id
      LEFT JOIN public.users pu ON pu.id = u.id
      WHERE lower(u.email) = lower(v_contact)
      LIMIT 1;
  ELSE
    IF length(v_digits) < 9 THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT u.id, COALESCE(p.name, u.raw_user_meta_data->>'name', 'Motorista'),
             COALESCE(pu.role::text, 'passenger')
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.user_id = u.id
      LEFT JOIN public.users pu ON pu.id = u.id
      WHERE right(regexp_replace(COALESCE(u.phone, p.phone, ''), '\D', '', 'g'), 9) = v_digits
      LIMIT 1;
  END IF;
END;
$fn$;

-- Cria viatura + convite de acordo com lookup do motorista (substitui inserções
-- directas do cliente que falhavam nas RLS de profiles/users).
CREATE OR REPLACE FUNCTION public.fleet_create_car(
  p_fleet_id uuid,
  p_plate text,
  p_model text DEFAULT NULL,
  p_year integer DEFAULT NULL,
  p_driver_contact text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_owner uuid;
  v_driver_id uuid;
  v_driver_name text;
  v_car_id uuid;
  v_agreement_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_authenticated');
  END IF;
  SELECT owner_id INTO v_owner FROM public.fleets WHERE id = p_fleet_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'reason', 'fleet_not_found');
  END IF;
  IF v_owner <> v_uid AND NOT public.is_admin_secure() THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_owner');
  END IF;
  IF trim(coalesce(p_plate, '')) = '' THEN
    RETURN jsonb_build_object('success', false, 'reason', 'plate_required');
  END IF;

  IF trim(coalesce(p_driver_contact, '')) <> '' THEN
    SELECT l.user_id, l.name INTO v_driver_id, v_driver_name
    FROM public.fleet_lookup_driver(p_driver_contact) l
    LIMIT 1;
    IF v_driver_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'reason', 'driver_not_found');
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.fleet_cars(fleet_id, plate, model, year, driver_id, active)
    VALUES (p_fleet_id, upper(trim(p_plate)), NULLIF(trim(coalesce(p_model, '')), ''),
            p_year, v_driver_id, true)
    RETURNING id INTO v_car_id;
  EXCEPTION WHEN check_violation THEN
    RETURN jsonb_build_object('success', false, 'reason', 'max_cars_exceeded');
  END;

  IF v_driver_id IS NOT NULL THEN
    INSERT INTO public.fleet_driver_agreements(fleet_id, driver_id, car_id, status, agreement_type)
    VALUES (p_fleet_id, v_driver_id, v_car_id, 'pending', 'minimal')
    RETURNING id INTO v_agreement_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'car_id', v_car_id,
                            'driver_id', v_driver_id, 'driver_name', v_driver_name,
                            'agreement_id', v_agreement_id);
END;
$fn$;

-- Associa/troca motorista de um carro existente; opcionalmente define o acordo.
CREATE OR REPLACE FUNCTION public.fleet_invite_driver(
  p_car_id uuid,
  p_contact text,
  p_agreement_type text DEFAULT 'minimal',
  p_weekly_fee_kz integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_car   record;
  v_driver record;
  v_type  text := CASE WHEN lower(coalesce(p_agreement_type,'')) IN ('minimal','weekly','transparent')
                       THEN lower(p_agreement_type) ELSE 'minimal' END;
  v_agree uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_authenticated');
  END IF;
  SELECT c.*, f.owner_id INTO v_car
  FROM public.fleet_cars c JOIN public.fleets f ON f.id = c.fleet_id
  WHERE c.id = p_car_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'reason', 'car_not_found');
  END IF;
  IF v_car.owner_id <> v_uid AND NOT public.is_admin_secure() THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_owner');
  END IF;

  SELECT * INTO v_driver FROM public.fleet_lookup_driver(p_contact);
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'reason', 'driver_not_found');
  END IF;

  -- Termina acordos pendentes/aceites antigos deste carro
  UPDATE public.fleet_driver_agreements
  SET status = 'cancelled'
  WHERE car_id = p_car_id AND status IN ('pending', 'accepted')
    AND (driver_id <> v_driver.user_id OR car_id = p_car_id);

  UPDATE public.fleet_cars SET driver_id = v_driver.user_id WHERE id = p_car_id;

  INSERT INTO public.fleet_driver_agreements(fleet_id, driver_id, car_id, status, agreement_type, weekly_fee_kz)
  VALUES (v_car.fleet_id, v_driver.user_id, p_car_id, 'pending', v_type, GREATEST(coalesce(p_weekly_fee_kz, 0), 0))
  RETURNING id INTO v_agree;

  RETURN jsonb_build_object('success', true, 'driver_id', v_driver.user_id,
                            'driver_name', v_driver.name, 'agreement_id', v_agree);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.fleet_unassign_car(p_car_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_car record;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_authenticated');
  END IF;
  SELECT c.*, f.owner_id INTO v_car
  FROM public.fleet_cars c JOIN public.fleets f ON f.id = c.fleet_id
  WHERE c.id = p_car_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'reason', 'car_not_found');
  END IF;
  IF v_car.owner_id <> v_uid AND NOT public.is_admin_secure() THEN
    RETURN jsonb_build_object('success', false, 'reason', 'not_owner');
  END IF;

  UPDATE public.fleet_cars SET driver_id = NULL WHERE id = p_car_id;
  UPDATE public.fleet_driver_agreements
  SET status = 'cancelled'
  WHERE car_id = p_car_id AND status IN ('pending', 'accepted');

  RETURN jsonb_build_object('success', true, 'car_id', p_car_id);
END;
$fn$;

-- Estatísticas por motorista no período (base para ranking e settlement).
CREATE OR REPLACE FUNCTION public.fleet_driver_stats(
  p_fleet_id uuid,
  p_from timestamptz DEFAULT (date_trunc('month', now()) - interval '0 day'),
  p_to timestamptz DEFAULT now()
)
RETURNS TABLE(
  driver_id uuid,
  driver_name text,
  car_plate text,
  agreement_status text,
  agreement_type text,
  weekly_fee_kz integer,
  rides_count bigint,
  gross_kz numeric,
  avg_price_kz numeric,
  last_ride_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_owner uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  SELECT owner_id INTO v_owner FROM public.fleets WHERE id = p_fleet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fleet_not_found';
  END IF;
  IF v_owner <> v_uid AND NOT public.is_admin_secure() THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH fleet_drivers AS (
    SELECT c.driver_id, c.plate,
           COALESCE(a.agreement_status, 'none') AS agreement_status,
           COALESCE(a.agreement_type, 'none') AS agreement_type,
           COALESCE(a.weekly_fee_kz, 0) AS weekly_fee_kz,
           COALESCE(a.created_at, c.created_at) AS since
    FROM public.fleet_cars c
    LEFT JOIN LATERAL (
      SELECT d.status AS agreement_status, d.agreement_type, d.weekly_fee_kz, d.created_at
      FROM public.fleet_driver_agreements d
      WHERE d.fleet_id = c.fleet_id AND d.driver_id = c.driver_id
        AND (d.car_id = c.id OR d.car_id IS NULL)
      ORDER BY (d.status = 'accepted') DESC, d.created_at DESC
      LIMIT 1
    ) a ON true
    WHERE c.fleet_id = p_fleet_id AND c.driver_id IS NOT NULL
  ),
  ride_agg AS (
    SELECT r.driver_id,
           count(*)::bigint AS rides_count,
           COALESCE(sum(r.price_kz), 0) AS gross_kz,
           COALESCE(avg(r.price_kz), 0) AS avg_price_kz,
           max(r.completed_at) AS last_ride_at
    FROM public.rides r
    WHERE r.status = 'completed'
      AND r.completed_at >= p_from AND r.completed_at <= p_to
      AND r.driver_id IN (SELECT fd.driver_id FROM fleet_drivers fd)
    GROUP BY r.driver_id
  )
  SELECT fd.driver_id,
         COALESCE(p.name, 'Motorista') AS driver_name,
         fd.plate,
         fd.agreement_status,
         fd.agreement_type,
         fd.weekly_fee_kz,
         COALESCE(ra.rides_count, 0),
         COALESCE(ra.gross_kz, 0),
         COALESCE(ra.avg_price_kz, 0),
         ra.last_ride_at
  FROM fleet_drivers fd
  LEFT JOIN ride_agg ra ON ra.driver_id = fd.driver_id
  LEFT JOIN public.profiles p ON p.user_id = fd.driver_id
  ORDER BY COALESCE(ra.gross_kz, 0) DESC, COALESCE(ra.rides_count, 0) DESC;
END;
$fn$;

-- Localizações da frota com blackout e nível de privacidade aplicados no
-- servidor (o dono nunca recebe coordenadas que o acordo esconde).
CREATE OR REPLACE FUNCTION public.fleet_get_driver_locations(p_fleet_id uuid)
RETURNS TABLE(
  driver_id uuid,
  driver_name text,
  car_plate text,
  car_active boolean,
  driver_status text,
  agreement_type text,
  agreement_status text,
  blackout boolean,
  lat double precision,
  lng double precision,
  updated_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_owner uuid;
  v_local time := (now() AT TIME ZONE 'Africa/Luanda')::time;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  SELECT owner_id INTO v_owner FROM public.fleets WHERE id = p_fleet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fleet_not_found';
  END IF;
  IF v_owner <> v_uid AND NOT public.is_admin_secure() THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH cars AS (
    SELECT c.id AS car_id, c.plate, c.active, c.driver_id
    FROM public.fleet_cars c
    WHERE c.fleet_id = p_fleet_id AND c.driver_id IS NOT NULL
  ),
  agr AS (
    SELECT DISTINCT ON (c.driver_id)
      c.driver_id,
      d.agreement_type, d.status AS agreement_status,
      d.privacy_blackout_start, d.privacy_blackout_end
    FROM cars c
    LEFT JOIN LATERAL (
      SELECT * FROM public.fleet_driver_agreements d
      WHERE d.fleet_id = p_fleet_id AND d.driver_id = c.driver_id
        AND (d.car_id = c.car_id OR d.car_id IS NULL)
      ORDER BY (d.status = 'accepted') DESC, d.created_at DESC
      LIMIT 1
    ) d ON true
  ),
  base AS (
    SELECT c.driver_id, c.plate, c.active,
           COALESCE(p.name, 'Motorista') AS driver_name,
           a.agreement_type, a.agreement_status, a.privacy_blackout_start, a.privacy_blackout_end,
           dl.status::text AS driver_status, dl.location, dl.updated_at,
           CASE
             WHEN a.agreement_status = 'accepted' AND a.privacy_blackout_start IS NOT NULL
                  AND a.privacy_blackout_end IS NOT NULL
                  AND a.privacy_blackout_start <> a.privacy_blackout_end
               THEN CASE
                 WHEN a.privacy_blackout_start <= a.privacy_blackout_end
                   THEN v_local >= a.privacy_blackout_start AND v_local < a.privacy_blackout_end
                 ELSE v_local >= a.privacy_blackout_start OR v_local < a.privacy_blackout_end
               END
             ELSE false
           END AS is_blackout
    FROM cars c
    JOIN agr a ON a.driver_id = c.driver_id
    LEFT JOIN public.profiles p ON p.user_id = c.driver_id
    LEFT JOIN public.driver_locations dl ON dl.driver_id = c.driver_id
  )
  SELECT b.driver_id, b.driver_name, b.plate, b.active,
         b.driver_status,
         COALESCE(b.agreement_type, 'none'),
         COALESCE(b.agreement_status, 'none'),
         b.is_blackout,
         CASE WHEN b.agreement_status = 'accepted'
                   AND COALESCE(b.agreement_type, 'minimal') <> 'minimal'
                   AND NOT b.is_blackout
              THEN ST_X(b.location::geometry)
              ELSE NULL END,
         CASE WHEN b.agreement_status = 'accepted'
                   AND COALESCE(b.agreement_type, 'minimal') <> 'minimal'
                   AND NOT b.is_blackout
              THEN ST_Y(b.location::geometry)
              ELSE NULL END,
         b.updated_at
  FROM base b;
END;
$fn$;

REVOKE ALL ON FUNCTION public.fleet_plan_config(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_change_plan(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_set_car_active(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_lookup_driver(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_create_car(uuid, text, text, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_invite_driver(uuid, text, text, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_unassign_car(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_driver_stats(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_get_driver_locations(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.fleet_plan_config(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_change_plan(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_set_car_active(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_lookup_driver(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_create_car(uuid, text, text, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_invite_driver(uuid, text, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_unassign_car(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_driver_stats(uuid, timestamptz, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_get_driver_locations(uuid) TO authenticated;
