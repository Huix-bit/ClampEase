-- Migration 015: staff edit their own display name ("My profile").
--
-- Any active staff member (trusted ADMIN or OFFICER claim) may rename their own
-- profile through the reviewed RPC below. It:
--   * resolves the caller only from auth.uid() (no target parameter), so it can
--     never touch another row;
--   * validates with clampease_private.normalise_staff_name, but refuses input
--     the helper would otherwise replace with a fallback, so a bad name is an
--     error rather than a silent rename to the email local part or "Officer";
--   * changes full_name only: role, email and the trusted claim are untouched;
--   * writes an activity_logs entry for every real change.
--
-- Migration 002 granted `authenticated` a direct column UPDATE on
-- profiles.full_name (policy profiles_update_self_or_admin), which let an ADMIN
-- rename anyone and any profile owner (including a revoked one) rename
-- themself without an audit entry. That column grant is revoked so this RPC is
-- the only write path for display names. The notify_telegram column grant and
-- its policy are unchanged.

begin;

revoke update (full_name) on table public.profiles from public, anon, authenticated;

create or replace function public.update_my_profile(p_full_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN', 'OFFICER']);
  v_cleaned text;
  v_name text;
  v_previous text;
begin
  -- Same cleaning as normalise_staff_name, used only to detect its fallbacks.
  v_cleaned := pg_catalog.btrim(
    pg_catalog.regexp_replace(coalesce(p_full_name, ''), '[[:cntrl:][:space:]]+', ' ', 'g')
  );
  v_name := clampease_private.normalise_staff_name(p_full_name, null);
  if pg_catalog.length(v_cleaned) not between 2 and 80 or v_name is distinct from v_cleaned then
    raise exception 'Display name must be between 2 and 80 characters' using errcode = '22023';
  end if;

  select p.full_name
    into v_previous
  from public.profiles as p
  where p.id = v_actor
  for update;

  if not found then
    raise exception 'Staff profile was not found' using errcode = 'P0002';
  end if;

  -- Saving the same name is a no-op and is not audited.
  if v_previous is distinct from v_name then
    update public.profiles
    set full_name = v_name
    where id = v_actor;

    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (
      v_actor,
      null,
      'PROFILE_UPDATED',
      pg_catalog.format('Changed display name from "%s" to "%s".', v_previous, v_name)
    );
  end if;

  return v_name;
end;
$function$;

comment on function public.update_my_profile(text) is
  'SECURITY DEFINER, ADMIN or OFFICER. Renames the caller''s own profile (auth.uid()) only; never changes role or email. Audited.';

revoke all on function public.update_my_profile(text) from public, anon, authenticated, service_role;
grant execute on function public.update_my_profile(text) to authenticated;

commit;
