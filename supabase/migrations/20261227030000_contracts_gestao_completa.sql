-- Contratos: datas, renovação, pausas, motorista/veículo, cobrança e execução diária.
alter table public.contracts
  add column if not exists start_date date default current_date,
  add column if not exists end_date date,
  add column if not exists renewal_enabled boolean not null default false,
  add column if not exists pauses jsonb not null default '[]'::jsonb,
  add column if not exists driver_id uuid references public.users(id) on delete set null,
  add column if not exists vehicle_id uuid references public.driver_vehicles(id) on delete set null,
  add column if not exists price_per_trip_kz numeric,
  add column if not exists notes text,
  add column if not exists updated_at timestamptz not null default now();

alter table public.scheduled_rides
  add column if not exists contract_id uuid references public.contracts(id) on delete cascade;

create unique index if not exists scheduled_rides_contract_slot_uidx
  on public.scheduled_rides(contract_id, scheduled_at) where contract_id is not null;
create index if not exists contracts_driver_idx on public.contracts(driver_id) where driver_id is not null;
create index if not exists rides_contract_idx on public.rides(contract_id) where contract_id is not null;

-- RLS: dono, motorista atribuído e admin.
drop policy if exists "contracts: motorista atribuido ve" on public.contracts;
create policy "contracts: motorista atribuido ve"
  on public.contracts for select
  using (driver_id = auth.uid());

drop policy if exists "contracts: admin gere" on public.contracts;
create policy "contracts: admin gere"
  on public.contracts for all
  using (is_admin_secure())
  with check (is_admin_secure());

-- Trigger: protege campos de sistema e de cobrança (só RPCs internas alteram).
create or replace function public.protect_contract_system_fields()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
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

-- Validação de datas
create or replace function public.validate_contract_coords()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $function$
begin
  if new.dest_lat < -18.0 or new.dest_lat > -4.0 or new.dest_lng < 11.0 or new.dest_lng > 25.0 then
    raise exception 'Coordenadas fora de Angola: lat=%, lng=%', new.dest_lat, new.dest_lng;
  end if;
  if new.time_start >= new.time_end then
    raise exception 'Hora de início deve ser anterior à hora de fim.';
  end if;
  if new.start_date is not null and new.end_date is not null and new.end_date < new.start_date then
    raise exception 'A data de fim deve ser posterior à data de início.';
  end if;
  return new;
end;
$function$;

-- Lista de motoristas para atribuição
create or replace function public.list_available_drivers()
returns table (id uuid, name text, phone text, vehicle text, plate text)
language sql security definer set search_path = public as $function$
  select u.id,
         coalesce(p.name, 'Motorista'),
         p.phone,
         coalesce((select dv.model || case when dv.color is not null and dv.color <> '' then ' · ' || dv.color else '' end
                   from driver_vehicles dv where dv.driver_id = u.id limit 1), ''),
         coalesce((select dv.plate_number from driver_vehicles dv where dv.driver_id = u.id limit 1), '')
  from users u
  left join profiles p on p.user_id = u.id
  where u.role = 'driver'
  order by p.name nulls last
  limit 100;
$function$;
grant execute on function public.list_available_drivers() to authenticated;

-- Carregar saldo do contrato (top-up)
create or replace function public.contract_topup_credit(p_contract_id uuid, p_amount numeric)
returns numeric language plpgsql security definer set search_path = public as $function$
declare
  v_new numeric;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 5000000 then
    raise exception 'Valor inválido.';
  end if;
  if not exists (select 1 from contracts where id = p_contract_id and user_id = auth.uid() and active = true) then
    raise exception 'Sem permissão para este contrato.';
  end if;
  perform set_config('app.allow_contract_billing', 'on', true);
  update contracts
     set credit_remaining_kz = coalesce(credit_remaining_kz, 0) + p_amount,
         monthly_credit_kz = ceil((coalesce(credit_remaining_kz, 0) + p_amount) / 1000) * 1000,
         payment_status = 'active'
   where id = p_contract_id and user_id = auth.uid()
   returning credit_remaining_kz into v_new;
  perform set_config('app.allow_contract_billing', 'off', true);
  return v_new;
end;
$function$;
grant execute on function public.contract_topup_credit(uuid, numeric) to authenticated;

-- Dados do passageiro/responsável visíveis ao motorista atribuído
create or replace function public.contract_guardian_info(p_contract_id uuid)
returns table (passenger_name text, contact_name text, contact_phone text)
language sql security definer set search_path = public as $function$
  select p.name, c.contact_name, c.contact_phone
  from contracts c
  left join profiles p on p.user_id = c.user_id
  where c.id = p_contract_id
    and (c.user_id = auth.uid() or c.driver_id = auth.uid() or is_admin_secure())
  limit 1;
$function$;
grant execute on function public.contract_guardian_info(uuid) to authenticated;

-- Execução real: gera viagens agendadas diárias do contrato.
create or replace function public.generate_contract_rides(p_date date default current_date)
returns int language plpgsql security definer set search_path = public as $function$
declare
  c record;
  slot timestamptz;
  n int;
  inserted int := 0;
begin
  -- Renovação automática de contratos vencidos com renovação activa
  update contracts
     set end_date = (p_date + 30),
         updated_at = now()
   where active = true and renewal_enabled = true
     and end_date is not null and end_date < p_date;

  for c in
    select * from contracts
     where active = true
       and (start_date is null or start_date <= p_date)
       and (end_date is null or end_date >= p_date)
  loop
    if exists (
      select 1 from jsonb_array_elements(coalesce(c.pauses, '[]'::jsonb)) p
       where (p->>'start')::date <= p_date and (p->>'end')::date >= p_date
    ) then
      continue;
    end if;

    foreach slot in array array[
      (p_date + c.time_start) at time zone 'Africa/Luanda',
      (p_date + c.time_end) at time zone 'Africa/Luanda'
    ]
    loop
      insert into scheduled_rides (
        user_id, pickup_address, pickup_lat, pickup_lng,
        dest_address, dest_lat, dest_lng, scheduled_at,
        recurrence, status, contract_id
      ) values (
        c.user_id,
        coalesce(c.origin_address, c.address),
        coalesce(c.origin_lat, c.dest_lat),
        coalesce(c.origin_lng, c.dest_lng),
        coalesce(c.dest_address, c.address),
        c.dest_lat, c.dest_lng, slot,
        'contract', 'pending', c.id
      )
      on conflict (contract_id, scheduled_at) where contract_id is not null do nothing;
      get diagnostics n = row_count;
      inserted := inserted + n;
    end loop;
  end loop;
  return inserted;
end;
$function$;
grant execute on function public.generate_contract_rides(date) to authenticated;

-- Job diário (01:10 em Luanda = 00:10 UTC)
do $$
declare jid bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    select jobid into jid from cron.job where jobname = 'zenith-contract-rides-daily';
    if jid is not null then perform cron.unschedule(jid); end if;
    perform cron.schedule('zenith-contract-rides-daily', '10 0 * * *', $cron$select public.generate_contract_rides(current_date);$cron$);
  end if;
end $$;
