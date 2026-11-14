begin;

create schema if not exists clampease_private;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) between 2 and 80),
  email text not null,
  role text not null default 'OFFICER' check (role in ('ADMIN', 'OFFICER')),
  notify_telegram boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index profiles_email_lower_uidx on public.profiles (lower(email));

comment on column public.profiles.role is
  'Display/business role. RLS uses the separately managed Supabase auth app_metadata.role claim.';

create table public.clamps (
  id uuid primary key default gen_random_uuid(),
  clamp_code text not null unique check (clamp_code = upper(btrim(clamp_code)) and clamp_code ~ '^[A-Z0-9-]{3,20}$'),
  status text not null default 'AVAILABLE' check (status in ('AVAILABLE', 'LOCKED', 'PAID_AWAITING_REMOVAL', 'RELEASED')),
  device_id text unique check (device_id is null or device_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  released_by uuid references public.profiles (id) on delete set null,
  released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'RELEASED' or released_at is not null)
);

create table public.vehicle_records (
  id uuid primary key default gen_random_uuid(),
  clamp_id uuid not null references public.clamps (id) on delete restrict,
  vehicle_registration text not null check (length(btrim(vehicle_registration)) between 2 and 20),
  vehicle_registration_normalized text not null check (vehicle_registration_normalized ~ '^[A-Z0-9]{2,12}$'),
  vehicle_details text not null default '' check (length(vehicle_details) <= 240),
  fine_description text not null check (length(btrim(fine_description)) between 5 and 400),
  fine_amount numeric(10, 2) not null check (fine_amount between 0 and 100000),
  deployment_date date not null,
  officer_id uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, clamp_id),
  check (vehicle_registration_normalized = upper(regexp_replace(vehicle_registration, '[^A-Za-z0-9]', '', 'g')))
);

create index vehicle_records_clamp_created_idx on public.vehicle_records (clamp_id, created_at desc);
create index vehicle_records_registration_normalized_idx on public.vehicle_records (vehicle_registration_normalized);
create index vehicle_records_officer_idx on public.vehicle_records (officer_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  clamp_id uuid not null,
  vehicle_record_id uuid not null unique,
  payment_reference text not null unique,
  session_token_hash text not null unique check (session_token_hash ~ '^[0-9a-f]{64}$'),
  token_ciphertext text not null,
  receipt_number text unique,
  receipt_token_hash text unique check (receipt_token_hash is null or receipt_token_hash ~ '^[0-9a-f]{64}$'),
  receipt_token_ciphertext text,
  amount numeric(10, 2) not null check (amount between 0 and 100000),
  payment_status text not null default 'PENDING' check (payment_status in ('PENDING', 'PAID', 'FAILED', 'EXPIRED')),
  payment_method text check (payment_method is null or payment_method in ('SIMULATED', 'FPX', 'DUITNOW_QR', 'CARD')),
  payer_name text check (payer_name is null or length(payer_name) between 2 and 80),
  payer_phone text,
  payer_email text,
  simulated boolean not null default false,
  failed_attempts integer not null default 0 check (failed_attempts between 0 and 4),
  locked_until timestamptz,
  expires_at timestamptz not null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  constraint payments_vehicle_clamp_fk foreign key (vehicle_record_id, clamp_id)
    references public.vehicle_records (id, clamp_id) on delete restrict,
  check (expires_at > created_at),
  check (payment_status <> 'PAID' or (paid_at is not null and receipt_number is not null and receipt_token_hash is not null and receipt_token_ciphertext is not null))
);

create index payments_clamp_created_idx on public.payments (clamp_id, created_at desc);
create index payments_status_expiry_idx on public.payments (payment_status, expires_at);

create table public.tamper_alerts (
  id uuid primary key default gen_random_uuid(),
  clamp_id uuid not null references public.clamps (id) on delete restrict,
  alert_type text not null check (alert_type in ('VIBRATION_DETECTED', 'SUSPECTED_VANDALISM', 'TAMPER_WIRE_DISCONNECTED')),
  description text not null,
  alert_status text not null default 'OPEN' check (alert_status in ('OPEN', 'ACKNOWLEDGED')),
  source text not null default 'HARDWARE' check (source in ('HARDWARE', 'SAMPLE')),
  telegram_notified boolean not null default false,
  telegram_error text,
  detected_at timestamptz not null default now(),
  acknowledged_by uuid references public.profiles (id) on delete set null,
  acknowledged_at timestamptz,
  check (alert_status <> 'ACKNOWLEDGED' or acknowledged_at is not null)
);

