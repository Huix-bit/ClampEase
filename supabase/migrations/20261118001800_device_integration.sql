-- Migration 018: ESP32 device integration (flowchart stages 1–7 and 9).
--
-- * ADMIN issues/rotates a per-device secret (rotate_device_secret). It is
--   returned exactly once, stored only encrypted (pgcrypto, key in a private
--   table no client role can read) and audited. No client can read it back.
-- * Devices POST signed events to /api/device/event; the route passes the raw
--   body and X-Signature to ingest_device_event, which verifies
--   HMAC-SHA256(secret, raw body), a timestamp within 5 minutes and a fresh nonce
--   before doing anything. Unknown device and bad signature get the same answer.
--   The route uses the public anon key; no service-role key is involved.
-- * Events: BOOT, HEARTBEAT (last_seen / rssi / uptime), LOCK (device-confirmed
--   lock on the current deployment; officer confirmation unchanged), UNLOCK
--   (UNAUTHORISED_UNLOCK alert unless the clamp is PAID_AWAITING_REMOVAL; never
--   releases), TAMPER_VIBRATION (tamper_alerts, one per 60 s per device) and
--   ASSIST (new assistance_requests table, one per 60 s per device).
-- * For alert-worthy events the result carries the current deployment details
--   and the Telegram setting so the server can send one notification.
--
-- Residual risk: the encryption key lives in the same database as the
-- ciphertext. This protects the secret from client roles, logs and column-level
-- exports, not from a database superuser.

begin;

-- pgcrypto must live in the "extensions" schema (Supabase default); every call
-- below is schema-qualified because the functions run with an empty search_path.
create extension if not exists pgcrypto with schema extensions;
do $check$
begin
  if (select n.nspname from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid = e.extnamespace
      where e.extname = 'pgcrypto') <> 'extensions' then
    raise exception 'pgcrypto must be installed in the extensions schema for Migration 018';
  end if;
end;
$check$;

-- Device state on clamps (readable by staff; no secrets here) ------------------

alter table public.clamps
  add column last_seen_at timestamptz,
  add column device_booted_at timestamptz,
  add column device_rssi integer check (device_rssi is null or device_rssi between -150 and 0),
  add column device_uptime_s bigint check (device_uptime_s is null or device_uptime_s >= 0),
  add column device_lock_state text check (device_lock_state is null or device_lock_state in ('LOCKED', 'UNLOCKED')),
  add column device_lock_changed_at timestamptz,
  add column device_secret_set_at timestamptz;

grant select (last_seen_at, device_booted_at, device_rssi, device_uptime_s, device_lock_state, device_lock_changed_at, device_secret_set_at)
  on table public.clamps to authenticated;

alter table public.vehicle_records add column device_locked_at timestamptz;
grant select (device_locked_at) on table public.vehicle_records to authenticated;
comment on column public.vehicle_records.device_locked_at is
  'When the clamp''s device reported LOCK during this deployment (Migration 018). Officer confirmation (clamps.status) is unchanged.';

alter table public.tamper_alerts drop constraint if exists tamper_alerts_alert_type_check;
alter table public.tamper_alerts add constraint tamper_alerts_alert_type_check
  check (alert_type in ('VIBRATION_DETECTED', 'SUSPECTED_VANDALISM', 'TAMPER_WIRE_DISCONNECTED', 'UNAUTHORISED_UNLOCK'));

-- Assistance requests (stage 9) ------------------------------------------------

create table public.assistance_requests (
  id uuid primary key default gen_random_uuid(),
  clamp_id uuid not null references public.clamps (id) on delete restrict,
  vehicle_record_id uuid references public.vehicle_records (id) on delete set null,
  status text not null default 'OPEN' check (status in ('OPEN', 'ACKNOWLEDGED')),
  requested_at timestamptz not null default now(),
  acknowledged_by uuid references public.profiles (id) on delete set null,
  acknowledged_at timestamptz,
  check (status <> 'ACKNOWLEDGED' or acknowledged_at is not null)
);
create index assistance_requests_status_idx on public.assistance_requests (status, requested_at desc);
alter table public.assistance_requests enable row level security;
revoke all on table public.assistance_requests from public, anon, authenticated, service_role;
grant select on table public.assistance_requests to authenticated;
create policy assistance_requests_staff_select on public.assistance_requests
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

