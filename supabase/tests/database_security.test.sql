begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(158);

select results_eq(
  $$
    select level, clampease_private.driver_lockout_interval(level)
    from (values (0), (1), (2), (3), (7), (8), (9)) as levels(level)
    order by level
  $$,
  $$
    values
      (0, interval '15 minutes'),
      (1, interval '15 minutes'),
      (2, interval '30 minutes'),
      (3, interval '1 hour'),
      (7, interval '16 hours'),
      (8, interval '24 hours'),
      (9, interval '24 hours')
  $$,
  'driver lockout intervals start at 15 minutes, double by level, and cap at 24 hours'
);

-- The managed ensure_rls event trigger must still run even though direct
-- EXECUTE on its SECURITY DEFINER function is revoked.
create table public.clampease_rls_auto_enable_test_probe (id integer);

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rls-admin@example.test', '', now(), '{"provider":"email","role":"ADMIN"}', '{"full_name":"RLS Admin"}', now(), now()),
  ('a0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'rls-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"RLS Officer"}', now(), now()),
  ('a0000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'rls-unprovisioned@example.test', '', now(), '{"provider":"email"}', '{"full_name":"Unprovisioned","role":"ADMIN"}', now(), now()),
  ('a0000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'rls-banned@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"Banned Officer"}', now(), now()),
  ('a0000000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'rls-expired-ban@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"Expired Ban Officer"}', now(), now()),
  ('a0000000-0000-4000-8000-000000000006', 'authenticated', 'authenticated', 'rls-deleted@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"Deleted Officer"}', now(), now());

update auth.users set banned_until=now()+interval '1 day' where id='a0000000-0000-4000-8000-000000000004';
update auth.users set banned_until=now()-interval '1 day' where id='a0000000-0000-4000-8000-000000000005';
update auth.users set deleted_at=now() where id='a0000000-0000-4000-8000-000000000006';

insert into public.clamps (id, clamp_code, status) values
  ('b0000000-0000-4000-8000-000000000001', 'RLS-TEST-01', 'AVAILABLE'),
  ('b0000000-0000-4000-8000-000000000002', 'RLS-TEST-02', 'PAID_AWAITING_REMOVAL'),
  ('b0000000-0000-4000-8000-000000000003', 'RLS-NO-VEH', 'AVAILABLE'),
  ('b0000000-0000-4000-8000-000000000004', 'RLS-NO-PAY', 'AVAILABLE'),
  ('b0000000-0000-4000-8000-000000000005', 'RPC-TST-01', 'AVAILABLE');

insert into public.vehicle_records (
  id, clamp_id, vehicle_registration, vehicle_registration_normalized, vehicle_details,
  fine_description, fine_amount, deployment_date, officer_id
) values
  ('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'AB 1234', 'AB1234', 'Test vehicle', 'Test fine for driver RPC', 25.00,
   current_date, 'a0000000-0000-4000-8000-000000000002'),
  ('c0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000002',
   'CD 5678', 'CD5678', 'Paid test vehicle', 'Paid test fine for receipt RPC', 30.00,
   current_date, 'a0000000-0000-4000-8000-000000000002'),
  ('c0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000004',
   'EF 9012', 'EF9012', 'Vehicle without payment', 'Test deployment without a payment record', 20.00,
   current_date, 'a0000000-0000-4000-8000-000000000002');

insert into public.payments (
  id, clamp_id, vehicle_record_id, payment_reference, session_token_hash, token_ciphertext,
  amount, payment_status, payer_name, payer_phone, payer_email, expires_at, receipt_number,
  payment_method, simulated, failed_attempts, locked_until, paid_at, receipt_token_hash,
  receipt_token_ciphertext
) values (
  'd0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
  'c0000000-0000-4000-8000-000000000001', 'RLS-PAY-TEST-01',
  encode(sha256(convert_to(repeat('a', 43), 'UTF8')), 'hex'), 'test-ciphertext',
  25.00, 'PENDING', 'Private Payer', '0123456789', 'payer@example.test', now() + interval '1 day',
  null, null, false, 0, null, null, null, null
), (
  'd0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000002',
  'c0000000-0000-4000-8000-000000000002', 'RLS-PAY-TEST-02',
  encode(sha256(convert_to(repeat('c', 43), 'UTF8')), 'hex'), 'test-ciphertext',
  30.00, 'PAID', 'Private Payer', '0123456789', 'payer@example.test', now() + interval '1 day',
  'CE-TEST-RECEIPT-02', 'SIMULATED', true, 0, null, now(),
  encode(sha256(convert_to(repeat('b', 43), 'UTF8')), 'hex'), 'test-receipt-ciphertext'
);

insert into public.activity_logs (id, clamp_id, action, description)
values ('e0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'TEST', 'RLS test fixture');

select is((select count(*)::integer from public.profiles where id = 'a0000000-0000-4000-8000-000000000003'), 0, 'profile trigger creates no profile from user-editable role metadata (trusted claim required)');
select is(has_table_privilege('anon', 'public.clamps', 'SELECT'), false, 'anon has no direct clamp table grant');
select is(has_table_privilege('anon', 'public.payments', 'SELECT'), false, 'anon has no direct payment table grant');
select is(has_table_privilege('authenticated', 'public.clamps', 'TRUNCATE'), false, 'authenticated cannot truncate operational tables');
select is(has_table_privilege('authenticated','public.tamper_alerts','UPDATE')
  or has_column_privilege('authenticated','public.tamper_alerts','alert_status','UPDATE'), false,
  'authenticated cannot bypass the audited tamper acknowledgement RPC with direct UPDATE');
select is((
  select p.proowner::regrole::text from pg_catalog.pg_proc p
  where p.oid = 'public.rls_auto_enable()'::regprocedure
), 'postgres', 'RLS event-trigger function has the audited postgres owner');
select is(coalesce((
  select bool_or(a.grantee = 0 and a.privilege_type = 'EXECUTE')
  from pg_catalog.pg_proc p
  cross join lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
  where p.oid = 'public.rls_auto_enable()'::regprocedure
), false), false, 'PUBLIC cannot directly execute the RLS event-trigger function');
select is(has_function_privilege('anon', 'public.rls_auto_enable()', 'EXECUTE'), false, 'anon cannot execute the RLS event-trigger function');
select is(has_function_privilege('authenticated', 'public.rls_auto_enable()', 'EXECUTE'), false, 'authenticated cannot execute the RLS event-trigger function');
select ok(exists (
  select 1 from pg_catalog.pg_event_trigger e
  where e.evtname = 'ensure_rls' and e.evtfoid = 'public.rls_auto_enable()'::regprocedure
), 'ensure_rls remains attached to the RLS event-trigger function');
select ok((
  select c.relrowsecurity from pg_catalog.pg_class c
  where c.oid = 'public.clampease_rls_auto_enable_test_probe'::regclass
), 'ensure_rls still enables RLS for newly created public tables');
select ok(exists (
  select 1 from pg_catalog.pg_default_acl d
  where d.defaclrole = 'postgres'::regrole
    and d.defaclnamespace = 'public'::regnamespace
    and d.defaclobjtype = 'r'
), 'application table defaults are scoped to postgres in public');
select is((
  select count(*)::integer from pg_catalog.pg_default_acl d
  cross join lateral pg_catalog.aclexplode(d.defaclacl) a
  where d.defaclrole = 'postgres'::regrole
    and d.defaclnamespace = 'public'::regnamespace
    and d.defaclobjtype = 'r'
    and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole)
    and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MAINTAIN', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
), 0, 'future postgres-owned public tables grant no client/PUBLIC privileges, including authenticated MAINTAIN, REFERENCES, TRIGGER, and TRUNCATE');
select is((
  select count(*)::integer from pg_catalog.pg_default_acl d
  cross join lateral pg_catalog.aclexplode(d.defaclacl) a
  where d.defaclrole = 'postgres'::regrole
    and (d.defaclnamespace = 0 or d.defaclnamespace = 'public'::regnamespace)
    and d.defaclobjtype = 'f'
    and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
    and a.privilege_type = 'EXECUTE'
), 0, 'future postgres-owned functions have no anon/authenticated EXECUTE default');
select is((
  select count(*)::integer from pg_catalog.pg_default_acl d
  cross join lateral pg_catalog.aclexplode(d.defaclacl) a
  where d.defaclrole = 'postgres'::regrole
    and d.defaclnamespace = 'public'::regnamespace
    and d.defaclobjtype = 'S'
    and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole)
), 0, 'postgres public sequence defaults remain free of client/PUBLIC grants');
select is((
  select count(*)::integer
  from (values
    ('public.open_driver_session(text,text,text,text[],text)', true, true, false),
    ('public.get_driver_receipt(text)', true, true, false),
    ('public.current_staff_identity()', false, true, false),
    ('public.payment_payer_details(uuid)', false, true, false),
    ('public.confirm_physical_lock(uuid)', false, true, false),
    ('public.confirm_physical_removal(uuid)', false, true, false),
    ('public.redeploy_clamp(uuid)', false, true, false),
    ('public.mark_clamp_available(uuid)', false, true, false),
    ('public.provision_staff_member(text, text, text)', false, false, true),
    ('public.revoke_staff_member(text)', false, false, true)
  ) as f(signature, anon_allowed, authenticated_allowed, service_role_allowed)
  cross join lateral (values
    ('anon', f.anon_allowed),
    ('authenticated', f.authenticated_allowed),
    ('service_role', f.service_role_allowed)
  ) as expected(role_name, should_execute)
  where has_function_privilege(expected.role_name, f.signature, 'EXECUTE')
    is distinct from expected.should_execute
), 0, 'application RPC execution matches the reviewed role matrix');
select is((
  select count(*)::integer from pg_catalog.pg_proc p
  cross join lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
  where p.oid in (
    'public.open_driver_session(text,text,text,text[],text)'::regprocedure,
    'public.get_driver_receipt(text)'::regprocedure,
    'public.current_staff_identity()'::regprocedure,
    'public.payment_payer_details(uuid)'::regprocedure,
    'public.confirm_physical_lock(uuid)'::regprocedure,
    'public.confirm_physical_removal(uuid)'::regprocedure,
    'public.redeploy_clamp(uuid)'::regprocedure,
    'public.mark_clamp_available(uuid)'::regprocedure,
    'public.provision_staff_member(text, text, text)'::regprocedure,
    'public.revoke_staff_member(text)'::regprocedure
  )
    and a.grantee = 0
    and a.privilege_type = 'EXECUTE'
), 0, 'PUBLIC has no direct EXECUTE grant on reviewed application RPCs');
select is(has_function_privilege('anon', 'public.payment_payer_details(uuid)', 'EXECUTE'), false, 'anon cannot execute audited payer-details RPC');
select is((
  select count(*)::integer from (values
    ('public.deploy_clamp(uuid,uuid,text,text,date,text,text,text,text)', true, false),
    ('public.update_deployment_details(uuid,uuid,text,text,date,text,text,text,text)', true, false),
    ('public.rotate_clamp_qr(uuid,text,text)', true, false),
    ('public.acknowledge_tamper_alert(uuid)', true, false),
    ('public.admin_clamp_qr_ciphertext(uuid)', true, false),
    ('public.admin_payment_receipt_ciphertext(uuid)', true, false),
    ('public.settle_simulated_payment_dev_only(text,text,text,text,text,text,text,text)', true, true),
    ('public.driver_session_identity(text)', true, true),
    ('public.driver_session_status(text)', true, true),
    ('public.register_clamp(text,text,text,text)', true, false),
    ('public.driver_session_context(text,text)', true, true),
    ('public.driver_receipt_ciphertext(text)', true, true)
  ) as expected(signature, authenticated_allowed, anon_allowed)
  cross join lateral (values ('authenticated', expected.authenticated_allowed), ('anon', expected.anon_allowed)) e(role_name, should_execute)
  where has_function_privilege(e.role_name, expected.signature, 'EXECUTE') is distinct from e.should_execute
), 0, 'new application RPCs have the intended authenticated and bearer-token role matrix');
select is((
  select count(*)::integer from pg_catalog.pg_proc p
  cross join lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
  where p.oid in (
    'public.deploy_clamp(uuid,uuid,text,text,date,text,text,text,text)'::regprocedure,
    'public.update_deployment_details(uuid,uuid,text,text,date,text,text,text,text)'::regprocedure,
    'public.rotate_clamp_qr(uuid,text,text)'::regprocedure,
    'public.acknowledge_tamper_alert(uuid)'::regprocedure,
    'public.settle_simulated_payment_dev_only(text,text,text,text,text,text,text,text)'::regprocedure,
    'public.driver_session_identity(text)'::regprocedure,
    'public.driver_session_status(text)'::regprocedure,
    'public.register_clamp(text,text,text,text)'::regprocedure,
    'public.driver_session_context(text,text)'::regprocedure,
    'public.driver_receipt_ciphertext(text)'::regprocedure,
    'public.admin_clamp_qr_ciphertext(uuid)'::regprocedure,
    'public.admin_payment_receipt_ciphertext(uuid)'::regprocedure
  ) and a.grantee=0 and a.privilege_type='EXECUTE'
), 0, 'PUBLIC has no direct EXECUTE grant on workflow RPCs');
select is(has_function_privilege('anon', 'public.admin_payment_receipt_ciphertext(uuid)', 'EXECUTE'), false, 'anon cannot access the administrative receipt link boundary');
select is(has_function_privilege('anon', 'public.admin_clamp_qr_ciphertext(uuid)', 'EXECUTE'), false, 'anon cannot read clamp QR tokens');
select is((select count(*)::integer from pg_catalog.pg_proc p
  where p.pronamespace='public'::regnamespace
    and p.proname = any(array['open_driver_session','deploy_clamp','update_deployment_details',
      'rotate_clamp_qr','register_clamp','settle_simulated_payment_dev_only','driver_session_identity','driver_session_context',
      'driver_session_status','driver_receipt_ciphertext','admin_clamp_qr_ciphertext','admin_payment_receipt_ciphertext','acknowledge_tamper_alert','confirm_physical_removal'])
    and p.prosecdef
    and not coalesce(p.proconfig @> array['search_path=""']::text[], false)
), 0, 'every driver/deployment SECURITY DEFINER function fixes search_path');
select is((select count(*)::integer from pg_catalog.pg_proc p
  where p.oid='public.driver_session_context(text,text)'::regprocedure
    and pg_catalog.pg_get_function_result(p.oid) ~* 'payer_(name|phone|email)'), 0,
  'driver context RPC response has no payer PII fields');
