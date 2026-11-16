-- Migration 012: correct schema-qualified COALESCE in deployed PL/pgSQL functions.
--
-- COALESCE is SQL syntax, not a function, so `pg_catalog.coalesce(...)` is
-- parsed as a call to a nonexistent function. PL/pgSQL bodies are not checked
-- at CREATE time, so Migrations 005, 007 and 008 applied cleanly but these
-- functions fail at run time with:
--   function pg_catalog.coalesce(text, unknown) does not exist
--
-- Each function below is the exact definition deployed in Production after
-- Migration 011 (taken from pg_get_functiondef), with only
-- `pg_catalog.coalesce(` replaced by `coalesce(` (8 occurrences). Unqualified
-- COALESCE is safe under `search_path = ''` because it is a keyword, not a
-- catalog lookup. (Migration 003's copy of verify_driver_session was already
-- replaced by Migration 007 and is not deployed.)
--
-- CREATE OR REPLACE keeps each function's OID, owner, ACL and comment. The
-- grants are restated afterwards so the privilege matrix stays explicit:
--   normalise_staff_name   no client role (internal helper)
--   provision_staff_member service_role only
--   revoke_staff_member    service_role only
--   verify_driver_session  anon, authenticated
--   redeploy_clamp         authenticated

begin;

-- clampease_private.normalise_staff_name: 2 occurrence(s) corrected; body otherwise identical to the deployed definition.
CREATE OR REPLACE FUNCTION clampease_private.normalise_staff_name(p_raw text, p_email text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  v_cleaned text;
  v_email_local text;
begin
  v_cleaned := pg_catalog.btrim(
    pg_catalog.left(
      pg_catalog.regexp_replace(coalesce(p_raw, ''), '[[:cntrl:][:space:]]+', ' ', 'g'),
      80
    )
  );

  if pg_catalog.length(v_cleaned) between 2 and 80 then
    return v_cleaned;
  end if;

  v_email_local := pg_catalog.btrim(
    pg_catalog.left(
      pg_catalog.split_part(coalesce(p_email, ''), '@', 1),
      80
    )
  );

  if pg_catalog.length(v_email_local) between 2 and 80 then
    return v_email_local;
  end if;

  return 'Officer';
end;
$function$;

-- public.provision_staff_member: 2 occurrence(s) corrected; body otherwise identical to the deployed definition.
CREATE OR REPLACE FUNCTION public.provision_staff_member(p_email text, p_role text, p_full_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_email text;
  v_user_id uuid;
  v_claims jsonb;
begin
  v_email := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  if v_email = '' or pg_catalog.length(v_email) > 254 then
    raise exception 'A valid staff email address is required' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('ADMIN', 'OFFICER') then
    raise exception 'Role must be ADMIN or OFFICER' using errcode = '22023';
  end if;

  select u.id, pg_catalog.to_jsonb(u.raw_app_meta_data)
    into v_user_id, v_claims
  from auth.users as u
  where pg_catalog.lower(u.email) = v_email;

  if v_user_id is null then
    raise exception 'No Supabase Auth user exists for %', v_email using errcode = 'P0002';
  end if;

  update auth.users
  set raw_app_meta_data = pg_catalog.jsonb_set(
    coalesce(v_claims, '{}'::jsonb),
    '{role}',
    pg_catalog.to_jsonb(p_role)
  )
  where id = v_user_id;

  insert into public.profiles (id, full_name, email, role)
  values (
    v_user_id,
    clampease_private.normalise_staff_name(p_full_name, v_email),
    v_email,
    p_role
  )
  on conflict (id) do update
    set full_name = excluded.full_name,
        email = excluded.email,
        role = excluded.role;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, null, 'STAFF_PROVISIONED', pg_catalog.format('Trusted role %s assigned to %s.', p_role, v_email));

  return v_user_id;
end;
$function$;

-- public.revoke_staff_member: 2 occurrence(s) corrected; body otherwise identical to the deployed definition.
CREATE OR REPLACE FUNCTION public.revoke_staff_member(p_email text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_email text;
  v_user_id uuid;
  v_claims jsonb;
begin
  v_email := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  if v_email = '' then
    raise exception 'A staff email address is required' using errcode = '22023';
  end if;

  select u.id, pg_catalog.to_jsonb(u.raw_app_meta_data)
    into v_user_id, v_claims
  from auth.users as u
  where pg_catalog.lower(u.email) = v_email;

  if v_user_id is null then
    raise exception 'No Supabase Auth user exists for %', v_email using errcode = 'P0002';
  end if;

  update auth.users
  set raw_app_meta_data = coalesce(v_claims, '{}'::jsonb) - 'role'
  where id = v_user_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, null, 'STAFF_REVOKED', pg_catalog.format('Trusted staff role removed from %s.', v_email));
end;
$function$;

-- public.verify_driver_session: 1 occurrence(s) corrected; body otherwise identical to the deployed definition.
CREATE OR REPLACE FUNCTION public.verify_driver_session(p_session_token text, p_vehicle_registration text)
 RETURNS TABLE(payment_reference text, clamp_code text, vehicle_registration text, vehicle_details text, fine_description text, fine_amount numeric, deployment_date date, payment_status text, clamp_status text, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_payment public.payments%rowtype;
  v_vehicle public.vehicle_records%rowtype;
  v_registration text;
  v_window constant interval := interval '15 minutes';
  v_level integer;
  v_lock interval;
begin
  if p_session_token is null or p_session_token !~ '^[A-Za-z0-9_-]{43}$' then
    return;
  end if;
  if p_vehicle_registration is null or pg_catalog.length(p_vehicle_registration) > 20 then
    return;
  end if;

  select p.* into v_payment
  from public.payments as p
  where p.session_token_hash = pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_session_token, 'UTF8')),
    'hex'
  )
  for update;

  if not found then
    return;
  end if;

  if v_payment.payment_status in ('PENDING', 'FAILED') and v_payment.expires_at <= pg_catalog.now() then
    update public.payments
    set payment_status = 'EXPIRED'
    where id = v_payment.id;
    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (null, v_payment.clamp_id, 'PAYMENT_EXPIRED', 'A driver payment session expired.');
    return;
  end if;

  if v_payment.payment_status = 'EXPIRED' then
    return;
  end if;

  -- Active lockout: return nothing, and never reveal whether the plate matched.
  if v_payment.locked_until is not null and v_payment.locked_until > pg_catalog.now() then
    return;
  end if;

  -- A lockout that has elapsed is cleared, but the escalation level is retained
  -- for the life of the session so repeat offenders keep receiving longer locks.
  if v_payment.locked_until is not null then
    update public.payments
    set locked_until = null,
        failed_attempts = 0,
        verification_window_started_at = pg_catalog.now()
    where id = v_payment.id;
    v_payment.locked_until := null;
    v_payment.failed_attempts := 0;
    v_payment.verification_window_started_at := pg_catalog.now();
  end if;

  -- Roll the counting window forward once it has elapsed.
  if v_payment.verification_window_started_at is null
    or v_payment.verification_window_started_at + v_window <= pg_catalog.now() then
    update public.payments
    set failed_attempts = 0,
        verification_window_started_at = pg_catalog.now()
    where id = v_payment.id;
    v_payment.failed_attempts := 0;
    v_payment.verification_window_started_at := pg_catalog.now();
  end if;

  select vr.* into v_vehicle
  from public.vehicle_records as vr
  where vr.id = v_payment.vehicle_record_id
    and vr.clamp_id = v_payment.clamp_id;

  if not found then
    return;
  end if;

  v_registration := pg_catalog.upper(
    pg_catalog.regexp_replace(coalesce(p_vehicle_registration, ''), '[^A-Za-z0-9]', '', 'g')
  );

  if v_registration is distinct from v_vehicle.vehicle_registration_normalized then
    if v_payment.failed_attempts + 1 >= 5 then
      v_level := least(v_payment.verification_lock_level + 1, 8);
      v_lock := clampease_private.driver_lockout_interval(v_level);
      update public.payments
      set failed_attempts = 0,
          locked_until = pg_catalog.now() + v_lock,
          verification_lock_level = v_level,
          verification_window_started_at = pg_catalog.now()
      where id = v_payment.id;
      insert into public.activity_logs (user_id, clamp_id, action, description)
      values (
        null,
        v_payment.clamp_id,
        'VERIFICATION_LOCKED',
        pg_catalog.format(
          'Vehicle verification locked for %s after repeated incorrect attempts (escalation level %s).',
          v_lock,
          v_level
        )
      );
    else
      update public.payments
      set failed_attempts = failed_attempts + 1
      where id = v_payment.id;
      insert into public.activity_logs (user_id, clamp_id, action, description)
      values (null, v_payment.clamp_id, 'VERIFICATION_FAILED', 'Incorrect vehicle registration verification attempt.');
    end if;
    return;
  end if;

  update public.payments
  set failed_attempts = 0,
      locked_until = null,
      verification_lock_level = 0,
      verification_window_started_at = null
  where id = v_payment.id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, v_payment.clamp_id, 'DRIVER_VERIFIED', 'Vehicle registration was verified for the payment session.');

  return query
  select p.payment_reference,
         c.clamp_code,
         vr.vehicle_registration,
         vr.vehicle_details,
         vr.fine_description,
         p.amount,
         vr.deployment_date,
         p.payment_status,
         c.status,
         p.expires_at
  from public.payments as p
  join public.clamps as c on c.id = p.clamp_id
  join public.vehicle_records as vr on vr.id = p.vehicle_record_id and vr.clamp_id = p.clamp_id
  where p.id = v_payment.id;
