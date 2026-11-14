begin;

-- Driver verification abuse protection.
--
-- The previous implementation allowed five attempts, locked the session for a
-- flat 15 minutes and then reset the counter to zero, which permits an unlimited
-- number of attempts forever. Replace it with a rolling attempt window plus
-- escalating lockout durations tracked per payment session.

alter table public.payments
  add column if not exists verification_lock_level integer not null default 0
    check (verification_lock_level between 0 and 10);

alter table public.payments
  add column if not exists verification_window_started_at timestamptz;

comment on column public.payments.verification_lock_level is
  'Escalation level for repeated failed driver verification. Internal abuse-control state; never granted to anon or authenticated.';

comment on column public.payments.verification_window_started_at is
  'Start of the current rolling verification-attempt window. Internal abuse-control state.';

create or replace function clampease_private.driver_lockout_interval(p_level integer)
returns interval
language sql
immutable
set search_path = ''
as $function$
  select least(
    interval '15 minutes' * pg_catalog.power(
      2::double precision,
      greatest(0, least(p_level, 8) - 1)::double precision
    ),
    interval '24 hours'
  )
$function$;

revoke all on function clampease_private.driver_lockout_interval(integer) from public, anon, authenticated;

create or replace function public.verify_driver_session(
  p_session_token text,
  p_vehicle_registration text
)
returns table (
  payment_reference text,
  clamp_code text,
  vehicle_registration text,
  vehicle_details text,
  fine_description text,
  fine_amount numeric,
  deployment_date date,
  payment_status text,
  clamp_status text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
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
    pg_catalog.regexp_replace(pg_catalog.coalesce(p_vehicle_registration, ''), '[^A-Za-z0-9]', '', 'g')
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

comment on function public.verify_driver_session(text, text) is
  'Narrow public driver boundary: token plus matching plate only. Failed attempts are counted inside a rolling 15-minute window and lockouts escalate 15m/30m/1h/2h/4h/8h/16h/24h for the remaining life of the payment session.';

revoke all on function public.verify_driver_session(text, text) from public, anon, authenticated;
grant execute on function public.verify_driver_session(text, text) to anon, authenticated;

commit;
