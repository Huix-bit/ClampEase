-- Tests for Migration 017: one fixed QR per clamp, plate-matched driver sessions, per-client lockout.
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(53);

-- Helpers: a token is repeat(<char>, 43); its stored hash is sha256 hex.
create function pg_temp.h(c text) returns text language sql immutable as $$ select encode(sha256(convert_to(repeat(c, 43), 'UTF8')), 'hex') $$;
create function pg_temp.k(c text) returns text[] language sql immutable as $$ select array['c:' || repeat(c, 64)] $$;
grant execute on all functions in schema pg_temp to public;

-- Definitions and privileges.
select is(
  (select count(*)::int from pg_proc
   where oid in ('public.open_driver_session(text,text,text,text[],text)'::regprocedure, 'public.rotate_clamp_qr(uuid,text,text)'::regprocedure,
                 'public.admin_clamp_qr_ciphertext(uuid)'::regprocedure, 'public.register_clamp(text,text,text,text)'::regprocedure,
                 'public.deploy_clamp(uuid,uuid,text,text,date,text,text,text,text)'::regprocedure, 'public.update_deployment_details(uuid,uuid,text,text,date,text,text,text,text)'::regprocedure)
     and prosecdef and proconfig = array['search_path=""'] and proowner = (select oid from pg_roles where rolname = 'postgres')),
  6, 'the six Migration 017 RPCs are SECURITY DEFINER, empty search_path, owned by postgres');
select is(
  (select count(*)::int from (values
     ('public.open_driver_session(text,text,text,text[],text)', true, true),
     ('public.rotate_clamp_qr(uuid,text,text)', false, true),
     ('public.admin_clamp_qr_ciphertext(uuid)', false, true),
     ('public.register_clamp(text,text,text,text)', false, true)) as f(sig, anon_ok, auth_ok)
   where has_function_privilege('anon', f.sig, 'EXECUTE') is distinct from f.anon_ok
      or has_function_privilege('authenticated', f.sig, 'EXECUTE') is distinct from f.auth_ok
      or has_function_privilege('service_role', f.sig, 'EXECUTE')
      or has_function_privilege('public', f.sig, 'EXECUTE')),
  0, 'only the driver boundary is anon-callable; QR management is authenticated (ADMIN checked inside)');
select is(
  (select count(*)::int from unnest(array['public.verify_driver_session(text,text)', 'public.verify_driver_session_for_app(text,text)',
     'public.reissue_driver_session(uuid,text,text,timestamptz)', 'public.clamp_driver_session_ciphertext(uuid)']) as f(sig)
   where to_regprocedure(f.sig) is not null),
  0, 'the per-deployment QR and per-payment verification RPCs are gone');
select is(has_column_privilege('authenticated', 'public.clamps', 'qr_token_hash', 'SELECT'), false, 'clients cannot read clamp QR hashes');
select is(has_table_privilege('anon', 'clampease_private.driver_attempt_limits', 'SELECT') or has_table_privilege('authenticated', 'clampease_private.driver_attempt_limits', 'SELECT'), false, 'clients cannot read the attempt limits');

