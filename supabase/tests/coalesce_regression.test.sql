-- Regression tests for Migration 012 (schema-qualified COALESCE).
--
-- `pg_catalog.coalesce(...)` is not a function, so the affected PL/pgSQL bodies
-- failed only when executed. These tests execute every corrected code path and
-- re-assert the security properties that the migration must preserve.
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(71);

-- ---------------------------------------------------------------------------
-- Static: no application function may call pg_catalog.coalesce.
-- ---------------------------------------------------------------------------
select is(
  (select count(*)::int
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'clampease_private')
     and p.prosrc ilike '%pg_catalog.coalesce%'),
  0,
  'no public or clampease_private function calls pg_catalog.coalesce'
);

-- ---------------------------------------------------------------------------
-- Definition properties preserved by CREATE OR REPLACE.
-- ---------------------------------------------------------------------------
select ok((select prosecdef from pg_proc where oid = 'public.provision_staff_member(text,text,text)'::regprocedure), 'provision_staff_member is SECURITY DEFINER');
select ok((select prosecdef from pg_proc where oid = 'public.revoke_staff_member(text)'::regprocedure), 'revoke_staff_member is SECURITY DEFINER');
-- Migration 017 replaced verify_driver_session with open_driver_session (same normalisation path).
select ok(to_regprocedure('public.verify_driver_session(text,text)') is null and (select prosecdef from pg_proc where oid = 'public.open_driver_session(text,text,text,text[],text)'::regprocedure), 'verify_driver_session was superseded by SECURITY DEFINER open_driver_session');
select ok((select prosecdef from pg_proc where oid = 'public.redeploy_clamp(uuid)'::regprocedure), 'redeploy_clamp is SECURITY DEFINER');
select ok(not (select prosecdef from pg_proc where oid = 'clampease_private.normalise_staff_name(text,text)'::regprocedure), 'normalise_staff_name stays SECURITY INVOKER');
select is((select provolatile::text from pg_proc where oid = 'clampease_private.normalise_staff_name(text,text)'::regprocedure), 'i', 'normalise_staff_name stays IMMUTABLE');

select is((select proconfig from pg_proc where oid = 'clampease_private.normalise_staff_name(text,text)'::regprocedure), array['search_path=""'], 'normalise_staff_name keeps an empty search_path');
select is((select proconfig from pg_proc where oid = 'public.provision_staff_member(text,text,text)'::regprocedure), array['search_path=""'], 'provision_staff_member keeps an empty search_path');
select is((select proconfig from pg_proc where oid = 'public.revoke_staff_member(text)'::regprocedure), array['search_path=""'], 'revoke_staff_member keeps an empty search_path');
select is((select proconfig from pg_proc where oid = 'public.open_driver_session(text,text,text,text[],text)'::regprocedure), array['search_path=""'], 'open_driver_session keeps an empty search_path');
select is((select proconfig from pg_proc where oid = 'public.redeploy_clamp(uuid)'::regprocedure), array['search_path=""'], 'redeploy_clamp keeps an empty search_path');

select is(
  (select count(*)::int from pg_proc
   where oid in ('clampease_private.normalise_staff_name(text,text)'::regprocedure,
                 'public.provision_staff_member(text,text,text)'::regprocedure,
                 'public.revoke_staff_member(text)'::regprocedure,
                 'public.open_driver_session(text,text,text,text[],text)'::regprocedure,
                 'public.redeploy_clamp(uuid)'::regprocedure)
     and proowner = (select oid from pg_roles where rolname = 'postgres')),
  5,
  'all five corrected functions remain owned by postgres'
);

-- ---------------------------------------------------------------------------
-- Privilege matrix (EXECUTE).
-- ---------------------------------------------------------------------------
select is(has_function_privilege('public', 'clampease_private.normalise_staff_name(text,text)', 'EXECUTE'), false, 'PUBLIC cannot execute normalise_staff_name');
select is(has_function_privilege('anon', 'clampease_private.normalise_staff_name(text,text)', 'EXECUTE'), false, 'anon cannot execute normalise_staff_name');
select is(has_function_privilege('authenticated', 'clampease_private.normalise_staff_name(text,text)', 'EXECUTE'), false, 'authenticated cannot execute normalise_staff_name');
select is(has_function_privilege('service_role', 'clampease_private.normalise_staff_name(text,text)', 'EXECUTE'), false, 'service_role cannot execute normalise_staff_name directly');

