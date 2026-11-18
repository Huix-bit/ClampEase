-- Tests for Migration 019: Stripe Checkout payments through secret-gated RPCs.
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(55);

create function pg_temp.h(c text) returns text language sql immutable as $$ select encode(sha256(convert_to(repeat(c, 43), 'UTF8')), 'hex') $$;
create function pg_temp.apply(secret text, event_id text, event_type text, session_id text, payment uuid, pay_status text, amount integer, currency text, intent text default 'pi_test_000001')
  returns text language sql as
  $$ select public.apply_stripe_event(secret, event_id, event_type, session_id, payment, pay_status, amount, currency, intent, 'CARD', repeat('b', 64), 'receipt-cipher') $$;
grant execute on all functions in schema pg_temp to public;

-- Definitions and privileges.
select is(
  (select count(*)::int from pg_proc
   where oid in ('public.set_payment_ingest_secret(text)'::regprocedure, 'public.payment_checkout_context(text,text)'::regprocedure,
                 'public.record_checkout_session(text,text,text,text,timestamptz)'::regprocedure,
                 'public.apply_stripe_event(text,text,text,text,uuid,text,integer,text,text,text,text,text)'::regprocedure,
                 'public.driver_checkout_state(text)'::regprocedure, 'public.get_driver_receipt(text)'::regprocedure)
     and prosecdef and proconfig = array['search_path=""'] and proowner = (select oid from pg_roles where rolname = 'postgres')),
  6, 'the Migration 019 RPCs are SECURITY DEFINER, empty search_path, owned by postgres');
select is(
  (select count(*)::int from (values
     ('public.set_payment_ingest_secret(text)', false, false, true),
     ('public.payment_checkout_context(text,text)', true, true, false),
     ('public.record_checkout_session(text,text,text,text,timestamptz)', true, true, false),
     ('public.apply_stripe_event(text,text,text,text,uuid,text,integer,text,text,text,text,text)', true, true, false),
     ('public.driver_checkout_state(text)', true, true, false),
     ('public.get_driver_receipt(text)', true, true, false)) as f(sig, anon_ok, auth_ok, svc_ok)
   where has_function_privilege('anon', f.sig, 'EXECUTE') is distinct from f.anon_ok
      or has_function_privilege('authenticated', f.sig, 'EXECUTE') is distinct from f.auth_ok
      or has_function_privilege('service_role', f.sig, 'EXECUTE') is distinct from f.svc_ok
      or has_function_privilege('public', f.sig, 'EXECUTE')),
  0, 'privilege matrix: secret setter is service_role only; server RPCs are anon-callable but secret-gated');
select is(
  (select count(*)::int from unnest(array['clampease_private.payment_ingest_secret', 'clampease_private.stripe_events', 'clampease_private.environment_flags']) as t(name)
   cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role_name)
   where has_table_privilege(r.role_name, t.name, 'SELECT') or has_table_privilege(r.role_name, t.name, 'UPDATE')),
  0, 'no client role can read or change the secret hash, event log or environment flags');
select is(has_column_privilege('authenticated', 'public.payments', 'stripe_reference', 'SELECT'), true, 'staff can read the Stripe reference');
select is(has_column_privilege('authenticated', 'public.payments', 'stripe_checkout_url', 'SELECT'), false, 'staff cannot read checkout URLs');

-- Fixtures: a LOCKED clamp with an unpaid RM 50.00 deployment and a verified driver session (token 's').
insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
  ('d9000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'pay-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"Pay Officer"}', now(), now());
insert into public.clamps (id, clamp_code, status) values
  ('d9100000-0000-4000-8000-000000000001', 'PAY-001', 'LOCKED'),
  ('d9100000-0000-4000-8000-000000000002', 'PAY-002', 'LOCKED');
insert into public.vehicle_records (id, clamp_id, vehicle_registration, vehicle_registration_normalized, vehicle_details, fine_description, fine_amount, deployment_date, officer_id) values
  ('d9200000-0000-4000-8000-000000000001', 'd9100000-0000-4000-8000-000000000001', 'PAY 1', 'PAY1', 'Car one', 'Parking beyond the permitted time', 50.00, current_date, 'd9000000-0000-4000-8000-000000000001'),
  ('d9200000-0000-4000-8000-000000000002', 'd9100000-0000-4000-8000-000000000002', 'PAY 2', 'PAY2', 'Car two', 'Parking in a no-parking zone', 100.00, current_date, 'd9000000-0000-4000-8000-000000000001');
