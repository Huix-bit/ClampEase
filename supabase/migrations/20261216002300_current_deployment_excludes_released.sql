-- Migration 023: a released clamp has no current deployment.
--
-- Problem (Migrations 018 and 021): current_deployment_summary accepted any clamp
-- status in (AVAILABLE, LOCKED, PAID_AWAITING_REMOVAL) with any payment status in
-- (PENDING, FAILED, PAID). After removal and "mark available" the clamp is
-- AVAILABLE again while its last payment stays PAID, so a device event on an
-- inventory clamp returned the previous vehicle (Telegram and the ASSIST
-- request's vehicle_record_id then named a car that had already left).
--
-- Fix: take the clamp's newest vehicle record first, then accept it only for a
-- status pair that can belong to a live deployment:
--   AVAILABLE              + PENDING / FAILED   deployed, physical LOCK not yet confirmed
--   LOCKED                 + PENDING / FAILED   clamped, unpaid
--   PAID_AWAITING_REMOVAL  + PAID               paid, removal not yet recorded
-- Any other pair (for example AVAILABLE + PAID after release, or EXPIRED) returns
-- NULL. Because only the newest record is considered, an older record can never
-- be returned in place of a newer one that does not qualify.
--
-- The returned keys are exactly those of Migration 021. ingest_device_event
-- (Migration 018) calls this function by name, so it picks up the fix without
-- being redefined. Privileges, STABLE and the empty search_path are unchanged.
-- Migrations 018, 021 and 022 are not modified. Applied once through normal
-- migration tracking; requires Migration 021 (the four vehicle columns).

begin;

create or replace function clampease_private.current_deployment_summary(p_clamp_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $function$
  select pg_catalog.jsonb_build_object(
    'vehicle_record_id', vr.id,
    'plate', vr.vehicle_registration,
    'vehicle_details', vr.vehicle_details,
    'fine_description', vr.fine_description,
    'fine_amount', p.amount,
    'payment_status', p.payment_status,
    'parking_no', vr.parking_no,
    'vehicle_brand', vr.vehicle_brand,
    'vehicle_model', vr.vehicle_model,
    'vehicle_colour', vr.vehicle_colour)
  from (
    select v.*
    from public.vehicle_records as v
    where v.clamp_id = p_clamp_id
    order by v.created_at desc, v.id desc
    limit 1
  ) as vr
  join public.payments as p on p.vehicle_record_id = vr.id
  join public.clamps as c on c.id = vr.clamp_id
  where (c.status in ('AVAILABLE', 'LOCKED') and p.payment_status in ('PENDING', 'FAILED'))
     or (c.status = 'PAID_AWAITING_REMOVAL' and p.payment_status = 'PAID')
$function$;
revoke all on function clampease_private.current_deployment_summary(uuid) from public, anon, authenticated, service_role;

comment on function clampease_private.current_deployment_summary(uuid) is
  'Current deployment of a clamp for device notifications: its newest vehicle record, only while live (AVAILABLE/LOCKED + PENDING/FAILED, or PAID_AWAITING_REMOVAL + PAID). NULL after release (Migration 023).';

commit;
