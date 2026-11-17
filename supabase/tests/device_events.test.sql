-- Tests for Migration 018: signed ESP32 device events, device secrets and assistance requests.
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(63);

-- Helpers: sign a body with a secret, and build an event body.
create function pg_temp.sig(body text, secret text) returns text language sql immutable as
  $$ select encode(extensions.hmac(convert_to(body, 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex') $$;
create function pg_temp.body(device text, event text, nonce text, ts numeric default extract(epoch from now()), data jsonb default '{}') returns text language sql stable as
  $$ select jsonb_build_object('device_id', device, 'event', event, 'ts', ts, 'nonce', nonce, 'data', data)::text $$;
create function pg_temp.send(device text, event text, nonce text, secret text, data jsonb default '{}') returns text language sql as
  $$ select public.ingest_device_event(pg_temp.body(device, event, nonce, extract(epoch from now()), data), pg_temp.sig(pg_temp.body(device, event, nonce, extract(epoch from now()), data), secret)) ->> 'status' $$;
grant execute on all functions in schema pg_temp to public;

-- Definitions and privileges.
select is(
  (select count(*)::int from pg_proc
   where oid in ('public.rotate_device_secret(uuid)'::regprocedure, 'public.ingest_device_event(text,text)'::regprocedure,
                 'public.acknowledge_assistance_request(uuid)'::regprocedure)
     and prosecdef and proconfig = array['search_path=""'] and proowner = (select oid from pg_roles where rolname = 'postgres')),
  3, 'the three Migration 018 RPCs are SECURITY DEFINER, empty search_path, owned by postgres');
select is(
  (select count(*)::int from (values
     ('public.ingest_device_event(text,text)', true, true),
     ('public.rotate_device_secret(uuid)', false, true),
     ('public.acknowledge_assistance_request(uuid)', false, true)) as f(sig, anon_ok, auth_ok)
   where has_function_privilege('anon', f.sig, 'EXECUTE') is distinct from f.anon_ok
      or has_function_privilege('authenticated', f.sig, 'EXECUTE') is distinct from f.auth_ok
      or has_function_privilege('service_role', f.sig, 'EXECUTE')
      or has_function_privilege('public', f.sig, 'EXECUTE')),
  0, 'only the device boundary is anon-callable');
select is(
  (select count(*)::int from unnest(array['clampease_private.device_credentials', 'clampease_private.device_secret_key', 'clampease_private.device_nonces']) as t(name)
   cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role_name)
   where has_table_privilege(r.role_name, t.name, 'SELECT')),
  0, 'no client role can read device secrets, the key or nonces');

-- Fixtures.
insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
  ('d8000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'dev-admin@example.test', '', now(), '{"provider":"email","role":"ADMIN"}', '{"full_name":"Dev Admin"}', now(), now()),
  ('d8000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'dev-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"Dev Officer"}', now(), now());
insert into public.clamps (id, clamp_code, device_id) values
  ('d8100000-0000-4000-8000-000000000001', 'DEV-001', 'ESP32-DEV-01'),
  ('d8100000-0000-4000-8000-000000000002', 'DEV-002', null);
create temporary table secrets (name text primary key, secret text);
grant select, insert, update on secrets to public;

-- Only ADMIN can issue a secret; it is returned once and stored encrypted.
select set_config('request.jwt.claims', '{"sub":"d8000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select throws_ok($$select public.rotate_device_secret('d8100000-0000-4000-8000-000000000001')$$, '42501', 'Staff authentication required', 'an OFFICER cannot issue a device secret');
select throws_ok($$select * from clampease_private.device_credentials$$, '42501', null, 'an OFFICER cannot read device credentials');
select throws_ok($$select * from clampease_private.device_secret_key$$, '42501', null, 'an OFFICER cannot read the encryption key');
select is((select count(*)::int from public.clamps where device_secret_set_at is not null), 0, 'OFFICER sees only that no secret is set');
reset role;
select set_config('request.jwt.claims', '{"sub":"d8000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select throws_ok($$select public.rotate_device_secret('d8100000-0000-4000-8000-000000000002')$$, '22023', 'Set a device ID on this clamp before issuing a device secret', 'a clamp without a device ID gets no secret');
select lives_ok($$insert into secrets values ('first', public.rotate_device_secret('d8100000-0000-4000-8000-000000000001'))$$, 'ADMIN issues a device secret');
reset role;
select ok((select secret ~ '^[0-9a-f]{64}$' from secrets where name = 'first'), 'the secret is 32 random bytes in hex');
select is((select count(*)::int from clampease_private.device_credentials where position(convert_to((select secret from secrets where name = 'first'), 'UTF8') in secret_ciphertext) > 0), 0, 'the secret is not stored in plain text');
select is((select count(*)::int from public.activity_logs where action = 'DEVICE_SECRET_ISSUED' and user_id = 'd8000000-0000-4000-8000-000000000001'), 1, 'issuing the secret is audited');

-- Authentication: signature, unknown device, staleness, replay, malformed.
set local role anon;
select is(pg_temp.send('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0001', (select secret from secrets where name = 'first'), '{"rssi":-61,"uptime":120}'), 'ACCEPTED', 'a correctly signed heartbeat is accepted');
select is(pg_temp.send('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0002', repeat('0', 64)), 'UNAUTHORIZED', 'a wrong secret is refused');
select is(pg_temp.send('ESP32-NOPE', 'HEARTBEAT', 'nonce-0003', (select secret from secrets where name = 'first')), 'UNAUTHORIZED', 'an unknown device gets the same answer as a bad signature');
select is(pg_temp.send('ESP32-DEV-02', 'HEARTBEAT', 'nonce-0004', (select secret from secrets where name = 'first')), 'UNAUTHORIZED', 'a device without a secret is refused');
select is((public.ingest_device_event(pg_temp.body('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0005'), 'not-a-signature')) ->> 'status', 'UNAUTHORIZED', 'a malformed signature is refused');
select is((select public.ingest_device_event(b, upper(pg_temp.sig(b, (select secret from secrets where name = 'first')))) ->> 'status'
           from (select pg_temp.body('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0006') as b) x), 'ACCEPTED', 'an upper-case hex signature is accepted');
select is((select public.ingest_device_event(b || ' ', pg_temp.sig(b, (select secret from secrets where name = 'first'))) ->> 'status'
           from (select pg_temp.body('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0007') as b) x), 'UNAUTHORIZED', 'any change to the signed body breaks the signature');
select is((select public.ingest_device_event(b, pg_temp.sig(b, (select secret from secrets where name = 'first'))) ->> 'status'
           from (select pg_temp.body('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0008', extract(epoch from now()) - 301) as b) x), 'STALE', 'a timestamp older than 5 minutes is refused');
select is((select public.ingest_device_event(b, pg_temp.sig(b, (select secret from secrets where name = 'first'))) ->> 'status'
           from (select pg_temp.body('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0009', extract(epoch from now()) + 301) as b) x), 'STALE', 'a timestamp more than 5 minutes ahead is refused');
select is(pg_temp.send('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0001', (select secret from secrets where name = 'first')), 'REPLAY', 'a reused nonce is refused');
select is(pg_temp.send('ESP32-DEV-01', 'SELF_DESTRUCT', 'nonce-0010', (select secret from secrets where name = 'first')), 'INVALID', 'an unknown event is refused');
select is(pg_temp.send('ESP32-DEV-01', 'HEARTBEAT', 'bad nonce!', (select secret from secrets where name = 'first')), 'INVALID', 'a malformed nonce is refused');
select is((select public.ingest_device_event('{not json', pg_temp.sig('{not json', (select secret from secrets where name = 'first'))) ->> 'status'), 'INVALID', 'a non-JSON body is refused');
select is((public.ingest_device_event(repeat('x', 5000), repeat('a', 64))) ->> 'status', 'UNAUTHORIZED', 'an oversized body is refused');
select throws_ok($$select * from public.clamps$$, '42501', null, 'the device boundary still gives anon no table access');
reset role;
select is((select device_rssi from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), -61, 'the heartbeat stored the RSSI');
select is((select device_uptime_s from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 120::bigint, 'the heartbeat stored the uptime');
select ok((select last_seen_at > now() - interval '1 minute' from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 'the heartbeat updated last_seen');
select is((select count(*)::int from public.activity_logs where clamp_id = 'd8100000-0000-4000-8000-000000000001' and action like 'DEVICE_%' and action <> 'DEVICE_SECRET_ISSUED'), 0, 'refused requests and heartbeats wrote no activity');

-- BOOT.
set local role anon;
select is(pg_temp.send('ESP32-DEV-01', 'BOOT', 'nonce-0100', (select secret from secrets where name = 'first'), '{"rssi":-58,"uptime":3}'), 'ACCEPTED', 'BOOT is accepted');
reset role;
select ok((select device_booted_at is not null from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 'BOOT records the boot time');
select is((select count(*)::int from public.activity_logs where action = 'DEVICE_BOOT'), 1, 'BOOT is logged');

-- Deploy a vehicle so the clamp has a current deployment (AVAILABLE, unpaid).
insert into public.vehicle_records (id, clamp_id, vehicle_registration, vehicle_registration_normalized, vehicle_details, fine_description, fine_amount, deployment_date, officer_id)
values ('d8200000-0000-4000-8000-000000000001', 'd8100000-0000-4000-8000-000000000001', 'DEV 1234', 'DEV1234', 'Perodua Myvi, blue', 'Parking in a no-parking zone', 100.00, current_date, 'd8000000-0000-4000-8000-000000000002');
insert into public.payments (clamp_id, vehicle_record_id, payment_reference, session_token_hash, token_ciphertext, amount, expires_at)
values ('d8100000-0000-4000-8000-000000000001', 'd8200000-0000-4000-8000-000000000001', 'DEV-PAY-1', repeat('e', 64), '', 100.00, now() + interval '14 days');

-- LOCK: device confirmation recorded, officer confirmation unchanged.
set local role anon;
select is(pg_temp.send('ESP32-DEV-01', 'LOCK', 'nonce-0200', (select secret from secrets where name = 'first')), 'ACCEPTED', 'LOCK is accepted');
reset role;
select ok((select device_locked_at is not null from public.vehicle_records where id = 'd8200000-0000-4000-8000-000000000001'), 'LOCK is recorded on the current deployment');
select is((select status from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 'AVAILABLE', 'a device LOCK does not replace the officer LOCK confirmation');
select is((select device_lock_state from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 'LOCKED', 'the device lock state is LOCKED');
update public.clamps set status = 'LOCKED' where id = 'd8100000-0000-4000-8000-000000000001';

-- TAMPER_VIBRATION: alert with deployment details, debounced to one per 60 s.
set local role anon;
select is((select public.ingest_device_event(b, pg_temp.sig(b, (select secret from secrets where name = 'first'))) -> 'notify' -> 'deployment' ->> 'plate'
           from (select pg_temp.body('ESP32-DEV-01', 'TAMPER_VIBRATION', 'nonce-0300') as b) x), 'DEV 1234', 'a vibration alert returns the current plate for Telegram');
select is(pg_temp.send('ESP32-DEV-01', 'TAMPER_VIBRATION', 'nonce-0301', (select secret from secrets where name = 'first')), 'DEDUPED', 'a second vibration within 60 s is deduplicated');
reset role;
select is((select count(*)::int from public.tamper_alerts where clamp_id = 'd8100000-0000-4000-8000-000000000001' and alert_type = 'VIBRATION_DETECTED' and source = 'HARDWARE'), 1, 'exactly one vibration alert was stored');
update public.tamper_alerts set detected_at = now() - interval '61 seconds' where clamp_id = 'd8100000-0000-4000-8000-000000000001';
set local role anon;
select is(pg_temp.send('ESP32-DEV-01', 'TAMPER_VIBRATION', 'nonce-0302', (select secret from secrets where name = 'first')), 'ACCEPTED', 'after 60 s a new vibration alert is allowed');
reset role;

-- UNLOCK while LOCKED: unauthorised-unlock alert, never a release.
set local role anon;
select is((select public.ingest_device_event(b, pg_temp.sig(b, (select secret from secrets where name = 'first'))) -> 'notify' ->> 'kind'
           from (select pg_temp.body('ESP32-DEV-01', 'UNLOCK', 'nonce-0400') as b) x), 'UNAUTHORISED_UNLOCK', 'an unlock on a LOCKED clamp raises an unauthorised-unlock alert');
reset role;
select is((select count(*)::int from public.tamper_alerts where alert_type = 'UNAUTHORISED_UNLOCK'), 1, 'the unauthorised unlock was stored as an alert');
select is((select status from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 'LOCKED', 'an unlock never changes the clamp status');
select is((select device_lock_state from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 'UNLOCKED', 'the device lock state is UNLOCKED');

-- ASSIST: one request per 60 s, visible to staff, acknowledgeable.
set local role anon;
select is((select public.ingest_device_event(b, pg_temp.sig(b, (select secret from secrets where name = 'first'))) -> 'notify' ->> 'kind'
           from (select pg_temp.body('ESP32-DEV-01', 'ASSIST', 'nonce-0500') as b) x), 'ASSIST', 'ASSIST creates an assistance request');
select is(pg_temp.send('ESP32-DEV-01', 'ASSIST', 'nonce-0501', (select secret from secrets where name = 'first')), 'DEDUPED', 'a second ASSIST within 60 s is deduplicated');
select throws_ok($$select * from public.assistance_requests$$, '42501', null, 'anon cannot read assistance requests');
reset role;
select is((select count(*)::int from public.assistance_requests where clamp_id = 'd8100000-0000-4000-8000-000000000001' and vehicle_record_id = 'd8200000-0000-4000-8000-000000000001'), 1, 'the request is linked to the current deployment');
select set_config('request.jwt.claims', '{"sub":"d8000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select is((select count(*)::int from public.assistance_requests where status = 'OPEN'), 1, 'an OFFICER sees the open request');
select lives_ok($$select public.acknowledge_assistance_request((select id from public.assistance_requests where status = 'OPEN'))$$, 'an OFFICER acknowledges it');
select throws_ok($$select public.acknowledge_assistance_request((select id from public.assistance_requests limit 1))$$, 'P0002', 'Open assistance request was not found', 'it cannot be acknowledged twice');
select throws_ok($$update public.assistance_requests set status = 'OPEN'$$, '42501', null, 'staff cannot update requests directly');
reset role;

-- UNLOCK after payment: no alert, no release.
update public.payments set payment_status = 'PAID', paid_at = now(), receipt_number = 'DEV-R-1', receipt_token_hash = repeat('f', 64), receipt_token_ciphertext = 'x'
where vehicle_record_id = 'd8200000-0000-4000-8000-000000000001';
update public.clamps set status = 'PAID_AWAITING_REMOVAL' where id = 'd8100000-0000-4000-8000-000000000001';
set local role anon;
select is((select public.ingest_device_event(b, pg_temp.sig(b, (select secret from secrets where name = 'first'))) ->> 'notify'
           from (select pg_temp.body('ESP32-DEV-01', 'UNLOCK', 'nonce-0600') as b) x), null, 'an unlock after payment raises no alert');
reset role;
select is((select count(*)::int from public.tamper_alerts where alert_type = 'UNAUTHORISED_UNLOCK'), 1, 'still exactly one unauthorised-unlock alert');
select is((select status from public.clamps where id = 'd8100000-0000-4000-8000-000000000001'), 'PAID_AWAITING_REMOVAL', 'the device never releases the clamp');
select is((select count(*)::int from public.activity_logs where action = 'DEVICE_UNLOCK'), 1, 'the paid unlock is logged for the officer');

-- Rotation: the old secret stops working immediately.
select set_config('request.jwt.claims', '{"sub":"d8000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select lives_ok($$insert into secrets values ('second', public.rotate_device_secret('d8100000-0000-4000-8000-000000000001'))$$, 'ADMIN rotates the device secret');
reset role;
select ok((select secret from secrets where name = 'first') <> (select secret from secrets where name = 'second'), 'rotation produces a different secret');
set local role anon;
select is(pg_temp.send('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0700', (select secret from secrets where name = 'first')), 'UNAUTHORIZED', 'the rotated secret is refused');
select is(pg_temp.send('ESP32-DEV-01', 'HEARTBEAT', 'nonce-0701', (select secret from secrets where name = 'second')), 'ACCEPTED', 'the new secret works');
reset role;
select is((select count(*)::int from public.activity_logs where action = 'DEVICE_SECRET_ROTATED'), 1, 'the rotation is audited');

select * from finish();
rollback;