insert into public.payments (id, clamp_id, vehicle_record_id, payment_reference, session_token_hash, token_ciphertext, amount, expires_at, driver_verified_registration_hash, driver_verified_at) values
  ('d9300000-0000-4000-8000-000000000001', 'd9100000-0000-4000-8000-000000000001', 'd9200000-0000-4000-8000-000000000001', 'PAY-REF-1', pg_temp.h('s'), '', 50.00, now() + interval '14 days', encode(sha256(convert_to('PAY1', 'UTF8')), 'hex'), now()),
  ('d9300000-0000-4000-8000-000000000002', 'd9100000-0000-4000-8000-000000000002', 'd9200000-0000-4000-8000-000000000002', 'PAY-REF-2', pg_temp.h('t'), '', 100.00, now() + interval '14 days', encode(sha256(convert_to('PAY2', 'UTF8')), 'hex'), now());

-- The secret: only service_role can set its hash.
set local role anon;
select throws_ok($$select public.set_payment_ingest_secret(repeat('a', 64))$$, '42501', null, 'anon cannot set the ingest secret');
select throws_ok($$select * from public.payment_checkout_context(repeat('k', 48), repeat('s', 43))$$, '42501', 'Payment ingest authentication failed', 'before the secret is set every server RPC is refused');
reset role;
set local role service_role;
select lives_ok($$select public.set_payment_ingest_secret(encode(sha256(convert_to(repeat('k', 48), 'UTF8')), 'hex'))$$, 'service_role sets the secret hash');
reset role;
select is((select count(*)::int from clampease_private.payment_ingest_secret where secret_hash = encode(sha256(convert_to(repeat('k', 48), 'UTF8')), 'hex')), 1, 'only the hash is stored');

-- Bad secret refused everywhere.
set local role anon;
select throws_ok($$select * from public.payment_checkout_context(repeat('x', 48), repeat('s', 43))$$, '42501', 'Payment ingest authentication failed', 'checkout context refuses a bad secret');
select throws_ok($$select public.record_checkout_session(repeat('x', 48), repeat('s', 43), 'cs_test_aaaaaaaa', 'https://checkout.stripe.com/c/pay/x', now() + interval '30 minutes')$$, '42501', 'Payment ingest authentication failed', 'record session refuses a bad secret');
select throws_ok($$select pg_temp.apply(repeat('x', 48), 'evt_bad_secret', 'checkout.session.completed', 'cs_test_aaaaaaaa', 'd9300000-0000-4000-8000-000000000001', 'paid', 5000, 'myr')$$, '42501', 'Payment ingest authentication failed', 'apply event refuses a bad secret');
select throws_ok($$select pg_temp.apply(null, 'evt_no_secret', 'checkout.session.completed', 'cs_test_aaaaaaaa', 'd9300000-0000-4000-8000-000000000001', 'paid', 5000, 'myr')$$, '42501', 'Payment ingest authentication failed', 'apply event refuses a missing secret');

-- Checkout context: amount from the DB; only for a verified, payable session.
select is((select amount_minor from public.payment_checkout_context(repeat('k', 48), repeat('s', 43))), 5000, 'the checkout amount comes from payments (RM 50.00 = 5000 sen)');
select is((select currency from public.payment_checkout_context(repeat('k', 48), repeat('s', 43))), 'myr', 'currency is MYR');
select is((select count(*)::int from public.payment_checkout_context(repeat('k', 48), repeat('z', 43))), 0, 'an unknown driver session gets nothing');
select lives_ok($$select public.record_checkout_session(repeat('k', 48), repeat('s', 43), 'cs_test_session0001', 'https://checkout.stripe.com/c/pay/cs_test_session0001', now() + interval '30 minutes')$$, 'the open Checkout Session is recorded');
select is((select open_session_id from public.payment_checkout_context(repeat('k', 48), repeat('s', 43))), 'cs_test_session0001', 'the open session is returned for reuse');
select is(public.driver_checkout_state(repeat('s', 43)), 'PENDING', 'driver polling shows PENDING');

