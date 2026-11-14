begin;

create function public.confirm_physical_lock(p_clamp_id uuid)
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
  if auth.uid() is null or not clampease_private.has_staff_role(array['ADMIN', 'OFFICER']) then
    raise exception 'Officer authentication required' using errcode = '42501';
  end if;

  select c.status into v_status
  from public.clamps as c
  where c.id = p_clamp_id
  for update;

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

create function public.confirm_physical_removal(p_clamp_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_status text;
  v_payment_status text;
begin
  if auth.uid() is null or not clampease_private.has_staff_role(array['ADMIN', 'OFFICER']) then
    raise exception 'Officer authentication required' using errcode = '42501';
  end if;

  select c.status into v_status
  from public.clamps as c
  where c.id = p_clamp_id
  for update;

  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;
  if v_status <> 'PAID_AWAITING_REMOVAL' then
    raise exception 'Physical removal can only be recorded for a paid clamp awaiting removal' using errcode = '23514';
  end if;

  select p.payment_status into v_payment_status
  from public.vehicle_records as vr
  join public.payments as p on p.vehicle_record_id = vr.id and p.clamp_id = vr.clamp_id
  where vr.clamp_id = p_clamp_id
  order by vr.created_at desc
  limit 1
  for update of p;

  if not found or v_payment_status <> 'PAID' then
    raise exception 'A verified paid deployment is required before removal confirmation' using errcode = '23514';
  end if;

  update public.clamps
  set status = 'RELEASED', released_by = auth.uid(), released_at = pg_catalog.now()
  where id = p_clamp_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (auth.uid(), p_clamp_id, 'REMOVAL_CONFIRMED', 'Officer confirmed physical removal. No unlock command was sent to hardware.');
end;
$function$;

create function public.mark_clamp_available(p_clamp_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_status text;
begin
  if auth.uid() is null or not clampease_private.has_staff_role(array['ADMIN', 'OFFICER']) then
    raise exception 'Officer authentication required' using errcode = '42501';
  end if;

  select c.status into v_status
  from public.clamps as c
  where c.id = p_clamp_id
  for update;

  if not found then
    raise exception 'Clamp record was not found' using errcode = 'P0002';
  end if;
  if v_status <> 'RELEASED' then
    raise exception 'Only a physically released clamp can be marked AVAILABLE' using errcode = '23514';
  end if;

  update public.clamps
  set status = 'AVAILABLE', released_by = null, released_at = null
  where id = p_clamp_id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (auth.uid(), p_clamp_id, 'CLAMP_REDEPLOYED', 'Officer marked the physically released clamp AVAILABLE.');
end;
$function$;

revoke all on function public.confirm_physical_lock(uuid) from public;
revoke all on function public.confirm_physical_removal(uuid) from public;
revoke all on function public.mark_clamp_available(uuid) from public;
grant execute on function public.confirm_physical_lock(uuid) to authenticated;
grant execute on function public.confirm_physical_removal(uuid) to authenticated;
grant execute on function public.mark_clamp_available(uuid) to authenticated;

comment on function public.confirm_physical_lock(uuid) is
  'Officer-only audited status update. Records a physical event; it does not operate a lock or device.';
comment on function public.confirm_physical_removal(uuid) is
  'Officer-only audited release record after payment and manual physical removal; sends no hardware command.';

commit;