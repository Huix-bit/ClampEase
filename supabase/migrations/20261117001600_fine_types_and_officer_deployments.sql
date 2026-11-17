-- Migration 016: fine types, ADMIN clamp inventory, and OFFICER-only deployments.
--
-- Before this migration, create_clamp_deployment (Migration 011) inserted a new
-- clamps row on every deployment from an officer-typed Clamp ID, and trusted the
-- fine description, fine amount and responsible officer sent by the client. A
-- clamp returned to service by redeploy_clamp could not be deployed again,
-- because clamp_code is unique.
--
-- Now:
--   * ADMIN maintains fine types (code, description, amount) and the clamp
--     inventory (Clamp ID + device ID). Every change is audited.
--   * An OFFICER deploys an existing AVAILABLE clamp with a fine type. The
--     description and amount are copied from fine_types inside the database,
--     and the responsible officer is always auth.uid(). No client amount or
--     officer id is accepted.
--   * Creating/updating a deployment and confirming physical LOCK are OFFICER
--     only. ADMIN keeps read access through the existing RLS policies.
--   * Each deployment snapshots the fine (vehicle_records.fine_description /
--     fine_amount, payments.amount), so later fine-type edits never re-price an
--     issued fine. Existing deployments keep fine_type_id = null and stay
--     readable unchanged.

begin;

-- Fine types ------------------------------------------------------------------

create table public.fine_types (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9-]{2,20}$'),
  description text not null check (pg_catalog.length(pg_catalog.btrim(description)) between 5 and 400),
  amount_rm numeric(10, 2) not null check (amount_rm between 0 and 100000),
  active boolean not null default true,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.fine_types is
  'Offence catalogue maintained by ADMIN. Deployments copy description and amount at deployment time; is_sample marks seeded examples until an ADMIN edits them.';

create trigger fine_types_set_updated_at before update on public.fine_types
for each row execute function clampease_private.set_updated_at();

alter table public.fine_types enable row level security;
revoke all on table public.fine_types from public, anon, authenticated;
grant select on table public.fine_types to authenticated;

-- Staff read active fine types; ADMIN also sees inactive ones to manage them.
create policy fine_types_staff_select on public.fine_types
for select to authenticated
using (
  (active and clampease_private.has_staff_role(array['ADMIN', 'OFFICER']))
  or clampease_private.has_staff_role(array['ADMIN'])
);

alter table public.vehicle_records
  add column fine_type_id uuid references public.fine_types (id) on delete restrict;
comment on column public.vehicle_records.fine_type_id is
  'Fine type chosen at deployment (Migration 016). Null for deployments recorded before fine types existed.';

-- Illustrative Malaysian local-authority parking offences. Amounts are samples
-- for demonstration and must be confirmed by an ADMIN against the council's
-- current compound schedule.
insert into public.fine_types (code, description, amount_rm, is_sample) values
  ('NO-PARKING', 'Parking in a no-parking zone or on a double yellow line', 100.00, true),
  ('NO-COUPON', 'Parking without a valid parking coupon or e-parking payment', 30.00, true),
  ('OVERSTAY', 'Parking beyond the paid or permitted time', 50.00, true),
  ('OKU-BAY', 'Parking in a disabled (OKU) bay without a valid permit', 300.00, true),
  ('DOUBLE-PARK', 'Double parking or obstructing other vehicles', 100.00, true),
  ('EMERGENCY', 'Obstructing an emergency access, fire lane or hydrant', 150.00, true),
  ('BUS-LANE', 'Stopping or parking in a bus lane or bus stop', 100.00, true),
  ('RESERVED-BAY', 'Parking in a reserved or permit-only bay without authorisation', 80.00, true)
on conflict (code) do nothing;

create or replace function public.create_fine_type(p_code text, p_description text, p_amount_rm numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_code, '')));
  v_description text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_description, ''), '[[:cntrl:][:space:]]+', ' ', 'g'));
  v_id uuid;
begin
  if v_code !~ '^[A-Z0-9-]{2,20}$'
     or pg_catalog.length(v_description) not between 5 and 400
     or p_amount_rm is null or p_amount_rm not between 0 and 100000 or p_amount_rm <> pg_catalog.round(p_amount_rm, 2) then
    raise exception 'Fine type details are invalid' using errcode = '22023';
  end if;
  if exists (select 1 from public.fine_types as f where f.code = v_code) then
    raise exception 'A fine type with this code already exists' using errcode = '23505';
  end if;

  insert into public.fine_types (code, description, amount_rm)
  values (v_code, v_description, p_amount_rm)
  returning id into v_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, null, 'FINE_TYPE_CREATED',
    pg_catalog.format('Administrator created fine type %s (RM %s): %s', v_code, pg_catalog.to_char(p_amount_rm, 'FM999990.00'), v_description));
  return v_id;