select is((select pg_catalog.pg_get_function_result('public.driver_session_status(text)'::regprocedure)), 'text',
  'driver session status returns only one status value and no session or payment details');
select is((select simulated_payments_enabled from public.system_settings where id=1), false,
  'simulated payment settlement is disabled by default');
select throws_ok($$select public.settle_simulated_payment_dev_only(repeat('z',43),'XX1234','paid','Test Driver','+60123456789','test@example.test',repeat('a',64),'cipher')$$,
  '55000', null, 'development simulation RPC refuses settlement while disabled');
select is((select count(*)::integer from (values ('anon'),('authenticated')) as roles(role_name)
  where has_column_privilege(role_name,'public.system_settings','simulated_payments_enabled','UPDATE')),
  0, 'normal application roles have no UPDATE privilege on the simulation switch');
update public.system_settings set simulated_payments_enabled=true where id=1;
-- Migration 019: simulated settlement also needs the private development flag.
update clampease_private.environment_flags set allow_simulated_payments=true where id=1;
set local role anon;
select throws_ok($$select * from public.clamps$$, '42501', null, 'anon cannot query clamp rows directly');
select throws_ok($$select payment_reference from public.payments$$, '42501', null, 'anon cannot query payment rows directly');
select is(public.driver_session_status(repeat('a',43)), 'ACTIVE', 'valid unpaid unexpired session reports ACTIVE');
select is(public.driver_session_status('malformed-token'), 'INVALID', 'malformed session token reports INVALID');
select is(public.driver_session_status(repeat('x',43)), 'INVALID', 'unknown session token reports INVALID');
select is((select outcome from public.open_driver_session(null, 'RLS-TEST-01', 'WRONG', array['c:' || repeat('7', 64)], repeat('7', 64))), 'NO_MATCH', 'driver RPC reveals nothing for an incorrect plate');
select is((select outcome from public.open_driver_session(null, 'RLS-TEST-01', 'AB 1234', array['c:' || repeat('8', 64)], repeat('8', 64))), 'NO_MATCH', 'an AVAILABLE clamp reveals nothing even for the recorded plate');
select is((select count(*)::integer from public.get_driver_receipt(repeat('b', 43))), 1, 'driver can fetch the receipt fields for a paid token');
select lives_ok($$select attempt.n from generate_series(1, 5) as attempt(n) cross join lateral public.open_driver_session(null, 'RLS-TEST-01', 'WRONG' || attempt.n, array['c:' || repeat('9', 64)], repeat('9', 64))$$, 'driver verification attempts can be recorded without exposing data');
select is((select outcome from public.open_driver_session(null, 'RLS-TEST-01', 'AB 1234', array['c:' || repeat('9', 64)], repeat('9', 64))), 'LOCKED', 'five incorrect attempts lock that client, not the clamp');
select is(has_function_privilege('anon', 'public.confirm_physical_lock(uuid)', 'EXECUTE'), false, 'anon cannot execute staff LOCK RPC');
select is(public.driver_session_identity(null), null, 'driver identity RPC safely rejects a NULL token');
select is((select outcome from public.open_driver_session(null, null, 'AB 1234', array['c:' || repeat('6', 64)], repeat('6', 64))), 'NO_MATCH', 'driver session RPC safely rejects a NULL clamp');
select is((select count(*)::integer from public.driver_session_context(null,null)), 0, 'driver context returns no row for NULL token and registration');
select is(public.driver_receipt_ciphertext(null), null, 'receipt-token RPC safely rejects a NULL driver token');
select throws_ok($$select public.settle_simulated_payment_dev_only(null,null,null,null,null,null,null,null)$$,
  '42501', null, 'simulated settlement rejects NULL required session input');
