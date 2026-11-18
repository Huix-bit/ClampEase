-- Migration 019: Stripe Checkout payments (flowchart stages 8, 10, 11).
--
-- The Next.js server (Vercel) talks to Stripe and calls these RPCs with the
-- public anon key. Writes that move money state are only possible with the
-- server-held WEBHOOK_INGEST_SECRET: its SHA-256 is stored here (set once with
-- the service-role key from a local script), so the RPCs are useless to anyone
-- holding only the public anon key, and no service-role key is needed on Vercel.
--
-- * payment_checkout_context / record_checkout_session: the server reads the
--   amount from payments (never from the client) and stores the open Stripe
--   Checkout Session so it is reused instead of duplicated.
-- * apply_stripe_event: idempotent on the Stripe event id. Marks PAID only for
--   payment_status 'paid' with amount (sen) and currency 'myr' matching the DB
--   (payment found via the metadata.payment_id our server set; Stripe signs the
--   event). Expiry/failure only clear the session currently stored. Then clamp
--   LOCKED -> PAID_AWAITING_REMOVAL.
-- * driver_checkout_state: status-only polling for the driver's return page.
-- * Simulated settlement is blocked by a trigger unless a private,
--   superuser-only flag allows it, so flipping the public setting in
--   Production cannot enable it.

begin;

-- Server secret (hash only) ------------------------------------------------------

create table clampease_private.payment_ingest_secret (
  id integer primary key check (id = 1),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  set_at timestamptz not null default now()
);
alter table clampease_private.payment_ingest_secret enable row level security;
revoke all on table clampease_private.payment_ingest_secret from public, anon, authenticated, service_role;

create or replace function clampease_private.assert_payment_ingest(p_secret text)
returns void
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_hash text;
begin
  select s.secret_hash into v_hash from clampease_private.payment_ingest_secret as s where s.id = 1;
  if v_hash is null or p_secret is null or pg_catalog.length(p_secret) < 32
     or pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_secret, 'UTF8')), 'hex') <> v_hash then
    raise exception 'Payment ingest authentication failed' using errcode = '42501';
  end if;
end;
$function$;
revoke all on function clampease_private.assert_payment_ingest(text) from public, anon, authenticated, service_role;

-- Run once per environment from scripts/set-payment-ingest-secret.mjs (service role, never on Vercel).
create or replace function public.set_payment_ingest_secret(p_secret_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_secret_hash is null or p_secret_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'A SHA-256 hex hash is required' using errcode = '22023';
  end if;
  insert into clampease_private.payment_ingest_secret (id, secret_hash, set_at)
  values (1, p_secret_hash, pg_catalog.now())
  on conflict (id) do update set secret_hash = excluded.secret_hash, set_at = excluded.set_at;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, null, 'PAYMENT_SECRET_SET', 'The payment webhook ingest secret was set or rotated.');
end;
$function$;

-- Stripe state on payments ---------------------------------------------------------

alter table public.payments
  add column stripe_checkout_session_id text unique,
  add column stripe_checkout_url text,
  add column stripe_checkout_expires_at timestamptz,
  add column stripe_checkout_status text check (stripe_checkout_status is null or stripe_checkout_status in ('OPEN', 'PROCESSING')),
  add column stripe_reference text;

grant select (stripe_reference) on table public.payments to authenticated;
comment on column public.payments.stripe_reference is 'Stripe PaymentIntent id of the successful payment (Migration 019).';

create table clampease_private.stripe_events (
  event_id text primary key,
  event_type text not null,
  payment_id uuid,
  outcome text not null,
  received_at timestamptz not null default now()
);
alter table clampease_private.stripe_events enable row level security;
revoke all on table clampease_private.stripe_events from public, anon, authenticated, service_role;

-- Payable payment for a verified driver session ---------------------------------------

