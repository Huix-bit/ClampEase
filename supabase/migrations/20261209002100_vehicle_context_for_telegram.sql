-- Migration 021: structured vehicle details on deployments, carried into device
-- notifications (Telegram).
--
-- Data flow, read live from the database on every device event (no import step):
--   ESP32 device_id -> clamps row -> clamp id -> current deployment
--   (clampease_private.current_deployment_summary) -> ingest_device_event
--   result "notify.deployment" -> the Next.js server -> Telegram.
--
-- * public.vehicle_records gains parking_no, vehicle_brand, vehicle_model and
--   vehicle_colour. All nullable: existing deployments keep every value they had
--   (vehicle_details, fine_description, fine_amount, ... are untouched).
-- * current_deployment_summary returns the four new keys in addition to every key
--   it returned before. ingest_device_event (Migration 018) already embeds that
--   summary unchanged as notify.deployment, so it is not redefined here.
-- * deploy_clamp and update_deployment_details (Migration 017) take four new
--   trailing parameters with DEFAULT NULL, so existing five-argument calls still
--   resolve. For update_deployment_details a NULL parameter keeps the stored value
--   and an empty string clears it. Over-long values or control characters in
--   the new parameters raise 'Deployment details are invalid' (22023). Bodies,
--   SECURITY DEFINER, empty search_path, OFFICER-only check, comments and grants
--   are otherwise as in Migration 017.
-- * Ends with NOTIFY pgrst so PostgREST reloads its schema cache on commit.
--
-- Migrations 018, 019 and 020 are not modified. Applied once through normal
-- migration tracking.

begin;

-- Columns ----------------------------------------------------------------------------

alter table public.vehicle_records
  add column parking_no text
    constraint vehicle_records_parking_no_check
    check (parking_no is null or (pg_catalog.char_length(parking_no) between 1 and 20 and parking_no !~ '[[:cntrl:]]')),
  add column vehicle_brand text
    constraint vehicle_records_vehicle_brand_check
    check (vehicle_brand is null or (pg_catalog.char_length(vehicle_brand) between 1 and 40 and vehicle_brand !~ '[[:cntrl:]]')),
  add column vehicle_model text
    constraint vehicle_records_vehicle_model_check
    check (vehicle_model is null or (pg_catalog.char_length(vehicle_model) between 1 and 60 and vehicle_model !~ '[[:cntrl:]]')),
  add column vehicle_colour text
    constraint vehicle_records_vehicle_colour_check
    check (vehicle_colour is null or (pg_catalog.char_length(vehicle_colour) between 1 and 30 and vehicle_colour !~ '[[:cntrl:]]'));

-- Same visibility as the rest of the row (staff-only RLS policy is unchanged).
grant select (parking_no, vehicle_brand, vehicle_model, vehicle_colour) on table public.vehicle_records to authenticated;

comment on column public.vehicle_records.parking_no is 'Parking bay / lot number where the vehicle was clamped (Migration 021). Null for older deployments.';
comment on column public.vehicle_records.vehicle_brand is 'Vehicle make, e.g. Perodua (Migration 021). Null for older deployments.';
comment on column public.vehicle_records.vehicle_model is 'Vehicle model, e.g. Myvi (Migration 021). Null for older deployments.';
comment on column public.vehicle_records.vehicle_colour is 'Vehicle colour (Migration 021). Null for older deployments.';

-- Current deployment of a clamp, for notifications (replaces Migration 018) ----------

create or replace function clampease_private.current_deployment_summary(p_clamp_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $function$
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
  from public.vehicle_records as vr
  join public.payments as p on p.vehicle_record_id = vr.id
  join public.clamps as c on c.id = vr.clamp_id
  where vr.clamp_id = p_clamp_id
    and c.status in ('AVAILABLE', 'LOCKED', 'PAID_AWAITING_REMOVAL')
    and p.payment_status in ('PENDING', 'FAILED', 'PAID')
  order by vr.created_at desc
  limit 1
$function$;
revoke all on function clampease_private.current_deployment_summary(uuid) from public, anon, authenticated, service_role;

-- Deployment RPCs (replace Migration 017's five-argument versions) -------------------

drop function public.deploy_clamp(uuid, uuid, text, text, date);
drop function public.update_deployment_details(uuid, uuid, text, text, date);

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
  'SECURITY DEFINER, OFFICER only. Deploys an AVAILABLE clamp; fine from fine_types, officer = auth.uid(); no driver token is issued (Migration 017). Optional parking no., brand, model and colour (Migration 021). Audited.';
comment on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, text, text) is
  'SECURITY DEFINER, OFFICER only. Edits an unpaid deployment; a changed plate ends any open driver session. Parking no., brand, model and colour: NULL keeps, empty string clears (Migration 021). Audited.';

revoke all on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.deploy_clamp(uuid, uuid, text, text, date, text, text, text, text) to authenticated;
grant execute on function public.update_deployment_details(uuid, uuid, text, text, date, text, text, text, text) to authenticated;

-- PostgREST must forget the dropped five-argument RPCs and learn the new ones.
-- NOTIFY is transactional: it is delivered only when this transaction commits
-- (never on rollback) and does not end the transaction.
notify pgrst, 'reload schema';

commit;