-- Amount / currency mismatch is refused and audited.
select is(pg_temp.apply(repeat('k', 48), 'evt_mismatch_amount', 'checkout.session.completed', 'cs_test_session0001', 'd9300000-0000-4000-8000-000000000001', 'paid', 100, 'myr'), 'MISMATCH', 'an amount that differs from the DB is refused');
select is(pg_temp.apply(repeat('k', 48), 'evt_mismatch_cur', 'checkout.session.completed', 'cs_test_session0001', 'd9300000-0000-4000-8000-000000000001', 'paid', 5000, 'usd'), 'MISMATCH', 'a currency other than MYR is refused');
select is(pg_temp.apply(repeat('k', 48), 'evt_stale_expiry', 'checkout.session.expired', 'cs_test_someoneelse', 'd9300000-0000-4000-8000-000000000001', 'unpaid', 5000, 'myr'), 'STALE_SESSION', 'expiry of a session that is not the current one changes nothing');
select is(pg_temp.apply(repeat('k', 48), 'evt_unknown_payment', 'checkout.session.completed', 'cs_test_session0001', 'd9300000-0000-4000-8000-0000000000ff', 'paid', 5000, 'myr'), 'UNKNOWN_PAYMENT', 'an unknown payment id is refused');
select is(pg_temp.apply(repeat('k', 48), 'evt_unpaid', 'checkout.session.completed', 'cs_test_session0001', 'd9300000-0000-4000-8000-000000000001', 'unpaid', 5000, 'myr'), 'PROCESSING', 'completed but unpaid waits for the async result');
select is(public.driver_checkout_state(repeat('s', 43)), 'PROCESSING', 'driver polling shows PROCESSING');
reset role;
select is((select payment_status from public.payments where id = 'd9300000-0000-4000-8000-000000000001'), 'PENDING', 'nothing above marked the payment paid');
select is((select count(*)::int from public.activity_logs where action = 'PAYMENT_MISMATCH'), 2, 'mismatches are audited');

-- Async success: PAID with Stripe reference; clamp to PAID_AWAITING_REMOVAL.
set local role anon;
select is(pg_temp.apply(repeat('k', 48), 'evt_async_ok', 'checkout.session.async_payment_succeeded', 'cs_test_session0001', 'd9300000-0000-4000-8000-000000000001', 'paid', 5000, 'myr', 'pi_test_success01'), 'PAID', 'async_payment_succeeded with matching amount marks the payment paid');
select is(pg_temp.apply(repeat('k', 48), 'evt_async_ok', 'checkout.session.async_payment_succeeded', 'cs_test_session0001', 'd9300000-0000-4000-8000-000000000001', 'paid', 5000, 'myr', 'pi_test_success01'), 'DUPLICATE', 'the same Stripe event id again is a no-op');
select is(pg_temp.apply(repeat('k', 48), 'evt_late_complete', 'checkout.session.completed', 'cs_test_session0001', 'd9300000-0000-4000-8000-000000000001', 'paid', 5000, 'myr', 'pi_test_success01'), 'ALREADY_PAID', 'a different event for an already-paid payment changes nothing');
select is(pg_temp.apply(repeat('k', 48), 'evt_second_payment', 'checkout.session.completed', 'cs_test_session0099', 'd9300000-0000-4000-8000-000000000001', 'paid', 5000, 'myr', 'pi_test_second01'), 'DUPLICATE_PAYMENT', 'a second, separate paid session for an already-paid fine is DUPLICATE_PAYMENT');
select is(public.driver_checkout_state(repeat('s', 43)), 'PAID', 'driver polling shows PAID');
select is((select stripe_reference from public.get_driver_receipt(repeat('b', 43))), null, 'the receipt token in this fixture is a hash, so an unrelated token reveals nothing');
reset role;
select is((select payment_status from public.payments where id = 'd9300000-0000-4000-8000-000000000001'), 'PAID', 'payment is PAID');
select is((select stripe_reference from public.payments where id = 'd9300000-0000-4000-8000-000000000001'), 'pi_test_success01', 'the Stripe reference is stored');
select is((select payment_method from public.payments where id = 'd9300000-0000-4000-8000-000000000001'), 'CARD', 'the payment method is stored');
select is((select simulated from public.payments where id = 'd9300000-0000-4000-8000-000000000001'), false, 'it is not a simulated payment');
select ok((select receipt_number like 'CE-%' and paid_at is not null from public.payments where id = 'd9300000-0000-4000-8000-000000000001'), 'a receipt number and paid time are set');
select is((select status from public.clamps where id = 'd9100000-0000-4000-8000-000000000001'), 'PAID_AWAITING_REMOVAL', 'the clamp moves to PAID_AWAITING_REMOVAL');
select is((select count(*)::int from public.activity_logs where action = 'PAYMENT_PAID' and description like '%pi_test_success01%'), 1, 'the payment is audited once');
select is((select count(*)::int from clampease_private.stripe_events where outcome = 'PAID'), 1, 'the event log records the outcome');
select is((select count(*)::int from public.activity_logs where action = 'PAYMENT_DUPLICATE' and description like '%pi_test_second01%' and description like '%pi_test_success01%'), 1, 'the duplicate is audited with both Stripe references for refund');
select is((select stripe_reference from public.payments where id = 'd9300000-0000-4000-8000-000000000001'), 'pi_test_success01', 'the original payment reference is unchanged');
select is((select count(*)::int from clampease_private.stripe_events where outcome = 'DUPLICATE_PAYMENT'), 1, 'the duplicate outcome is kept in the event log');