reset role;

update public.payments set created_at=now()-interval '1 day',expires_at=now()-interval '1 minute',
  driver_verified_registration_hash=encode(sha256(convert_to('AB1234','UTF8')),'hex'),driver_verified_at=now()
where id='d0000000-0000-4000-8000-000000000001';
set local role anon;
select is(public.driver_session_status(repeat('a',43)), 'EXPIRED', 'valid expired unpaid session reports EXPIRED');
select is((select outcome from public.open_driver_session(null, 'RLS-TEST-01', 'AB 1234', array['c:' || repeat('6', 64)], repeat('6', 64))), 'NO_MATCH',
  'expired unpaid deployment on an AVAILABLE clamp opens no session');
reset role;
select is((select count(*)::integer from public.payments where id='d0000000-0000-4000-8000-000000000001'
  and session_token_hash = encode(sha256(convert_to(repeat('a',43),'UTF8')),'hex') and payment_status = 'PENDING'), 1,
  'a refused driver request leaves the payment untouched');
set local role anon;
select is((select count(*)::integer from public.driver_session_context(repeat('a',43),'AB 1234')), 0,
  'expired unpaid session cannot retrieve driver context');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated","app_metadata":{}}', true);
set local role authenticated;
select is((select count(*)::integer from public.clamps), 0, 'unprovisioned authenticated user cannot read clamps');
select is((select count(*)::integer from public.profiles), 0, 'unprovisioned authenticated user cannot read staff profiles');
select is((select role from public.profiles where id = auth.uid()), null, 'user-editable role metadata does not provision an ADMIN profile');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select is((select count(*)::integer from public.clamps where id = 'b0000000-0000-4000-8000-000000000001'), 1, 'OFFICER can read operational clamps');
select is((select count(id)::integer from public.payments), 2, 'OFFICER can read payment summary rows');
select throws_ok($$select payer_phone from public.payments$$, '42501', null, 'OFFICER cannot select payer details');
select throws_ok($$select payer_name from public.payments$$, '42501', null, 'OFFICER cannot select payer names');
select throws_ok($$select payer_email from public.payments$$, '42501', null, 'OFFICER cannot select payer email');
select throws_ok($$select session_token_hash from public.payments$$, '42501', null, 'OFFICER cannot select session token hashes');
select throws_ok($$select token_ciphertext from public.payments$$, '42501', null, 'OFFICER cannot select encrypted session tokens');
select throws_ok($$select receipt_token_hash from public.payments$$, '42501', null, 'OFFICER cannot select receipt token hashes');
select throws_ok($$select receipt_token_ciphertext from public.payments$$, '42501', null, 'OFFICER cannot select encrypted receipt tokens');
select throws_ok($$select * from public.payment_payer_details('d0000000-0000-4000-8000-000000000002')$$, '42501', null, 'OFFICER cannot execute audited payer-details RPC');
select throws_ok($$update public.tamper_alerts set alert_status='ACKNOWLEDGED'$$, '42501', null,
  'OFFICER cannot bypass the audited tamper acknowledgement RPC');
