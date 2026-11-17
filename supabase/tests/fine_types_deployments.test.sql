-- Tests for Migration 016: fine types, ADMIN clamp inventory, OFFICER-only deployments.
begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select plan(67);

-- Definitions and privileges.
select is(
  (select count(*)::int from pg_proc
   where oid in ('public.create_fine_type(text,text,numeric)'::regprocedure, 'public.update_fine_type(uuid,text,numeric)'::regprocedure,
                 'public.set_fine_type_active(uuid,boolean)'::regprocedure, 'public.register_clamp(text,text)'::regprocedure,
                 'public.update_clamp_device(uuid,text)'::regprocedure,
                 'public.deploy_clamp(uuid,uuid,text,text,date,text,text,timestamptz)'::regprocedure,
                 'public.update_deployment_details(uuid,uuid,text,text,date,text,text,timestamptz)'::regprocedure,
                 'public.confirm_physical_lock(uuid)'::regprocedure)
     and prosecdef and proconfig = array['search_path=""']
     and proowner = (select oid from pg_roles where rolname = 'postgres')),
  8,
  'all eight RPCs are SECURITY DEFINER, have an empty search_path and are owned by postgres'
);
select is(
  (select count(*)::int
   from unnest(array['public.create_fine_type(text,text,numeric)', 'public.update_fine_type(uuid,text,numeric)',
                     'public.set_fine_type_active(uuid,boolean)', 'public.register_clamp(text,text)', 'public.update_clamp_device(uuid,text)',
                     'public.deploy_clamp(uuid,uuid,text,text,date,text,text,timestamptz)',
                     'public.update_deployment_details(uuid,uuid,text,text,date,text,text,timestamptz)',
                     'public.confirm_physical_lock(uuid)']) as f(sig)
   cross join (values ('public', false), ('anon', false), ('authenticated', true), ('service_role', false)) as r(role_name, allowed)
   where has_function_privilege(r.role_name, f.sig, 'EXECUTE') is distinct from r.allowed),
  0,
  'only authenticated may execute the RPCs (role checks are inside)'
);
select is(to_regprocedure('public.create_clamp_deployment(text,text,text,text,text,numeric,date,uuid,text,text,timestamptz)'), null, 'the client-amount create_clamp_deployment was dropped');
select is(to_regprocedure('public.update_clamp_deployment(uuid,text,text,text,numeric,date,uuid,text,text,timestamptz)'), null, 'the client-amount update_clamp_deployment was dropped');
select is(
  (select count(*)::int from pg_proc, unnest(proargnames) as a(name)
   where oid in ('public.deploy_clamp(uuid,uuid,text,text,date,text,text,timestamptz)'::regprocedure,
                 'public.update_deployment_details(uuid,uuid,text,text,date,text,text,timestamptz)'::regprocedure)
     and a.name in ('p_fine_amount', 'p_fine_description', 'p_officer_id')),
  0,
  'deployment RPCs take no fine amount, description or officer id'
);
select is((select relrowsecurity from pg_class where oid = 'public.fine_types'::regclass), true, 'RLS is enabled on fine_types');
select is(
  (select count(*)::int from unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as p(priv)
   cross join unnest(array['anon', 'authenticated']) as r(role_name)
   where has_table_privilege(r.role_name, 'public.fine_types', p.priv)),
  0,
  'clients cannot write fine_types directly'
);
select is(has_table_privilege('anon', 'public.fine_types', 'SELECT'), false, 'anon cannot read fine_types');
select is((select count(*)::int from public.fine_types where is_sample and active), 8, 'eight active sample fine types are seeded');