create index tamper_alerts_status_detected_idx on public.tamper_alerts (alert_status, detected_at desc);
create index tamper_alerts_clamp_detected_idx on public.tamper_alerts (clamp_id, detected_at desc);

create table public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete set null,
  clamp_id uuid references public.clamps (id) on delete set null,
  action text not null,
  description text not null,
  created_at timestamptz not null default now()
);

create index activity_logs_created_idx on public.activity_logs (created_at desc);
create index activity_logs_clamp_created_idx on public.activity_logs (clamp_id, created_at desc);
create index activity_logs_user_created_idx on public.activity_logs (user_id, created_at desc);

create table public.system_settings (
  id smallint primary key default 1 check (id = 1),
  telegram_notifications_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.system_settings (id) values (1) on conflict (id) do nothing;

create function clampease_private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$function$;

create trigger profiles_set_updated_at before update on public.profiles
for each row execute function clampease_private.set_updated_at();
create trigger clamps_set_updated_at before update on public.clamps
for each row execute function clampease_private.set_updated_at();
create trigger vehicle_records_set_updated_at before update on public.vehicle_records
for each row execute function clampease_private.set_updated_at();
create trigger system_settings_set_updated_at before update on public.system_settings
for each row execute function clampease_private.set_updated_at();

create function clampease_private.enforce_clamp_status_transition()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.status is distinct from old.status and not (
    (old.status = 'AVAILABLE' and new.status = 'LOCKED') or
    (old.status = 'LOCKED' and new.status = 'PAID_AWAITING_REMOVAL') or
    (old.status = 'PAID_AWAITING_REMOVAL' and new.status = 'RELEASED') or
    (old.status = 'RELEASED' and new.status = 'AVAILABLE')
  ) then
    raise exception 'Invalid clamp status transition: % -> %', old.status, new.status
      using errcode = '23514';
  end if;
  return new;
end;
$function$;

create trigger clamps_enforce_status_transition before update of status on public.clamps
for each row execute function clampease_private.enforce_clamp_status_transition();

create function clampease_private.prevent_paid_vehicle_edit()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if (to_jsonb(new) - 'updated_at') is distinct from (to_jsonb(old) - 'updated_at')
    and (
      exists (
        select 1 from public.payments as p
        where p.vehicle_record_id = old.id and p.payment_status = 'PAID'
      )
      or exists (
        select 1 from public.clamps as c
        where c.id = old.clamp_id and c.status in ('PAID_AWAITING_REMOVAL', 'RELEASED')
      )
    ) then
    raise exception 'Paid or historical vehicle deployments are read-only' using errcode = '23514';
  end if;
  return new;
end;
$function$;

create trigger vehicle_records_prevent_paid_edit before update on public.vehicle_records
for each row execute function clampease_private.prevent_paid_vehicle_edit();

create function clampease_private.create_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into public.profiles (id, full_name, email, role)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), nullif(pg_catalog.split_part(coalesce(new.email, ''), '@', 1), ''), 'Officer'),
    coalesce(new.email, ''),
    case
      when new.raw_app_meta_data ->> 'role' in ('ADMIN', 'OFFICER') then new.raw_app_meta_data ->> 'role'
      else 'OFFICER'
    end
  )
  on conflict (id) do nothing;
  return new;
end;
$function$;

revoke all on function clampease_private.set_updated_at() from public, anon, authenticated;
revoke all on function clampease_private.enforce_clamp_status_transition() from public, anon, authenticated;
revoke all on function clampease_private.prevent_paid_vehicle_edit() from public, anon, authenticated;
revoke all on function clampease_private.create_profile_for_auth_user() from public, anon, authenticated;

create trigger auth_user_create_profile after insert on auth.users
for each row execute function clampease_private.create_profile_for_auth_user();

commit;