select throws_ok($$update public.profiles set role = 'ADMIN' where id = auth.uid()$$, '42501', null, 'OFFICER cannot change role column');
select throws_ok($$update public.system_settings set telegram_notifications_enabled = false$$, '42501', null, 'OFFICER cannot update admin-only system settings');
select throws_ok($$update public.system_settings set simulated_payments_enabled = false where id=1$$,
  '42501', null, 'OFFICER cannot change the development-only simulation switch');
select throws_ok($$select public.deploy_clamp(
  null, (select id from public.fine_types where code='OVERSTAY'), 'GH 1234', 'Test vehicle', current_date
)$$, 'P0002', null, 'deployment rejects a NULL clamp ID');
select throws_ok($$select public.deploy_clamp(
  'b0000000-0000-4000-8000-000000000005', null, 'GH 1234', 'Test vehicle', current_date
)$$, '22023', null, 'deployment rejects a NULL fine type');
select throws_ok($$select public.deploy_clamp(
  'b0000000-0000-4000-8000-000000000005', (select id from public.fine_types where code='OVERSTAY'), null, 'Test vehicle', current_date
)$$, '22023', null, 'deployment rejects a NULL required registration');
select throws_ok($$select public.deploy_clamp(
  'b0000000-0000-4000-8000-000000000005', (select id from public.fine_types where code='OVERSTAY'), 'GH 1234', null, current_date
)$$, '22023', null, 'deployment rejects NULL required vehicle details');
select throws_ok($$select public.deploy_clamp(
  'b0000000-0000-4000-8000-000000000005', (select id from public.fine_types where code='OVERSTAY'), 'GH 1234', 'Test vehicle', null
)$$, '22023', null, 'deployment rejects a NULL required deployment date');
select throws_ok($$select public.deploy_clamp(
  'b0000000-0000-4000-8000-000000000002', (select id from public.fine_types where code='OVERSTAY'), 'GH 1234', 'Test vehicle', current_date
)$$, '23514', null, 'deployment rejects a clamp that is not AVAILABLE');
select throws_ok($$select public.update_deployment_details(
  'f0000000-0000-4000-8000-000000000001', (select id from public.fine_types where code='OVERSTAY'), 'AB 1234', 'Test vehicle', current_date
)$$, 'P0002', null, 'deployment edit explicitly rejects a missing clamp');
select throws_ok($$select public.update_deployment_details(
  'b0000000-0000-4000-8000-000000000003', (select id from public.fine_types where code='OVERSTAY'), 'AB 1234', 'Test vehicle', current_date
)$$, 'P0002', null, 'deployment edit explicitly rejects a missing vehicle record');
select throws_ok($$select public.update_deployment_details(
  'b0000000-0000-4000-8000-000000000004', (select id from public.fine_types where code='OVERSTAY'), 'EF 9012', 'Vehicle without payment', current_date
)$$, 'P0002', null, 'deployment edit explicitly rejects a missing payment record');
select throws_ok($$select public.update_deployment_details(
  null, (select id from public.fine_types where code='OVERSTAY'), 'AB 1234', 'Test vehicle', current_date
)$$, 'P0002', null, 'deployment edit rejects a NULL clamp ID');
select throws_ok($$select public.update_deployment_details(
  'b0000000-0000-4000-8000-000000000001', null, 'AB 1234', 'Test vehicle', current_date
)$$, '22023', null, 'deployment edit rejects a NULL fine type');
select throws_ok($$select public.update_deployment_details(
  'b0000000-0000-4000-8000-000000000001', (select id from public.fine_types where code='OVERSTAY'), null, 'Test vehicle', current_date
)$$, '22023', null, 'deployment edit rejects a NULL required registration');
select throws_ok($$select public.update_deployment_details(
  'b0000000-0000-4000-8000-000000000001', (select id from public.fine_types where code='OVERSTAY'), 'AB 1234', null, current_date
)$$, '22023', null, 'deployment edit rejects NULL required vehicle details');
select throws_ok($$select public.update_deployment_details(
  'b0000000-0000-4000-8000-000000000001', (select id from public.fine_types where code='OVERSTAY'), 'AB 1234', 'Test vehicle', null
)$$, '22023', null, 'deployment edit rejects a NULL required deployment date');
select throws_ok($$select public.rotate_clamp_qr('b0000000-0000-4000-8000-000000000001', repeat('a',64), 'cipher')$$,
  '42501', null, 'OFFICER cannot rotate a clamp QR');
