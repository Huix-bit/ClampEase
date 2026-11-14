begin;

-- Transactional application boundaries. Table writes stay revoked from clients;
-- every function checks the JWT role itself and is callable only by its intended role.

alter table public.payments
  add column driver_verified_registration_hash text,
  add column driver_verified_at timestamptz,
  add constraint payments_driver_verified_hash_check check (
    driver_verified_registration_hash is null or driver_verified_registration_hash ~ '^[0-9a-f]{64}$'
  );
revoke select (driver_verified_registration_hash,driver_verified_at) on public.payments from public,anon,authenticated;
-- Alert acknowledgement must pass through its audited RPC so every change gets
-- a corresponding activity log entry.
revoke update on table public.tamper_alerts from public,anon,authenticated;
revoke update (alert_status,acknowledged_by,acknowledged_at)
  on table public.tamper_alerts from public,anon,authenticated;

-- Simulated settlement is opt-in for isolated development/test databases only.
-- It is disabled by default, including when this migration is deployed to Production.
alter table public.system_settings
  add column simulated_payments_enabled boolean not null default false;
revoke update on table public.system_settings from public,anon,authenticated;
revoke update (simulated_payments_enabled) on table public.system_settings from public,anon,authenticated;
grant update (telegram_notifications_enabled) on table public.system_settings to authenticated;
comment on column public.system_settings.simulated_payments_enabled is
  'Owner-controlled development/test switch only. Normal application roles cannot update it; keep false in Staging and Production unless running an isolated rollback test.';

create function public.verify_driver_session_for_app(p_session_token text,p_vehicle_registration text)
returns uuid language plpgsql security definer set search_path = '' as $function$
declare v_payment_id uuid; v_valid boolean;
begin
  if p_session_token is null or p_session_token !~ '^[A-Za-z0-9_-]{43}$' then return null; end if;
  select p.id into v_payment_id from public.payments p
    where p.session_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token,'UTF8')),'hex')
    for update;
  if not found then return null; end if;
  update public.payments set driver_verified_registration_hash=null,driver_verified_at=null where id=v_payment_id;
  select exists(select 1 from public.verify_driver_session(p_session_token,p_vehicle_registration)) into v_valid;
  if not v_valid then return null; end if;
  update public.payments set
    driver_verified_registration_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      pg_catalog.upper(pg_catalog.regexp_replace(p_vehicle_registration,'[^A-Za-z0-9]','','g')),'UTF8')),'hex'),
    driver_verified_at=pg_catalog.now()
    where id=v_payment_id;
  return v_payment_id;
end;
$function$;

create function public.create_clamp_deployment(
  p_clamp_code text, p_device_id text, p_registration text, p_vehicle_details text,
  p_fine_description text, p_fine_amount numeric, p_deployment_date date,
  p_officer_id uuid, p_token_hash text, p_token_ciphertext text, p_expires_at timestamptz
) returns uuid language plpgsql security definer set search_path = '' as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN','OFFICER']);
  v_clamp_id uuid;
  v_vehicle_id uuid;
  v_ref text;
