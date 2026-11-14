begin;

-- The Staging catalog audit confirmed that application migrations create
-- objects as postgres. Default ACLs belong to their owner, so keep this change
-- scoped to that role; in particular, do not alter Supabase-managed defaults
-- owned by supabase_admin. Table defaults are restricted to public only.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;

-- This explicitly documents the high-risk authenticated defaults found in the
-- Staging catalog (and is safe if those privileges were already removed above).
alter default privileges for role postgres in schema public
  revoke maintain, references, trigger, truncate on tables from authenticated;

-- No sequence-default change is needed: the Staging audit found no anon,
-- authenticated, or PUBLIC grants on postgres-owned public sequences. Leave
-- service_role and supabase_admin sequence defaults untouched.

alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;

-- The event trigger is invoked by PostgreSQL's event-trigger mechanism; callers
-- do not need EXECUTE. Preserve the ensure_rls attachment while removing every
-- direct client grant on the SECURITY DEFINER function.
revoke all on function public.rls_auto_enable() from public, anon, authenticated;

-- Revoke the broad per-function grants from the reviewed application API, then
-- restore only the callable roles required by each RPC. This is intentionally
-- object-specific and does not alter function defaults in other schemas.
revoke all on function public.verify_driver_session(text, text) from public, anon, authenticated;
revoke all on function public.get_driver_receipt(text) from public, anon, authenticated;
revoke all on function public.current_staff_identity() from public, anon, authenticated;
revoke all on function public.payment_payer_details(uuid) from public, anon, authenticated;
revoke all on function public.confirm_physical_lock(uuid) from public, anon, authenticated;
revoke all on function public.confirm_physical_removal(uuid) from public, anon, authenticated;
revoke all on function public.redeploy_clamp(uuid) from public, anon, authenticated;
revoke all on function public.mark_clamp_available(uuid) from public, anon, authenticated;
revoke all on function public.provision_staff_member(text, text, text) from public, anon, authenticated;
revoke all on function public.revoke_staff_member(text) from public, anon, authenticated;

-- Required application RPC grants, also established by migration 009.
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

comment on function public.rls_auto_enable() is
  'Internal event-trigger function attached to ensure_rls. PostgreSQL dispatches the event trigger without caller EXECUTE; direct client execution is revoked.';

commit;