-- Failure and expiry on the second payment (retry loop).
update public.payments set stripe_checkout_session_id = 'cs_test_session0002', stripe_checkout_url = 'https://checkout.stripe.com/c/pay/2',
  stripe_checkout_expires_at = now() + interval '30 minutes', stripe_checkout_status = 'OPEN' where id = 'd9300000-0000-4000-8000-000000000002';
set local role anon;
select is(pg_temp.apply(repeat('k', 48), 'evt_fail_2', 'checkout.session.async_payment_failed', 'cs_test_session0002', 'd9300000-0000-4000-8000-000000000002', 'unpaid', 10000, 'myr'), 'FAILED', 'async_payment_failed marks the payment FAILED');
select is(public.driver_checkout_state(repeat('t', 43)), 'FAILED', 'driver polling shows FAILED');
select is((select count(*)::int from public.payment_checkout_context(repeat('k', 48), repeat('t', 43))), 1, 'a FAILED payment can be retried');
select is((select open_session_id from public.payment_checkout_context(repeat('k', 48), repeat('t', 43))), null, 'the failed session is not reused');
select lives_ok($$select public.record_checkout_session(repeat('k', 48), repeat('t', 43), 'cs_test_session0003', 'https://checkout.stripe.com/c/pay/3', now() + interval '30 minutes')$$, 'the retry gets a new session');
select is(pg_temp.apply(repeat('k', 48), 'evt_expire_3', 'checkout.session.expired', 'cs_test_session0003', 'd9300000-0000-4000-8000-000000000002', 'unpaid', 10000, 'myr'), 'EXPIRED', 'checkout.session.expired is applied');
select is((select open_session_id from public.payment_checkout_context(repeat('k', 48), repeat('t', 43))), null, 'an expired session is cleared');
select is(pg_temp.apply(repeat('k', 48), 'evt_ignored', 'charge.refunded', null, null, null, null, null), 'IGNORED', 'other event types are ignored but recorded');
reset role;
select is((select status from public.clamps where id = 'd9100000-0000-4000-8000-000000000002'), 'LOCKED', 'failure and expiry keep the clamp LOCKED');

-- Simulated settlement cannot happen unless the private flag allows it.
update public.system_settings set simulated_payments_enabled = true where id = 1;
select throws_ok($$update public.payments set simulated = true, payment_status = 'FAILED' where id = 'd9300000-0000-4000-8000-000000000002'$$, '55000', 'Development payment simulation is disabled for this database', 'flipping the public setting does not allow simulated settlement');
update clampease_private.environment_flags set allow_simulated_payments = true where id = 1;
select lives_ok($$update public.payments set simulated = true, payment_status = 'FAILED' where id = 'd9300000-0000-4000-8000-000000000002'$$, 'only the private development flag allows it');

select * from finish();
rollback;