create or replace function clampease_private.payable_payment_for_session(p_session_token text)
returns public.payments
language sql
stable
set search_path = ''
as $function$
  select p.* from public.payments as p
  join public.clamps as c on c.id = p.clamp_id
  join public.vehicle_records as vr on vr.id = p.vehicle_record_id
  where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.session_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token, 'UTF8')), 'hex')
    and p.driver_verified_at >= pg_catalog.now() - interval '20 minutes'
    and p.driver_verified_registration_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(vr.vehicle_registration_normalized, 'UTF8')), 'hex')
    and p.payment_status in ('PENDING', 'FAILED')
    and p.expires_at > pg_catalog.now()
    and c.status = 'LOCKED'
    and vr.id = (select latest.id from public.vehicle_records as latest where latest.clamp_id = c.id order by latest.created_at desc limit 1)
$function$;
revoke all on function clampease_private.payable_payment_for_session(text) from public, anon, authenticated, service_role;

create or replace function public.payment_checkout_context(p_ingest_secret text, p_session_token text)
returns table (payment_id uuid, payment_reference text, amount_minor integer, currency text, clamp_code text,
  vehicle_registration text, fine_description text, open_session_id text, open_session_url text, open_session_expires_at timestamptz,
  checkout_status text)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.payments;
begin
  perform clampease_private.assert_payment_ingest(p_ingest_secret);
  v_payment := clampease_private.payable_payment_for_session(p_session_token);
  if v_payment.id is null then
    return;
  end if;
  return query
  select v_payment.id, v_payment.payment_reference, (pg_catalog.round(v_payment.amount * 100))::integer, 'myr'::text,
    c.clamp_code, vr.vehicle_registration, vr.fine_description,
    case when v_payment.stripe_checkout_expires_at > pg_catalog.now() + interval '2 minutes' then v_payment.stripe_checkout_session_id end,
    case when v_payment.stripe_checkout_expires_at > pg_catalog.now() + interval '2 minutes' then v_payment.stripe_checkout_url end,
    case when v_payment.stripe_checkout_expires_at > pg_catalog.now() + interval '2 minutes' then v_payment.stripe_checkout_expires_at end,
    v_payment.stripe_checkout_status
  from public.clamps as c join public.vehicle_records as vr on vr.id = v_payment.vehicle_record_id
  where c.id = v_payment.clamp_id;
end;
$function$;