end;
$function$;

create or replace function public.update_fine_type(p_fine_type_id uuid, p_description text, p_amount_rm numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_description text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_description, ''), '[[:cntrl:][:space:]]+', ' ', 'g'));
  v_current public.fine_types%rowtype;
begin
  if pg_catalog.length(v_description) not between 5 and 400
     or p_amount_rm is null or p_amount_rm not between 0 and 100000 or p_amount_rm <> pg_catalog.round(p_amount_rm, 2) then
    raise exception 'Fine type details are invalid' using errcode = '22023';
  end if;

  select f.* into v_current from public.fine_types as f where f.id = p_fine_type_id for update;
  if not found then
    raise exception 'Fine type was not found' using errcode = 'P0002';
  end if;
  if v_current.description = v_description and v_current.amount_rm = p_amount_rm then
    return;
  end if;

  -- An edited sample becomes the authority's own entry.
  update public.fine_types
  set description = v_description, amount_rm = p_amount_rm, is_sample = false
  where id = p_fine_type_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, null, 'FINE_TYPE_UPDATED',
    pg_catalog.format('Administrator updated fine type %s: RM %s -> RM %s. Existing deployments keep their recorded amount.',
      v_current.code, pg_catalog.to_char(v_current.amount_rm, 'FM999990.00'), pg_catalog.to_char(p_amount_rm, 'FM999990.00')));
end;
$function$;

create or replace function public.set_fine_type_active(p_fine_type_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_code text;
  v_active boolean;
begin
  if p_active is null then
    raise exception 'Fine type details are invalid' using errcode = '22023';
  end if;
  select f.code, f.active into v_code, v_active from public.fine_types as f where f.id = p_fine_type_id for update;
  if not found then
    raise exception 'Fine type was not found' using errcode = 'P0002';
  end if;
  if v_active = p_active then
    return;
  end if;

  update public.fine_types set active = p_active where id = p_fine_type_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, null,
    case when p_active then 'FINE_TYPE_ACTIVATED' else 'FINE_TYPE_DEACTIVATED' end,
    pg_catalog.format('Administrator %s fine type %s.', case when p_active then 'reactivated' else 'deactivated' end, v_code));
end;
$function$;

-- Clamp inventory (ADMIN) -------------------------------------------------------

create or replace function public.register_clamp(p_clamp_code text, p_device_id text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_clamp_code, '')));
  v_device text := nullif(pg_catalog.btrim(coalesce(p_device_id, '')), '');
  v_id uuid;
begin
  if v_code !~ '^[A-Z0-9-]{3,20}$' or (v_device is not null and v_device !~ '^[A-Za-z0-9_-]{1,80}$') then
    raise exception 'Clamp details are invalid' using errcode = '22023';
  end if;
  if exists (select 1 from public.clamps as c where c.clamp_code = v_code) then
    raise exception 'A clamp with this Clamp ID already exists' using errcode = '23505';
  end if;
  if v_device is not null and exists (select 1 from public.clamps as c where c.device_id = v_device) then
    raise exception 'This device ID is already assigned to another clamp' using errcode = '23505';
  end if;

  insert into public.clamps (clamp_code, device_id) values (v_code, v_device) returning id into v_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, v_id, 'CLAMP_ADDED',
    pg_catalog.format('Administrator added %s to the clamp inventory%s.', v_code,
      case when v_device is null then '' else pg_catalog.format(' with device %s', v_device) end));
  return v_id;
end;
$function$;

create or replace function public.update_clamp_device(p_clamp_id uuid, p_device_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_device text := nullif(pg_catalog.btrim(coalesce(p_device_id, '')), '');
  v_clamp public.clamps%rowtype;
begin
  if v_device is not null and v_device !~ '^[A-Za-z0-9_-]{1,80}$' then
    raise exception 'Clamp details are invalid' using errcode = '22023';
  end if;
  select c.* into v_clamp from public.clamps as c where c.id = p_clamp_id for update;
  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;
  if v_clamp.status in ('LOCKED', 'PAID_AWAITING_REMOVAL') then
    raise exception 'Device ID can only be changed while the clamp is not deployed' using errcode = '23514';
  end if;
  if v_clamp.device_id is not distinct from v_device then
    return;
  end if;
  if v_device is not null and exists (select 1 from public.clamps as c where c.device_id = v_device and c.id <> p_clamp_id) then
    raise exception 'This device ID is already assigned to another clamp' using errcode = '23505';
  end if;

  update public.clamps set device_id = v_device where id = p_clamp_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, p_clamp_id, 'CLAMP_DEVICE_UPDATED',
    pg_catalog.format('Administrator changed the device ID of %s from %s to %s.', v_clamp.clamp_code,
      coalesce(v_clamp.device_id, 'none'), coalesce(v_device, 'none')));
