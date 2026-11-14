begin;

-- SECURITY DEFINER and execute-privilege audit.
--
-- Postgres grants EXECUTE on a new function to PUBLIC by default, and Supabase
-- additionally ships default privileges that hand function execute rights to anon
-- and authenticated. Earlier migrations revoked per function, which is easy to
-- forget for anything added later. This migration:
--   1. tightens the role helper so it cannot be satisfied without a real identity,
--   2. strips execute rights from every function already in schema public,
--   3. re-grants only the reviewed boundary, and
--   4. removes the default-privilege shortcut for future functions.

create or replace function clampease_private.has_staff_role(p_roles text[])
returns boolean
language sql
stable
set search_path = ''
as $function$
  select coalesce(clampease_private.staff_role_from_claims() = any (p_roles), false)
$function$;

comment on function clampease_private.has_staff_role(text[]) is
  'True only when auth.uid() is present, the JWT role claim is authenticated, and app_metadata.role is one of the requested staff roles.';

revoke all on function clampease_private.has_staff_role(text[]) from public;
grant execute on function clampease_private.has_staff_role(text[]) to authenticated;

-- Shared guard for staff-only SECURITY DEFINER boundaries.
create or replace function clampease_private.assert_staff(p_roles text[])
returns uuid
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null or not clampease_private.has_staff_role(p_roles) then
    raise exception 'Staff authentication required' using errcode = '42501';
  end if;
  return v_actor;
end;
$function$;

revoke all on function clampease_private.assert_staff(text[]) from public, anon, authenticated;

do $audit$
declare
  v_signature text;
begin
  for v_signature in
    select pg_catalog.format('%I.%I(%s)', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid))
    from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated', v_signature);
  end loop;
end;
$audit$;

-- Reviewed public boundary. Each entry is a deliberate, minimal grant.
grant execute on function public.verify_driver_session(text, text) to anon, authenticated;
grant execute on function public.get_driver_receipt(text) to anon, authenticated;

grant execute on function public.current_staff_identity() to authenticated;
grant execute on function public.payment_payer_details(uuid) to authenticated;
grant execute on function public.confirm_physical_lock(uuid) to authenticated;
grant execute on function public.confirm_physical_removal(uuid) to authenticated;
grant execute on function public.redeploy_clamp(uuid) to authenticated;
grant execute on function public.mark_clamp_available(uuid) to authenticated;

grant execute on function public.provision_staff_member(text, text, text) to service_role;
grant execute on function public.revoke_staff_member(text) to service_role;

alter default privileges in schema public revoke all on functions from public;
alter default privileges in schema public revoke all on functions from anon;
alter default privileges in schema public revoke all on functions from authenticated;

comment on function public.verify_driver_session(text, text) is
  'SECURITY DEFINER, anon-callable. Reads one payment by session-token hash, writes only failed_attempts/locked_until/escalation state and an activity log. Returns fine details only when the plate matches.';
comment on function public.get_driver_receipt(text) is
  'SECURITY DEFINER, anon-callable, STABLE and write-free. Returns receipt fields only when the hashed receipt token belongs to a PAID payment.';
comment on function public.confirm_physical_lock(uuid) is
  'SECURITY DEFINER, authenticated. Requires a staff role claim plus auth.uid(); records a physical event and sends no hardware command.';
comment on function public.confirm_physical_removal(uuid) is
  'SECURITY DEFINER, authenticated. Requires a staff role claim plus auth.uid() and a PAID deployment.';
comment on function public.payment_payer_details(uuid) is
  'SECURITY DEFINER, authenticated. ADMIN-only and writes a PAYER_DETAILS_VIEWED activity log on every call.';
comment on function public.provision_staff_member(text, text, text) is
  'SECURITY DEFINER, service_role only. The single trusted path that assigns a staff role claim.';
comment on function public.revoke_staff_member(text) is
  'SECURITY DEFINER, service_role only. Removes a staff role claim.';

commit;