begin
  if p_officer_id is null then
    raise exception 'A deployment officer is required' using errcode = '22023';
  end if;
  -- Check the caller's assignment authority before looking up the target UUID.
  -- This gives non-admin officers the same response for known and unknown users.
  if p_officer_id <> v_actor and not clampease_private.has_staff_role(array['ADMIN']) then
    raise exception 'Only an administrator may assign another officer' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles profile
    join auth.users auth_user on auth_user.id=profile.id
    where profile.id=p_officer_id
      and profile.role in ('ADMIN','OFFICER')
      and auth_user.raw_app_meta_data ->> 'role'=profile.role
      and auth_user.role='authenticated'
      and auth_user.deleted_at is null
      and (auth_user.banned_until is null or auth_user.banned_until <= pg_catalog.now())
  ) then
    raise exception 'Officer profile is missing, inactive, or not provisioned' using errcode = '23503';
  end if;
  if p_clamp_code is null or p_clamp_code !~ '^[A-Z0-9-]{3,20}$'
     or p_registration is null or length(btrim(p_registration)) not between 2 and 20
     or p_vehicle_details is null or length(p_vehicle_details) > 240
     or p_fine_description is null or length(btrim(p_fine_description)) not between 5 and 400
     or p_fine_amount is null or p_fine_amount not between 0 and 100000
     or p_deployment_date is null or p_officer_id is null
     or p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_token_ciphertext is null or p_token_ciphertext = ''
     or p_expires_at is null or p_expires_at <= pg_catalog.now() then
    raise exception 'Deployment details are invalid' using errcode = '22023';
  end if;
  insert into public.clamps (clamp_code, device_id) values (p_clamp_code, nullif(p_device_id,'')) returning id into v_clamp_id;
  insert into public.vehicle_records (clamp_id, vehicle_registration, vehicle_registration_normalized,
    vehicle_details, fine_description, fine_amount, deployment_date, officer_id)
  values (v_clamp_id, btrim(p_registration), upper(regexp_replace(p_registration, '[^A-Za-z0-9]', '', 'g')),
    p_vehicle_details, p_fine_description, p_fine_amount, p_deployment_date, p_officer_id) returning id into v_vehicle_id;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('clampease-payment-reference'));
  v_ref := 'PAY-' || to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur','YYYY') || '-' ||
    lpad((coalesce((select max(split_part(payment_reference,'-',3)::integer) from public.payments
      where payment_reference like 'PAY-' || to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur','YYYY') || '-%'),0)+1)::text,4,'0');
  insert into public.payments (clamp_id, vehicle_record_id, payment_reference, session_token_hash,
    token_ciphertext, amount, expires_at)
  values (v_clamp_id, v_vehicle_id, v_ref, p_token_hash, p_token_ciphertext, p_fine_amount, p_expires_at);
  insert into public.activity_logs (user_id,clamp_id,action,description)
  values (v_actor,v_clamp_id,'CLAMP_REGISTERED','Registered ' || p_clamp_code || ' for ' || btrim(p_registration) || '. Status remains Available until physical LOCK is recorded.');
  return v_clamp_id;
end;
$function$;

create function public.update_clamp_deployment(
  p_clamp_id uuid, p_registration text, p_vehicle_details text, p_fine_description text,
  p_fine_amount numeric, p_deployment_date date, p_officer_id uuid,
  p_token_hash text, p_token_ciphertext text, p_expires_at timestamptz
) returns void language plpgsql security definer set search_path = '' as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN','OFFICER']);
  v_status text; v_payment public.payments%rowtype; v_vehicle public.vehicle_records%rowtype;
begin
  if p_officer_id is null then
    raise exception 'A deployment officer is required' using errcode = '22023';
  end if;
  -- Apply the same non-enumerating authorization order as create.
  if p_officer_id <> v_actor and not clampease_private.has_staff_role(array['ADMIN']) then
    raise exception 'Only an administrator may assign another officer' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles profile
    join auth.users auth_user on auth_user.id=profile.id
    where profile.id=p_officer_id
      and profile.role in ('ADMIN','OFFICER')
      and auth_user.raw_app_meta_data ->> 'role'=profile.role
      and auth_user.role='authenticated'
      and auth_user.deleted_at is null
      and (auth_user.banned_until is null or auth_user.banned_until <= pg_catalog.now())
  ) then
    raise exception 'Officer profile is missing, inactive, or not provisioned' using errcode = '23503';
  end if;
  select c.status into v_status from public.clamps c where c.id=p_clamp_id for update;
  if not found then raise exception 'Clamp record was not found' using errcode='P0002'; end if;
  select vr.* into v_vehicle from public.vehicle_records vr where vr.clamp_id=p_clamp_id order by vr.created_at desc limit 1 for update;
  if not found then raise exception 'Vehicle deployment record was not found' using errcode='P0002'; end if;
  select p.* into v_payment from public.payments p
    where p.clamp_id=p_clamp_id and p.vehicle_record_id=v_vehicle.id for update;
  if not found then raise exception 'Payment record was not found' using errcode='P0002'; end if;
  if v_payment.payment_status not in ('PENDING','FAILED') or v_status in ('PAID_AWAITING_REMOVAL','RELEASED') then
    raise exception 'This deployment can no longer be edited' using errcode='23514';
  end if;
  if p_registration is null or length(btrim(p_registration)) not between 2 and 20
    or p_vehicle_details is null or length(p_vehicle_details)>240
    or p_fine_description is null or length(btrim(p_fine_description)) not between 5 and 400
    or p_fine_amount is null or p_fine_amount not between 0 and 100000
    or p_deployment_date is null or p_officer_id is null then
    raise exception 'Deployment details are invalid' using errcode='22023';
  end if;
  if v_vehicle.vehicle_registration is distinct from btrim(p_registration)
    and (p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
      or p_token_ciphertext is null or p_token_ciphertext=''
      or p_expires_at is null or p_expires_at<=pg_catalog.now()) then
    raise exception 'Replacement QR session details are invalid' using errcode='22023';
  end if;
  update public.vehicle_records set vehicle_registration=btrim(p_registration),
    vehicle_registration_normalized=upper(regexp_replace(p_registration,'[^A-Za-z0-9]','','g')),
    vehicle_details=p_vehicle_details,fine_description=p_fine_description,fine_amount=p_fine_amount,
    deployment_date=p_deployment_date,officer_id=p_officer_id where id=v_vehicle.id;
  update public.payments set amount=p_fine_amount,
    session_token_hash=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then p_token_hash else session_token_hash end,
    token_ciphertext=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then p_token_ciphertext else token_ciphertext end,
    driver_verified_registration_hash=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then null else driver_verified_registration_hash end,
    driver_verified_at=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then null else driver_verified_at end,
    payment_status=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then 'PENDING' else payment_status end,
    failed_attempts=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then 0 else failed_attempts end,
    locked_until=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then null else locked_until end,
    verification_lock_level=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then 0 else verification_lock_level end,
    verification_window_started_at=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then null else verification_window_started_at end,
    expires_at=case when v_vehicle.vehicle_registration is distinct from btrim(p_registration) then p_expires_at else expires_at end
  where id=v_payment.id;
  insert into public.activity_logs(user_id,clamp_id,action,description)
  values(v_actor,p_clamp_id,'DEPLOYMENT_UPDATED','Updated the unpaid deployment for ' || (select clamp_code from public.clamps where id=p_clamp_id) || '.');
end;
$function$;

create function public.reissue_driver_session(p_clamp_id uuid,p_token_hash text,p_token_ciphertext text,p_expires_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $function$
declare v_actor uuid := clampease_private.assert_staff(array['ADMIN','OFFICER']); v_payment uuid;
begin
  if p_clamp_id is null or p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
    or p_token_ciphertext is null or p_token_ciphertext='' or p_expires_at is null or p_expires_at<=pg_catalog.now() then
    raise exception 'Session token input is invalid' using errcode='22023';
  end if;
  select p.id into v_payment from public.payments p join public.clamps c on c.id=p.clamp_id
    where p.clamp_id=p_clamp_id and p.payment_status in ('PENDING','FAILED') and c.status in ('AVAILABLE','LOCKED')
    order by p.created_at desc limit 1 for update of p;
  if not found then raise exception 'There is no unpaid session to reissue' using errcode='23514'; end if;
  update public.payments set session_token_hash=p_token_hash,token_ciphertext=p_token_ciphertext,
    payment_status='PENDING',failed_attempts=0,locked_until=null,verification_lock_level=0,
    verification_window_started_at=null,driver_verified_registration_hash=null,driver_verified_at=null,
    expires_at=p_expires_at where id=v_payment;
  insert into public.activity_logs(user_id,clamp_id,action,description)
  values(v_actor,p_clamp_id,'SESSION_REISSUED','Issued a new driver session. The previous driver link no longer works.');
end;
$function$;

create function public.settle_simulated_payment_dev_only(
  p_session_token text,p_registration text,p_outcome text,p_payer_name text,p_payer_phone text,p_payer_email text,
  p_receipt_token_hash text,p_receipt_token_ciphertext text
) returns void language plpgsql security definer set search_path = '' as $function$
declare
  v_payment public.payments%rowtype;
  v_clamp public.clamps%rowtype;
  v_registration text;
  v_fine_amount numeric;
  v_payment_id uuid;
  v_clamp_id uuid;
  v_vehicle_id uuid;
  v_receipt text;
begin
  if not exists (select 1 from public.system_settings where id=1 and simulated_payments_enabled) then
    raise exception 'Development payment simulation is disabled for this database' using errcode='55000';
  end if;
  if p_session_token is null or p_session_token !~ '^[A-Za-z0-9_-]{43}$' then raise exception 'Payment session is invalid' using errcode='42501'; end if;
  -- Lock order matches update_clamp_deployment: clamp, vehicle, then payment.
  -- The token is rechecked after waiting, so a concurrent QR rotation invalidates
  -- this settlement attempt without a lock-order deadlock.
  select p.id,p.clamp_id,p.vehicle_record_id into v_payment_id,v_clamp_id,v_vehicle_id
    from public.payments p
    where p.session_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token,'UTF8')),'hex');
  if not found then raise exception 'Payment session is invalid' using errcode='42501'; end if;
  select c.* into v_clamp from public.clamps c where c.id=v_clamp_id for update;
  if not found then raise exception 'Clamp record was not found' using errcode='P0002'; end if;
  select vr.vehicle_registration_normalized,vr.fine_amount into v_registration,v_fine_amount
    from public.vehicle_records vr where vr.id=v_vehicle_id and vr.clamp_id=v_clamp_id for update;
  if not found then raise exception 'Vehicle deployment record was not found' using errcode='P0002'; end if;
  select p.* into v_payment from public.payments p
    where p.id=v_payment_id and p.clamp_id=v_clamp_id and p.vehicle_record_id=v_vehicle_id
      and p.session_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token,'UTF8')),'hex')
    for update;
  if not found then raise exception 'Payment session changed or is invalid' using errcode='42501'; end if;
  if upper(regexp_replace(coalesce(p_registration,''),'[^A-Za-z0-9]','','g')) <> v_registration then raise exception 'Vehicle verification required' using errcode='42501'; end if;
  if v_payment.expires_at<=pg_catalog.now() or v_payment.locked_until>pg_catalog.now()
    or v_payment.payment_status not in ('PENDING','FAILED') or v_clamp.status<>'LOCKED'
    or v_payment.driver_verified_at is null or v_payment.driver_verified_at < pg_catalog.now() - interval '20 minutes'
    or v_payment.driver_verified_registration_hash is distinct from pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_registration,'UTF8')),'hex')
    or v_payment.amount is distinct from v_fine_amount
    or p_receipt_token_hash is null or p_receipt_token_hash !~ '^[0-9a-f]{64}$'
    or p_receipt_token_ciphertext is null or p_receipt_token_ciphertext = '' then
    raise exception 'Payment session cannot be settled' using errcode='23514';
  end if;
  if p_payer_name is null or length(btrim(p_payer_name)) not between 2 and 80
    or p_payer_phone is null or btrim(p_payer_phone) !~ '^\+?[0-9]{9,15}$'
    or (nullif(btrim(coalesce(p_payer_email,'')),'') is not null and p_payer_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$') then
    raise exception 'Payer details are invalid' using errcode='22023';
  end if;
  if p_outcome is null or p_outcome not in ('paid','failed') then raise exception 'Unknown simulated outcome' using errcode='22023'; end if;
  if p_outcome='paid' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('clampease-receipt-number'));
    v_receipt := 'CE-' || to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur','YYYY') || '-' ||
      lpad((coalesce((select max(split_part(receipt_number,'-',3)::integer) from public.payments where receipt_number like 'CE-' || to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur','YYYY') || '-%'),0)+1)::text,4,'0');
  end if;
  update public.payments set payer_name=btrim(p_payer_name),payer_phone=btrim(p_payer_phone),payer_email=nullif(btrim(p_payer_email),''),
    payment_method='SIMULATED',simulated=true,
    payment_status=case when p_outcome='paid' then 'PAID' else 'FAILED' end,
    paid_at=case when p_outcome='paid' then pg_catalog.now() else null end,
    receipt_number=case when p_outcome='paid' then v_receipt else null end,
    receipt_token_hash=case when p_outcome='paid' then p_receipt_token_hash else null end,
    receipt_token_ciphertext=case when p_outcome='paid' then p_receipt_token_ciphertext else null end
  where id=v_payment.id;
  if p_outcome='paid' then
    update public.clamps set status='PAID_AWAITING_REMOVAL' where id=v_clamp.id;
    insert into public.activity_logs(user_id,clamp_id,action,description)
      values(null,v_clamp.id,'PAYMENT_PAID','Simulated payment ' || v_payment.payment_reference || ' was verified. Status is Paid — awaiting removal. No unlock command was sent.');
  else
    insert into public.activity_logs(user_id,clamp_id,action,description)
      values(null,v_clamp.id,'PAYMENT_FAILED','Simulated payment ' || v_payment.payment_reference || ' was marked failed. The clamp stays Locked.');
  end if;
end;
$function$;

create function public.driver_session_identity(p_session_token text)
returns uuid language sql stable security definer set search_path = '' as $function$
  select p.id from public.payments p
  where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.session_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token,'UTF8')),'hex')
$function$;

-- Reveal only the lifecycle state for a bearer session so the application can
-- render expiry without exposing any driver, vehicle, fine, or payment details.
create function public.driver_session_status(p_session_token text)
returns text language sql stable security definer set search_path = '' as $function$
  select coalesce((
    select case
      when p.payment_status='PAID' then 'PAID'
      when p.payment_status='EXPIRED'
        or (p.payment_status in ('PENDING','FAILED') and p.expires_at<=pg_catalog.now()) then 'EXPIRED'
      when p.payment_status in ('PENDING','FAILED') and p.expires_at>pg_catalog.now() then 'ACTIVE'
      else 'INVALID'
    end
    from public.payments p
    where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
      and p.session_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token,'UTF8')),'hex')
  ), 'INVALID')