select throws_ok($$select public.admin_clamp_qr_ciphertext('b0000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'OFFICER cannot read a clamp QR token');
select throws_ok($$select qr_token_hash from public.clamps$$, '42501', null, 'OFFICER cannot select clamp QR token hashes');
select throws_ok($$select public.register_clamp('OFF-CLAMP', null, repeat('a',64), 'cipher')$$,
  '42501', null, 'OFFICER cannot add a clamp to the inventory');
select throws_ok($$select public.acknowledge_tamper_alert(null)$$,
  'P0002', null, 'alert acknowledgement rejects a NULL alert ID');
select is(has_column_privilege('authenticated', 'public.clamps', 'qr_token_ciphertext', 'SELECT'), false,
  'clients have no SELECT on the encrypted clamp QR token');
select lives_ok($$select public.confirm_physical_lock('b0000000-0000-4000-8000-000000000001')$$, 'OFFICER can execute audited LOCK RPC');
select is((select status from public.clamps where id = 'b0000000-0000-4000-8000-000000000001'), 'LOCKED', 'OFFICER LOCK RPC changes AVAILABLE to LOCKED');
select throws_ok($$select public.confirm_physical_lock('b0000000-0000-4000-8000-000000000001')$$, '23514', null, 'duplicate physical LOCK confirmation is rejected');
select lives_ok($$select public.deploy_clamp(
  'b0000000-0000-4000-8000-000000000005', (select id from public.fine_types where code='OVERSTAY'), 'ZX 9876', 'Test vehicle', current_date
)$$, 'OFFICER can create an atomic unpaid deployment through the staff RPC');
select is((select status from public.clamps where clamp_code='RPC-TST-01'), 'AVAILABLE', 'new deployment remains AVAILABLE until physical LOCK is confirmed');
select lives_ok($$select public.confirm_physical_lock((select id from public.clamps where clamp_code='RPC-TST-01'))$$, 'OFFICER can record physical LOCK for the new deployment');
select lives_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date
)$$, 'OFFICER can edit an unpaid deployment');
select is((select vehicle_registration from public.vehicle_records vr join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01'),
  'ZX 9877', 'deployment edit updates the registered plate');
select is((select count(*)::integer from public.vehicle_records vr join public.payments p on p.vehicle_record_id=vr.id
  join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01' and vr.fine_amount=p.amount and p.amount=80.00),
  1, 'edited fine and payment amounts remain identical');
select is((select count(*)::integer from public.fine_types where code='NO-COUPON'), 0,
  'OFFICER no longer sees the retired NO-COUPON fine type (Migration 020)');
-- Migration 021: structured vehicle details (NULL keeps, '' clears).
select lives_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date, ' b-12 ', 'Proton', 'Saga', 'Red'
)$$, 'OFFICER can save parking no., brand, model and colour');
select is((select concat_ws('|', coalesce(vr.parking_no, '-'), vr.vehicle_brand, vr.vehicle_model, vr.vehicle_colour) from public.vehicle_records vr
  join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01'), 'B-12|Proton|Saga|Red', 'vehicle fields are stored trimmed, parking no. upper-cased');
select lives_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date
)$$, 'a five-argument edit (pre-Migration 021 caller) still works');
select is((select concat_ws('|', coalesce(vr.parking_no, '-'), vr.vehicle_brand, vr.vehicle_model, vr.vehicle_colour) from public.vehicle_records vr
  join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01'), 'B-12|Proton|Saga|Red', 'omitted vehicle fields keep their stored values');
select lives_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date, '', null, null, null
)$$, 'an empty parking no. is accepted');
select is((select concat_ws('|', coalesce(vr.parking_no, '-'), vr.vehicle_brand, vr.vehicle_model, vr.vehicle_colour) from public.vehicle_records vr
  join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01'), '-|Proton|Saga|Red', 'an empty string clears only that field');
select throws_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date, null, repeat('x', 41), null, null
)$$, '22023', 'Deployment details are invalid', 'an over-long vehicle brand is rejected');
-- Control characters are rejected at the RPC boundary with 22023 (not a CHECK violation).
select throws_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date, null, E'Pro\tton', null, null
)$$, '22023', 'Deployment details are invalid', 'update_deployment_details rejects a control character in the brand');
select throws_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date, E'B-12\n', null, null, null
)$$, '22023', 'Deployment details are invalid', 'update_deployment_details rejects a trailing newline in the parking no.');
select throws_ok($$select public.deploy_clamp(
  gen_random_uuid(), (select id from public.fine_types where code='OVERSTAY'), 'ZX 1111', 'Test vehicle', current_date,
  null, 'Perodua', E'My\u0007vi', 'Blue'
)$$, '22023', 'Deployment details are invalid', 'deploy_clamp (nine arguments) rejects a control character in the model');
-- PostgREST calls RPCs with named arguments; both the old five-name and the new nine-name forms resolve.
select lives_ok($$select public.update_deployment_details(
  p_clamp_id => (select id from public.clamps where clamp_code='RPC-TST-01'),
  p_fine_type_id => (select id from public.fine_types where code='RESERVED-BAY'),
  p_registration => 'ZX 9877', p_vehicle_details => 'Edited test vehicle', p_deployment_date => current_date,
  p_parking_no => 'Ä-1', p_vehicle_brand => 'Citroën', p_vehicle_model => 'Ë-C4 Ñ', p_vehicle_colour => '銀色'
)$$, 'a named nine-argument call accepts Unicode vehicle names');
select is((select concat_ws('|', vr.parking_no, vr.vehicle_brand, vr.vehicle_model, vr.vehicle_colour) from public.vehicle_records vr
  join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01'), 'Ä-1|Citroën|Ë-C4 Ñ|銀色', 'Unicode vehicle names are stored unchanged');
select lives_ok($$select public.update_deployment_details(
  p_clamp_id => (select id from public.clamps where clamp_code='RPC-TST-01'),
  p_fine_type_id => (select id from public.fine_types where code='RESERVED-BAY'),
  p_registration => 'ZX 9877', p_vehicle_details => 'Edited test vehicle', p_deployment_date => current_date
)$$, 'a named five-argument call (pre-Migration 021 client) still resolves');
select lives_ok($$select public.update_deployment_details(
  (select id from public.clamps where clamp_code='RPC-TST-01'), (select id from public.fine_types where code='RESERVED-BAY'),
  'ZX 9877', 'Edited test vehicle', current_date, '', '', '', ''
)$$, 'empty strings for all four vehicle fields are accepted');
select is((select concat_ws('|', coalesce(vr.parking_no, '-'), coalesce(vr.vehicle_brand, '-'), coalesce(vr.vehicle_model, '-'), coalesce(vr.vehicle_colour, '-'))
  from public.vehicle_records vr join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01'), '-|-|-|-', 'empty strings clear all four fields to NULL');
reset role;
select ok(to_regprocedure('public.deploy_clamp(uuid,uuid,text,text,date)') is null
  and to_regprocedure('public.update_deployment_details(uuid,uuid,text,text,date)') is null,
  'the five-argument RPC signatures were dropped (no ambiguous overloads)');
select is((select active from public.fine_types where code='NO-COUPON'), false,
  'Migration 020 keeps NO-COUPON as an inactive record instead of deleting it');
select is((select count(*)::integer from public.activity_logs where action = 'FINE_TYPE_DEACTIVATED' and user_id is null and clamp_id is null
  and description like 'Migration 020 retired fine type NO-COUPON:%'), 1, 'Migration 020 wrote exactly one audit entry for NO-COUPON');
-- Re-running Migration 020's statement changes nothing and logs nothing.
with retired as (
  update public.fine_types set active = false where code = 'NO-COUPON' and active returning code
)
insert into public.activity_logs (user_id, clamp_id, action, description)
select null, null, 'FINE_TYPE_DEACTIVATED', 'Migration 020 retired fine type ' || retired.code || ': re-run' from retired;
select is((select count(*)::integer from public.activity_logs where action = 'FINE_TYPE_DEACTIVATED' and description like 'Migration 020 retired fine type NO-COUPON:%'),
  1, 're-running Migration 020 adds no duplicate audit entry');
select is((select count(*)::integer from public.payments p join public.clamps c on c.id=p.clamp_id where c.clamp_code='RPC-TST-01'
  and p.driver_verified_at is null and p.token_ciphertext = ''), 1, 'deployments carry no usable driver token and a plate edit clears verification');
set local role authenticated;
select is(public.driver_session_identity(repeat('f',43)), null, 'old QR session stops resolving after plate edit');
select is(public.driver_session_status(repeat('f',43)), 'INVALID', 'revoked QR session reports INVALID');
select set_config('clampease_test.expected_payment_id',
  (select p.id::text from public.payments p join public.clamps c on c.id=p.clamp_id where c.clamp_code='RPC-TST-01'), true);
reset role;

set local role anon;
select is(public.driver_session_identity(repeat('g',43)), null, 'no driver session exists before a plate match');
select is((select payment_id from public.open_driver_session(null, ' rpc-tst-01 ', 'zx-9877', array['c:' || repeat('5', 64)], encode(sha256(convert_to(repeat('g',43),'UTF8')),'hex'))),
  current_setting('clampease_test.expected_payment_id')::uuid, 'the current plate on a LOCKED clamp opens a session for that deployment');
select is(public.driver_session_identity(repeat('g',43)), current_setting('clampease_test.expected_payment_id')::uuid, 'the new session token resolves to that payment only');
select is((select outcome from public.open_driver_session(null, 'RPC-TST-01', null, array['c:' || repeat('4', 64)], repeat('4', 64))), 'NO_MATCH', 'driver session rejects a NULL required registration');
select is((select payment_id from public.open_driver_session(null, 'RPC-TST-01', 'ZX 9877', array['c:' || repeat('5', 64)], encode(sha256(convert_to(repeat('g',43),'UTF8')),'hex'))),
  current_setting('clampease_test.expected_payment_id')::uuid,
  'correct registration re-establishes verification after a rejected NULL input');
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), null, 'paid', 'Test Driver', '+60123456789', 'driver@example.test', repeat('e',64), 'cipher'
)$$, '42501', null, 'simulated settlement rejects a NULL required vehicle registration');
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', null, 'Test Driver', '+60123456789', 'driver@example.test', repeat('e',64), 'cipher'
)$$, '22023', null, 'simulated settlement rejects a NULL required outcome');
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', null, '+60123456789', 'driver@example.test', repeat('e',64), 'cipher'
)$$, '22023', null, 'simulated settlement rejects a NULL required payer name');
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', 'Test Driver', null, 'driver@example.test', repeat('e',64), 'cipher'
)$$, '22023', null, 'simulated settlement rejects a NULL required payer phone');
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', 'Test Driver', '+60123456789', 'driver@example.test', null, 'cipher'
)$$, '23514', null, 'simulated settlement rejects a NULL required receipt token hash');
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', 'Test Driver', '+60123456789', 'driver@example.test', repeat('e',64), null
)$$, '23514', null, 'simulated settlement rejects a NULL required receipt ciphertext');
select is((select count(*)::integer from public.driver_session_context(repeat('g',43),'WRONG')), 0, 'driver context reveals no details for a mismatched registration');
select is((select count(*)::integer from public.driver_session_context(repeat('g',43),'ZX 9877')), 1, 'driver context requires and accepts the matching registration');
reset role;
update public.payments set amount=79.50 where clamp_id=(select id from public.clamps where clamp_code='RPC-TST-01');
set local role anon;
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', 'Test Driver', '+60123456789', 'driver@example.test', repeat('e',64), 'cipher'
)$$, '23514', null, 'simulated settlement rejects payment amount differing from the recorded fine');
reset role;
update public.payments set amount=80.00 where clamp_id=(select id from public.clamps where clamp_code='RPC-TST-01');
set local role anon;
select lives_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', 'Test Driver', '+60123456789', 'driver@example.test',
  encode(sha256(convert_to(repeat('e',43),'UTF8')),'hex'), 'test-receipt-ciphertext'
)$$, 'driver token and matching registration can settle a simulated payment');
-- anon cannot read clamps or payments (asserted above), so inspect state as the table owner.
reset role;
select is((select status from public.clamps where clamp_code='RPC-TST-01'), 'PAID_AWAITING_REMOVAL', 'successful simulated payment advances clamp to PAID_AWAITING_REMOVAL');
set local role anon;
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', 'Test Driver', '+60123456789', 'driver@example.test',
  encode(sha256(convert_to(repeat('d',43),'UTF8')),'hex'), 'duplicate-receipt-ciphertext'
)$$, '23514', null, 'a paid deployment cannot be settled a second time');
reset role;
select is((select count(*)::integer from public.vehicle_records vr join public.payments p on p.vehicle_record_id=vr.id
  join public.clamps c on c.id=vr.clamp_id where c.clamp_code='RPC-TST-01' and vr.fine_amount=p.amount),
  1, 'settlement leaves the payment amount equal to the recorded fine');

