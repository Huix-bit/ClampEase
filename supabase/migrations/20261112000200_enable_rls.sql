begin;

revoke all on schema clampease_private from public, anon, authenticated;
grant usage on schema clampease_private to authenticated;

create function clampease_private.has_staff_role(p_roles text[])
returns boolean
language sql
stable
set search_path = ''
as $function$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = any (p_roles)
$function$;

revoke all on function clampease_private.has_staff_role(text[]) from public;
grant execute on function clampease_private.has_staff_role(text[]) to authenticated;

alter table public.profiles enable row level security;
alter table public.clamps enable row level security;
alter table public.vehicle_records enable row level security;
alter table public.payments enable row level security;
alter table public.tamper_alerts enable row level security;
alter table public.activity_logs enable row level security;
alter table public.system_settings enable row level security;

revoke all on table public.profiles, public.clamps, public.vehicle_records, public.payments,
  public.tamper_alerts, public.activity_logs, public.system_settings from anon, authenticated;

grant select on public.profiles, public.clamps, public.vehicle_records,
  public.tamper_alerts, public.activity_logs, public.system_settings to authenticated;
grant select (id, clamp_id, vehicle_record_id, payment_reference, amount, payment_status,
  payment_method, simulated, expires_at, paid_at, created_at) on public.payments to authenticated;

grant update (full_name, notify_telegram) on public.profiles to authenticated;
grant update (alert_status, acknowledged_by, acknowledged_at) on public.tamper_alerts to authenticated;
grant update (telegram_notifications_enabled) on public.system_settings to authenticated;

create policy profiles_select_staff on public.profiles
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

create policy profiles_update_self_or_admin on public.profiles
for update to authenticated
using (id = (select auth.uid()) or clampease_private.has_staff_role(array['ADMIN']))
with check (id = (select auth.uid()) or clampease_private.has_staff_role(array['ADMIN']));

create policy clamps_staff_select on public.clamps
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

create policy vehicle_records_staff_select on public.vehicle_records
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

create policy payments_staff_select on public.payments
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

create policy tamper_alerts_staff_select on public.tamper_alerts
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

create policy tamper_alerts_staff_acknowledge on public.tamper_alerts
for update to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']) and alert_status = 'OPEN')
with check (
  clampease_private.has_staff_role(array['ADMIN', 'OFFICER'])
  and alert_status = 'ACKNOWLEDGED'
  and acknowledged_by = (select auth.uid())
  and acknowledged_at is not null
);

create policy activity_logs_staff_select on public.activity_logs
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

create policy system_settings_staff_select on public.system_settings
for select to authenticated
using (clampease_private.has_staff_role(array['ADMIN', 'OFFICER']));

create policy system_settings_admin_update on public.system_settings
for update to authenticated
using (clampease_private.has_staff_role(array['ADMIN']))
with check (clampease_private.has_staff_role(array['ADMIN']));

comment on table public.payments is
  'Clients have read-only staff access. Payment status and token mutations must be exposed through reviewed server-side functions, not direct table writes.';
comment on table public.clamps is
  'Staff table reads are allowed. Lifecycle writes must use audited transition RPCs; deployment creation/edit RPCs are not yet integrated.';
comment on table public.vehicle_records is
  'Staff table reads are allowed. Direct writes are intentionally withheld until RLS-safe deployment RPCs are integrated.';
comment on table public.activity_logs is
  'Immutable to clients; writes must be performed by trusted application or database functions.';

commit;