-- Fixtures.
insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('f6000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ft-admin@example.test', '', now(), '{"provider":"email","role":"ADMIN"}', '{"full_name":"FT Admin"}', now(), now()),
  ('f6000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ft-officer@example.test', '', now(), '{"provider":"email","role":"OFFICER"}', '{"full_name":"FT Officer"}', now(), now()),
  ('f6000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'ft-claimless@example.test', '', now(), '{"provider":"email"}', '{}', now(), now());

create temporary table ids (name text primary key, id uuid);
grant select, insert, update on ids to public;
insert into ids values
  ('no_parking', (select id from public.fine_types where code = 'NO-PARKING')),
  ('overstay', (select id from public.fine_types where code = 'OVERSTAY'));

-- OFFICER cannot manage fine types or the inventory.
select set_config('request.jwt.claims', '{"sub":"f6000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select throws_ok($$select public.create_fine_type('OFFICER-FINE', 'Officer invented fine', 1)$$, '42501', 'Staff authentication required', 'an OFFICER cannot create fine types');
select throws_ok($$select public.update_fine_type((select id from ids where name = 'no_parking'), 'Cheaper by officer', 1)$$, '42501', 'Staff authentication required', 'an OFFICER cannot edit fine types');
select throws_ok($$select public.set_fine_type_active((select id from ids where name = 'no_parking'), false)$$, '42501', 'Staff authentication required', 'an OFFICER cannot deactivate fine types');
select throws_ok($$update public.fine_types set amount_rm = 1 where code = 'NO-PARKING'$$, '42501', null, 'an OFFICER cannot UPDATE fine_types directly');
select throws_ok($$select public.register_clamp('CE-OFF-001', null)$$, '42501', 'Staff authentication required', 'an OFFICER cannot add clamps to the inventory');
select is((select count(*)::int from public.fine_types), 8, 'an OFFICER reads the active fine types');
reset role;
select is((select amount_rm from public.fine_types where code = 'NO-PARKING'), 100.00::numeric, 'refused OFFICER calls left the fine type unchanged');

-- ADMIN manages fine types and the inventory.
select set_config('request.jwt.claims', '{"sub":"f6000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select lives_ok($$insert into ids values ('custom', public.create_fine_type(' loading-bay ', 'Parking in a loading bay outside loading hours', 75))$$, 'ADMIN creates a fine type');
select is((select code from public.fine_types where id = (select id from ids where name = 'custom')), 'LOADING-BAY', 'the code is trimmed and upper-cased');
select throws_ok($$select public.create_fine_type('LOADING-BAY', 'Duplicate code entry', 10)$$, '23505', 'A fine type with this code already exists', 'a duplicate code is refused');
select throws_ok($$select public.create_fine_type('BAD CODE', 'Has a space in the code', 10)$$, '22023', 'Fine type details are invalid', 'an invalid code is refused');
select throws_ok($$select public.create_fine_type('NEGATIVE', 'Negative amount fine', -1)$$, '22023', 'Fine type details are invalid', 'a negative amount is refused');
select throws_ok($$select public.create_fine_type('TOO-SHORT', 'Hi', 10)$$, '22023', 'Fine type details are invalid', 'a too-short description is refused');
select lives_ok($$select public.set_fine_type_active((select id from ids where name = 'custom'), false)$$, 'ADMIN deactivates a fine type');
select is((select count(*)::int from public.fine_types), 9, 'ADMIN also reads inactive fine types');
select lives_ok($$insert into ids values ('clamp_a', public.register_clamp('ce-inv-001', 'ESP32-INV-01'))$$, 'ADMIN adds a clamp to the inventory');
select lives_ok($$insert into ids values ('clamp_b', public.register_clamp('CE-INV-002', null))$$, 'ADMIN adds a second clamp without a device');
select throws_ok($$select public.register_clamp('CE-INV-001', null)$$, '23505', 'A clamp with this Clamp ID already exists', 'a duplicate Clamp ID is refused');
select throws_ok($$select public.register_clamp('CE-INV-003', 'ESP32-INV-01')$$, '23505', 'This device ID is already assigned to another clamp', 'a duplicate device ID is refused');
select lives_ok($$select public.update_clamp_device((select id from ids where name = 'clamp_b'), 'ESP32-INV-02')$$, 'ADMIN sets a device ID on an undeployed clamp');

-- ADMIN cannot deploy or confirm LOCK.
select throws_ok(
  $$select public.deploy_clamp((select id from ids where name = 'clamp_a'), (select id from ids where name = 'no_parking'), 'ADM 1', 'Admin car', current_date, repeat('a', 64), 'cipher', now() + interval '1 day')$$,
  '42501', 'Staff authentication required', 'ADMIN cannot deploy a clamp');
reset role;
select is((select count(*)::int from public.fine_types where id = (select id from ids where name = 'custom') and not active), 1, 'the deactivated fine type is inactive');
select is((select status from public.clamps where id = (select id from ids where name = 'clamp_a')), 'AVAILABLE', 'inventory clamps start AVAILABLE');
select is((select device_id from public.clamps where id = (select id from ids where name = 'clamp_b')), 'ESP32-INV-02', 'the device ID was saved');
select is(
  (select count(*)::int from public.activity_logs where user_id = 'f6000000-0000-4000-8000-000000000001'
     and action in ('FINE_TYPE_CREATED', 'FINE_TYPE_DEACTIVATED', 'CLAMP_ADDED', 'CLAMP_DEVICE_UPDATED')),
  5,
  'every ADMIN change was audited'
);
select is((select count(*)::int from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), 0, 'the refused ADMIN deployment created nothing');

-- Anonymous and claimless callers are refused.
select set_config('request.jwt.claims', '', true);
set local role anon;
select throws_ok(
  $$select public.deploy_clamp((select id from ids where name = 'clamp_a'), (select id from ids where name = 'no_parking'), 'ANO 1', 'x', current_date, repeat('a', 64), 'cipher', now() + interval '1 day')$$,
  '42501', null, 'anon cannot deploy');
reset role;
select set_config('request.jwt.claims', '{"sub":"f6000000-0000-4000-8000-000000000003","role":"authenticated","app_metadata":{}}', true);
set local role authenticated;
select throws_ok(
  $$select public.deploy_clamp((select id from ids where name = 'clamp_a'), (select id from ids where name = 'no_parking'), 'CLM 1', 'x', current_date, repeat('a', 64), 'cipher', now() + interval '1 day')$$,
  '42501', 'Staff authentication required', 'a claimless user cannot deploy');
select is((select count(*)::int from public.fine_types), 0, 'a claimless user cannot read fine types');
reset role;

-- OFFICER deploys with a fine type; the amount comes from fine_types.
select set_config('request.jwt.claims', '{"sub":"f6000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select throws_ok(
  $$select public.deploy_clamp((select id from ids where name = 'clamp_a'), (select id from ids where name = 'custom'), 'WXY 1234', 'Proton Saga', current_date, repeat('a', 64), 'cipher', now() + interval '1 day')$$,
  '22023', 'Fine type is not available', 'an inactive fine type is refused');
select throws_ok(
  $$select public.deploy_clamp((select id from ids where name = 'clamp_a'), (select id from ids where name = 'no_parking'), 'WXY 1234', 'Proton Saga', current_date, repeat('a', 64), 'cipher', now() + interval '1 day', 1.00)$$,
  '42883', null, 'there is no amount argument to pass');
select lives_ok(
  $$select public.deploy_clamp((select id from ids where name = 'clamp_a'), (select id from ids where name = 'no_parking'), ' WXY 1234 ', 'Proton Saga, red', current_date, repeat('a', 64), 'cipher', now() + interval '1 day')$$,
  'OFFICER deploys an AVAILABLE inventory clamp with a fine type');
select throws_ok(
  $$select public.deploy_clamp((select id from ids where name = 'clamp_a'), (select id from ids where name = 'no_parking'), 'DUP 1', 'x', current_date, repeat('b', 64), 'cipher', now() + interval '1 day')$$,
  '23514', 'This clamp already has an open deployment', 'a clamp with an open deployment cannot be deployed again');
select throws_ok(
  $$select public.deploy_clamp(gen_random_uuid(), (select id from ids where name = 'no_parking'), 'NOP 1', 'x', current_date, repeat('c', 64), 'cipher', now() + interval '1 day')$$,
  'P0002', 'Clamp record was not found', 'an unknown clamp is refused');
reset role;

select is((select fine_amount from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), 100.00::numeric, 'the vehicle record amount is the fine type amount');
select is((select fine_description from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), 'Parking in a no-parking zone or on a double yellow line', 'the description is the fine type description');
select is((select fine_type_id from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), (select id from ids where name = 'no_parking'), 'the fine type is recorded on the deployment');
select is((select amount from public.payments where clamp_id = (select id from ids where name = 'clamp_a')), 100.00::numeric, 'the payment amount is the fine type amount');
select is((select officer_id from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), 'f6000000-0000-4000-8000-000000000002'::uuid, 'the responsible officer is the caller');
select is((select vehicle_registration from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), 'WXY 1234', 'the registration is trimmed');
select is((select count(*)::int from public.activity_logs where action = 'CLAMP_DEPLOYED' and user_id = 'f6000000-0000-4000-8000-000000000002'), 1, 'the deployment is audited against the OFFICER');

-- ADMIN cannot edit or LOCK it; a fine type edit does not re-price it.
select set_config('request.jwt.claims', '{"sub":"f6000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select throws_ok(
  $$select public.update_deployment_details((select id from ids where name = 'clamp_a'), (select id from ids where name = 'overstay'), 'WXY 1234', 'Proton Saga, red', current_date, null, null, null)$$,
  '42501', 'Staff authentication required', 'ADMIN cannot edit a deployment');
select throws_ok($$select public.confirm_physical_lock((select id from ids where name = 'clamp_a'))$$, '42501', 'Officer authentication required', 'ADMIN cannot confirm physical LOCK');
select lives_ok($$select public.update_fine_type((select id from ids where name = 'no_parking'), 'Parking in a no-parking zone or on a double yellow line', 120)$$, 'ADMIN raises the NO-PARKING amount');
reset role;
select is((select is_sample from public.fine_types where code = 'NO-PARKING'), false, 'an edited sample is no longer marked as a sample');
select is((select amount from public.payments where clamp_id = (select id from ids where name = 'clamp_a')), 100.00::numeric, 'the issued fine keeps its recorded amount');
select is((select count(*)::int from public.activity_logs where action = 'FINE_TYPE_UPDATED'), 1, 'the fine type edit is audited');

-- OFFICER edits: same type keeps the recorded fine; another type re-reads fine_types.
select set_config('request.jwt.claims', '{"sub":"f6000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"OFFICER"}}', true);
set local role authenticated;
select lives_ok(
  $$select public.update_deployment_details((select id from ids where name = 'clamp_a'), (select id from ids where name = 'no_parking'), 'WXY 1234', 'Proton Saga, maroon', current_date, null, null, null)$$,
  'OFFICER edits vehicle details keeping the fine type');
select is((select amount from public.payments where clamp_id = (select id from ids where name = 'clamp_a')), 100.00::numeric, 'keeping the fine type keeps the recorded amount');
select lives_ok(
  $$select public.update_deployment_details((select id from ids where name = 'clamp_a'), (select id from ids where name = 'overstay'), 'WXY 1234', 'Proton Saga, maroon', current_date, null, null, null)$$,
  'OFFICER switches the fine type');
select throws_ok(
  $$select public.update_deployment_details((select id from ids where name = 'clamp_a'), (select id from ids where name = 'custom'), 'WXY 1234', 'Proton Saga, maroon', current_date, null, null, null)$$,
  '22023', 'Fine type is not available', 'switching to an inactive fine type is refused');
select lives_ok($$select public.confirm_physical_lock((select id from ids where name = 'clamp_a'))$$, 'OFFICER confirms physical LOCK');
reset role;
select is((select amount from public.payments where clamp_id = (select id from ids where name = 'clamp_a')), 50.00::numeric, 'a new fine type takes its amount from fine_types');
select is((select fine_description from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), 'Parking beyond the paid or permitted time', 'a new fine type takes its description from fine_types');
select is((select officer_id from public.vehicle_records where clamp_id = (select id from ids where name = 'clamp_a')), 'f6000000-0000-4000-8000-000000000002'::uuid, 'edits do not change the responsible officer');
select is((select status from public.clamps where id = (select id from ids where name = 'clamp_a')), 'LOCKED', 'the clamp is LOCKED');

-- Deployed clamps cannot change device; legacy deployments stay readable.
select set_config('request.jwt.claims', '{"sub":"f6000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"ADMIN"}}', true);
set local role authenticated;
select throws_ok($$select public.update_clamp_device((select id from ids where name = 'clamp_a'), 'ESP32-NEW')$$, '23514', 'Device ID can only be changed while the clamp is not deployed', 'a deployed clamp keeps its device ID');
reset role;
insert into public.vehicle_records (clamp_id, vehicle_registration, vehicle_registration_normalized, vehicle_details, fine_description, fine_amount, deployment_date, officer_id)
values ((select id from ids where name = 'clamp_b'), 'OLD 1', 'OLD1', 'Legacy car', 'Legacy free-text fine', 42.50, current_date, 'f6000000-0000-4000-8000-000000000002');
set local role authenticated;
select is((select fine_amount from public.vehicle_records where vehicle_registration = 'OLD 1'), 42.50::numeric, 'a legacy deployment without a fine type stays readable to staff');
reset role;

select * from finish();
rollback;
