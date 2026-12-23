-- Local bootstrap for a fresh Supabase database (supabase start / supabase db reset).
--
-- Why: Migration 010 (20261113001000_default_privilege_hardening.sql) hardens
-- public.rls_auto_enable() and its ensure_rls event trigger. Hosted Supabase
-- creates both when the project's automatic RLS for new tables setting is on; no
-- repository migration creates them, so a local stack starts without them and
-- Migration 010 fails with "function public.rls_auto_enable() does not exist".
--
-- How it runs: the Supabase CLI executes supabase/roles.sql as the postgres role
-- after the image's own setup and BEFORE the migrations, on every
-- `supabase start` (fresh volume) and `supabase db reset`. It is never sent to a
-- remote database unless someone explicitly runs `supabase db push --include-roles`.
--
-- Safety: every statement is guarded and only creates what is missing, so it is
-- a no-op wherever the platform object already exists (Staging, Production). It
-- never replaces the platform's definition. Migration 010 still applies the
-- privileges and the comment; this file only supplies the object.
--
-- Do not overwrite with `supabase db dump --role-only`, and do not add
-- application schema here: that belongs in supabase/migrations.

do $bootstrap$
begin
  if pg_catalog.to_regprocedure('public.rls_auto_enable()') is null then
    execute $ddl$
      create function public.rls_auto_enable()
      returns event_trigger
      language plpgsql
      security definer
      set search_path = ''
      as $fn$
      declare
        cmd record;
      begin
        for cmd in
          select * from pg_catalog.pg_event_trigger_ddl_commands()
          where command_tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
            and object_type in ('table', 'partitioned table')
            and schema_name = 'public'
        loop
          execute pg_catalog.format('alter table %s enable row level security', cmd.object_identity);
        end loop;
      end;
      $fn$
    $ddl$;
    execute 'alter function public.rls_auto_enable() owner to postgres';
  end if;

  if not exists (select 1 from pg_catalog.pg_event_trigger where evtname = 'ensure_rls') then
    execute $ddl$
      create event trigger ensure_rls on ddl_command_end
        when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
        execute function public.rls_auto_enable()
    $ddl$;
  end if;
end;
$bootstrap$;
