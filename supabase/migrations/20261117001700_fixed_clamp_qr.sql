-- Migration 017: one fixed QR per clamp; plate-matched, short-lived driver sessions.
--
-- Before: every deployment created a payments.session_token_hash whose token was
-- printed as a per-deployment QR (reissue_driver_session / clamp_driver_session_
-- ciphertext), and verify_driver_session counted failed plate attempts per payment,
-- so a stranger could lock the real driver out of their own fine.
--
-- Now:
--   * Each clamp carries a permanent QR token (clamps.qr_token_hash; the app keeps
--     an encrypted copy in qr_token_ciphertext so an ADMIN can reprint it). ADMIN
--     issues it with register_clamp and can rotate it (old token stops working at
--     once; audited). Clients cannot read either column.
--   * open_driver_session(clamp token | Clamp ID, plate, client keys, new session
--     hash) matches the plate against the clamp's CURRENT deployment only, and only
--     while the clamp is LOCKED or PAID_AWAITING_REMOVAL. A match re-keys that
--     payment's session_token_hash to a fresh app-generated token, giving the driver
--     a session scoped to that one deployment (20-minute verification window, as
--     before). Every other case returns the same NO_MATCH.
--   * Failed attempts are limited per client key (browser cookie and client IP,
--     supplied by the application), never per clamp or deployment, with the same
--     escalating lockout (driver_lockout_interval) for repeat offenders.
--   * Deployments no longer create a usable driver token; the per-deployment QR
--     RPCs and verify_driver_session(_for_app) are dropped.
--   * Receipts stay per payment (get_driver_receipt is unchanged), so a previous
--     driver's receipt keeps working after the clamp is redeployed.
--
-- Residual risk: client keys are supplied by the application server. A caller
-- invoking the RPC directly through PostgREST can rotate keys; the per-client limit
-- protects real drivers from lockout, not against a determined direct-API caller.

begin;

-- Clamp QR token ----------------------------------------------------------------

alter table public.clamps
  add column qr_token_hash text unique check (qr_token_hash is null or qr_token_hash ~ '^[0-9a-f]{64}$'),
  add column qr_token_ciphertext text,
  add column qr_rotated_at timestamptz,
  add constraint clamps_qr_token_pair check ((qr_token_hash is null) = (qr_token_ciphertext is null));

comment on column public.clamps.qr_token_hash is
  'SHA-256 of the fixed driver QR token printed on the clamp (Migration 017). Never readable by clients.';
comment on column public.clamps.qr_token_ciphertext is
  'Application-encrypted QR token so an ADMIN can reprint the label. Read only through admin_clamp_qr_ciphertext.';

-- Replace the table-wide SELECT with the operational columns only.
revoke select on table public.clamps from anon, authenticated;
grant select (id, clamp_code, status, device_id, released_by, released_at, created_at, updated_at)
  on table public.clamps to authenticated;

-- Per-client verification limits --------------------------------------------------

create table clampease_private.driver_attempt_limits (
  client_key text primary key check (client_key ~ '^[ci]:[0-9a-f]{64}$'),
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  window_started_at timestamptz,
  locked_until timestamptz,
  lock_level integer not null default 0 check (lock_level between 0 and 8),
  last_failed_at timestamptz
);
comment on table clampease_private.driver_attempt_limits is
  'Failed driver plate attempts per client key: c: = hashed browser cookie id, i: = hashed client IP. Never per clamp or deployment.';
alter table clampease_private.driver_attempt_limits enable row level security;
revoke all on table clampease_private.driver_attempt_limits from public, anon, authenticated, service_role;

-- Clamp inventory with QR (ADMIN) -------------------------------------------------

drop function public.register_clamp(text, text);

