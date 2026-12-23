-- Migration 024: future deployment dates, Parking No. for the verified driver, and
-- the driver's "Seek for Help".
--
-- Requires Migration 021 (vehicle_records.parking_no and the nine-argument
-- deployment RPCs) and Migration 023 (current_deployment_summary).
--
-- * deploy_clamp and update_deployment_details: same nine-argument signature,
--   bodies, SECURITY DEFINER, empty search_path, OFFICER-only check and grants as
--   Migration 021, plus one check: a deployment date after today in
--   Asia/Kuala_Lumpur raises 'The deployment date cannot be in the future' (22023).
--   CREATE OR REPLACE, so nothing is dropped.
-- * driver_session_context also returns parking_no. It still answers only for a
--   recently plate-verified session, so Parking No. is never shown before the
--   driver has matched the plate. The return type changes, so the function is
--   dropped and created again in this transaction with the same grants.
-- * request_driver_assistance (new, anon): the driver's "Seek for Help". The clamp
--   comes from its fixed QR token (someone at the clamp) or from a plate-verified
--   session, never from a typed Clamp ID, and must hold a live deployment (or be
--   LOCKED with an expired unpaid fine: the vehicle is still clamped).
--   Every call counts against the caller's client keys (3 per browser and 10 per IP
--   in 15 minutes). While an OPEN request for the clamp is under 10 minutes old (or
--   any request under 60 seconds), it returns DEDUPED without a new request. On
--   ACCEPTED it records an assistance_requests row and an ASSIST_REQUESTED log and
--   returns the same "notify" object as ingest_device_event's ASSIST, which the
--   Next.js server turns into the officer Telegram message. The driver is shown
--   only a status message.
-- * Ends with NOTIFY pgrst so PostgREST reloads its schema cache on commit.
--
-- Migrations 001-023 are not modified. Applied once through normal migration tracking.

begin;