update public.payments set created_at=now()-interval '1 day',expires_at=now()-interval '1 minute',
  driver_verified_registration_hash=null,driver_verified_at=null
where clamp_id=(select id from public.clamps where clamp_code='RPC-TST-01');
set local role anon;
select is(public.driver_session_status(repeat('g',43)), 'PAID', 'paid session reports PAID after original session expiry');
select is((select count(*)::integer from public.driver_session_context(repeat('g',43),'ZX 9877')), 0,
  'paid expired session still requires fresh database verification before context access');
select is(public.driver_receipt_ciphertext(repeat('g',43)), null,
  'paid receipt ciphertext is unavailable without recent database vehicle verification');
select is((select payment_id from public.open_driver_session(null, 'RPC-TST-01', 'ZX 9877', array['c:' || repeat('5', 64)], encode(sha256(convert_to(repeat('g',43),'UTF8')),'hex'))),
  current_setting('clampease_test.expected_payment_id')::uuid,
  'paid session can be re-verified after its original expiry');
select is((select count(*)::integer from public.driver_session_context(repeat('g',43),'ZX 9877')), 1,
  'recently re-verified paid session can retrieve context after expiry');
select is(public.driver_receipt_ciphertext(repeat('g',43)), 'test-receipt-ciphertext',
  'paid receipt ciphertext is available after successful re-verification');