end;
$function$;

-- OFFICER deployments -----------------------------------------------------------

-- The old boundaries accepted a client-supplied fine amount and officer id.
drop function public.create_clamp_deployment(text, text, text, text, text, numeric, date, uuid, text, text, timestamptz);
drop function public.update_clamp_deployment(uuid, text, text, text, numeric, date, uuid, text, text, timestamptz);

create or replace function public.deploy_clamp(
  p_clamp_id uuid, p_fine_type_id uuid, p_registration text, p_vehicle_details text,
  p_deployment_date date, p_token_hash text, p_token_ciphertext text, p_expires_at timestamptz
) returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['OFFICER']);
  v_clamp public.clamps%rowtype;
  v_fine public.fine_types%rowtype;
  v_registration text := pg_catalog.btrim(coalesce(p_registration, ''));
  v_normalized text;
  v_vehicle_id uuid;
  v_ref text;
begin
  if not exists (select 1 from public.profiles as p where p.id = v_actor and p.role = 'OFFICER') then
    raise exception 'Officer profile is missing, inactive, or not provisioned' using errcode = '23503';
  end if;

  v_normalized := pg_catalog.upper(pg_catalog.regexp_replace(v_registration, '[^A-Za-z0-9]', '', 'g'));
  if pg_catalog.length(v_registration) not between 2 and 20 or v_normalized !~ '^[A-Z0-9]{2,12}$'
     or p_vehicle_details is null or pg_catalog.length(p_vehicle_details) > 240
     or p_deployment_date is null
     or p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_token_ciphertext is null or p_token_ciphertext = ''
     or p_expires_at is null or p_expires_at <= pg_catalog.now() then
    raise exception 'Deployment details are invalid' using errcode = '22023';
  end if;

  select f.* into v_fine from public.fine_types as f where f.id = p_fine_type_id and f.active;
  if not found then
    raise exception 'Fine type is not available' using errcode = '22023';
  end if;

  select c.* into v_clamp from public.clamps as c where c.id = p_clamp_id for update;
  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;
  if v_clamp.status <> 'AVAILABLE' then
    raise exception 'Only an AVAILABLE clamp can be deployed' using errcode = '23514';
  end if;
  if exists (select 1 from public.payments as p where p.clamp_id = p_clamp_id and p.payment_status in ('PENDING', 'FAILED')) then
    raise exception 'This clamp already has an open deployment' using errcode = '23514';
  end if;

  -- Description and amount come from fine_types, never from the client.
  insert into public.vehicle_records (clamp_id, vehicle_registration, vehicle_registration_normalized,
    vehicle_details, fine_description, fine_amount, deployment_date, officer_id, fine_type_id)
  values (p_clamp_id, v_registration, v_normalized, p_vehicle_details, v_fine.description,
    v_fine.amount_rm, p_deployment_date, v_actor, v_fine.id)
  returning id into v_vehicle_id;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('clampease-payment-reference'));
  v_ref := 'PAY-' || pg_catalog.to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur', 'YYYY') || '-' ||
    pg_catalog.lpad((coalesce((select pg_catalog.max(pg_catalog.split_part(p.payment_reference, '-', 3)::integer) from public.payments as p
      where p.payment_reference like 'PAY-' || pg_catalog.to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur', 'YYYY') || '-%'), 0) + 1)::text, 4, '0');
  insert into public.payments (clamp_id, vehicle_record_id, payment_reference, session_token_hash, token_ciphertext, amount, expires_at)
  values (p_clamp_id, v_vehicle_id, v_ref, p_token_hash, p_token_ciphertext, v_fine.amount_rm, p_expires_at);

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, p_clamp_id, 'CLAMP_DEPLOYED',
    pg_catalog.format('Deployed %s on %s for %s (RM %s). Status remains Available until physical LOCK is recorded.',
      v_clamp.clamp_code, v_registration, v_fine.code, pg_catalog.to_char(v_fine.amount_rm, 'FM999990.00')));
  return p_clamp_id;
end;
$function$;

create or replace function public.update_deployment_details(
  p_clamp_id uuid, p_fine_type_id uuid, p_registration text, p_vehicle_details text,
  p_deployment_date date, p_token_hash text, p_token_ciphertext text, p_expires_at timestamptz
) returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['OFFICER']);
  v_status text;
  v_code text;
  v_vehicle public.vehicle_records%rowtype;
  v_payment public.payments%rowtype;
  v_fine public.fine_types%rowtype;
  v_registration text := pg_catalog.btrim(coalesce(p_registration, ''));
  v_normalized text;
  v_description text;
  v_amount numeric(10, 2);
  v_plate_changed boolean;
begin
  v_normalized := pg_catalog.upper(pg_catalog.regexp_replace(v_registration, '[^A-Za-z0-9]', '', 'g'));
  if pg_catalog.length(v_registration) not between 2 and 20 or v_normalized !~ '^[A-Z0-9]{2,12}$'
     or p_vehicle_details is null or pg_catalog.length(p_vehicle_details) > 240
     or p_deployment_date is null or p_fine_type_id is null then
    raise exception 'Deployment details are invalid' using errcode = '22023';
  end if;

  -- Lock order matches the other clamp boundaries: clamp, vehicle, payment.
  select c.status, c.clamp_code into v_status, v_code from public.clamps as c where c.id = p_clamp_id for update;
  if not found then raise exception 'Clamp record was not found' using errcode = 'P0002'; end if;
  select vr.* into v_vehicle from public.vehicle_records as vr where vr.clamp_id = p_clamp_id order by vr.created_at desc limit 1 for update;
  if not found then raise exception 'Vehicle deployment record was not found' using errcode = 'P0002'; end if;
  select p.* into v_payment from public.payments as p where p.clamp_id = p_clamp_id and p.vehicle_record_id = v_vehicle.id for update;
  if not found then raise exception 'Payment record was not found' using errcode = 'P0002'; end if;
  if v_payment.payment_status not in ('PENDING', 'FAILED') or v_status in ('PAID_AWAITING_REMOVAL', 'RELEASED') then
    raise exception 'This deployment can no longer be edited' using errcode = '23514';
  end if;

  -- Keeping the same fine type keeps the recorded fine; choosing another one
  -- takes its current description and amount from fine_types.
  if v_vehicle.fine_type_id is not distinct from p_fine_type_id then
    v_description := v_vehicle.fine_description;
    v_amount := v_vehicle.fine_amount;
  else
    select f.* into v_fine from public.fine_types as f where f.id = p_fine_type_id and f.active;
    if not found then raise exception 'Fine type is not available' using errcode = '22023'; end if;
    v_description := v_fine.description;
    v_amount := v_fine.amount_rm;
  end if;

  v_plate_changed := v_vehicle.vehicle_registration is distinct from v_registration;
  if v_plate_changed and (p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
      or p_token_ciphertext is null or p_token_ciphertext = ''
      or p_expires_at is null or p_expires_at <= pg_catalog.now()) then
    raise exception 'Replacement QR session details are invalid' using errcode = '22023';
  end if;

  -- The responsible officer is not changed by an edit.
  update public.vehicle_records
  set vehicle_registration = v_registration, vehicle_registration_normalized = v_normalized,
      vehicle_details = p_vehicle_details, fine_description = v_description, fine_amount = v_amount,
      deployment_date = p_deployment_date, fine_type_id = p_fine_type_id
  where id = v_vehicle.id;

  update public.payments set
    amount = v_amount,
    session_token_hash = case when v_plate_changed then p_token_hash else session_token_hash end,
    token_ciphertext = case when v_plate_changed then p_token_ciphertext else token_ciphertext end,
    driver_verified_registration_hash = case when v_plate_changed then null else driver_verified_registration_hash end,
    driver_verified_at = case when v_plate_changed then null else driver_verified_at end,
    payment_status = case when v_plate_changed then 'PENDING' else payment_status end,
    failed_attempts = case when v_plate_changed then 0 else failed_attempts end,
    locked_until = case when v_plate_changed then null else locked_until end,
    verification_lock_level = case when v_plate_changed then 0 else verification_lock_level end,
    verification_window_started_at = case when v_plate_changed then null else verification_window_started_at end,
    expires_at = case when v_plate_changed then p_expires_at else expires_at end
  where id = v_payment.id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, p_clamp_id, 'DEPLOYMENT_UPDATED',
    pg_catalog.format('Updated the unpaid deployment for %s.%s', v_code,
      case when v_plate_changed then ' Registration changed; the previous driver QR link no longer works.' else '' end));
end;
$function$;

-- Physical LOCK is recorded by the OFFICER at the vehicle; ADMIN is read-only.
create or replace function public.confirm_physical_lock(p_clamp_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_status text;
  v_clamp_id uuid;
  v_payment_status text;
begin
  if auth.uid() is null or not clampease_private.has_staff_role(array['OFFICER']) then
    raise exception 'Officer authentication required' using errcode = '42501';
  end if;

  select c.status into v_status from public.clamps as c where c.id = p_clamp_id for update;
  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;
  if v_status <> 'AVAILABLE' then
    raise exception 'Physical LOCK can only be recorded for an AVAILABLE clamp' using errcode = '23514';
  end if;

  select p.payment_status, c.id into v_payment_status, v_clamp_id
  from public.clamps as c
  join public.vehicle_records as vr on vr.clamp_id = c.id
  join public.payments as p on p.clamp_id = c.id and p.vehicle_record_id = vr.id
  where c.id = p_clamp_id
  order by vr.created_at desc
  limit 1
  for update of p;

  if not found or v_payment_status = 'PAID' then
    raise exception 'An unpaid deployment is required before recording physical LOCK' using errcode = '23514';
  end if;

  update public.clamps set status = 'LOCKED' where id = v_clamp_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (auth.uid(), v_clamp_id, 'CLAMP_LOCKED', 'Officer confirmed physical LOCK. No command was sent to hardware.');
end;
$function$;

comment on function public.confirm_physical_lock(uuid) is
  'OFFICER-only audited status update (Migration 016). Records a physical event; it does not operate a lock or device.';
comment on function public.create_fine_type(text, text, numeric) is 'SECURITY DEFINER, ADMIN only. Adds a fine type. Audited.';
comment on function public.update_fine_type(uuid, text, numeric) is 'SECURITY DEFINER, ADMIN only. Edits a fine type (clears is_sample); existing deployments keep their recorded fine. Audited.';
comment on function public.set_fine_type_active(uuid, boolean) is 'SECURITY DEFINER, ADMIN only. Activates or deactivates a fine type. Audited.';
comment on function public.register_clamp(text, text) is 'SECURITY DEFINER, ADMIN only. Adds a clamp (AVAILABLE) to the inventory. Audited.';
comment on function public.update_clamp_device(uuid, text) is 'SECURITY DEFINER, ADMIN only. Changes a clamp device ID while it is not deployed. Audited.';
comment on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, timestamptz) is
  'SECURITY DEFINER, OFFICER only. Deploys an AVAILABLE inventory clamp; fine description/amount come from fine_types and the officer is auth.uid(). Audited.';
comment on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, timestamptz) is
  'SECURITY DEFINER, OFFICER only. Edits an unpaid deployment; a changed fine type is re-read from fine_types, the officer is unchanged. Audited.';