create or replace function public.register_clamp(p_clamp_code text, p_device_id text, p_qr_token_hash text, p_qr_token_ciphertext text)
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
  if v_code !~ '^[A-Z0-9-]{3,20}$' or (v_device is not null and v_device !~ '^[A-Za-z0-9_-]{1,80}$')
     or p_qr_token_hash is null or p_qr_token_hash !~ '^[0-9a-f]{64}$'
     or p_qr_token_ciphertext is null or p_qr_token_ciphertext = '' then
    raise exception 'Clamp details are invalid' using errcode = '22023';
  end if;
  if exists (select 1 from public.clamps as c where c.clamp_code = v_code) then
    raise exception 'A clamp with this Clamp ID already exists' using errcode = '23505';
  end if;
  if v_device is not null and exists (select 1 from public.clamps as c where c.device_id = v_device) then
    raise exception 'This device ID is already assigned to another clamp' using errcode = '23505';
  end if;

  insert into public.clamps (clamp_code, device_id, qr_token_hash, qr_token_ciphertext, qr_rotated_at)
  values (v_code, v_device, p_qr_token_hash, p_qr_token_ciphertext, pg_catalog.now())
  returning id into v_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, v_id, 'CLAMP_ADDED',
    pg_catalog.format('Administrator added %s to the clamp inventory%s and issued its driver QR.', v_code,
      case when v_device is null then '' else pg_catalog.format(' with device %s', v_device) end));
  return v_id;
end;
$function$;

create or replace function public.rotate_clamp_qr(p_clamp_id uuid, p_qr_token_hash text, p_qr_token_ciphertext text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_clamp public.clamps%rowtype;
begin
  if p_qr_token_hash is null or p_qr_token_hash !~ '^[0-9a-f]{64}$'
     or p_qr_token_ciphertext is null or p_qr_token_ciphertext = '' then
    raise exception 'Clamp details are invalid' using errcode = '22023';
  end if;
  select c.* into v_clamp from public.clamps as c where c.id = p_clamp_id for update;
  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;

  update public.clamps
  set qr_token_hash = p_qr_token_hash, qr_token_ciphertext = p_qr_token_ciphertext, qr_rotated_at = pg_catalog.now()
  where id = p_clamp_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, p_clamp_id,
    case when v_clamp.qr_token_hash is null then 'CLAMP_QR_ISSUED' else 'CLAMP_QR_ROTATED' end,
    case when v_clamp.qr_token_hash is null
      then pg_catalog.format('Administrator issued a driver QR for %s.', v_clamp.clamp_code)
      else pg_catalog.format('Administrator rotated the driver QR for %s. The previous QR no longer works.', v_clamp.clamp_code)
    end);
end;
$function$;

create or replace function public.admin_clamp_qr_ciphertext(p_clamp_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform clampease_private.assert_staff(array['ADMIN']);
  return (select c.qr_token_ciphertext from public.clamps as c where c.id = p_clamp_id);
end;
$function$;

-- Deployments no longer carry a usable driver token -------------------------------

drop function public.reissue_driver_session(uuid, text, text, timestamptz);
drop function public.clamp_driver_session_ciphertext(uuid);
drop function public.verify_driver_session_for_app(text, text);
drop function public.verify_driver_session(text, text);
drop function public.deploy_clamp(uuid, uuid, text, text, date, text, text, timestamptz);
drop function public.update_deployment_details(uuid, uuid, text, text, date, text, text, timestamptz);

-- An unguessable placeholder: nobody knows its preimage, so no driver session
-- exists until open_driver_session re-keys the payment after a plate match.
create or replace function clampease_private.unusable_session_hash()
returns text
language sql
volatile
set search_path = ''
as $function$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.gen_random_uuid()::text || pg_catalog.clock_timestamp()::text, 'UTF8')), 'hex')
$function$;
revoke all on function clampease_private.unusable_session_hash() from public, anon, authenticated, service_role;

create or replace function public.deploy_clamp(
  p_clamp_id uuid, p_fine_type_id uuid, p_registration text, p_vehicle_details text, p_deployment_date date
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
     or p_deployment_date is null then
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
  values (p_clamp_id, v_vehicle_id, v_ref, clampease_private.unusable_session_hash(), '', v_fine.amount_rm, pg_catalog.now() + interval '14 days');

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, p_clamp_id, 'CLAMP_DEPLOYED',
    pg_catalog.format('Deployed %s on %s for %s (RM %s). Status remains Available until physical LOCK is recorded.',
      v_clamp.clamp_code, v_registration, v_fine.code, pg_catalog.to_char(v_fine.amount_rm, 'FM999990.00')));
  return p_clamp_id;
end;
$function$;

