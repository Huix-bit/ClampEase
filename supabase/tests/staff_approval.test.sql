-- Tests for Migration 014: ADMIN staff approval RPCs.
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(46);

-- Definitions and privileges.
select is(
  (select count(*)::int from pg_proc
   where oid in ('public.list_pending_staff()'::regprocedure, 'public.list_staff_members()'::regprocedure,
                 'public.approve_staff_member(uuid,text)'::regprocedure, 'public.admin_revoke_staff_member(uuid)'::regprocedure)
     and prosecdef and proconfig = array['search_path=""']
     and proowner = (select oid from pg_roles where rolname = 'postgres')),
  4,
  'all four staff RPCs are SECURITY DEFINER, have an empty search_path and are owned by postgres'
);
select is(
  (select count(*)::int
   from unnest(array['public.list_pending_staff()', 'public.list_staff_members()',
                     'public.approve_staff_member(uuid,text)', 'public.admin_revoke_staff_member(uuid)']) as f(sig)
   cross join (values ('public', false), ('anon', false), ('authenticated', true), ('service_role', false)) as r(role_name, allowed)
   where has_function_privilege(r.role_name, f.sig, 'EXECUTE') is distinct from r.allowed),
  0,
  'only authenticated may execute the staff RPCs (the ADMIN check is inside)'
);