revoke all on function public.create_fine_type(text, text, numeric) from public, anon, authenticated, service_role;
revoke all on function public.update_fine_type(uuid, text, numeric) from public, anon, authenticated, service_role;
revoke all on function public.set_fine_type_active(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.register_clamp(text, text) from public, anon, authenticated, service_role;
revoke all on function public.update_clamp_device(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.confirm_physical_lock(uuid) from public, anon, authenticated, service_role;
grant execute on function public.create_fine_type(text, text, numeric) to authenticated;
grant execute on function public.update_fine_type(uuid, text, numeric) to authenticated;
grant execute on function public.set_fine_type_active(uuid, boolean) to authenticated;
grant execute on function public.register_clamp(text, text) to authenticated;
grant execute on function public.update_clamp_device(uuid, text) to authenticated;
grant execute on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, timestamptz) to authenticated;
grant execute on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, timestamptz) to authenticated;
grant execute on function public.confirm_physical_lock(uuid) to authenticated;

-- Restate the reviewed matrix for older RPCs: the Migration 009/010 revoke loops
-- did not cover service_role, which only needs provision/revoke_staff_member.
revoke execute on function public.current_staff_identity() from service_role;
revoke execute on function public.payment_payer_details(uuid) from service_role;
revoke execute on function public.confirm_physical_removal(uuid) from service_role;
revoke execute on function public.mark_clamp_available(uuid) from service_role;
revoke execute on function public.get_driver_receipt(text) from service_role;

commit;