create or replace function public.update_deployment_details(
  p_clamp_id uuid, p_fine_type_id uuid, p_registration text, p_vehicle_details text, p_deployment_date date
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

  select c.status, c.clamp_code into v_status, v_code from public.clamps as c where c.id = p_clamp_id for update;
  if not found then raise exception 'Clamp record was not found' using errcode = 'P0002'; end if;
  select vr.* into v_vehicle from public.vehicle_records as vr where vr.clamp_id = p_clamp_id order by vr.created_at desc limit 1 for update;
  if not found then raise exception 'Vehicle deployment record was not found' using errcode = 'P0002'; end if;
  select p.* into v_payment from public.payments as p where p.clamp_id = p_clamp_id and p.vehicle_record_id = v_vehicle.id for update;
  if not found then raise exception 'Payment record was not found' using errcode = 'P0002'; end if;
  if v_payment.payment_status not in ('PENDING', 'FAILED') or v_status in ('PAID_AWAITING_REMOVAL', 'RELEASED') then
    raise exception 'This deployment can no longer be edited' using errcode = '23514';
  end if;

  if v_vehicle.fine_type_id is not distinct from p_fine_type_id then
    v_description := v_vehicle.fine_description;
    v_amount := v_vehicle.fine_amount;
  else
    select f.* into v_fine from public.fine_types as f where f.id = p_fine_type_id and f.active;
    if not found then raise exception 'Fine type is not available' using errcode = '22023'; end if;
    v_description := v_fine.description;
    v_amount := v_fine.amount_rm;
  end if;

  v_plate_changed := v_vehicle.vehicle_registration_normalized is distinct from v_normalized;

  update public.vehicle_records
  set vehicle_registration = v_registration, vehicle_registration_normalized = v_normalized,
      vehicle_details = p_vehicle_details, fine_description = v_description, fine_amount = v_amount,
      deployment_date = p_deployment_date, fine_type_id = p_fine_type_id
  where id = v_vehicle.id;

  -- A corrected plate ends any driver session opened with the old plate.
  update public.payments set
    amount = v_amount,
    session_token_hash = case when v_plate_changed then clampease_private.unusable_session_hash() else session_token_hash end,
    token_ciphertext = case when v_plate_changed then '' else token_ciphertext end,
    driver_verified_registration_hash = case when v_plate_changed then null else driver_verified_registration_hash end,
    driver_verified_at = case when v_plate_changed then null else driver_verified_at end
  where id = v_payment.id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, p_clamp_id, 'DEPLOYMENT_UPDATED',
    pg_catalog.format('Updated the unpaid deployment for %s.%s', v_code,
      case when v_plate_changed then ' Registration changed; any open driver session was ended.' else '' end));
end;
$function$;

-- Driver entry point ----------------------------------------------------------------

create or replace function public.open_driver_session(
  p_clamp_token text, p_clamp_code text, p_registration text, p_client_keys text[], p_session_token_hash text
) returns table (outcome text, payment_id uuid)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_window constant interval := interval '15 minutes';
  v_key text;
  v_row clampease_private.driver_attempt_limits%rowtype;
  v_locked boolean := false;
  v_clamp_id uuid;
  v_status text;
  v_vehicle public.vehicle_records%rowtype;
  v_payment public.payments%rowtype;
  v_normalized text := pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_registration, ''), '[^A-Za-z0-9]', '', 'g'));
  v_matched boolean := false;
  v_threshold integer;
  v_level integer;