create or replace function public.record_checkout_session(p_ingest_secret text, p_session_token text,
  p_checkout_session_id text, p_checkout_url text, p_expires_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.payments;
begin
  perform clampease_private.assert_payment_ingest(p_ingest_secret);
  if p_checkout_session_id is null or p_checkout_session_id !~ '^cs_[A-Za-z0-9_]{8,200}$'
     or p_checkout_url is null or p_checkout_url !~ '^https?://' or pg_catalog.length(p_checkout_url) > 2000
     or p_expires_at is null or p_expires_at <= pg_catalog.now() then
    raise exception 'Checkout session details are invalid' using errcode = '22023';
  end if;
  v_payment := clampease_private.payable_payment_for_session(p_session_token);
  if v_payment.id is null then
    raise exception 'Payment session cannot be settled' using errcode = '23514';
  end if;
  update public.payments
  set stripe_checkout_session_id = p_checkout_session_id, stripe_checkout_url = p_checkout_url,
      stripe_checkout_expires_at = p_expires_at, stripe_checkout_status = 'OPEN'
  where id = v_payment.id;
  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (null, v_payment.clamp_id, 'CHECKOUT_STARTED', pg_catalog.format('Driver opened Stripe Checkout for %s.', v_payment.payment_reference));
end;
$function$;

-- Webhook application ---------------------------------------------------------------

create or replace function public.apply_stripe_event(
  p_ingest_secret text, p_event_id text, p_event_type text, p_checkout_session_id text, p_payment_id uuid,
  p_session_payment_status text, p_amount_total integer, p_currency text, p_payment_intent text,
  p_payment_method text, p_receipt_token_hash text, p_receipt_token_ciphertext text
) returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.payments%rowtype;
  v_clamp public.clamps%rowtype;
  v_inserted integer;
  v_outcome text;
  v_receipt text;
  v_paid_event boolean;
begin
  perform clampease_private.assert_payment_ingest(p_ingest_secret);
  if p_event_id is null or p_event_id !~ '^evt_[A-Za-z0-9_]{6,200}$' or p_event_type is null then
    raise exception 'Stripe event details are invalid' using errcode = '22023';
  end if;

  insert into clampease_private.stripe_events (event_id, event_type, payment_id, outcome)
  values (p_event_id, p_event_type, p_payment_id, 'PROCESSING')
  on conflict (event_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return 'DUPLICATE';
  end if;

  if p_event_type not in ('checkout.session.completed', 'checkout.session.async_payment_succeeded',
                          'checkout.session.async_payment_failed', 'checkout.session.expired') then
    v_outcome := 'IGNORED';
  else
    -- Lock order matches the other clamp boundaries: clamp, then payment.
    select c.* into v_clamp from public.clamps as c
    where c.id = (select p.clamp_id from public.payments as p where p.id = p_payment_id) for update;
    select p.* into v_payment from public.payments as p where p.id = p_payment_id for update;

    if not found then
      v_outcome := 'UNKNOWN_PAYMENT';
    elsif p_event_type in ('checkout.session.expired', 'checkout.session.async_payment_failed')
          and v_payment.stripe_checkout_session_id is distinct from p_checkout_session_id then
      -- An older or duplicate session ended: nothing to clear on the current one.
      v_outcome := 'STALE_SESSION';
    elsif p_event_type = 'checkout.session.expired' then
      update public.payments set stripe_checkout_session_id = null, stripe_checkout_url = null,
        stripe_checkout_expires_at = null, stripe_checkout_status = null
      where id = v_payment.id and payment_status <> 'PAID';
      v_outcome := 'EXPIRED';
    elsif p_event_type = 'checkout.session.async_payment_failed' then
      if v_payment.payment_status = 'PAID' then
        v_outcome := 'ALREADY_PAID';
      else
        update public.payments set payment_status = case when payment_status = 'PENDING' then 'FAILED' else payment_status end,
          stripe_checkout_session_id = null, stripe_checkout_url = null, stripe_checkout_expires_at = null, stripe_checkout_status = null
        where id = v_payment.id;
        insert into public.activity_logs (user_id, clamp_id, action, description)
        values (null, v_payment.clamp_id, 'PAYMENT_FAILED', pg_catalog.format('Stripe payment for %s failed. The clamp stays Locked; the driver can try again.', v_payment.payment_reference));
        v_outcome := 'FAILED';
      end if;
    else
      v_paid_event := p_session_payment_status = 'paid';
      if v_payment.payment_status = 'PAID' and v_paid_event
         and p_payment_intent is distinct from v_payment.stripe_reference then
        -- A second, separate payment for a fine that is already paid: the driver was
        -- charged twice. Never ignore it; record it for an ADMIN to refund in Stripe.
        insert into public.activity_logs (user_id, clamp_id, action, description)
        values (null, v_payment.clamp_id, 'PAYMENT_DUPLICATE',
          pg_catalog.format('Duplicate Stripe payment %s (%s %s, session %s) for %s, which was already paid by %s. Refund it in Stripe.',
            coalesce(p_payment_intent, 'unknown'), coalesce(p_amount_total::text, '?'), pg_catalog.upper(coalesce(p_currency, '?')),
            coalesce(p_checkout_session_id, '?'), v_payment.payment_reference, coalesce(v_payment.stripe_reference, 'a simulated payment')));
        v_outcome := 'DUPLICATE_PAYMENT';
      elsif v_payment.payment_status = 'PAID' then
        v_outcome := 'ALREADY_PAID';
      elsif not v_paid_event then
        -- Completed but not yet paid (delayed method): wait for async_payment_succeeded.
        update public.payments set stripe_checkout_status = 'PROCESSING' where id = v_payment.id;
        v_outcome := 'PROCESSING';
      elsif p_amount_total is distinct from (pg_catalog.round(v_payment.amount * 100))::integer
            or pg_catalog.lower(coalesce(p_currency, '')) <> 'myr'
            or p_payment_intent is null or p_payment_intent !~ '^pi_[A-Za-z0-9_]{6,200}$'
            or p_receipt_token_hash is null or p_receipt_token_hash !~ '^[0-9a-f]{64}$'
            or p_receipt_token_ciphertext is null or p_receipt_token_ciphertext = '' then
        insert into public.activity_logs (user_id, clamp_id, action, description)
        values (null, v_payment.clamp_id, 'PAYMENT_MISMATCH',
          pg_catalog.format('Stripe reported %s %s for %s, which does not match the recorded RM %s. The payment was NOT marked paid; review and refund in Stripe.',
            coalesce(p_amount_total::text, '?'), pg_catalog.upper(coalesce(p_currency, '?')), v_payment.payment_reference,
            pg_catalog.to_char(v_payment.amount, 'FM999990.00')));
        v_outcome := 'MISMATCH';
      elsif v_payment.payment_status not in ('PENDING', 'FAILED') then
        insert into public.activity_logs (user_id, clamp_id, action, description)
        values (null, v_payment.clamp_id, 'PAYMENT_MISMATCH',
          pg_catalog.format('Stripe payment %s arrived for %s, which is %s. Not marked paid; review and refund in Stripe.', p_payment_intent, v_payment.payment_reference, v_payment.payment_status));
        v_outcome := 'MISMATCH';
      else
        perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('clampease-receipt-number'));
        v_receipt := 'CE-' || pg_catalog.to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur', 'YYYY') || '-' ||
          pg_catalog.lpad((coalesce((select pg_catalog.max(pg_catalog.split_part(x.receipt_number, '-', 3)::integer) from public.payments as x
            where x.receipt_number like 'CE-' || pg_catalog.to_char(pg_catalog.now() at time zone 'Asia/Kuala_Lumpur', 'YYYY') || '-%'), 0) + 1)::text, 4, '0');
        update public.payments set
          payment_status = 'PAID', paid_at = pg_catalog.now(), simulated = false,
          payment_method = case when p_payment_method in ('CARD', 'FPX') then p_payment_method else null end,
          stripe_reference = p_payment_intent, stripe_checkout_status = null,
          receipt_number = v_receipt, receipt_token_hash = p_receipt_token_hash, receipt_token_ciphertext = p_receipt_token_ciphertext
        where id = v_payment.id;
        if v_clamp.status = 'LOCKED' then
          update public.clamps set status = 'PAID_AWAITING_REMOVAL' where id = v_clamp.id;
        end if;
        insert into public.activity_logs (user_id, clamp_id, action, description)
        values (null, v_payment.clamp_id, 'PAYMENT_PAID',
          pg_catalog.format('Stripe payment %s (RM %s) verified for %s. Status is Paid — awaiting removal. No unlock command was sent.',
            p_payment_intent, pg_catalog.to_char(v_payment.amount, 'FM999990.00'), v_payment.payment_reference));
        v_outcome := 'PAID';
      end if;
    end if;
  end if;

  update clampease_private.stripe_events set outcome = v_outcome where event_id = p_event_id;
  return v_outcome;
end;
$function$;

-- Driver polling (status only) ---------------------------------------------------------

create or replace function public.driver_checkout_state(p_session_token text)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce((
    select case
      when p.payment_status = 'PAID' then 'PAID'
      when p.payment_status = 'FAILED' and p.stripe_checkout_session_id is null then 'FAILED'
      when p.stripe_checkout_status = 'PROCESSING' then 'PROCESSING'
      when p.payment_status = 'EXPIRED' or p.expires_at <= pg_catalog.now() then 'EXPIRED'
      else 'PENDING'
    end
    from public.payments as p
    where p_session_token ~ '^[A-Za-z0-9_-]{43}$'
      and p.session_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session_token, 'UTF8')), 'hex')
  ), 'INVALID')