select is(has_function_privilege('public', 'public.provision_staff_member(text,text,text)', 'EXECUTE'), false, 'PUBLIC cannot execute provision_staff_member');
select is(has_function_privilege('anon', 'public.provision_staff_member(text,text,text)', 'EXECUTE'), false, 'anon cannot execute provision_staff_member');
select is(has_function_privilege('authenticated', 'public.provision_staff_member(text,text,text)', 'EXECUTE'), false, 'authenticated cannot execute provision_staff_member');
select is(has_function_privilege('service_role', 'public.provision_staff_member(text,text,text)', 'EXECUTE'), true, 'service_role can execute provision_staff_member');

select is(has_function_privilege('public', 'public.revoke_staff_member(text)', 'EXECUTE'), false, 'PUBLIC cannot execute revoke_staff_member');
select is(has_function_privilege('anon', 'public.revoke_staff_member(text)', 'EXECUTE'), false, 'anon cannot execute revoke_staff_member');
select is(has_function_privilege('authenticated', 'public.revoke_staff_member(text)', 'EXECUTE'), false, 'authenticated cannot execute revoke_staff_member');
select is(has_function_privilege('service_role', 'public.revoke_staff_member(text)', 'EXECUTE'), true, 'service_role can execute revoke_staff_member');

select is(has_function_privilege('public', 'public.open_driver_session(text,text,text,text[],text)', 'EXECUTE'), false, 'PUBLIC cannot execute open_driver_session');
select is(has_function_privilege('anon', 'public.open_driver_session(text,text,text,text[],text)', 'EXECUTE'), true, 'anon can execute open_driver_session');
select is(has_function_privilege('authenticated', 'public.open_driver_session(text,text,text,text[],text)', 'EXECUTE'), true, 'authenticated can execute open_driver_session');
select is(has_function_privilege('service_role', 'public.open_driver_session(text,text,text,text[],text)', 'EXECUTE'), false, 'service_role has no direct open_driver_session grant');

select is(has_function_privilege('public', 'public.redeploy_clamp(uuid)', 'EXECUTE'), false, 'PUBLIC cannot execute redeploy_clamp');
select is(has_function_privilege('anon', 'public.redeploy_clamp(uuid)', 'EXECUTE'), false, 'anon cannot execute redeploy_clamp');
select is(has_function_privilege('authenticated', 'public.redeploy_clamp(uuid)', 'EXECUTE'), true, 'authenticated can execute redeploy_clamp');
select is(has_function_privilege('service_role', 'public.redeploy_clamp(uuid)', 'EXECUTE'), false, 'service_role has no direct redeploy_clamp grant');

-- ---------------------------------------------------------------------------
-- normalise_staff_name: both corrected COALESCE paths.
-- ---------------------------------------------------------------------------
select is(clampease_private.normalise_staff_name(null, 'jane.doe@example.test'), 'jane.doe', 'NULL full name falls back to the email local part');
select is(clampease_private.normalise_staff_name(null, null), 'Officer', 'NULL name and NULL email fall back to Officer');
select is(clampease_private.normalise_staff_name(E'  Ann \t  Lee  ', 'ann@example.test'), 'Ann Lee', 'whitespace and control characters are collapsed');