select is((select count(*)::integer from public.get_driver_receipt(repeat('e',43))), 1,
  'independent receipt token remains usable after original session expiry');
select is((select count(*)::integer from public.get_driver_receipt(repeat('x',43))), 0,
  'invalid independent receipt token returns no receipt');
select throws_ok($$select public.settle_simulated_payment_dev_only(
  repeat('g',43), 'ZX 9877', 'paid', 'Test Driver', '+60123456789', 'driver@example.test',
  encode(sha256(convert_to(repeat('f',43),'UTF8')),'hex'), 'duplicate-after-expiry'
)$$, '23514', null, 'paid session cannot be settled again after expiry and re-verification');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select lives_ok($$select public.confirm_physical_removal((select id from public.clamps where clamp_code='RPC-TST-01'))$$, 'OFFICER can confirm physical removal after payment');
select is((select status from public.clamps where clamp_code='RPC-TST-01'), 'RELEASED', 'workflow completes in RELEASED status');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select is((select count(*)::integer from public.system_settings), 1, 'ADMIN can read system settings');
select throws_ok($$update public.system_settings set telegram_notifications_enabled = false$$, '42501', null, 'ADMIN updates system settings only through the audited Migration 013 RPC');
select is((select count(*)::integer from public.profiles), 5, 'ADMIN can read the five provisioned staff profile fixtures');
select throws_ok($$select public.confirm_physical_removal((select id from public.clamps where clamp_code='RPC-TST-01'))$$,
  '42501', null, 'ADMIN cannot confirm physical clamp removal');