-- Private device credentials, nonces and the encryption key -----------------------

create table clampease_private.device_secret_key (
  id integer primary key check (id = 1),
  key text not null
);
insert into clampease_private.device_secret_key (id, key)
values (1, pg_catalog.encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (id) do nothing;

create table clampease_private.device_credentials (
  clamp_id uuid primary key references public.clamps (id) on delete cascade,
  secret_ciphertext bytea not null,
  rotated_at timestamptz not null default now()
);

create table clampease_private.device_nonces (
  clamp_id uuid not null references public.clamps (id) on delete cascade,
  nonce text not null,
  received_at timestamptz not null default now(),
  primary key (clamp_id, nonce)
);

alter table clampease_private.device_secret_key enable row level security;
alter table clampease_private.device_credentials enable row level security;
alter table clampease_private.device_nonces enable row level security;
revoke all on table clampease_private.device_secret_key, clampease_private.device_credentials, clampease_private.device_nonces
  from public, anon, authenticated, service_role;

-- ADMIN: issue / rotate a device secret (returned once) ---------------------------

create or replace function public.rotate_device_secret(p_clamp_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_clamp public.clamps%rowtype;
  v_secret text := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  v_had boolean;
begin
  select c.* into v_clamp from public.clamps as c where c.id = p_clamp_id for update;
  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;
  if v_clamp.device_id is null then
    raise exception 'Set a device ID on this clamp before issuing a device secret' using errcode = '22023';
  end if;

  v_had := exists (select 1 from clampease_private.device_credentials as d where d.clamp_id = p_clamp_id);
  insert into clampease_private.device_credentials (clamp_id, secret_ciphertext, rotated_at)
  values (p_clamp_id,
    extensions.pgp_sym_encrypt(v_secret, (select k.key from clampease_private.device_secret_key as k where k.id = 1)),
    pg_catalog.now())
  on conflict (clamp_id) do update set secret_ciphertext = excluded.secret_ciphertext, rotated_at = excluded.rotated_at;
  delete from clampease_private.device_nonces where clamp_id = p_clamp_id;
  update public.clamps set device_secret_set_at = pg_catalog.now() where id = p_clamp_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, p_clamp_id,
    case when v_had then 'DEVICE_SECRET_ROTATED' else 'DEVICE_SECRET_ISSUED' end,
    pg_catalog.format('Administrator %s the device secret for %s (device %s).%s',
      case when v_had then 'rotated' else 'issued' end, v_clamp.clamp_code, v_clamp.device_id,
      case when v_had then ' The previous secret stopped working immediately.' else '' end));
  return v_secret;
end;
$function$;

-- Current deployment of a clamp, for notifications ---------------------------------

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
    'payment_status', p.payment_status)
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

-- Device event ingestion -----------------------------------------------------------

