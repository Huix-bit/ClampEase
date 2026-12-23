-- Migration 020: retire the NO-COUPON sample fine type.
--
-- NO-COUPON is no longer offered. It is deactivated, never deleted:
-- vehicle_records.fine_type_id may reference it from historical deployments,
-- and those records (with their copied description and amount) and their
-- payments must stay intact.
--
-- Effect, using the existing Migration 016/017 rules:
-- * RLS hides inactive fine types from OFFICER, so it leaves every deployment
--   dropdown; ADMIN still sees it, listed under "Inactive fine types".
-- * deploy_clamp and update_deployment_details accept only active fine types,
--   so it cannot be chosen for a new or edited deployment.
-- No other fine type, description or amount changes. Idempotent.
--
-- Audit: one activity_logs row (action FINE_TYPE_DEACTIVATED, as written by
-- set_fine_type_active) with user_id and clamp_id NULL, since no signed-in ADMIN
-- performed it. The UPDATE and the INSERT are one statement: the log row is
-- written only for a row this migration actually changed, so a re-run (NO-COUPON
-- already inactive, or absent) changes nothing and logs nothing.

begin;

with retired as (
  update public.fine_types
  set active = false
  where code = 'NO-COUPON' and active
  returning code
)
insert into public.activity_logs (user_id, clamp_id, action, description)
select null, null, 'FINE_TYPE_DEACTIVATED',
  'Migration 020 retired fine type ' || retired.code || ': it is no longer offered for new deployments. '
  || 'The record is kept (inactive); earlier deployments and payments keep their recorded fine.'
from retired;

commit;