select throws_ok($$update public.system_settings set simulated_payments_enabled = false where id=1$$,
  '42501', null, 'ADMIN cannot change the development-only simulation switch through application SQL');
select throws_ok($$select public.deploy_clamp(
  'b0000000-0000-4000-8000-000000000003', (select id from public.fine_types where code='OVERSTAY'), 'JK 4321', 'Test vehicle', current_date
)$$, '42501', null, 'ADMIN cannot create a deployment (OFFICER only)');
select throws_ok($$select public.update_deployment_details(
  'b0000000-0000-4000-8000-000000000001', (select id from public.fine_types where code='OVERSTAY'), 'AB 1234', 'Test vehicle', current_date
)$$, '42501', null, 'ADMIN cannot edit a deployment (OFFICER only)');
select is(public.admin_payment_receipt_ciphertext(null), null,
  'administrator receipt lookup safely returns NULL for a NULL payment ID');
select is((select count(*)::integer from public.payment_payer_details('d0000000-0000-4000-8000-000000000002') where payer_email = 'payer@example.test'), 1, 'ADMIN can retrieve payer details through the audited RPC');
select is((select count(*)::integer from public.activity_logs where action = 'PAYER_DETAILS_VIEWED' and user_id = auth.uid()), 1, 'ADMIN payer-details access is recorded in activity logs');
select throws_ok($$select public.confirm_physical_lock('b0000000-0000-4000-8000-000000000003')$$, '42501', null, 'ADMIN cannot confirm physical LOCK (OFFICER only)');
reset role;

select * from finish();
rollback;
