-- Migration 014: ADMIN-only staff approval from the officer portal.
--
-- Until now a role could only be granted with the service-role key through
-- scripts/provision-staff.mjs (provision_staff_member / revoke_staff_member,
-- Migrations 005 and 012). These RPCs let a signed-in ADMIN do the same through
-- the normal session, so the service-role key never reaches the application.
--
-- They reuse the provisioning logic exactly: the trusted role lives only in
-- auth.users.raw_app_meta_data.role, the profile row is created with
-- clampease_private.normalise_staff_name, and revocation strips the claim while
-- keeping the profile for historical attribution. Additional checks:
--   * caller must hold the trusted ADMIN claim (clampease_private.assert_staff);
--   * the target's email must be confirmed before any role is granted;
--   * an ADMIN cannot revoke their own access or demote themself;
--   * every change writes an activity_logs entry attributed to the ADMIN.
--
-- Note: a revoked user's existing JWT keeps its old claim until it refreshes.
-- The application re-reads the claim from the Auth server on every request
-- (supabase.auth.getUser), so portal access ends immediately.

begin;

create or replace function public.list_pending_staff()
returns table (user_id uuid, email text, full_name text, email_confirmed boolean, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform clampease_private.assert_staff(array['ADMIN']);

  return query
  select u.id,
         pg_catalog.lower(pg_catalog.btrim(u.email::text)),
         p.full_name,
         u.email_confirmed_at is not null,
         u.created_at
  from auth.users as u
  left join public.profiles as p on p.id = u.id
  where u.deleted_at is null
    and u.email is not null
    and coalesce(u.raw_app_meta_data ->> 'role', '') not in ('ADMIN', 'OFFICER')
  order by u.created_at desc;
end;
$function$;

create or replace function public.list_staff_members()
returns table (user_id uuid, email text, full_name text, role text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform clampease_private.assert_staff(array['ADMIN']);

  return query
  select u.id,
         pg_catalog.lower(pg_catalog.btrim(u.email::text)),
         p.full_name,
         u.raw_app_meta_data ->> 'role',
         u.created_at
  from auth.users as u
  left join public.profiles as p on p.id = u.id
  where u.deleted_at is null
    and u.raw_app_meta_data ->> 'role' in ('ADMIN', 'OFFICER')
  order by u.raw_app_meta_data ->> 'role', pg_catalog.lower(u.email::text);
end;
$function$;

create or replace function public.approve_staff_member(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_email text;
  v_confirmed_at timestamptz;
  v_claims jsonb;
  v_user_meta jsonb;
  v_current text;
begin
  if p_user_id is null then
    raise exception 'Staff account was not found' using errcode = 'P0002';
  end if;
  if p_role is null or p_role not in ('ADMIN', 'OFFICER') then
    raise exception 'Role must be ADMIN or OFFICER' using errcode = '22023';
  end if;
  if p_user_id = v_actor and p_role <> 'ADMIN' then
    raise exception 'You cannot remove your own administrator role' using errcode = '42501';
  end if;

  select pg_catalog.lower(pg_catalog.btrim(u.email::text)), u.email_confirmed_at,
         pg_catalog.to_jsonb(u.raw_app_meta_data), pg_catalog.to_jsonb(u.raw_user_meta_data)
    into v_email, v_confirmed_at, v_claims, v_user_meta
  from auth.users as u
  where u.id = p_user_id and u.deleted_at is null
  for update;

  if not found then
    raise exception 'Staff account was not found' using errcode = 'P0002';
  end if;
  if v_email is null or v_email = '' then
    raise exception 'A staff account requires a verified email address' using errcode = '23514';
  end if;
  if v_confirmed_at is null then
    raise exception 'The account email address has not been confirmed' using errcode = '22023';
  end if;

  v_current := case when v_claims ->> 'role' in ('ADMIN', 'OFFICER') then v_claims ->> 'role' else null end;
  if v_current is not distinct from p_role then
    return;
  end if;

  update auth.users
  set raw_app_meta_data = pg_catalog.jsonb_set(coalesce(v_claims, '{}'::jsonb), '{role}', pg_catalog.to_jsonb(p_role))
  where id = p_user_id;

  -- Keep an existing display name (a previously revoked profile); otherwise
  -- derive one exactly as the signup trigger does.
  insert into public.profiles (id, full_name, email, role)
  values (
    p_user_id,
    clampease_private.normalise_staff_name(v_user_meta ->> 'full_name', v_email),
    v_email,
    p_role
  )
  on conflict (id) do update
    set email = excluded.email,
        role = excluded.role;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (
    v_actor,
    null,
    case when v_current is null then 'STAFF_APPROVED' else 'STAFF_ROLE_CHANGED' end,
    case
      when v_current is null then pg_catalog.format('Administrator approved %s as %s.', v_email, p_role)
      else pg_catalog.format('Administrator changed %s from %s to %s.', v_email, v_current, p_role)
    end
  );
end;
$function$;

create or replace function public.admin_revoke_staff_member(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_email text;
  v_claims jsonb;
  v_current text;
begin
  if p_user_id is null then
    raise exception 'Staff account was not found' using errcode = 'P0002';
  end if;
  if p_user_id = v_actor then
    raise exception 'You cannot revoke your own staff access' using errcode = '42501';
  end if;

  select pg_catalog.lower(pg_catalog.btrim(u.email::text)), pg_catalog.to_jsonb(u.raw_app_meta_data)
    into v_email, v_claims
  from auth.users as u
  where u.id = p_user_id and u.deleted_at is null
  for update;

  if not found then
    raise exception 'Staff account was not found' using errcode = 'P0002';
  end if;

  v_current := case when v_claims ->> 'role' in ('ADMIN', 'OFFICER') then v_claims ->> 'role' else null end;
  if v_current is null then
    raise exception 'This account has no staff role to revoke' using errcode = '22023';
  end if;

  -- Same as revoke_staff_member: strip the claim, keep the profile for history.
  update auth.users
  set raw_app_meta_data = coalesce(v_claims, '{}'::jsonb) - 'role'
  where id = p_user_id;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (v_actor, null, 'STAFF_REVOKED', pg_catalog.format('Administrator removed the %s role from %s.', v_current, v_email));
end;
$function$;

comment on function public.list_pending_staff() is
  'SECURITY DEFINER, ADMIN only. Lists non-deleted Auth accounts without a trusted staff claim.';
comment on function public.list_staff_members() is
  'SECURITY DEFINER, ADMIN only. Lists Auth accounts holding the trusted ADMIN or OFFICER claim.';
comment on function public.approve_staff_member(uuid, text) is
  'SECURITY DEFINER, ADMIN only. Grants or changes a staff role for an email-confirmed account; an ADMIN cannot demote themself. Audited.';
comment on function public.admin_revoke_staff_member(uuid) is
  'SECURITY DEFINER, ADMIN only. Removes a staff role claim (profile kept for history); an ADMIN cannot revoke themself. Audited.';

revoke all on function public.list_pending_staff() from public, anon, authenticated, service_role;
revoke all on function public.list_staff_members() from public, anon, authenticated, service_role;
revoke all on function public.approve_staff_member(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_revoke_staff_member(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_pending_staff() to authenticated;
grant execute on function public.list_staff_members() to authenticated;
grant execute on function public.approve_staff_member(uuid, text) to authenticated;
grant execute on function public.admin_revoke_staff_member(uuid) to authenticated;

commit;