-- ---------------------------------------------------------------------------
-- Fixtures.
-- ---------------------------------------------------------------------------
insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('f0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'coalesce-staff@example.test', '', now(), '{"provider":"email"}', '{}', now(), now()),
  ('f0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'coalesce-nullmeta@example.test', '', now(), null, '{}', now(), now());


-- ---------------------------------------------------------------------------
-- provision_staff_member (service_role).
-- ---------------------------------------------------------------------------
set local role service_role;
select lives_ok($$select public.provision_staff_member('  Coalesce-Staff@Example.TEST ', 'ADMIN', null)$$, 'service_role provisions ADMIN with a NULL full name');
select lives_ok($$select public.provision_staff_member('coalesce-nullmeta@example.test', 'OFFICER', 'Null Meta')$$, 'provisioning succeeds when raw_app_meta_data is NULL');
select throws_ok($$select public.provision_staff_member(null, 'ADMIN', null)$$, '22023', 'A valid staff email address is required', 'NULL email raises the validation error, not a COALESCE error');
select throws_ok($$select public.provision_staff_member('   ', 'ADMIN', null)$$, '22023', 'A valid staff email address is required', 'blank email is rejected');
select throws_ok($$select public.provision_staff_member('coalesce-staff@example.test', 'SUPERUSER', null)$$, '22023', 'Role must be ADMIN or OFFICER', 'unknown role is rejected');
select throws_ok($$select public.provision_staff_member('nobody@example.test', 'ADMIN', null)$$, 'P0002', null, 'missing Auth user is rejected');
reset role;

select is((select raw_app_meta_data ->> 'role' from auth.users where id = 'f0000000-0000-4000-8000-000000000001'), 'ADMIN', 'trusted app_metadata role is set');
select is((select raw_app_meta_data ->> 'provider' from auth.users where id = 'f0000000-0000-4000-8000-000000000001'), 'email', 'existing app_metadata keys are preserved');
select is((select raw_app_meta_data from auth.users where id = 'f0000000-0000-4000-8000-000000000002'), '{"role":"OFFICER"}'::jsonb, 'NULL app_metadata becomes an object holding only the role');
select is((select role from public.profiles where id = 'f0000000-0000-4000-8000-000000000001'), 'ADMIN', 'profile row carries the provisioned role');
select is((select full_name from public.profiles where id = 'f0000000-0000-4000-8000-000000000001'), 'coalesce-staff', 'profile name is derived from the normalised email');
select is((select email from public.profiles where id = 'f0000000-0000-4000-8000-000000000001'), 'coalesce-staff@example.test', 'profile email is trimmed and lower-cased');
select is((select count(*)::int from public.activity_logs where action = 'STAFF_PROVISIONED' and description = 'Trusted role ADMIN assigned to coalesce-staff@example.test.'), 1, 'provisioning is audited');

-- Operational fixtures need the provisioned profile: a released clamp requires
-- released_at (clamps_check) and a releasing profile, and every vehicle record
-- requires an officer.
insert into public.clamps (id, clamp_code, status, released_by, released_at) values
  ('f1000000-0000-4000-8000-000000000001', 'COAL-REL-01', 'RELEASED',
   'f0000000-0000-4000-8000-000000000001', '2026-11-01 12:00:00+00'),
  ('f1000000-0000-4000-8000-000000000002', 'COAL-LOCK-02', 'LOCKED', null, null);

insert into public.vehicle_records (
  id, clamp_id, vehicle_registration, vehicle_registration_normalized, vehicle_details,
  fine_description, fine_amount, deployment_date, officer_id
) values (
  'f2000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000002',
  'CO 4321', 'CO4321', 'Coalesce test vehicle', 'Coalesce regression fine', 20.00, current_date,
  'f0000000-0000-4000-8000-000000000001'
);

insert into public.payments (
  id, clamp_id, vehicle_record_id, payment_reference, session_token_hash, token_ciphertext,
  amount, payment_status, expires_at, simulated, failed_attempts
) values (
  'f3000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000002',
  'f2000000-0000-4000-8000-000000000002', 'COAL-PAY-02',
  encode(sha256(convert_to(repeat('k', 43), 'UTF8')), 'hex'), 'test-ciphertext',
  20.00, 'PENDING', now() + interval '1 day', false, 0
);

-- Client roles can never provision or revoke, even with an ADMIN JWT.
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select throws_ok($$select public.provision_staff_member('coalesce-staff@example.test', 'ADMIN', null)$$, '42501', null, 'an ADMIN JWT cannot call provision_staff_member');
select throws_ok($$select public.revoke_staff_member('coalesce-staff@example.test')$$, '42501', null, 'an ADMIN JWT cannot call revoke_staff_member');
reset role;

set local role anon;
select throws_ok($$select public.provision_staff_member('coalesce-staff@example.test', 'ADMIN', null)$$, '42501', null, 'anon cannot call provision_staff_member');
select throws_ok($$select public.revoke_staff_member('coalesce-staff@example.test')$$, '42501', null, 'anon cannot call revoke_staff_member');
select throws_ok($$select public.redeploy_clamp('f1000000-0000-4000-8000-000000000001')$$, '42501', null, 'anon cannot call redeploy_clamp');
reset role;

-- ---------------------------------------------------------------------------
-- redeploy_clamp: the audit message runs through the corrected COALESCE.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select lives_ok($$select public.redeploy_clamp('f1000000-0000-4000-8000-000000000001')$$, 'staff can redeploy a released clamp');
reset role;

select is((select status from public.clamps where id = 'f1000000-0000-4000-8000-000000000001'), 'AVAILABLE', 'redeployed clamp is AVAILABLE');
select is(
  (select count(*)::int from public.clamps
   where id = 'f1000000-0000-4000-8000-000000000001' and released_by is null and released_at is null),
  1,
  'redeployment clears the release metadata'
);
select is(
  (select count(*)::int from public.activity_logs
   where action = 'CLAMP_REDEPLOYED' and clamp_id = 'f1000000-0000-4000-8000-000000000001'
     and description like '%(previously released ' || ('2026-11-01 12:00:00+00'::timestamptz)::text || ')%'),
  1,
  'redeployment audit records the previous release time'
);

-- A JWT without a staff claim is still refused.
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{}}', true);
set local role authenticated;
select throws_ok($$select public.redeploy_clamp('f1000000-0000-4000-8000-000000000001')$$, '42501', 'Officer authentication required', 'a JWT without a staff claim cannot redeploy');
reset role;

-- ---------------------------------------------------------------------------
-- open_driver_session (anon, Migration 017): the registration normalisation path.
-- ---------------------------------------------------------------------------
set local role anon;
select is((select outcome from public.open_driver_session(null, 'COAL-LOCK-02', 'XX 0000', array['c:' || repeat('1', 64)], repeat('2', 64))), 'NO_MATCH', 'a wrong registration opens no session');
select is((select outcome from public.open_driver_session(null, ' coal-lock-02 ', 'co-4321', array['c:' || repeat('1', 64)], repeat('3', 64))), 'MATCH', 'a matching registration is normalised and opens the session');
select is((select outcome from public.open_driver_session(null, 'COAL-LOCK-02', null, array['c:' || repeat('1', 64)], repeat('4', 64))), 'NO_MATCH', 'a NULL registration opens nothing');
reset role;

select is((select failed_attempts from clampease_private.driver_attempt_limits where client_key = 'c:' || repeat('1', 64)), 1, 'failures count against the client key (the match reset the earlier one)');
select is((select failed_attempts from public.payments where id = 'f3000000-0000-4000-8000-000000000002'), 0, 'failed attempts are no longer counted on the payment');
select is((select count(*)::int from public.activity_logs where action = 'DRIVER_VERIFIED' and clamp_id = 'f1000000-0000-4000-8000-000000000002'), 1, 'the successful verification was audited');

-- ---------------------------------------------------------------------------
-- revoke_staff_member (service_role).
-- ---------------------------------------------------------------------------
set local role service_role;
select lives_ok($$select public.revoke_staff_member(' COALESCE-STAFF@example.test ')$$, 'service_role revokes a staff role');
select throws_ok($$select public.revoke_staff_member(null)$$, '22023', 'A staff email address is required', 'NULL email raises the validation error, not a COALESCE error');
select throws_ok($$select public.revoke_staff_member('nobody@example.test')$$, 'P0002', null, 'revoking a missing Auth user is rejected');
reset role;

select is((select raw_app_meta_data ? 'role' from auth.users where id = 'f0000000-0000-4000-8000-000000000001'), false, 'the trusted role claim is removed');
select is((select raw_app_meta_data ->> 'provider' from auth.users where id = 'f0000000-0000-4000-8000-000000000001'), 'email', 'other app_metadata keys survive revocation');
select is((select count(*)::int from public.activity_logs where action = 'STAFF_REVOKED' and description = 'Trusted staff role removed from coalesce-staff@example.test.'), 1, 'revocation is audited');

select * from finish();
rollback;
