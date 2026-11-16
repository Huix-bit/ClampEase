-- Tests for Migration 013: public.update_system_settings(boolean).
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(24);

-- Definition and privileges.
select ok((select prosecdef from pg_proc where oid = 'public.update_system_settings(boolean)'::regprocedure), 'update_system_settings is SECURITY DEFINER');
select is((select proconfig from pg_proc where oid = 'public.update_system_settings(boolean)'::regprocedure), array['search_path=""'], 'update_system_settings has an empty search_path');
select is((select pg_get_userbyid(proowner) from pg_proc where oid = 'public.update_system_settings(boolean)'::regprocedure), 'postgres', 'update_system_settings is owned by postgres');
select is(has_function_privilege('public', 'public.update_system_settings(boolean)', 'EXECUTE'), false, 'PUBLIC cannot execute update_system_settings');
select is(has_function_privilege('anon', 'public.update_system_settings(boolean)', 'EXECUTE'), false, 'anon cannot execute update_system_settings');
select is(has_function_privilege('authenticated', 'public.update_system_settings(boolean)', 'EXECUTE'), true, 'authenticated can call update_system_settings (the role check is inside)');
select is(has_function_privilege('service_role', 'public.update_system_settings(boolean)', 'EXECUTE'), false, 'service_role has no direct update_system_settings grant');
select is((select prosrc not ilike '%simulated_payments_enabled%' from pg_proc where oid = 'public.update_system_settings(boolean)'::regprocedure), true, 'update_system_settings never references the simulation switch');

-- Fixtures: trusted claims create matching profiles through the Migration 005 trigger.
insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('e1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'settings-admin@example.test', '', now(), '{"provider":"email","role":"ADMIN"}', '{}', now(), now()),
  ('e1000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'settings-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{}', now(), now());

update public.system_settings set telegram_notifications_enabled = true, simulated_payments_enabled = false where id = 1;

-- ADMIN: changes are applied and audited; repeating a value is a no-op.
select set_config('request.jwt.claims', '{"sub":"e1000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select is(public.update_system_settings(false), false, 'ADMIN can disable Telegram notifications');
select is(public.update_system_settings(false), false, 'saving the same value succeeds');
select throws_ok($$select public.update_system_settings(null)$$, '22023', 'Telegram notification setting is required', 'a NULL setting is rejected');
select throws_ok($$update public.system_settings set simulated_payments_enabled = true where id = 1$$, '42501', null, 'ADMIN still cannot change the simulation switch directly');
reset role;

select is((select telegram_notifications_enabled from public.system_settings where id = 1), false, 'the Telegram setting is now disabled');
select is((select count(*)::int from public.activity_logs where action = 'SETTINGS_UPDATED'), 1, 'only the real change was audited');
select is(
  (select user_id from public.activity_logs where action = 'SETTINGS_UPDATED'),
  'e1000000-0000-4000-8000-000000000001'::uuid,
  'the audit entry records the administrator'
);

set local role authenticated;
select is(public.update_system_settings(true), true, 'ADMIN can re-enable Telegram notifications');
reset role;
select is((select telegram_notifications_enabled from public.system_settings where id = 1), true, 'the Telegram setting is enabled again');
select is((select count(*)::int from public.activity_logs where action = 'SETTINGS_UPDATED'), 2, 'the second change was audited');

-- OFFICER and claimless JWTs are refused; the value does not change.
select set_config('request.jwt.claims', '{"sub":"e1000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select throws_ok($$select public.update_system_settings(false)$$, '42501', 'Staff authentication required', 'an OFFICER cannot change system settings');
reset role;

select set_config('request.jwt.claims', '{"sub":"e1000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{}}', true);
set local role authenticated;
select throws_ok($$select public.update_system_settings(false)$$, '42501', 'Staff authentication required', 'a JWT without a staff claim cannot change system settings');
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
select throws_ok($$select public.update_system_settings(false)$$, '42501', null, 'anon cannot call update_system_settings');
reset role;

select is((select telegram_notifications_enabled from public.system_settings where id = 1), true, 'refused calls left the setting unchanged');
select is((select count(*)::int from public.activity_logs where action = 'SETTINGS_UPDATED'), 2, 'refused calls wrote no audit entries');
select is((select simulated_payments_enabled from public.system_settings where id = 1), false, 'the simulation switch was never changed');

select * from finish();
rollback;