-- Deployment RPCs (replace Migration 021's bodies; same signature) --------------------

create or replace function public.deploy_clamp(
  p_clamp_id uuid, p_fine_type_id uuid, p_registration text, p_vehicle_details text, p_deployment_date date,
  p_parking_no text default null, p_vehicle_brand text default null,
  p_vehicle_model text default null, p_vehicle_colour text default null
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
  v_parking_no text := pg_catalog.upper(nullif(pg_catalog.btrim(p_parking_no), ''));
  v_brand text := nullif(pg_catalog.btrim(p_vehicle_brand), '');
  v_model text := nullif(pg_catalog.btrim(p_vehicle_model), '');
  v_colour text := nullif(pg_catalog.btrim(p_vehicle_colour), '');
begin
  if not exists (select 1 from public.profiles as p where p.id = v_actor and p.role = 'OFFICER') then
    raise exception 'Officer profile is missing, inactive, or not provisioned' using errcode = '23503';
  end if;

  v_normalized := pg_catalog.upper(pg_catalog.regexp_replace(v_registration, '[^A-Za-z0-9]', '', 'g'));
  if pg_catalog.length(v_registration) not between 2 and 20 or v_normalized !~ '^[A-Z0-9]{2,12}$'
     or p_vehicle_details is null or pg_catalog.length(p_vehicle_details) > 240
     or p_deployment_date is null
     or pg_catalog.length(v_parking_no) > 20 or pg_catalog.length(v_brand) > 40
     or pg_catalog.length(v_model) > 60 or pg_catalog.length(v_colour) > 30
     -- Same rule as the column CHECKs, reported here as 22023. NULL never matches.
     or p_parking_no ~ '[[:cntrl:]]' or p_vehicle_brand ~ '[[:cntrl:]]'
     or p_vehicle_model ~ '[[:cntrl:]]' or p_vehicle_colour ~ '[[:cntrl:]]' then
    raise exception 'Deployment details are invalid' using errcode = '22023';
  end if;
  -- Migration 024: no deployment date after today in Kuala Lumpur.
  if p_deployment_date > (pg_catalog.now() at time zone 'Asia/Kuala_Lumpur')::date then
    raise exception 'The deployment date cannot be in the future' using errcode = '22023';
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
    vehicle_details, fine_description, fine_amount, deployment_date, officer_id, fine_type_id,
    parking_no, vehicle_brand, vehicle_model, vehicle_colour)
  values (p_clamp_id, v_registration, v_normalized, p_vehicle_details, v_fine.description,
    v_fine.amount_rm, p_deployment_date, v_actor, v_fine.id,
    v_parking_no, v_brand, v_model, v_colour)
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
  p_clamp_id uuid, p_fine_type_id uuid, p_registration text, p_vehicle_details text, p_deployment_date date,
  p_parking_no text default null, p_vehicle_brand text default null,
  p_vehicle_model text default null, p_vehicle_colour text default null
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
  v_parking_no text;
  v_brand text;
  v_model text;
  v_colour text;
begin
  v_normalized := pg_catalog.upper(pg_catalog.regexp_replace(v_registration, '[^A-Za-z0-9]', '', 'g'));
  if pg_catalog.length(v_registration) not between 2 and 20 or v_normalized !~ '^[A-Z0-9]{2,12}$'
     or p_vehicle_details is null or pg_catalog.length(p_vehicle_details) > 240
     or p_deployment_date is null or p_fine_type_id is null
     or pg_catalog.length(pg_catalog.btrim(p_parking_no)) > 20 or pg_catalog.length(pg_catalog.btrim(p_vehicle_brand)) > 40
     or pg_catalog.length(pg_catalog.btrim(p_vehicle_model)) > 60 or pg_catalog.length(pg_catalog.btrim(p_vehicle_colour)) > 30
     -- Same rule as the column CHECKs, reported here as 22023. NULL (keep) never matches.
     or p_parking_no ~ '[[:cntrl:]]' or p_vehicle_brand ~ '[[:cntrl:]]'
     or p_vehicle_model ~ '[[:cntrl:]]' or p_vehicle_colour ~ '[[:cntrl:]]' then
    raise exception 'Deployment details are invalid' using errcode = '22023';
  end if;
  -- Migration 024: no deployment date after today in Kuala Lumpur.
  if p_deployment_date > (pg_catalog.now() at time zone 'Asia/Kuala_Lumpur')::date then
    raise exception 'The deployment date cannot be in the future' using errcode = '22023';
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

  -- NULL keeps the stored value (callers that predate Migration 021); '' clears it.
  v_parking_no := case when p_parking_no is null then v_vehicle.parking_no else pg_catalog.upper(nullif(pg_catalog.btrim(p_parking_no), '')) end;
  v_brand := case when p_vehicle_brand is null then v_vehicle.vehicle_brand else nullif(pg_catalog.btrim(p_vehicle_brand), '') end;
  v_model := case when p_vehicle_model is null then v_vehicle.vehicle_model else nullif(pg_catalog.btrim(p_vehicle_model), '') end;
  v_colour := case when p_vehicle_colour is null then v_vehicle.vehicle_colour else nullif(pg_catalog.btrim(p_vehicle_colour), '') end;

  v_plate_changed := v_vehicle.vehicle_registration_normalized is distinct from v_normalized;

  update public.vehicle_records
  set vehicle_registration = v_registration, vehicle_registration_normalized = v_normalized,
      vehicle_details = p_vehicle_details, fine_description = v_description, fine_amount = v_amount,
      deployment_date = p_deployment_date, fine_type_id = p_fine_type_id,
      parking_no = v_parking_no, vehicle_brand = v_brand, vehicle_model = v_model, vehicle_colour = v_colour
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

comment on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, text, text) is
  'SECURITY DEFINER, OFFICER only. Deploys an AVAILABLE clamp; fine from fine_types, officer = auth.uid(); no driver token is issued (Migration 017). Optional parking no., brand, model and colour (Migration 021). Rejects a deployment date after today in Kuala Lumpur (Migration 024). Audited.';
comment on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, text, text) is
  'SECURITY DEFINER, OFFICER only. Edits an unpaid deployment; a changed plate ends any open driver session. Parking no., brand, model and colour: NULL keeps, empty string clears (Migration 021). Rejects a deployment date after today in Kuala Lumpur (Migration 024). Audited.';

revoke all on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, text, text) to authenticated;
grant execute on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, text, text) to authenticated;

-- Driver session context with Parking No. (replaces Migration 017) --------------------

drop function public.driver_session_context(text, text);

