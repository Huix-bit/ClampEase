-- Tests for Migration 015: staff rename their own profile.
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(36);

-- Definition and privileges.
select is(
  (select count(*)::int from pg_proc
   where oid = 'public.update_my_profile(text)'::regprocedure
     and prosecdef and proconfig = array['search_path=""']
     and proowner = (select oid from pg_roles where rolname = 'postgres')),
  1,
  'update_my_profile is SECURITY DEFINER, has an empty search_path and is owned by postgres'
);
select is(
  (select count(*)::int
   from (values ('public', false), ('anon', false), ('authenticated', true), ('service_role', false)) as r(role_name, allowed)
   where has_function_privilege(r.role_name, 'public.update_my_profile(text)', 'EXECUTE') is distinct from r.allowed),
  0,
  'only authenticated may execute update_my_profile (the staff check is inside)'
);
select is((select pronargs::int from pg_proc where oid = 'public.update_my_profile(text)'::regprocedure), 1, 'the RPC takes only a name: no target id, role or email parameter');
select is(has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE'), false, 'authenticated can no longer UPDATE profiles.full_name directly');
select is(has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE'), false, 'authenticated still cannot UPDATE profiles.role');

-- Fixtures: trusted claims create profiles through the Migration 005 trigger.
insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('e1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'self-admin@example.test', '', now(), '{"provider":"email","role":"ADMIN"}', '{"full_name":"Self Admin"}', now(), now()),
  ('e1000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'self-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"Self Officer"}', now(), now()),
  ('e1000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'claimless@example.test', '', now(), '{"provider":"email"}', '{"full_name":"Claimless"}', now(), now());

-- A revoked staff member keeps a profile but loses the claim.
insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values ('e1000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'revoked@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"Revoked Officer"}', now(), now());
update auth.users set raw_app_meta_data = raw_app_meta_data - 'role' where id = 'e1000000-0000-4000-8000-000000000004';

select is((select count(*)::int from public.profiles where id::text like 'e1000000-%'), 3, 'fixtures: ADMIN, OFFICER and the revoked account have profiles');

-- Refused callers.
select set_config('request.jwt.claims', '', true);
set local role anon;
select throws_ok($$select public.update_my_profile('Anon Rename')$$, '42501', null, 'anon cannot call update_my_profile');
reset role;
set local role service_role;
select throws_ok($$select public.update_my_profile('Service Rename')$$, '42501', null, 'service_role has no direct grant on update_my_profile');
reset role;
select set_config('request.jwt.claims', '{"sub":"e1000000-0000-4000-8000-000000000003","role":"authenticated","app_metadata":{}}', true);
set local role authenticated;
select throws_ok($$select public.update_my_profile('Claimless Rename')$$, '42501', 'Staff authentication required', 'a claimless user is refused');
reset role;
select set_config('request.jwt.claims', '{"sub":"e1000000-0000-4000-8000-000000000004","role":"authenticated","app_metadata":{}}', true);
set local role authenticated;
select throws_ok($$select public.update_my_profile('Revoked Rename')$$, '42501', 'Staff authentication required', 'a revoked staff member cannot rename their kept profile');
select throws_ok($$update public.profiles set full_name = 'Revoked Rename' where id = auth.uid()$$, '42501', null, 'a revoked staff member cannot rename themself directly');
reset role;
select is((select full_name from public.profiles where id = 'e1000000-0000-4000-8000-000000000004'), 'Revoked Officer', 'refused calls left the revoked profile unchanged');
select is((select count(*)::int from public.activity_logs where action = 'PROFILE_UPDATED'), 0, 'refused calls wrote no audit entries');

-- OFFICER renames self.
select set_config('request.jwt.claims', '{"sub":"e1000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select is(public.update_my_profile(E'  Officer \t  Renamed  '), 'Officer Renamed', 'OFFICER renames self; whitespace is normalised like the signup helper');
reset role;
select is((select full_name from public.profiles where id = 'e1000000-0000-4000-8000-000000000002'), 'Officer Renamed', 'the OFFICER profile name changed');
select is((select role from public.profiles where id = 'e1000000-0000-4000-8000-000000000002'), 'OFFICER', 'the profile role is unchanged');
select is((select email from public.profiles where id = 'e1000000-0000-4000-8000-000000000002'), 'self-officer@example.test', 'the profile email is unchanged');
select is((select raw_app_meta_data ->> 'role' from auth.users where id = 'e1000000-0000-4000-8000-000000000002'), 'OFFICER', 'the trusted claim is unchanged');
select is(
  (select count(*)::int from public.activity_logs
   where action = 'PROFILE_UPDATED' and user_id = 'e1000000-0000-4000-8000-000000000002' and clamp_id is null
     and description = 'Changed display name from "Self Officer" to "Officer Renamed".'),
  1,
  'the rename is audited against the OFFICER'
);

-- Cannot rename others, cannot change role.
set local role authenticated;
select throws_ok($$update public.profiles set full_name = 'Hijacked' where id = 'e1000000-0000-4000-8000-000000000001'$$, '42501', null, 'OFFICER cannot rename the ADMIN directly');
select throws_ok($$update public.profiles set full_name = 'Direct Rename' where id = auth.uid()$$, '42501', null, 'OFFICER cannot bypass the audited RPC with a direct UPDATE');
select throws_ok($$select public.update_my_profile(p_full_name => 'X Name', p_role => 'ADMIN')$$, '42883', null, 'there is no role argument to pass');
select is(public.update_my_profile('ADMIN'), 'ADMIN', 'a name that looks like a role is only a display name');
reset role;
select is((select role from public.profiles where id = 'e1000000-0000-4000-8000-000000000002'), 'OFFICER', 'the profile role stays OFFICER');
select is((select raw_app_meta_data ->> 'role' from auth.users where id = 'e1000000-0000-4000-8000-000000000002'), 'OFFICER', 'the trusted claim stays OFFICER');
select is((select full_name from public.profiles where id = 'e1000000-0000-4000-8000-000000000001'), 'Self Admin', 'the ADMIN profile was not touched by the OFFICER');

-- Invalid names are refused, not replaced with a fallback.
set local role authenticated;
select throws_ok($$select public.update_my_profile(null)$$, '22023', 'Display name must be between 2 and 80 characters', 'a null name is refused');
select throws_ok($$select public.update_my_profile(E' \t\n ')$$, '22023', 'Display name must be between 2 and 80 characters', 'a blank name is refused');
select throws_ok($$select public.update_my_profile('A')$$, '22023', 'Display name must be between 2 and 80 characters', 'a one-character name is refused');
select throws_ok($$select public.update_my_profile(repeat('x', 81))$$, '22023', 'Display name must be between 2 and 80 characters', 'an 81-character name is refused rather than truncated');
reset role;
select is((select full_name from public.profiles where id = 'e1000000-0000-4000-8000-000000000002'), 'ADMIN', 'invalid names left the profile unchanged');

-- Same name is a no-op; the audit trail counts only real changes.
set local role authenticated;
select lives_ok($$select public.update_my_profile('ADMIN')$$, 'saving the current name succeeds');
reset role;
select is((select count(*)::int from public.activity_logs where action = 'PROFILE_UPDATED' and user_id = 'e1000000-0000-4000-8000-000000000002'), 2, 'only the two real renames were audited');

-- ADMIN renames only their own row.
select set_config('request.jwt.claims', '{"sub":"e1000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select is(public.update_my_profile('Admin Renamed'), 'Admin Renamed', 'ADMIN renames self');
select throws_ok($$update public.profiles set full_name = 'Admin Override' where id = 'e1000000-0000-4000-8000-000000000002'$$, '42501', null, 'ADMIN can no longer rename another profile directly (unaudited)');
reset role;
select is((select full_name from public.profiles where id = 'e1000000-0000-4000-8000-000000000002'), 'ADMIN', 'the OFFICER name is unchanged by the ADMIN');

select * from finish();
rollback;