$function$;

-- Receipt now carries the Stripe reference and method ---------------------------------

drop function public.get_driver_receipt(text);
create function public.get_driver_receipt(p_receipt_token text)
returns table (receipt_number text, payment_reference text, clamp_code text, vehicle_registration text,
  fine_description text, fine_amount numeric, paid_at timestamptz, payment_status text, simulated boolean,
  payment_method text, stripe_reference text)
language sql
stable
security definer
set search_path = ''
as $function$
  select p.receipt_number, p.payment_reference, c.clamp_code, vr.vehicle_registration, vr.fine_description,
         p.amount, p.paid_at, p.payment_status, p.simulated, p.payment_method, p.stripe_reference
  from public.payments as p
  join public.clamps as c on c.id = p.clamp_id
  join public.vehicle_records as vr on vr.id = p.vehicle_record_id and vr.clamp_id = p.clamp_id
  where p_receipt_token is not null
    and p_receipt_token ~ '^[A-Za-z0-9_-]{43}$'
    and p.payment_status = 'PAID'
    and p.receipt_token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_receipt_token, 'UTF8')), 'hex');
$function$;

-- Simulated settlement: impossible unless a superuser-only private flag allows it --------

create table clampease_private.environment_flags (
  id integer primary key check (id = 1),
  allow_simulated_payments boolean not null default false
);
insert into clampease_private.environment_flags (id, allow_simulated_payments) values (1, false) on conflict (id) do nothing;
alter table clampease_private.environment_flags enable row level security;
revoke all on table clampease_private.environment_flags from public, anon, authenticated, service_role;

