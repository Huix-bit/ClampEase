begin;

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

  if v_payment.payment_status = 'EXPIRED'
    or (v_payment.locked_until is not null and v_payment.locked_until > pg_catalog.now()) then
    return;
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
      update public.payments
      set failed_attempts = 0,
          locked_until = pg_catalog.now() + interval '15 minutes'
      where id = v_payment.id;
      insert into public.activity_logs (user_id, clamp_id, action, description)
      values (null, v_payment.clamp_id, 'VERIFICATION_FAILED', 'Vehicle verification was locked after repeated incorrect attempts.');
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
      locked_until = null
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

create or replace function public.get_driver_receipt(p_receipt_token text)
returns table (
  receipt_number text,
  payment_reference text,
  clamp_code text,
  vehicle_registration text,
  fine_description text,
  fine_amount numeric,
  paid_at timestamptz,
  payment_status text,
  simulated boolean
)
language sql
stable
security definer
set search_path = ''
as $function$
  select p.receipt_number,
         p.payment_reference,
         c.clamp_code,
         vr.vehicle_registration,
         vr.fine_description,
         p.amount,
         p.paid_at,
         p.payment_status,
         p.simulated
  from public.payments as p
  join public.clamps as c on c.id = p.clamp_id
  join public.vehicle_records as vr on vr.id = p.vehicle_record_id and vr.clamp_id = p.clamp_id
  where p_receipt_token is not null
    and p_receipt_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.payment_status = 'PAID'
    and p.receipt_token_hash = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(p_receipt_token, 'UTF8')),
      'hex'
    );
$function$;

revoke all on function public.verify_driver_session(text, text) from public;
revoke all on function public.get_driver_receipt(text) from public;
grant execute on function public.verify_driver_session(text, text) to anon, authenticated;
grant execute on function public.get_driver_receipt(text) to anon, authenticated;

comment on function public.verify_driver_session(text, text) is
  'Narrow public driver boundary: token plus matching plate only; returns a minimal session view and persists failed-attempt lockout.';
comment on function public.get_driver_receipt(text) is
  'Narrow public receipt boundary: returns receipt fields only when the hashed receipt token belongs to a PAID payment.';

commit;