$function$;

create function public.driver_session_context(p_session_token text,p_vehicle_registration text)
returns table(payment_id uuid,payment_reference text,clamp_code text,vehicle_registration text,vehicle_details text,
  fine_description text,fine_amount numeric,deployment_date date,payment_status text,clamp_status text,
  paid_at timestamptz,simulated boolean,expires_at timestamptz,officer_name text)
language sql stable security definer set search_path = '' as $function$
  select p.id,p.payment_reference,c.clamp_code,vr.vehicle_registration,vr.vehicle_details,vr.fine_description,
    p.amount,vr.deployment_date,p.payment_status,c.status,p.paid_at,p.simulated,p.expires_at,pr.full_name
  from public.payments p join public.clamps c on c.id=p.clamp_id
  join public.vehicle_records vr on vr.id=p.vehicle_record_id left join public.profiles pr on pr.id=vr.officer_id
  where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.session_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token,'UTF8')),'hex')
    and upper(regexp_replace(coalesce(p_vehicle_registration,''),'[^A-Za-z0-9]','','g'))=vr.vehicle_registration_normalized
    and p.driver_verified_registration_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(vr.vehicle_registration_normalized,'UTF8')),'hex')
    and p.driver_verified_at >= pg_catalog.now() - interval '20 minutes'
    and (p.expires_at > pg_catalog.now() or p.payment_status='PAID')