begin
  if p_client_keys is null or pg_catalog.cardinality(p_client_keys) not between 1 and 2
     or exists (select 1 from pg_catalog.unnest(p_client_keys) as k(key) where k.key is null or k.key !~ '^[ci]:[0-9a-f]{64}$')
     or not exists (select 1 from pg_catalog.unnest(p_client_keys) as k(key) where k.key like 'c:%')
     or p_session_token_hash is null or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Driver request is invalid' using errcode = '22023';
  end if;

  -- Load (or create) each client's limit row, decaying escalation after a quiet day.
  foreach v_key in array p_client_keys loop
    insert into clampease_private.driver_attempt_limits (client_key) values (v_key) on conflict (client_key) do nothing;
    select l.* into v_row from clampease_private.driver_attempt_limits as l where l.client_key = v_key for update;
    if v_row.last_failed_at is not null and v_row.last_failed_at < pg_catalog.now() - interval '24 hours' then
      update clampease_private.driver_attempt_limits
      set failed_attempts = 0, window_started_at = null, locked_until = null, lock_level = 0
      where client_key = v_key;
    elsif v_row.locked_until is not null and v_row.locked_until > pg_catalog.now() then
      v_locked := true;
    elsif v_row.locked_until is not null then
      -- Elapsed lock: clear it but keep the escalation level for the next one.
      update clampease_private.driver_attempt_limits
      set locked_until = null, failed_attempts = 0, window_started_at = pg_catalog.now()
      where client_key = v_key;
    elsif v_row.window_started_at is null or v_row.window_started_at + v_window <= pg_catalog.now() then
      update clampease_private.driver_attempt_limits
      set failed_attempts = 0, window_started_at = pg_catalog.now()
      where client_key = v_key;
    end if;
  end loop;

  if v_locked then
    return query select 'LOCKED'::text, null::uuid;
    return;
  end if;

  -- Resolve the clamp from its fixed QR token, or from the typed Clamp ID.
  if p_clamp_token is not null and p_clamp_token ~ '^[A-Za-z0-9_-]{43}$' then
    select c.id, c.status into v_clamp_id, v_status from public.clamps as c
    where c.qr_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_clamp_token, 'UTF8')), 'hex')
    for update;
  elsif p_clamp_token is null and p_clamp_code is not null and pg_catalog.length(p_clamp_code) <= 40 then
    select c.id, c.status into v_clamp_id, v_status from public.clamps as c
    where c.clamp_code = pg_catalog.upper(pg_catalog.btrim(p_clamp_code))
    for update;
  end if;

  -- Only the CURRENT deployment of a LOCKED / PAID_AWAITING_REMOVAL clamp can match.
  if v_clamp_id is not null and v_status in ('LOCKED', 'PAID_AWAITING_REMOVAL')
     and v_normalized ~ '^[A-Z0-9]{2,12}$' then
    select vr.* into v_vehicle from public.vehicle_records as vr
    where vr.clamp_id = v_clamp_id order by vr.created_at desc limit 1;
    if found and v_vehicle.vehicle_registration_normalized = v_normalized then
      select p.* into v_payment from public.payments as p
      where p.clamp_id = v_clamp_id and p.vehicle_record_id = v_vehicle.id for update;
      v_matched := found;
    end if;
  end if;

  if not v_matched then
    foreach v_key in array p_client_keys loop
      v_threshold := case when v_key like 'c:%' then 5 else 20 end;
      select l.* into v_row from clampease_private.driver_attempt_limits as l where l.client_key = v_key;
      if v_row.failed_attempts + 1 >= v_threshold then
        v_level := least(v_row.lock_level + 1, 8);
        update clampease_private.driver_attempt_limits
        set failed_attempts = 0, lock_level = v_level, last_failed_at = pg_catalog.now(),
            locked_until = pg_catalog.now() + clampease_private.driver_lockout_interval(v_level),
            window_started_at = pg_catalog.now()
        where client_key = v_key;
        v_locked := true;
      else
        update clampease_private.driver_attempt_limits
        set failed_attempts = failed_attempts + 1, last_failed_at = pg_catalog.now()
        where client_key = v_key;
      end if;
    end loop;
    if v_locked then
      insert into public.activity_logs (user_id, clamp_id, action, description)
      values (null, null, 'VERIFICATION_LOCKED', 'A driver client was locked out after repeated incorrect plate attempts.');
      return query select 'LOCKED'::text, null::uuid;
    else
      return query select 'NO_MATCH'::text, null::uuid;
    end if;
    return;
  end if;

  -- Match: clear this browser's failures (a shared IP keeps its own count).
  update clampease_private.driver_attempt_limits
  set failed_attempts = 0, locked_until = null, lock_level = 0, window_started_at = null
  where client_key = any (p_client_keys) and client_key like 'c:%';

  if v_payment.payment_status in ('PENDING', 'FAILED') and v_payment.expires_at <= pg_catalog.now() then
    update public.payments set payment_status = 'EXPIRED' where id = v_payment.id;
    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (null, v_clamp_id, 'PAYMENT_EXPIRED', pg_catalog.format('Payment session %s expired before payment.', v_payment.payment_reference));
  end if;

  -- Re-key the session: only this browser holds the new token.
  update public.payments
  set session_token_hash = p_session_token_hash,
      token_ciphertext = '',
      driver_verified_registration_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_normalized, 'UTF8')), 'hex'),
      driver_verified_at = pg_catalog.now()
  where id = v_payment.id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, v_clamp_id, 'DRIVER_VERIFIED', pg_catalog.format('Vehicle registration was verified for %s.', v_payment.payment_reference));

  return query select 'MATCH'::text, v_payment.id;
