-- Tests for Migration 018: signed ESP32 device events, device secrets and assistance requests.
-- Also Migration 021 (vehicle details in notifications) and Migration 023 (no current
-- deployment after release).
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(84);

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
insert into public.vehicle_records (id, clamp_id, vehicle_registration, vehicle_registration_normalized, vehicle_details, fine_description, fine_amount, deployment_date, officer_id,
  parking_no, vehicle_brand, vehicle_model, vehicle_colour)
values ('d8200000-0000-4000-8000-000000000001', 'd8100000-0000-4000-8000-000000000001', 'DEV 1234', 'DEV1234', 'Perodua Myvi, blue', 'Parking in a no-parking zone', 100.00, current_date, 'd8000000-0000-4000-8000-000000000002',
  'A-07', 'Perodua', 'Myvi', 'Blue');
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
select is((select concat_ws('|', d ->> 'plate', d ->> 'parking_no', d ->> 'vehicle_brand', d ->> 'vehicle_model', d ->> 'vehicle_colour', d ->> 'vehicle_details')
           from (select public.ingest_device_event(b, pg_temp.sig(b, (select secret from secrets where name = 'first'))) -> 'notify' -> 'deployment' as d
                 from (select pg_temp.body('ESP32-DEV-01', 'TAMPER_VIBRATION', 'nonce-0300') as b) x) y),
          'DEV 1234|A-07|Perodua|Myvi|Blue|Perodua Myvi, blue', 'a vibration alert returns the current plate and vehicle details (Migration 021) for Telegram');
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

-- Migration 023: only a live deployment is current; a released clamp has none.
-- pg_temp.event returns the whole ingest result; results keeps it for several checks.
create function pg_temp.event(device text, event text, nonce text, secret text) returns jsonb language sql as
  $$ select public.ingest_device_event(pg_temp.body(device, event, nonce), pg_temp.sig(pg_temp.body(device, event, nonce), secret)) $$;
grant execute on all functions in schema pg_temp to public;
create temporary table results (name text primary key, r jsonb);
grant select, insert on results to public;
-- All statements share one transaction (one now()): debounce windows are reopened by
-- moving earlier alerts / requests back 61 s instead of waiting.

-- Paid, removal pending: still the paid vehicle.
update public.tamper_alerts set detected_at = detected_at - interval '61 seconds' where clamp_id = 'd8100000-0000-4000-8000-000000000001';
set local role anon;
insert into results values ('paid_vibration', pg_temp.event('ESP32-DEV-01', 'TAMPER_VIBRATION', 'nonce-0800', (select secret from secrets where name = 'second')));
reset role;
select is((select concat_ws('|', r -> 'notify' -> 'deployment' ->> 'plate', r -> 'notify' -> 'deployment' ->> 'payment_status') from results where name = 'paid_vibration'),
          'DEV 1234|PAID', 'a paid, removal-pending clamp still reports its paid vehicle');

-- Released, then returned to service: no current deployment.
update public.clamps set status = 'RELEASED', released_at = now() where id = 'd8100000-0000-4000-8000-000000000001';
update public.clamps set status = 'AVAILABLE', released_at = null, released_by = null where id = 'd8100000-0000-4000-8000-000000000001';
select ok(clampease_private.current_deployment_summary('d8100000-0000-4000-8000-000000000001') is null,
          'after release and return to AVAILABLE the clamp has no current deployment');
update public.tamper_alerts set detected_at = detected_at - interval '61 seconds' where clamp_id = 'd8100000-0000-4000-8000-000000000001';
update public.assistance_requests set requested_at = requested_at - interval '61 seconds' where clamp_id = 'd8100000-0000-4000-8000-000000000001';
set local role anon;
insert into results values ('released_vibration', pg_temp.event('ESP32-DEV-01', 'TAMPER_VIBRATION', 'nonce-0801', (select secret from secrets where name = 'second')));
insert into results values ('released_assist', pg_temp.event('ESP32-DEV-01', 'ASSIST', 'nonce-0802', (select secret from secrets where name = 'second')));
reset role;
select is((select concat_ws('|', r ->> 'status', r -> 'notify' ->> 'kind', r -> 'notify' ->> 'clamp_status') from results where name = 'released_vibration'),
          'ACCEPTED|VIBRATION_DETECTED|AVAILABLE', 'a vibration on the released clamp is still accepted and notified');
select ok((select r -> 'notify' ->> 'deployment' is null from results where name = 'released_vibration'),
          'VIBRATION_DETECTED on a released clamp carries no deployment');
select is((select position('DEV 1234' in r::text) from results where name = 'released_vibration'), 0,
          'the old plate appears nowhere in the vibration notification');
select is((select concat_ws('|', r ->> 'status', r -> 'notify' ->> 'kind') from results where name = 'released_assist'),
          'ACCEPTED|ASSIST', 'ASSIST on the released clamp is still accepted and notified');
select ok((select r -> 'notify' ->> 'deployment' is null and position('DEV 1234' in r::text) = 0 from results where name = 'released_assist'),
          'ASSIST on a released clamp carries no deployment and never the old plate');
select is((select count(*)::int from public.assistance_requests where clamp_id = 'd8100000-0000-4000-8000-000000000001' and vehicle_record_id is null), 1,
          'the ASSIST request on the released clamp is not linked to the old vehicle');

-- The Telegram setting is carried on every notification.
select is((select (r -> 'notify' ->> 'telegram_enabled')::boolean from results where name = 'released_assist'), true,
          'telegram_enabled is true while Telegram notifications are on');