create function public.driver_session_context(p_session_token text, p_vehicle_registration text)
returns table(payment_id uuid, payment_reference text, clamp_code text, vehicle_registration text, vehicle_details text,
  fine_description text, fine_amount numeric, deployment_date date, payment_status text, clamp_status text,
  paid_at timestamptz, simulated boolean, expires_at timestamptz, officer_name text, parking_no text)
language sql stable security definer set search_path = '' as $function$
  select p.id, p.payment_reference, c.clamp_code, vr.vehicle_registration, vr.vehicle_details, vr.fine_description,
    p.amount, vr.deployment_date, p.payment_status,
    case when vr.id = (select latest.id from public.vehicle_records as latest where latest.clamp_id = c.id order by latest.created_at desc limit 1)
      then c.status else 'RELEASED' end,
    p.paid_at, p.simulated, p.expires_at, pr.full_name, vr.parking_no
  from public.payments p join public.clamps c on c.id = p.clamp_id
  join public.vehicle_records vr on vr.id = p.vehicle_record_id left join public.profiles pr on pr.id = vr.officer_id
  where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.session_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token, 'UTF8')), 'hex')
    and pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_vehicle_registration, ''), '[^A-Za-z0-9]', '', 'g')) = vr.vehicle_registration_normalized
    and p.driver_verified_registration_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(vr.vehicle_registration_normalized, 'UTF8')), 'hex')
    and p.driver_verified_at >= pg_catalog.now() - interval '20 minutes'
    and (p.expires_at > pg_catalog.now() or p.payment_status = 'PAID')
$function$;

comment on function public.driver_session_context(text, text) is
  'Driver details for a recently verified session; a superseded deployment reports clamp_status RELEASED and never the clamp''s current state. Includes parking_no (Migration 024).';
revoke all on function public.driver_session_context(text, text) from public, anon, authenticated, service_role;
grant execute on function public.driver_session_context(text, text) to anon, authenticated;

-- Driver "Seek for Help" ----------------------------------------------------------------

create table clampease_private.driver_assistance_limits (
  client_key text primary key check (client_key ~ '^[ci]:[0-9a-f]{64}$'),
  window_started_at timestamptz not null default now(),
  requests integer not null default 0 check (requests >= 0)
);
alter table clampease_private.driver_assistance_limits enable row level security;
revoke all on table clampease_private.driver_assistance_limits from public, anon, authenticated, service_role;

