begin;

-- Sensitive payment columns.
--
-- public.payments holds driver payer identity and the encrypted driver/receipt
-- tokens. Staff only need the operational summary. Postgres evaluates table-level
-- SELECT before column-level SELECT, so the table-level grant must be revoked
-- explicitly before the narrow column grant is (re)applied; Supabase's default
-- privileges hand out table-level ALL to anon and authenticated on creation.

revoke all on table public.payments from public, anon, authenticated;

revoke select (
  payer_name,
  payer_phone,
  payer_email,
  session_token_hash,
  token_ciphertext,
  receipt_token_hash,
  receipt_token_ciphertext
) on table public.payments from public, anon, authenticated;

grant select (
  id,
  clamp_id,
  vehicle_record_id,
  payment_reference,
  amount,
  payment_status,
  payment_method,
  simulated,
  expires_at,
  paid_at,
  created_at
) on table public.payments to authenticated;

-- Remove the leftover default-privilege surface for future tables and functions
-- so a new object cannot silently become readable or executable by anon.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on functions from anon;
alter default privileges in schema public revoke all on sequences from anon;

comment on table public.payments is
  'Staff read the operational summary columns only. Payer identity, session token hashes, encrypted session tokens and receipt tokens are never selectable by anon or authenticated; use public.payment_payer_details() for an audited ADMIN read.';

-- Audited ADMIN-only boundary for driver payer identity. Staff never gain a direct
-- SELECT path, so every disclosure is recorded in activity_logs.
create or replace function public.payment_payer_details(p_payment_id uuid)
returns table (
  payment_reference text,
  payer_name text,
  payer_phone text,
  payer_email text,
  paid_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid;
  v_payment public.payments%rowtype;
begin
  v_actor := auth.uid();

  if v_actor is null or not clampease_private.has_staff_role(array['ADMIN']) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  select p.* into v_payment
  from public.payments as p
  where p.id = p_payment_id;

  if not found then
    raise exception 'Payment record was not found' using errcode = 'P0002';
  end if;

  insert into public.activity_logs (user_id, clamp_id, action, description)
  values (
    v_actor,
    v_payment.clamp_id,
    'PAYER_DETAILS_VIEWED',
    pg_catalog.format('Administrator viewed payer contact details for payment %s.', v_payment.payment_reference)
  );

  return query
  select v_payment.payment_reference,
         v_payment.payer_name,
         v_payment.payer_phone,
         v_payment.payer_email,
         v_payment.paid_at;
end;
$function$;

comment on function public.payment_payer_details(uuid) is
  'Audited ADMIN-only read of driver payer identity. Raises 42501 for OFFICER, anon and unprovisioned callers.';

revoke all on function public.payment_payer_details(uuid) from public, anon, authenticated;
grant execute on function public.payment_payer_details(uuid) to authenticated;

commit;
