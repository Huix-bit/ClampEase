-- Migration 022: least-privilege sequence defaults in public.
--
-- Source of the grant: the Supabase Postgres image runs
--   alter default privileges in schema public
--     grant all on sequences to postgres, anon, authenticated, service_role;
-- (init-scripts/00000000000000-initial-schema.sql) as postgres. Migration 006
-- revoked anon only, and Migration 010 left sequence defaults untouched, so any
-- sequence postgres later creates in public would be usable and updatable by
-- authenticated.
--
-- No ClampEase workflow uses sequences: keys are UUIDs and payment references are
-- generated inside SECURITY DEFINER RPCs. postgres and service_role keep their
-- privileges, and other schemas and roles are not touched.
--
-- Idempotent, and a no-op wherever these grants are already absent.

begin;

-- Future sequences created by postgres in public.
alter default privileges for role postgres in schema public
  revoke all on sequences from public, anon, authenticated;

-- Existing sequences in public (none today; covers any added later).
revoke all on all sequences in schema public
  from public, anon, authenticated;

commit;