-- Fixtures.
insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
  ('e7000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'qr-admin@example.test', '', now(), '{"provider":"email","role":"ADMIN"}', '{"full_name":"QR Admin"}', now(), now()),
  ('e7000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'qr-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"QR Officer"}', now(), now());
update public.system_settings set simulated_payments_enabled = true where id = 1;
-- Migration 019: simulated settlement also needs the private development flag.
update clampease_private.environment_flags set allow_simulated_payments = true where id = 1;
create temporary table ids (name text primary key, id uuid);
grant select, insert on ids to public;

-- ADMIN registers a clamp with its fixed QR (token 'q').
select set_config('request.jwt.claims', '{"sub":"e7000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select lives_ok($$insert into ids values ('clamp', public.register_clamp('QR-001', null, pg_temp.h('q'), 'cipher-q'))$$, 'ADMIN registers a clamp with a fixed QR');
select throws_ok($$select public.register_clamp('QR-002', null, null, null)$$, '22023', 'Clamp details are invalid', 'a clamp cannot be registered without a QR token');
select is(public.admin_clamp_qr_ciphertext((select id from ids where name = 'clamp')), 'cipher-q', 'ADMIN can read the encrypted QR to reprint it');
reset role;

-- AVAILABLE clamp (with or without a deployment) reveals nothing.
set local role anon;
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', pg_temp.k('1'), pg_temp.h('s'))), 'NO_MATCH', 'an AVAILABLE clamp without a deployment reveals nothing');
reset role;
select set_config('request.jwt.claims', '{"sub":"e7000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select lives_ok($$select public.deploy_clamp((select id from ids where name = 'clamp'), (select id from public.fine_types where code = 'NO-PARKING'), 'AAA 111', 'Car one', current_date)$$, 'OFFICER deploys car 1 (no driver token issued)');
reset role;
set local role anon;
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', pg_temp.k('1'), pg_temp.h('s'))), 'NO_MATCH', 'an AVAILABLE clamp reveals nothing even for the deployed plate');
reset role;
select set_config('request.jwt.claims', '{"sub":"e7000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select lives_ok($$select public.confirm_physical_lock((select id from ids where name = 'clamp'))$$, 'OFFICER locks car 1');
reset role;
insert into ids values ('p1', (select p.id from public.payments p where p.clamp_id = (select id from ids where name = 'clamp')));

-- Plate match on the LOCKED clamp opens a session for the current deployment only.
set local role anon;
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'BBB 222', pg_temp.k('1'), pg_temp.h('s'))), 'NO_MATCH', 'a different plate gets the generic NO_MATCH');
select is(public.driver_session_identity(repeat('s', 43)), null, 'no session exists before a match');
select is((select payment_id from public.open_driver_session(repeat('q', 43), null, ' aaa-111 ', pg_temp.k('1'), pg_temp.h('s'))), (select id from ids where name = 'p1'), 'the matching plate (case/spacing normalised) opens a session for car 1''s deployment');
select is(public.driver_session_identity(repeat('s', 43)), (select id from ids where name = 'p1'), 'the session token resolves to that payment');
select is((select count(*)::int from public.driver_session_context(repeat('s', 43), 'AAA111')), 1, 'the verified session can read its own fine');
select is((select vehicle_registration from public.driver_session_context(repeat('s', 43), 'AAA111')), 'AAA 111', 'the session shows car 1 only');
select is((select payment_id from public.open_driver_session(null, ' qr-001 ', 'AAA111', pg_temp.k('1'), pg_temp.h('t'))), (select id from ids where name = 'p1'), 'the typed Clamp ID fallback follows the same rule');
select is(public.driver_session_identity(repeat('s', 43)), null, 'a new match re-keys the deployment and ends the earlier session');
reset role;

-- Lockout is per client: a stranger cannot lock out the real driver.
set local role anon;
select lives_ok($$select n from generate_series(1, 4) as n cross join lateral public.open_driver_session(repeat('q', 43), null, 'GUESS' || n, array['c:' || repeat('a', 64), 'i:' || repeat('e', 64)], repeat('9', 64))$$, 'a stranger makes four wrong guesses');
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'GUESS5', array['c:' || repeat('a', 64), 'i:' || repeat('e', 64)], repeat('9', 64))), 'LOCKED', 'the fifth wrong guess locks that stranger''s browser');
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', array['c:' || repeat('a', 64), 'i:' || repeat('e', 64)], repeat('9', 64))), 'LOCKED', 'a locked client stays locked even with the right plate');
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', array['c:' || repeat('b', 64), 'i:' || repeat('e', 64)], pg_temp.h('d'))), 'MATCH', 'the real driver on another browser (even the same IP) is not blocked');
reset role;
select is((select lock_level from clampease_private.driver_attempt_limits where client_key = 'c:' || repeat('a', 64)), 1, 'the stranger''s escalation level is recorded on their client key');
update clampease_private.driver_attempt_limits set locked_until = now() - interval '1 second' where client_key = 'c:' || repeat('a', 64);
set local role anon;
select lives_ok($$select n from generate_series(1, 5) as n cross join lateral public.open_driver_session(repeat('q', 43), null, 'AGAIN' || n, array['c:' || repeat('a', 64)], repeat('9', 64))$$, 'the stranger tries again after the lock elapses');
reset role;
select is((select lock_level from clampease_private.driver_attempt_limits where client_key = 'c:' || repeat('a', 64)), 2, 'repeat offenders escalate to a longer lock');
select ok((select locked_until > now() + interval '25 minutes' from clampease_private.driver_attempt_limits where client_key = 'c:' || repeat('a', 64)), 'the second lock lasts 30 minutes');
set local role anon;
select lives_ok($$select n from generate_series(1, 20) as n cross join lateral public.open_driver_session(repeat('q', 43), null, 'IP' || n, array['c:' || pg_catalog.lpad(n::text, 64, 'f'), 'i:' || repeat('7', 64)], repeat('9', 64))$$, 'twenty wrong guesses from one IP with rotating cookies');
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', array['c:' || repeat('c', 64), 'i:' || repeat('7', 64)], repeat('8', 64))), 'LOCKED', 'cookie rotation does not escape the per-IP limit');
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', array['c:' || repeat('c', 64), 'i:' || repeat('6', 64)], pg_temp.h('d'))), 'MATCH', 'a client on another IP is unaffected');
select throws_ok($$select * from public.open_driver_session(repeat('q', 43), null, 'AAA 111', array['i:' || repeat('6', 64)], repeat('8', 64))$$, '22023', 'Driver request is invalid', 'a browser client key is required');
select throws_ok($$select * from clampease_private.driver_attempt_limits$$, '42501', null, 'anon cannot read attempt limits');