create or replace function clampease_private.block_simulated_settlement()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.simulated and (old.simulated is distinct from true or new.payment_status is distinct from old.payment_status)
     and not coalesce((select f.allow_simulated_payments from clampease_private.environment_flags as f where f.id = 1), false) then
    raise exception 'Development payment simulation is disabled for this database' using errcode = '55000';
  end if;
  return new;
end;
$function$;
revoke all on function clampease_private.block_simulated_settlement() from public, anon, authenticated, service_role;
create trigger payments_block_simulated_settlement before update on public.payments
for each row execute function clampease_private.block_simulated_settlement();

comment on function public.set_payment_ingest_secret(text) is 'service_role only. Stores the SHA-256 of the server-held WEBHOOK_INGEST_SECRET.';
comment on function public.payment_checkout_context(text, text) is 'Server only (needs WEBHOOK_INGEST_SECRET). Amount and open Checkout Session for a verified, payable driver session.';
comment on function public.record_checkout_session(text, text, text, text, timestamptz) is 'Server only (needs WEBHOOK_INGEST_SECRET). Stores the open Stripe Checkout Session for reuse.';
comment on function public.apply_stripe_event(text, text, text, text, uuid, text, integer, text, text, text, text, text) is
  'Server only (needs WEBHOOK_INGEST_SECRET). Idempotent on the Stripe event id; marks PAID only when paid, amount and currency match. Audited.';
comment on function public.driver_checkout_state(text) is 'Driver bearer token: payment state only (PAID/FAILED/PROCESSING/PENDING/EXPIRED/INVALID).';

revoke all on function public.set_payment_ingest_secret(text) from public, anon, authenticated, service_role;
revoke all on function public.payment_checkout_context(text, text) from public, anon, authenticated, service_role;
revoke all on function public.record_checkout_session(text, text, text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.apply_stripe_event(text, text, text, text, uuid, text, integer, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.driver_checkout_state(text) from public, anon, authenticated, service_role;
revoke all on function public.get_driver_receipt(text) from public, anon, authenticated, service_role;
grant execute on function public.set_payment_ingest_secret(text) to service_role;
grant execute on function public.payment_checkout_context(text, text) to anon, authenticated;
grant execute on function public.record_checkout_session(text, text, text, text, timestamptz) to anon, authenticated;
grant execute on function public.apply_stripe_event(text, text, text, text, uuid, text, integer, text, text, text, text, text) to anon, authenticated;
grant execute on function public.driver_checkout_state(text) to anon, authenticated;
grant execute on function public.get_driver_receipt(text) to anon, authenticated;

commit;