end;
$function$;

-- A previous deployment's session must not reveal what the clamp is doing now.
create or replace function public.driver_session_context(p_session_token text, p_vehicle_registration text)
returns table(payment_id uuid, payment_reference text, clamp_code text, vehicle_registration text, vehicle_details text,
  fine_description text, fine_amount numeric, deployment_date date, payment_status text, clamp_status text,
  paid_at timestamptz, simulated boolean, expires_at timestamptz, officer_name text)
language sql stable security definer set search_path = '' as $function$
  select p.id, p.payment_reference, c.clamp_code, vr.vehicle_registration, vr.vehicle_details, vr.fine_description,
    p.amount, vr.deployment_date, p.payment_status,
    case when vr.id = (select latest.id from public.vehicle_records as latest where latest.clamp_id = c.id order by latest.created_at desc limit 1)
      then c.status else 'RELEASED' end,
    p.paid_at, p.simulated, p.expires_at, pr.full_name
  from public.payments p join public.clamps c on c.id = p.clamp_id
  join public.vehicle_records vr on vr.id = p.vehicle_record_id left join public.profiles pr on pr.id = vr.officer_id
  where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.session_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token, 'UTF8')), 'hex')
    and pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_vehicle_registration, ''), '[^A-Za-z0-9]', '', 'g')) = vr.vehicle_registration_normalized
    and p.driver_verified_registration_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(vr.vehicle_registration_normalized, 'UTF8')), 'hex')
    and p.driver_verified_at >= pg_catalog.now() - interval '20 minutes'
    and (p.expires_at > pg_catalog.now() or p.payment_status = 'PAID')
$function$;

comment on function public.register_clamp(text, text, text, text) is 'SECURITY DEFINER, ADMIN only. Adds a clamp with its fixed driver QR token hash. Audited.';
comment on function public.rotate_clamp_qr(uuid, text, text) is 'SECURITY DEFINER, ADMIN only. Issues or rotates a clamp QR; the previous token stops working immediately. Audited.';
comment on function public.admin_clamp_qr_ciphertext(uuid) is 'SECURITY DEFINER, ADMIN only. Returns the encrypted clamp QR token for reprinting.';
comment on function public.deploy_clamp(uuid, uuid, text, text, date) is
  'SECURITY DEFINER, OFFICER only. Deploys an AVAILABLE clamp; fine from fine_types, officer = auth.uid(); no driver token is issued (Migration 017). Audited.';
comment on function public.update_deployment_details(uuid, uuid, text, text, date) is
  'SECURITY DEFINER, OFFICER only. Edits an unpaid deployment; a changed plate ends any open driver session. Audited.';
comment on function public.open_driver_session(text, text, text, text[], text) is
  'Driver boundary: clamp QR token or Clamp ID plus plate. Matches only the current deployment of a LOCKED/PAID_AWAITING_REMOVAL clamp; otherwise NO_MATCH. Failed attempts are limited per client key, never per clamp.';
comment on function public.driver_session_context(text, text) is
  'Driver details for a recently verified session; a superseded deployment reports clamp_status RELEASED and never the clamp''s current state.';

revoke all on function public.register_clamp(text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.rotate_clamp_qr(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_clamp_qr_ciphertext(uuid) from public, anon, authenticated, service_role;
revoke all on function public.deploy_clamp(uuid, uuid, text, text, date) from public, anon, authenticated, service_role;
revoke all on function public.update_deployment_details(uuid, uuid, text, text, date) from public, anon, authenticated, service_role;
revoke all on function public.open_driver_session(text, text, text, text[], text) from public, anon, authenticated, service_role;
revoke all on function public.driver_session_context(text, text) from public, anon, authenticated, service_role;
grant execute on function public.register_clamp(text, text, text, text) to authenticated;
grant execute on function public.rotate_clamp_qr(uuid, text, text) to authenticated;
grant execute on function public.admin_clamp_qr_ciphertext(uuid) to authenticated;
grant execute on function public.deploy_clamp(uuid, uuid, text, text, date) to authenticated;
grant execute on function public.update_deployment_details(uuid, uuid, text, text, date) to authenticated;
grant execute on function public.open_driver_session(text, text, text, text[], text) to anon, authenticated;
grant execute on function public.driver_session_context(text, text) to anon, authenticated;

commit;