-- Car 1 pays (simulated) with its session 'd' and gets a per-payment receipt.
select lives_ok($$select public.settle_simulated_payment_dev_only(repeat('d', 43), 'AAA 111', 'paid', 'Driver One', '+60123456789', '', pg_temp.h('r'), 'receipt-1')$$, 'car 1 pays through its plate-matched session');
select is((select vehicle_registration from public.get_driver_receipt(repeat('r', 43))), 'AAA 111', 'car 1 receipt opens');
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', pg_temp.k('1'), pg_temp.h('d'))), 'MATCH', 'a paid driver can reopen their session while the clamp awaits removal');
reset role;

-- Release and redeploy the same clamp for car 2.
select set_config('request.jwt.claims', '{"sub":"e7000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select lives_ok($$select public.confirm_physical_removal((select id from ids where name = 'clamp'))$$, 'OFFICER releases car 1');
reset role;
set local role anon;
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', pg_temp.k('1'), pg_temp.h('u'))), 'NO_MATCH', 'a RELEASED clamp reveals nothing');
reset role;
-- now() is fixed inside one transaction; give car 1 an earlier timestamp, as a real
-- earlier deployment would have, so "latest deployment" is well defined.
-- (Fixture only: the paid-record guard trigger is skipped for this one timestamp change.)
set local session_replication_role = replica;
update public.vehicle_records set created_at = now() - interval '1 day' where clamp_id = (select id from ids where name = 'clamp');
set local session_replication_role = origin;
select set_config('request.jwt.claims', '{"sub":"e7000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select lives_ok($$select public.redeploy_clamp((select id from ids where name = 'clamp'))$$, 'the clamp returns to service');
select lives_ok($$select public.deploy_clamp((select id from ids where name = 'clamp'), (select id from public.fine_types where code = 'OVERSTAY'), 'CCC 333', 'Car two', current_date)$$, 'OFFICER deploys car 2 on the same clamp');
select lives_ok($$select public.confirm_physical_lock((select id from ids where name = 'clamp'))$$, 'OFFICER locks car 2');
reset role;
insert into ids values ('p2', (select p.id from public.payments p join public.vehicle_records vr on vr.id = p.vehicle_record_id where vr.vehicle_registration = 'CCC 333'));

set local role anon;
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'AAA 111', pg_temp.k('1'), pg_temp.h('u'))), 'NO_MATCH', 'the previous driver''s plate on the redeployed clamp gets nothing');
select is((select payment_id from public.open_driver_session(repeat('q', 43), null, 'ccc333', pg_temp.k('2'), pg_temp.h('v'))), (select id from ids where name = 'p2'), 'car 2''s plate opens car 2''s deployment');
select is((select vehicle_registration from public.get_driver_receipt(repeat('r', 43))), 'AAA 111', 'car 1''s receipt still opens after redeployment and shows car 1');
select is((select clamp_status from public.driver_session_context(repeat('d', 43), 'AAA 111')), 'RELEASED', 'car 1''s old session never reveals the clamp''s new state');
select is((select count(*)::int from public.driver_session_context(repeat('d', 43), 'CCC 333')), 0, 'car 1''s session cannot read car 2''s fine');
reset role;

-- Rotation: only ADMIN; the old token stops working immediately.
select set_config('request.jwt.claims', '{"sub":"e7000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select throws_ok($$select public.rotate_clamp_qr((select id from ids where name = 'clamp'), pg_temp.h('w'), 'cipher-w')$$, '42501', 'Staff authentication required', 'an OFFICER cannot rotate a clamp QR');
select throws_ok($$select public.admin_clamp_qr_ciphertext((select id from ids where name = 'clamp'))$$, '42501', 'Staff authentication required', 'an OFFICER cannot read a clamp QR');
reset role;
set local role anon;
select throws_ok($$select public.rotate_clamp_qr((select id from ids where name = 'clamp'), pg_temp.h('w'), 'cipher-w')$$, '42501', null, 'anon cannot rotate a clamp QR');
reset role;
select set_config('request.jwt.claims', '{"sub":"e7000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select lives_ok($$select public.rotate_clamp_qr((select id from ids where name = 'clamp'), pg_temp.h('w'), 'cipher-w')$$, 'ADMIN rotates the clamp QR');
reset role;
set local role anon;
select is((select outcome from public.open_driver_session(repeat('q', 43), null, 'CCC 333', pg_temp.k('2'), pg_temp.h('x'))), 'NO_MATCH', 'the rotated (old) QR token is refused');
select is((select outcome from public.open_driver_session(repeat('w', 43), null, 'CCC 333', pg_temp.k('2'), pg_temp.h('x'))), 'MATCH', 'the new QR token works');
reset role;
select is((select count(*)::int from public.activity_logs where action = 'CLAMP_QR_ROTATED' and user_id = 'e7000000-0000-4000-8000-000000000001'), 1, 'the rotation is audited against the ADMIN');

select * from finish();
rollback;