$function$;

create function public.driver_receipt_ciphertext(p_session_token text)
returns text language sql stable security definer set search_path = '' as $function$
  select p.receipt_token_ciphertext from public.payments p
  join public.vehicle_records vr on vr.id=p.vehicle_record_id and vr.clamp_id=p.clamp_id
  where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.session_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token,'UTF8')),'hex')
    and p.payment_status='PAID'
    and p.driver_verified_at >= pg_catalog.now() - interval '20 minutes'
    and p.driver_verified_at <= pg_catalog.now()
    and p.driver_verified_registration_hash=pg_catalog.encode(pg_catalog.sha256(
      pg_catalog.convert_to(vr.vehicle_registration_normalized,'UTF8')),'hex')
$function$;

create function public.clamp_driver_session_ciphertext(p_clamp_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $function$
begin
  perform clampease_private.assert_staff(array['ADMIN','OFFICER']);
  return (select p.token_ciphertext from public.payments p join public.clamps c on c.id=p.clamp_id
    where p.clamp_id=p_clamp_id and p.payment_status in ('PENDING','FAILED')
      and c.status in ('AVAILABLE','LOCKED') order by p.created_at desc limit 1);
end;
$function$;

create function public.admin_payment_receipt_ciphertext(p_payment_id uuid)
returns text language plpgsql security definer set search_path = '' as $function$
declare v_actor uuid := clampease_private.assert_staff(array['ADMIN']); v_ciphertext text; v_clamp uuid;
begin
  select p.receipt_token_ciphertext,p.clamp_id into v_ciphertext,v_clamp
  from public.payments p where p.id=p_payment_id and p.payment_status='PAID';
  if not found then return null; end if;
  insert into public.activity_logs(user_id,clamp_id,action,description)
  values(v_actor,v_clamp,'RECEIPT_LINK_VIEWED','Administrator viewed the private receipt link for a paid payment.');
  return v_ciphertext;
end;
$function$;

create function public.acknowledge_tamper_alert(p_alert_id uuid) returns void
language plpgsql security definer set search_path = '' as $function$
declare v_actor uuid := clampease_private.assert_staff(array['ADMIN','OFFICER']); v_clamp uuid;
begin
  update public.tamper_alerts set alert_status='ACKNOWLEDGED',acknowledged_by=v_actor,acknowledged_at=pg_catalog.now()
  where id=p_alert_id and alert_status='OPEN' returning clamp_id into v_clamp;
  if not found then raise exception 'Open alert was not found' using errcode='P0002'; end if;
  insert into public.activity_logs(user_id,clamp_id,action,description) values(v_actor,v_clamp,'ALERT_ACKNOWLEDGED','Officer acknowledged a tamper alert.');
end;
$function$;

-- The legacy transition RPC allowed ADMIN as well as OFFICER to record removal.
-- Tighten the authoritative database boundary: only an authenticated OFFICER may
-- confirm a completed physical removal. This records the event only; it sends no
-- hardware unlock command.
create or replace function public.confirm_physical_removal(p_clamp_id uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['OFFICER']);
  v_status text;
  v_payment_status text;
begin
  select c.status into v_status
  from public.clamps c where c.id=p_clamp_id for update;
  if not found then raise exception 'Clamp record was not found' using errcode='P0002'; end if;
  if v_status <> 'PAID_AWAITING_REMOVAL' then
    raise exception 'Physical removal can only be recorded for a paid clamp awaiting removal' using errcode='23514';
  end if;
  select p.payment_status into v_payment_status
  from public.vehicle_records vr
  join public.payments p on p.vehicle_record_id=vr.id and p.clamp_id=vr.clamp_id
  where vr.clamp_id=p_clamp_id
  order by vr.created_at desc limit 1 for update of p;
  if not found or v_payment_status <> 'PAID' then
    raise exception 'A verified paid deployment is required before removal confirmation' using errcode='23514';
  end if;
  update public.clamps set status='RELEASED',released_by=v_actor,released_at=pg_catalog.now()
  where id=p_clamp_id;
  insert into public.activity_logs(user_id,clamp_id,action,description)
  values(v_actor,p_clamp_id,'REMOVAL_CONFIRMED','Officer confirmed physical removal. No unlock command was sent to hardware.');
end;
$function$;

revoke all on function public.create_clamp_deployment(text,text,text,text,text,numeric,date,uuid,text,text,timestamptz) from public,anon,authenticated;
revoke all on function public.update_clamp_deployment(uuid,text,text,text,numeric,date,uuid,text,text,timestamptz) from public,anon,authenticated;
revoke all on function public.reissue_driver_session(uuid,text,text,timestamptz) from public,anon,authenticated;
revoke all on function public.settle_simulated_payment_dev_only(text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.driver_session_identity(text) from public,anon,authenticated;
revoke all on function public.driver_session_status(text) from public,anon,authenticated;
revoke all on function public.verify_driver_session_for_app(text,text) from public,anon,authenticated;
revoke all on function public.driver_session_context(text,text) from public,anon,authenticated;
revoke all on function public.driver_receipt_ciphertext(text) from public,anon,authenticated;
revoke all on function public.clamp_driver_session_ciphertext(uuid) from public,anon,authenticated;
revoke all on function public.admin_payment_receipt_ciphertext(uuid) from public,anon,authenticated;
revoke all on function public.acknowledge_tamper_alert(uuid) from public,anon,authenticated;
grant execute on function public.create_clamp_deployment(text,text,text,text,text,numeric,date,uuid,text,text,timestamptz) to authenticated;
grant execute on function public.update_clamp_deployment(uuid,text,text,text,numeric,date,uuid,text,text,timestamptz) to authenticated;
grant execute on function public.reissue_driver_session(uuid,text,text,timestamptz) to authenticated;
grant execute on function public.acknowledge_tamper_alert(uuid) to authenticated;
grant execute on function public.settle_simulated_payment_dev_only(text,text,text,text,text,text,text,text) to anon,authenticated;
grant execute on function public.driver_session_identity(text) to anon,authenticated;
grant execute on function public.driver_session_status(text) to anon,authenticated;
grant execute on function public.verify_driver_session_for_app(text,text) to anon,authenticated;
grant execute on function public.driver_session_context(text,text) to anon,authenticated;
grant execute on function public.driver_receipt_ciphertext(text) to anon,authenticated;
grant execute on function public.clamp_driver_session_ciphertext(uuid) to authenticated;
grant execute on function public.admin_payment_receipt_ciphertext(uuid) to authenticated;

comment on function public.settle_simulated_payment_dev_only(text,text,text,text,text,text,text,text) is
  'Development/test simulation only; disabled by default. This function is not payment verification and must never back a Production payment flow. Future settlement must use an authenticated Stripe webhook that verifies the provider signature, amount, currency, payment reference and idempotency before updating payment state.';
comment on function public.driver_session_identity(text) is
  'Returns only the payment UUID for a valid bearer session; reveals no vehicle, fine, payer or payment detail before vehicle verification.';
comment on function public.driver_session_status(text) is
  'Returns only ACTIVE, EXPIRED, PAID or INVALID for the current bearer session token; reveals no driver, vehicle, fine, payer, payment reference or payment identifier.';
comment on function public.verify_driver_session_for_app(text,text) is
  'Calls the rate-limited driver verification boundary and records a short-lived hash of the matched registration for the application context and simulated settlement RPCs.';
comment on function public.driver_session_context(text,text) is
  'Returns driver payment details only after recent database verification of the bearer token and normalized registration. Expired paid sessions remain available after re-verification; expired unpaid sessions do not.';
comment on function public.driver_receipt_ciphertext(text) is
  'Returns the encrypted receipt token only for a paid current session with recent database verification matching the vehicle registration; paid receipt access does not depend on payment-session expiry.';

commit;