end;
$function$;

-- public.redeploy_clamp: 1 occurrence(s) corrected; body otherwise identical to the deployed definition.
CREATE OR REPLACE FUNCTION public.redeploy_clamp(p_clamp_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_status text;
  v_code text;
  v_released_by uuid;
  v_released_at timestamptz;
  v_revoked integer;
begin
  if auth.uid() is null or not clampease_private.has_staff_role(array['ADMIN', 'OFFICER']) then
    raise exception 'Officer authentication required' using errcode = '42501';
  end if;

  select c.status, c.clamp_code, c.released_by, c.released_at
    into v_status, v_code, v_released_by, v_released_at
  from public.clamps as c
  where c.id = p_clamp_id
  for update;

  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;
  if v_status <> 'RELEASED' then
    raise exception 'Only a physically released clamp can be redeployed' using errcode = '23514';
  end if;

  v_revoked := clampease_private.revoke_open_sessions(p_clamp_id);

  update public.clamps
  set status = 'AVAILABLE',
      released_by = null,
      released_at = null
  where id = p_clamp_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (
    auth.uid(),
    p_clamp_id,
    'CLAMP_REDEPLOYED',
    pg_catalog.format(
      'Redeployed %s: cleared release metadata (previously released %s) and revoked %s stale unpaid driver session(s). Historical deployments and paid receipts were preserved.',
      v_code,
      coalesce(v_released_at::text, 'unknown'),
      v_revoked
    )
  );
end;
$function$;

-- Restate the deployed privilege matrix exactly (owner postgres keeps EXECUTE).
revoke all on function clampease_private.normalise_staff_name(text, text) from public, anon, authenticated, service_role;

revoke all on function public.provision_staff_member(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.provision_staff_member(text, text, text) to service_role;

revoke all on function public.revoke_staff_member(text) from public, anon, authenticated, service_role;
grant execute on function public.revoke_staff_member(text) to service_role;

revoke all on function public.verify_driver_session(text, text) from public, anon, authenticated, service_role;
grant execute on function public.verify_driver_session(text, text) to anon, authenticated;

revoke all on function public.redeploy_clamp(uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeploy_clamp(uuid) to authenticated;

commit;
