-- Migration 013: audited, ADMIN-only update of the system settings shown in the
-- officer portal.
--
-- Migration 011 left a column-level UPDATE grant on
-- system_settings.telegram_notifications_enabled for `authenticated`, guarded
-- only by the RLS policy system_settings_admin_update, so an ADMIN could change it
-- with no audit entry. All writes now go through the reviewed RPC below, which
-- checks the trusted staff claim and records an activity log, matching every
-- other Supabase-mode write in ClampEase.
--
-- Only the Telegram switch is exposed. simulated_payments_enabled remains
-- owner-controlled (Migration 011) and is never writable through this function.

begin;

-- No client role may write system_settings directly (table or any column).
revoke update on table public.system_settings from public, anon, authenticated, service_role;
revoke update (telegram_notifications_enabled, simulated_payments_enabled)
  on table public.system_settings from public, anon, authenticated, service_role;
revoke insert, delete, truncate on table public.system_settings from public, anon, authenticated, service_role;

-- The ADMIN update policy only served the direct grant revoked above. The RPC
-- runs as the table owner, so it does not depend on a client UPDATE policy.
drop policy if exists system_settings_admin_update on public.system_settings;

create or replace function public.update_system_settings(p_telegram_notifications_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := clampease_private.assert_staff(array['ADMIN']);
  v_previous boolean;
begin
  if p_telegram_notifications_enabled is null then
    raise exception 'Telegram notification setting is required' using errcode = '22023';
  end if;

  select s.telegram_notifications_enabled
    into v_previous
  from public.system_settings as s
  where s.id = 1
  for update;

  if not found then
    raise exception 'System settings were not found' using errcode = 'P0002';
  end if;

  -- Only record a change; saving the same value is a no-op.
  if v_previous is distinct from p_telegram_notifications_enabled then
    update public.system_settings
    set telegram_notifications_enabled = p_telegram_notifications_enabled
    where id = 1;

    insert into public.activity_logs (user_id, clamp_id, action, description)
    values (
      v_actor,
      null,
      'SETTINGS_UPDATED',
      case
        when p_telegram_notifications_enabled then 'Administrator enabled Telegram tamper notifications.'
        else 'Administrator disabled Telegram tamper notifications.'
      end
    );
  end if;

  return p_telegram_notifications_enabled;
end;
$function$;

comment on function public.update_system_settings(boolean) is
  'SECURITY DEFINER, ADMIN only (trusted app_metadata claim). Updates telegram_notifications_enabled and audits each change. Never changes simulated_payments_enabled.';

revoke all on function public.update_system_settings(boolean) from public, anon, authenticated, service_role;
grant execute on function public.update_system_settings(boolean) to authenticated;

commit;
