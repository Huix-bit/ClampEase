begin;

-- Redeployment.
--
-- The previous transition cleared released_by / released_at but left the clamp's
-- unpaid payment sessions alive. A QR link printed for an earlier deployment kept
-- resolving against a clamp that had already been redeployed. Redeployment must
-- revoke stale session state while keeping every historical row and log entry.

create or replace function clampease_private.revoke_open_sessions(p_clamp_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_revoked integer := 0;
begin
  with stale as (
    update public.payments
    set payment_status = 'EXPIRED',
        session_token_hash = pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.gen_random_uuid()::text, 'UTF8')),
          'hex'
        ),
        token_ciphertext = '',
        failed_attempts = 0,
        locked_until = null,
        verification_lock_level = 0,
        verification_window_started_at = null
    where clamp_id = p_clamp_id
      and payment_status in ('PENDING', 'FAILED')
    returning 1
  )
  select pg_catalog.count(*)::integer into v_revoked from stale;

  return v_revoked;
end;
$function$;

comment on function clampease_private.revoke_open_sessions(uuid) is
  'Expires and unlinks unpaid driver sessions for a clamp so a previously issued QR link can never resolve again. Paid payments and their receipt tokens are untouched.';

revoke all on function clampease_private.revoke_open_sessions(uuid) from public, anon, authenticated;

create or replace function public.redeploy_clamp(p_clamp_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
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
      pg_catalog.coalesce(v_released_at::text, 'unknown'),
      v_revoked
    )
  );
end;
$function$;

comment on function public.redeploy_clamp(uuid) is
  'Officer-only audited redeployment. Clears released_by/released_at, expires stale unpaid driver sessions, and preserves all historical vehicle records, paid payments and activity logs.';

-- Keep the earlier name working by delegating to the single implementation.
create or replace function public.mark_clamp_available(p_clamp_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform public.redeploy_clamp(p_clamp_id);
end;
$function$;

revoke all on function public.redeploy_clamp(uuid) from public, anon, authenticated;
revoke all on function public.mark_clamp_available(uuid) from public, anon, authenticated;
grant execute on function public.redeploy_clamp(uuid) to authenticated;
grant execute on function public.mark_clamp_available(uuid) to authenticated;

commit;
