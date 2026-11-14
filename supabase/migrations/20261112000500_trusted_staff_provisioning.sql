begin;

-- Trusted staff provisioning.
--
-- Supabase Auth is the only source of identity. Roles are derived exclusively from
-- auth.users.raw_app_meta_data.role, which can only be written with the service-role
-- key or by direct database administration. raw_user_meta_data (user_metadata) is
-- editable by the signed-in user through supabase.auth.updateUser() and is therefore
-- never consulted for authorisation.

create or replace function clampease_private.normalise_staff_name(p_raw text, p_email text)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_cleaned text;
  v_email_local text;
begin
  v_cleaned := pg_catalog.btrim(
    pg_catalog.left(
      pg_catalog.regexp_replace(pg_catalog.coalesce(p_raw, ''), '[[:cntrl:][:space:]]+', ' ', 'g'),
      80
    )
  );

  if pg_catalog.length(v_cleaned) between 2 and 80 then
    return v_cleaned;
  end if;

  v_email_local := pg_catalog.btrim(
    pg_catalog.left(
      pg_catalog.split_part(pg_catalog.coalesce(p_email, ''), '@', 1),
      80
    )
  );

  if pg_catalog.length(v_email_local) between 2 and 80 then
    return v_email_local;
  end if;

  return 'Officer';
end;
$function$;

revoke all on function clampease_private.normalise_staff_name(text, text) from public, anon, authenticated;

create or replace function clampease_private.staff_role_from_claims()
returns text
language sql
stable
set search_path = ''
as $function$
  select case
    when auth.jwt() ->> 'role' is distinct from 'authenticated' then null
    when auth.jwt() -> 'app_metadata' ->> 'role' in ('ADMIN', 'OFFICER')
      then auth.jwt() -> 'app_metadata' ->> 'role'
    else null
  end
$function$;

revoke all on function clampease_private.staff_role_from_claims() from public;
grant execute on function clampease_private.staff_role_from_claims() to authenticated;

comment on function clampease_private.staff_role_from_claims() is
  'Returns the trusted staff role from the verified JWT app_metadata claim, or null when the caller is anonymous or unprovisioned.';

-- Only provision a profile row when the trusted claim is present. A self-service
-- signup therefore receives an auth.users row and nothing else.
create or replace function clampease_private.create_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role text;
begin
  v_role := case
    when new.raw_app_meta_data ->> 'role' in ('ADMIN', 'OFFICER')
      then new.raw_app_meta_data ->> 'role'
    else null
  end;

  if v_role is null then
    return new;
  end if;

  if new.email is null or pg_catalog.btrim(new.email) = '' then
    raise exception 'A staff account requires a verified email address' using errcode = '23514';
  end if;

  insert into public.profiles (id, full_name, email, role)
  values (
    new.id,
    clampease_private.normalise_staff_name(new.raw_user_meta_data ->> 'full_name', new.email),
    pg_catalog.lower(pg_catalog.btrim(new.email)),
    v_role
  )
  on conflict (id) do update
    set full_name = excluded.full_name,
        email = excluded.email,
        role = excluded.role;

  return new;
end;
$function$;

revoke all on function clampease_private.create_profile_for_auth_user() from public, anon, authenticated;

-- Keep the display role in step with the trusted claim when an administrator
-- promotes or demotes an account. Removing the claim does not delete the profile
-- row, because vehicle_records.officer_id and activity history reference it.
create or replace function clampease_private.sync_profile_role_from_claims()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role text;
begin
  if new.raw_app_meta_data ->> 'role' is not distinct from old.raw_app_meta_data ->> 'role' then
    return new;
  end if;

  v_role := case
    when new.raw_app_meta_data ->> 'role' in ('ADMIN', 'OFFICER')
      then new.raw_app_meta_data ->> 'role'
    else null
  end;

  if v_role is null then
    return new;
  end if;

  update public.profiles
  set role = v_role
  where id = new.id;

  return new;
end;
$function$;

revoke all on function clampease_private.sync_profile_role_from_claims() from public, anon, authenticated;

drop trigger if exists auth_user_sync_profile_role on auth.users;
create trigger auth_user_sync_profile_role after update of raw_app_meta_data on auth.users
for each row execute function clampease_private.sync_profile_role_from_claims();

-- The trusted provisioning boundary. Executable only with the service-role key,
-- which must be held on a trusted server and never shipped to a browser.
create or replace function public.provision_staff_member(
  p_email text,
  p_role text,
  p_full_name text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_email text;
  v_user_id uuid;
  v_claims jsonb;
begin
  v_email := pg_catalog.lower(pg_catalog.btrim(pg_catalog.coalesce(p_email, '')));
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
    pg_catalog.coalesce(v_claims, '{}'::jsonb),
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

comment on function public.provision_staff_member(text, text, text) is
  'Service-role-only boundary that assigns ADMIN/OFFICER in app_metadata and creates the matching profile row.';

-- Revocation strips the trusted claim. The profile row is retained so officer
-- attribution on historical vehicle records and activity logs stays intact.
create or replace function public.revoke_staff_member(p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_email text;
  v_user_id uuid;
  v_claims jsonb;
begin
  v_email := pg_catalog.lower(pg_catalog.btrim(pg_catalog.coalesce(p_email, '')));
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
  set raw_app_meta_data = pg_catalog.coalesce(v_claims, '{}'::jsonb) - 'role'
  where id = v_user_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, null, 'STAFF_REVOKED', pg_catalog.format('Trusted staff role removed from %s.', v_email));
end;
$function$;

comment on function public.revoke_staff_member(text) is
  'Service-role-only boundary that removes the trusted role claim from a staff account.';

-- Identity probe: proves which identity Postgres resolved from the caller's JWT.
-- SECURITY INVOKER so it can only ever report the caller's own claims.
create or replace function public.current_staff_identity()
returns table (user_id uuid, role text, is_staff boolean)
language sql
stable
security invoker
set search_path = ''
as $function$
  select auth.uid(),
         clampease_private.staff_role_from_claims(),
         coalesce(clampease_private.staff_role_from_claims() is not null, false)
$function$;

comment on function public.current_staff_identity() is
  'Returns the identity and trusted role resolved from the caller''s Supabase JWT so the application can confirm RLS sees the expected principal.';

revoke all on function public.provision_staff_member(text, text, text) from public, anon, authenticated;
revoke all on function public.revoke_staff_member(text) from public, anon, authenticated;
revoke all on function public.current_staff_identity() from public, anon;
grant execute on function public.provision_staff_member(text, text, text) to service_role;
grant execute on function public.revoke_staff_member(text) to service_role;
grant execute on function public.current_staff_identity() to authenticated;

commit;