create or replace function public.request_driver_assistance(
  p_clamp_token text, p_session_token text, p_vehicle_registration text, p_client_keys text[]
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_window constant interval := interval '15 minutes';
  v_key text;
  v_requests integer;
  v_limited boolean := false;
  v_token text := coalesce(p_clamp_token, p_session_token);
  v_clamp_id uuid;
  v_clamp public.clamps%rowtype;
  v_deployment jsonb;
  v_request_id uuid;
begin
  if p_client_keys is null or pg_catalog.cardinality(p_client_keys) not between 1 and 2
     or exists (select 1 from pg_catalog.unnest(p_client_keys) as k(key) where k.key is null or k.key !~ '^[ci]:[0-9a-f]{64}$')
     or not exists (select 1 from pg_catalog.unnest(p_client_keys) as k(key) where k.key like 'c:%')
     or (p_clamp_token is null) = (p_session_token is null)
     or v_token !~ '^[A-Za-z0-9_-]{43}$' then
    return '{"status":"INVALID"}'::jsonb;
  end if;

  -- Every call counts, whatever its outcome: 3 per browser and 10 per IP in 15 minutes.
  -- Returning (not raising) keeps the counts when the caller is limited.
  foreach v_key in array p_client_keys loop
    insert into clampease_private.driver_assistance_limits as l (client_key, window_started_at, requests)
    values (v_key, pg_catalog.now(), 1)
    on conflict (client_key) do update
      set requests = case when l.window_started_at + v_window <= pg_catalog.now() then 1 else l.requests + 1 end,
          window_started_at = case when l.window_started_at + v_window <= pg_catalog.now() then pg_catalog.now() else l.window_started_at end
    returning l.requests into v_requests;
    -- Parenthesised: PL/pgSQL ends an IF condition at the first THEN outside parentheses.
    if v_requests > (case when v_key like 'c:%' then 3 else 10 end) then
      v_limited := true;
    end if;
  end loop;
  if v_limited then
    return '{"status":"RATE_LIMITED"}'::jsonb;
  end if;

  if p_clamp_token is not null then
    select c.id into v_clamp_id from public.clamps as c
    where c.qr_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_clamp_token, 'UTF8')), 'hex');
  else
    -- Same rule as driver_session_context: a recently plate-verified session of the
    -- clamp's CURRENT deployment only.
    select vr.clamp_id into v_clamp_id
    from public.payments as p join public.vehicle_records as vr on vr.id = p.vehicle_record_id
    where p.session_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token, 'UTF8')), 'hex')
      and pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_vehicle_registration, ''), '[^A-Za-z0-9]', '', 'g')) = vr.vehicle_registration_normalized
      and p.driver_verified_registration_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(vr.vehicle_registration_normalized, 'UTF8')), 'hex')
      and p.driver_verified_at >= pg_catalog.now() - interval '20 minutes'
      and vr.id = (select latest.id from public.vehicle_records as latest where latest.clamp_id = vr.clamp_id order by latest.created_at desc limit 1);
  end if;

  if v_clamp_id is not null then
    -- Serialises concurrent requests for one clamp before the repeat check.
    select c.* into v_clamp from public.clamps as c where c.id = v_clamp_id for update;
    v_deployment := clampease_private.current_deployment_summary(v_clamp_id);
    -- A LOCKED clamp whose unpaid fine expired still holds the vehicle, and its driver
    -- can no longer pay online: same summary keys, from the newest deployment.
    if v_deployment is null and v_clamp.status = 'LOCKED' then
      select pg_catalog.jsonb_build_object(
        'vehicle_record_id', vr.id,
        'plate', vr.vehicle_registration,
        'vehicle_details', vr.vehicle_details,
        'fine_description', vr.fine_description,
        'fine_amount', p.amount,
        'payment_status', p.payment_status,
        'parking_no', vr.parking_no,
        'vehicle_brand', vr.vehicle_brand,
        'vehicle_model', vr.vehicle_model,
        'vehicle_colour', vr.vehicle_colour)
      into v_deployment
      from public.vehicle_records as vr
      join public.payments as p on p.vehicle_record_id = vr.id
      where vr.clamp_id = v_clamp_id
      order by vr.created_at desc
      limit 1;
    end if;
  end if;
  if v_deployment is null then
    return '{"status":"UNAVAILABLE"}'::jsonb;
  end if;

  if exists (select 1 from public.assistance_requests as a where a.clamp_id = v_clamp.id
             and ((a.status = 'OPEN' and a.requested_at > pg_catalog.now() - interval '10 minutes')
                  or a.requested_at > pg_catalog.now() - interval '60 seconds')) then
    return '{"status":"DEDUPED"}'::jsonb;
  end if;

  insert into public.assistance_requests (clamp_id, vehicle_record_id)
  values (v_clamp.id, (v_deployment ->> 'vehicle_record_id')::uuid)
  returning id into v_request_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, v_clamp.id, 'ASSIST_REQUESTED', pg_catalog.format('Driver requested help from the payment page for %s.', v_clamp.clamp_code));

  return pg_catalog.jsonb_build_object(
    'status', 'ACCEPTED',
    'notify', pg_catalog.jsonb_build_object(
      'kind', 'ASSIST',
      'assistance_request_id', v_request_id,
      'clamp_code', v_clamp.clamp_code,
      'clamp_status', v_clamp.status,
      'deployment', v_deployment,
      'occurred_at', pg_catalog.now(),
      'telegram_enabled', coalesce((select s.telegram_notifications_enabled from public.system_settings as s where s.id = 1), false)));
end;
$function$;

comment on function public.request_driver_assistance(text, text, text, text[]) is
  'Driver boundary (anon). Seek for Help from a clamp QR token or a plate-verified session of the current deployment. Limited per client key; repeats while an OPEN request is recent are DEDUPED. Never changes clamp status.';
revoke all on function public.request_driver_assistance(text, text, text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.request_driver_assistance(text, text, text, text[]) to anon, authenticated;

-- PostgREST must learn the new RPC and driver_session_context's new column.
-- NOTIFY is transactional: it is delivered only when this transaction commits.
notify pgrst, 'reload schema';

commit;