update public.system_settings set telegram_notifications_enabled = false where id = 1;
update public.assistance_requests set requested_at = requested_at - interval '61 seconds' where clamp_id = 'd8100000-0000-4000-8000-000000000001';
set local role anon;
insert into results values ('assist_telegram_off', pg_temp.event('ESP32-DEV-01', 'ASSIST', 'nonce-0803', (select secret from secrets where name = 'second')));
reset role;
select is((select concat_ws('|', r ->> 'status', r -> 'notify' ->> 'telegram_enabled') from results where name = 'assist_telegram_off'),
          'ACCEPTED|false', 'with Telegram turned off the event is accepted and telegram_enabled is false');
select is((select count(*)::int from public.assistance_requests where clamp_id = 'd8100000-0000-4000-8000-000000000001' and vehicle_record_id is null), 2,
          'with Telegram turned off the assistance request is still recorded');
update public.system_settings set telegram_notifications_enabled = true where id = 1;

-- Redeployment: the new vehicle, never the old one.
insert into public.vehicle_records (id, clamp_id, vehicle_registration, vehicle_registration_normalized, vehicle_details, fine_description, fine_amount, deployment_date, officer_id,
  parking_no, vehicle_brand, vehicle_model, vehicle_colour, created_at)
values ('d8200000-0000-4000-8000-000000000002', 'd8100000-0000-4000-8000-000000000001', 'NEW 5678', 'NEW5678', 'Proton Saga, white', 'Parking in a no-parking zone', 100.00, current_date, 'd8000000-0000-4000-8000-000000000002',
  'B-12', 'Proton', 'Saga', 'White', now() + interval '1 second');
insert into public.payments (clamp_id, vehicle_record_id, payment_reference, session_token_hash, token_ciphertext, amount, expires_at)
values ('d8100000-0000-4000-8000-000000000001', 'd8200000-0000-4000-8000-000000000002', 'DEV-PAY-2', repeat('d', 64), '', 100.00, now() + interval '14 days');
select is(clampease_private.current_deployment_summary('d8100000-0000-4000-8000-000000000001') ->> 'vehicle_record_id', 'd8200000-0000-4000-8000-000000000002',
          'after redeployment the newest vehicle record is current');
update public.tamper_alerts set detected_at = detected_at - interval '61 seconds' where clamp_id = 'd8100000-0000-4000-8000-000000000001';
update public.assistance_requests set requested_at = requested_at - interval '61 seconds' where clamp_id = 'd8100000-0000-4000-8000-000000000001';
set local role anon;
insert into results values ('redeployed_vibration', pg_temp.event('ESP32-DEV-01', 'TAMPER_VIBRATION', 'nonce-0804', (select secret from secrets where name = 'second')));
insert into results values ('redeployed_assist', pg_temp.event('ESP32-DEV-01', 'ASSIST', 'nonce-0805', (select secret from secrets where name = 'second')));
reset role;
select is((select concat_ws('|', d ->> 'plate', d ->> 'parking_no', d ->> 'vehicle_brand', d ->> 'vehicle_model', d ->> 'vehicle_colour', d ->> 'payment_status')
           from (select r -> 'notify' -> 'deployment' as d from results where name = 'redeployed_vibration') x),
          'NEW 5678|B-12|Proton|Saga|White|PENDING', 'an AVAILABLE clamp with a new unpaid deployment reports the new vehicle');
select is((select position('DEV 1234' in r::text) from results where name = 'redeployed_vibration'), 0,
          'after redeployment the old plate appears nowhere in the notification');
select is((select (r -> 'notify' ->> 'telegram_enabled')::boolean from results where name = 'redeployed_vibration'), true,
          'telegram_enabled is true again once notifications are turned back on');
select is((select r -> 'notify' -> 'deployment' ->> 'plate' from results where name = 'redeployed_assist'), 'NEW 5678',
          'ASSIST after redeployment reports the new vehicle');
select is((select count(*)::int from public.assistance_requests where vehicle_record_id = 'd8200000-0000-4000-8000-000000000002'), 1,
          'the ASSIST request after redeployment is linked to the new vehicle');

-- Only the newest record counts; a live pair is required.
update public.payments set payment_status = 'EXPIRED' where vehicle_record_id = 'd8200000-0000-4000-8000-000000000002';
select ok(clampease_private.current_deployment_summary('d8100000-0000-4000-8000-000000000001') is null,
          'when the newest deployment is not live, no older record is returned instead');
update public.payments set payment_status = 'PENDING' where vehicle_record_id = 'd8200000-0000-4000-8000-000000000002';
update public.clamps set status = 'LOCKED' where id = 'd8100000-0000-4000-8000-000000000001';
select is(clampease_private.current_deployment_summary('d8100000-0000-4000-8000-000000000001') ->> 'plate', 'NEW 5678',
          'a LOCKED clamp with an unpaid deployment reports that vehicle');

-- Definition and privileges (Migration 023).
select is((select count(*)::int from pg_proc where oid = 'clampease_private.current_deployment_summary(uuid)'::regprocedure
           and not prosecdef and provolatile = 's' and proconfig = array['search_path=""']), 1,
          'current_deployment_summary is STABLE, not SECURITY DEFINER, with an empty search_path');
select is((select count(*)::int from unnest(array['public', 'anon', 'authenticated', 'service_role']) as r(role_name)
           where has_function_privilege(r.role_name, 'clampease_private.current_deployment_summary(uuid)', 'EXECUTE')), 0,
          'no client role can call current_deployment_summary');

select * from finish();
rollback;