create or replace function public.ingest_device_event(p_body text, p_signature text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payload jsonb;
  v_device text;
  v_event text;
  v_ts numeric;
  v_nonce text;
  v_data jsonb;
  v_clamp public.clamps%rowtype;
  v_ciphertext bytea;
  v_secret text;
  v_expected text;
  v_inserted integer;
  v_deployment jsonb;
  v_alert_id uuid;
  v_request_id uuid;
  v_kind text;
  v_rssi integer;
  v_uptime bigint;
begin
  if p_body is null or pg_catalog.octet_length(p_body) > 4096
     or p_signature is null or p_signature !~ '^[0-9a-fA-F]{64}$' then
    return '{"status":"UNAUTHORIZED"}'::jsonb;
  end if;
  begin
    v_payload := p_body::jsonb;
  exception when others then
    return '{"status":"INVALID"}'::jsonb;
  end;
  if pg_catalog.jsonb_typeof(v_payload) <> 'object' then
    return '{"status":"INVALID"}'::jsonb;
  end if;

  v_device := v_payload ->> 'device_id';
  select c.* into v_clamp from public.clamps as c where c.device_id = v_device for update;
  if found then
    select d.secret_ciphertext into v_ciphertext from clampease_private.device_credentials as d where d.clamp_id = v_clamp.id;
  end if;
  -- Unknown device, no secret and bad signature are indistinguishable to the caller.
  if v_ciphertext is null then
    return '{"status":"UNAUTHORIZED"}'::jsonb;
  end if;
  v_secret := extensions.pgp_sym_decrypt(v_ciphertext, (select k.key from clampease_private.device_secret_key as k where k.id = 1));
  v_expected := pg_catalog.encode(extensions.hmac(pg_catalog.convert_to(p_body, 'UTF8'), pg_catalog.convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');
  if v_expected <> pg_catalog.lower(p_signature) then
    return '{"status":"UNAUTHORIZED"}'::jsonb;
  end if;

  -- Authenticated from here on.
  v_event := v_payload ->> 'event';
  v_nonce := v_payload ->> 'nonce';
  v_data := coalesce(v_payload -> 'data', '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_payload -> 'ts') <> 'number' or v_nonce is null or v_nonce !~ '^[A-Za-z0-9_-]{8,64}$'
     or pg_catalog.jsonb_typeof(v_data) <> 'object'
     or v_event is null or v_event not in ('BOOT', 'HEARTBEAT', 'LOCK', 'UNLOCK', 'TAMPER_VIBRATION', 'ASSIST') then
    return '{"status":"INVALID"}'::jsonb;
  end if;
  v_ts := (v_payload ->> 'ts')::numeric;
  if pg_catalog.abs(extract(epoch from pg_catalog.now()) - v_ts) > 300 then
    return '{"status":"STALE"}'::jsonb;
  end if;

  delete from clampease_private.device_nonces where clamp_id = v_clamp.id and received_at < pg_catalog.now() - interval '10 minutes';
  insert into clampease_private.device_nonces (clamp_id, nonce) values (v_clamp.id, v_nonce) on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return '{"status":"REPLAY"}'::jsonb;
  end if;

  if pg_catalog.jsonb_typeof(v_data -> 'rssi') = 'number' then
    v_rssi := greatest(-150, least(0, (v_data ->> 'rssi')::numeric::integer));
  end if;
  if pg_catalog.jsonb_typeof(v_data -> 'uptime') = 'number' then
    v_uptime := greatest(0, (v_data ->> 'uptime')::numeric::bigint);
  end if;
  update public.clamps
  set last_seen_at = pg_catalog.now(),
      device_rssi = coalesce(v_rssi, device_rssi),
      device_uptime_s = coalesce(v_uptime, device_uptime_s),
      device_booted_at = case when v_event = 'BOOT' then pg_catalog.now() else device_booted_at end
  where id = v_clamp.id;

  if v_event = 'BOOT' then
    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (null, v_clamp.id, 'DEVICE_BOOT', pg_catalog.format('Device %s on %s started and connected.', v_clamp.device_id, v_clamp.clamp_code));
    return '{"status":"ACCEPTED"}'::jsonb;
  elsif v_event = 'HEARTBEAT' then
    return '{"status":"ACCEPTED"}'::jsonb;
  end if;

  v_deployment := clampease_private.current_deployment_summary(v_clamp.id);

  if v_event = 'LOCK' then
    update public.clamps set device_lock_state = 'LOCKED', device_lock_changed_at = pg_catalog.now() where id = v_clamp.id;
    if v_deployment is not null and v_deployment ->> 'payment_status' in ('PENDING', 'FAILED') then
      update public.vehicle_records set device_locked_at = pg_catalog.now()
      where id = (v_deployment ->> 'vehicle_record_id')::uuid;
    end if;
    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (null, v_clamp.id, 'DEVICE_LOCK',
      pg_catalog.format('Device confirmed the physical lock on %s.%s', v_clamp.clamp_code,
        case when v_clamp.status = 'LOCKED' then ' Matches the officer LOCK.'
             when v_deployment is null then ' No open deployment.'
             else ' Officer LOCK confirmation is still required.' end));
    return '{"status":"ACCEPTED"}'::jsonb;
  end if;

  if v_event = 'UNLOCK' then
    update public.clamps set device_lock_state = 'UNLOCKED', device_lock_changed_at = pg_catalog.now() where id = v_clamp.id;
    if v_clamp.status = 'PAID_AWAITING_REMOVAL' then
      insert into public.activity_logs (user_id, clamp_id, action, description)
      values (null, v_clamp.id, 'DEVICE_UNLOCK',
        pg_catalog.format('Device reported unlock on paid clamp %s. An officer must still record the removal.', v_clamp.clamp_code));
      return '{"status":"ACCEPTED"}'::jsonb;
    end if;
    v_kind := 'UNAUTHORISED_UNLOCK';
  elsif v_event = 'TAMPER_VIBRATION' then
    v_kind := 'VIBRATION_DETECTED';
  end if;

  if v_event = 'ASSIST' then
    if exists (select 1 from public.assistance_requests as a where a.clamp_id = v_clamp.id and a.requested_at > pg_catalog.now() - interval '60 seconds') then
      return '{"status":"DEDUPED"}'::jsonb;
    end if;
    insert into public.assistance_requests (clamp_id, vehicle_record_id)
    values (v_clamp.id, (v_deployment ->> 'vehicle_record_id')::uuid)
    returning id into v_request_id;
    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (null, v_clamp.id, 'ASSIST_REQUESTED', pg_catalog.format('Driver pressed the assistance button on %s.', v_clamp.clamp_code));
  else
    -- One alert of each type per device per 60 seconds.
    if exists (select 1 from public.tamper_alerts as t where t.clamp_id = v_clamp.id and t.alert_type = v_kind
               and t.source = 'HARDWARE' and t.detected_at > pg_catalog.now() - interval '60 seconds') then
      return '{"status":"DEDUPED"}'::jsonb;
    end if;
    insert into public.tamper_alerts (clamp_id, alert_type, description, source)
    values (v_clamp.id, v_kind,
      case when v_kind = 'UNAUTHORISED_UNLOCK'
        then pg_catalog.format('The device on %s reported an unlock while the clamp was %s. The clamp was not released.', v_clamp.clamp_code, v_clamp.status)
        else pg_catalog.format('The vibration sensor on %s detected movement.', v_clamp.clamp_code) end,
      'HARDWARE')
    returning id into v_alert_id;
    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (null, v_clamp.id, 'ALERT_DETECTED', pg_catalog.format('%s received from the device on %s.',
      case when v_kind = 'UNAUTHORISED_UNLOCK' then 'Unauthorised unlock' else 'Vibration' end, v_clamp.clamp_code));
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'ACCEPTED',
    'notify', pg_catalog.jsonb_build_object(
      'kind', coalesce(v_kind, 'ASSIST'),
      'alert_id', v_alert_id,
      'assistance_request_id', v_request_id,
      'clamp_code', v_clamp.clamp_code,
      'clamp_status', v_clamp.status,
      'deployment', v_deployment,
      'occurred_at', pg_catalog.now(),
      'telegram_enabled', coalesce((select s.telegram_notifications_enabled from public.system_settings as s where s.id = 1), false)));
end;
$function$;

-- Staff acknowledge an assistance request -----------------------------------------

create or replace function public.acknowledge_assistance_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN', 'OFFICER']);
  v_clamp uuid;
begin
  update public.assistance_requests
  set status = 'ACKNOWLEDGED', acknowledged_by = v_actor, acknowledged_at = pg_catalog.now()
  where id = p_request_id and status = 'OPEN'
  returning clamp_id into v_clamp;
  if not found then
    raise exception 'Open assistance request was not found' using errcode = 'P0002';
  end if;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, v_clamp, 'ASSIST_ACKNOWLEDGED', 'Staff acknowledged a driver assistance request.');
end;
$function$;

comment on function public.rotate_device_secret(uuid) is
  'SECURITY DEFINER, ADMIN only. Issues or rotates a device secret, returns it once, stores it encrypted. Audited.';
comment on function public.ingest_device_event(text, text) is
  'Device boundary (anon). Verifies HMAC-SHA256(secret, raw body), ts within 300 s and a fresh nonce before recording BOOT/HEARTBEAT/LOCK/UNLOCK/TAMPER_VIBRATION/ASSIST. Never changes clamp status.';
comment on function public.acknowledge_assistance_request(uuid) is
  'SECURITY DEFINER, ADMIN or OFFICER. Acknowledges an open assistance request. Audited.';

revoke all on function public.rotate_device_secret(uuid) from public, anon, authenticated, service_role;
revoke all on function public.ingest_device_event(text, text) from public, anon, authenticated, service_role;
revoke all on function public.acknowledge_assistance_request(uuid) from public, anon, authenticated, service_role;
grant execute on function public.rotate_device_secret(uuid) to authenticated;
grant execute on function public.ingest_device_event(text, text) to anon, authenticated;
grant execute on function public.acknowledge_assistance_request(uuid) to authenticated;

commit;