-- Fixtures: trusted claims create profiles through the Migration 005 trigger.
insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('d1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'approver-admin@example.test', '', now(), '{"provider":"email","role":"ADMIN"}', '{}', now(), now()),
  ('d1000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'plain-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{}', now(), now()),
  ('d1000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'Pending.Person@Example.test', '', now(), '{"provider":"email"}', '{"full_name":"Pending Person"}', now(), now()),
  ('d1000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'unconfirmed@example.test', '', null, '{"provider":"email"}', '{}', now(), now());

-- OFFICER is refused everywhere.
select set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select throws_ok($$select * from public.list_pending_staff()$$, '42501', 'Staff authentication required', 'an OFFICER cannot list pending accounts');
select throws_ok($$select * from public.list_staff_members()$$, '42501', 'Staff authentication required', 'an OFFICER cannot list staff');
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000003', 'OFFICER')$$, '42501', 'Staff authentication required', 'an OFFICER cannot approve staff');
select throws_ok($$select public.admin_revoke_staff_member('d1000000-0000-4000-8000-000000000001')$$, '42501', 'Staff authentication required', 'an OFFICER cannot revoke staff');
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000002', 'ADMIN')$$, '42501', 'Staff authentication required', 'an OFFICER cannot promote themself');
reset role;

-- Claimless JWT, anon and service_role are refused.
select set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000003","role":"authenticated","app_metadata":{}}', true);
set local role authenticated;
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000003', 'ADMIN')$$, '42501', 'Staff authentication required', 'a pending user cannot approve themself');
reset role;
select set_config('request.jwt.claims', '', true);
set local role anon;
select throws_ok($$select * from public.list_pending_staff()$$, '42501', null, 'anon cannot list pending accounts');
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000003', 'ADMIN')$$, '42501', null, 'anon cannot approve staff');
reset role;
set local role service_role;
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000003', 'ADMIN')$$, '42501', null, 'service_role has no direct grant on approve_staff_member');
reset role;

select is((select raw_app_meta_data ->> 'role' from auth.users where id = 'd1000000-0000-4000-8000-000000000003'), null, 'refused calls granted no role');
select is((select count(*)::int from public.activity_logs where action like 'STAFF_%'), 0, 'refused calls wrote no audit entries');

-- ADMIN lists accounts.
select set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select is((select count(*)::int from public.list_pending_staff() where user_id in ('d1000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000004')), 2, 'pending list contains both role-less accounts');
select is((select count(*)::int from public.list_pending_staff() where user_id in ('d1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')), 0, 'pending list excludes staff');
select is((select email_confirmed from public.list_pending_staff() where user_id = 'd1000000-0000-4000-8000-000000000004'), false, 'pending list flags the unconfirmed email');
select is((select email from public.list_pending_staff() where user_id = 'd1000000-0000-4000-8000-000000000003'), 'pending.person@example.test', 'pending emails are normalised');
select is((select count(*)::int from public.list_staff_members() where user_id in ('d1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')), 2, 'staff list contains the ADMIN and the OFFICER');

-- Validation and self-protection.
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000004', 'OFFICER')$$, '22023', 'The account email address has not been confirmed', 'an unconfirmed email is refused');
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000003', 'SUPERUSER')$$, '22023', 'Role must be ADMIN or OFFICER', 'an unknown role is refused');
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-0000000000ff', 'OFFICER')$$, 'P0002', 'Staff account was not found', 'an unknown account is refused');
select throws_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000001', 'OFFICER')$$, '42501', 'You cannot remove your own administrator role', 'an ADMIN cannot demote themself');
select throws_ok($$select public.admin_revoke_staff_member('d1000000-0000-4000-8000-000000000001')$$, '42501', 'You cannot revoke your own staff access', 'an ADMIN cannot revoke themself');
select throws_ok($$select public.admin_revoke_staff_member('d1000000-0000-4000-8000-000000000004')$$, '22023', 'This account has no staff role to revoke', 'revoking a role-less account is refused');
select lives_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000001', 'ADMIN')$$, 'confirming the ADMIN''s own current role is a harmless no-op');

-- Approve the pending account as OFFICER.
select lives_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000003', 'OFFICER')$$, 'ADMIN approves a confirmed pending account as OFFICER');
select is((select count(*)::int from public.list_pending_staff() where user_id = 'd1000000-0000-4000-8000-000000000003'), 0, 'the approved account leaves the pending list');
select is((select role from public.list_staff_members() where user_id = 'd1000000-0000-4000-8000-000000000003'), 'OFFICER', 'the approved account appears as OFFICER');
reset role;

select is((select raw_app_meta_data ->> 'role' from auth.users where id = 'd1000000-0000-4000-8000-000000000003'), 'OFFICER', 'the trusted claim is OFFICER');
select is((select raw_app_meta_data ->> 'provider' from auth.users where id = 'd1000000-0000-4000-8000-000000000003'), 'email', 'other app_metadata keys are preserved');
select is((select role from public.profiles where id = 'd1000000-0000-4000-8000-000000000003'), 'OFFICER', 'a profile was created with the role');
select is((select full_name from public.profiles where id = 'd1000000-0000-4000-8000-000000000003'), 'Pending Person', 'the profile name comes from the signup metadata');
select is((select email from public.profiles where id = 'd1000000-0000-4000-8000-000000000003'), 'pending.person@example.test', 'the profile email is normalised');
select is(
  (select count(*)::int from public.activity_logs
   where action = 'STAFF_APPROVED' and user_id = 'd1000000-0000-4000-8000-000000000001'
     and description = 'Administrator approved pending.person@example.test as OFFICER.'),
  1,
  'the approval is audited against the ADMIN'
);
select is((select count(*)::int from public.activity_logs where action like 'STAFF_%'), 1, 'the self no-op wrote no audit entry');

-- Promote, then revoke.
set local role authenticated;
select lives_ok($$select public.approve_staff_member('d1000000-0000-4000-8000-000000000003', 'ADMIN')$$, 'ADMIN promotes the OFFICER to ADMIN');
reset role;
select is((select role from public.profiles where id = 'd1000000-0000-4000-8000-000000000003'), 'ADMIN', 'the profile role follows the promotion');
select is((select count(*)::int from public.activity_logs where action = 'STAFF_ROLE_CHANGED' and user_id = 'd1000000-0000-4000-8000-000000000001'), 1, 'the role change is audited');

set local role authenticated;
select lives_ok($$select public.admin_revoke_staff_member('d1000000-0000-4000-8000-000000000003')$$, 'ADMIN revokes another staff member');
select is((select count(*)::int from public.list_pending_staff() where user_id = 'd1000000-0000-4000-8000-000000000003'), 1, 'the revoked account returns to the pending list');
reset role;
select is((select raw_app_meta_data ? 'role' from auth.users where id = 'd1000000-0000-4000-8000-000000000003'), false, 'the trusted claim is removed');
select is((select raw_app_meta_data ->> 'provider' from auth.users where id = 'd1000000-0000-4000-8000-000000000003'), 'email', 'other app_metadata keys survive revocation');
select is((select count(*)::int from public.profiles where id = 'd1000000-0000-4000-8000-000000000003'), 1, 'the profile row is kept for history');
select is(
  (select count(*)::int from public.activity_logs
   where action = 'STAFF_REVOKED' and user_id = 'd1000000-0000-4000-8000-000000000001'
     and description = 'Administrator removed the ADMIN role from pending.person@example.test.'),
  1,
  'the revocation is audited against the ADMIN'
);

-- The ADMIN still holds their own role throughout.
select is((select raw_app_meta_data ->> 'role' from auth.users where id = 'd1000000-0000-4000-8000-000000000001'), 'ADMIN', 'the acting ADMIN kept their role');
select is((select raw_app_meta_data ->> 'role' from auth.users where id = 'd1000000-0000-4000-8000-000000000004'), null, 'the unconfirmed account never received a role');

select * from finish();
rollback;
