# Supabase runtime integration

This page describes how the app uses Supabase as of the current source. It keeps four things apart, because they are not the same:

1. **Migration files** in `supabase/migrations/` (what the repository contains).
2. **Production migration status** (what the live project has applied; see the next section).
3. **Implemented in source** (the app calls it).
4. **Tested at runtime** (someone ran it and recorded the result).

## Data source boundary

`CLAMPEASE_AUTH_MODE` selects the data source (`src/lib/supabase/config.ts`):

- `local`: `src/lib/db/engine.ts` reads and writes `data/store.json` and seeds demo data when that file is absent. Supabase variables are ignored.
- `supabase`: the cookie-backed server client and the signed-in user's JWT. Startup fails if the public URL or publishable key is missing.
- unset: Supabase when both public variables are set; otherwise startup fails. The mode is never inferred from missing credentials, and a production build with no Supabase configuration fails closed.

In Supabase mode, staff reads go through RLS-protected tables and every write goes through a reviewed RPC. Supabase errors never fall back to local JSON. The app never uses a service-role key: staff calls use the signed-in session, and the device and payment boundaries use the public anon key plus their own secret (device HMAC, `WEBHOOK_INGEST_SECRET`).

The read adapter selects approved payment columns only; it does not select payer PII or session/receipt ciphertext. Reads are paginated in stable `id` order so the PostgREST row limit cannot silently truncate the view. The adapter still loads every visible row per request; server-side filtering and pagination remain a performance improvement.

## Production migration status

**Not verified in this document.** Earlier notes recorded Production at 001–010 with 011 pending, and the README later stated 001–019 as deployed; neither statement has been checked here against the live migration history. Before relying on a workflow in Production, compare the project's applied migrations (Supabase Dashboard → Database → Migrations) with the files below, and record the date and result here.

A workflow whose RPC is missing fails closed: the app shows "Migration NNN has not been applied" (`src/lib/supabase/rpc.ts`) and never uses local data instead.

## Migration files in the repository

| # | File | Adds |
|---|---|---|
| 001 | `20261112000100_initial_schema.sql` | Tables `profiles`, `clamps`, `vehicle_records`, `payments`, `tamper_alerts`, `activity_logs`, `system_settings`; clamp status transition and paid-record guards |
| 002 | `20261112000200_enable_rls.sql` | Row Level Security and staff-role helper |
| 003 | `20261112000300_driver_session_rpc.sql` | Original driver verification and `get_driver_receipt` |
| 004 | `20261112000400_clamp_transition_rpcs.sql` | `confirm_physical_lock`, `confirm_physical_removal`, `mark_clamp_available` |
| 005 | `20261112000500_trusted_staff_provisioning.sql` | Roles from `app_metadata.role` only; `provision_staff_member` / `revoke_staff_member` (service role); `current_staff_identity` |
| 006 | `20261112000600_payment_column_hardening.sql` | Column-level grants on `payments`; payer details only through an audited RPC |
| 007 | `20261112000700_driver_verification_abuse.sql` | Rolling attempt window with escalating lockout |
| 008 | `20261112000800_clamp_redeployment.sql` | `redeploy_clamp`; revokes stale driver sessions on redeployment |
| 009 | `20261112000900_function_privilege_audit.sql` | Revokes default EXECUTE on all functions; re-grants only the reviewed boundary |
| 010 | `20261113001000_default_privilege_hardening.sql` | Restricts default privileges for future objects |
| 011 | `20261113001100_rls_application_workflows.sql` | Transactional staff and driver RPCs, audited alert acknowledgement, OFFICER-only removal, dev-only simulated settlement (disabled by default) |
| 012 | `20261115001200_fix_pg_catalog_coalesce.sql` | Fix: replaces `pg_catalog.coalesce(...)`, which failed at run time, in the functions from 005, 007 and 008 |
| 013 | `20261117001300_admin_system_settings_rpc.sql` | `update_system_settings`: ADMIN-only, audited; removes the direct column UPDATE grant |
| 014 | `20261117001400_admin_staff_approval.sql` | `list_pending_staff`, `list_staff_members`, `approve_staff_member`, `admin_revoke_staff_member` (ADMIN, in the portal) |
| 015 | `20261117001500_staff_self_profile.sql` | `update_my_profile`: staff rename themselves only |
| 016 | `20261117001600_fine_types_and_officer_deployments.sql` | Fine types; ADMIN clamp inventory (`register_clamp`, `update_clamp_device`); OFFICER-only `deploy_clamp`, `update_deployment_details`, `confirm_physical_lock`; amount taken from the fine type |
| 017 | `20261117001700_fixed_clamp_qr.sql` | One permanent QR per clamp (`rotate_clamp_qr`, `admin_clamp_qr_ciphertext`); plate-matched `open_driver_session` with per-client lockout |
| 018 | `20261118001800_device_integration.sql` | Per-device secrets (`rotate_device_secret`), signed `ingest_device_event` (HMAC, 300 s window, nonce replay check), assistance requests and `acknowledge_assistance_request` |
| 019 | `20261118001900_stripe_payments.sql` | Secret-gated `payment_checkout_context`, `record_checkout_session`, `apply_stripe_event`; `driver_checkout_state`; trigger blocking simulated settlement unless a superuser-only flag allows it |
| 020 | `20261209002000_retire_no_coupon_fine_type.sql` | Deactivates the `NO-COUPON` sample fine type (kept, not deleted, so historical deployments stay linked); no schema change |
| 021 | `20261209002100_vehicle_context_for_telegram.sql` | Nullable `vehicle_records.parking_no`, `vehicle_brand`, `vehicle_model`, `vehicle_colour`; `current_deployment_summary` returns them, so `ingest_device_event`'s `notify.deployment` (Telegram) carries them; `deploy_clamp` / `update_deployment_details` take them as trailing `DEFAULT NULL` parameters (on edit, NULL keeps and `''` clears). **The app version that reads these columns needs this migration applied first.** |
| 022 | `20261211002200_revoke_client_sequence_defaults.sql` | Revokes default and existing sequence privileges in `public` from `public`, `anon`, `authenticated`; no workflow change |
| 023 | `20261216002300_current_deployment_excludes_released.sql` | `current_deployment_summary` takes the clamp's newest vehicle record and returns it only while live (`AVAILABLE`/`LOCKED` + `PENDING`/`FAILED`, or `PAID_AWAITING_REMOVAL` + `PAID`). A clamp released and returned to `AVAILABLE` has no current deployment, so device notifications (Telegram) and ASSIST requests no longer name the previous vehicle. Same keys as 021; `ingest_device_event` is not redefined. Requires 021. |

**Apply order for the Telegram vehicle details:** 020 → 021 → 022 → 023 (timestamp order), verify, and only then deploy the app that reads the 021 columns. Applying the migrations first is safe for the older app: its five-argument `deploy_clamp` / `update_deployment_details` calls still resolve, because 021's new parameters default to NULL.

## Features and the RPCs they use

"Source" means the Supabase-mode code path exists in `src/`. "Runtime tested" means a recorded end-to-end run against a database; at the time of writing **no feature has a recorded runtime test in Supabase mode**.

| Feature | Supabase source | Needs migration | Source | Runtime tested |
|---|---|---|---|---|
| Staff sign-in and identity check | Supabase Auth, `profiles`, `current_staff_identity()` | 005 | Yes | No record |
| Dashboard and directories | RLS reads of `clamps`, `vehicle_records`, `payments`, `tamper_alerts`, `activity_logs`, `profiles`, `system_settings`, `fine_types`, `assistance_requests` | 016, 018, 021 | Yes | No record |
| System settings (Telegram switch) | `update_system_settings` | 013 | Yes | No record |
| Staff approval and revocation | `list_pending_staff`, `list_staff_members`, `approve_staff_member`, `admin_revoke_staff_member` | 014 | Yes | No record |
| Edit own name / change password | `update_my_profile`; Supabase Auth `updateUser` | 015 | Yes | No record |
| Fine types | `create_fine_type`, `update_fine_type`, `set_fine_type_active` | 016 | Yes | No record |
| Clamp inventory and device ID | `register_clamp`, `update_clamp_device` | 016–018 | Yes | No record |
| Deploy / edit deployment (OFFICER) | `deploy_clamp`, `update_deployment_details` | 016, 017, 021 | Yes | No record |
| Officer physical LOCK | `confirm_physical_lock` | 016 | Yes | No record |
| Physical removal (OFFICER) | `confirm_physical_removal` | 011 | Yes | No record |
| Return clamp to service | `redeploy_clamp` | 008 | Yes | No record |
| Clamp QR view and rotation (ADMIN) | `admin_clamp_qr_ciphertext`, `rotate_clamp_qr` | 017 | Yes | No record |
| Driver plate match and session | `open_driver_session`, `driver_session_status`, `driver_session_identity`, `driver_session_context` | 011, 017 | Yes | No record |
| Stripe Checkout and webhook | `payment_checkout_context`, `record_checkout_session`, `apply_stripe_event`, `driver_checkout_state` | 019 | Yes | No record |
| Receipt link and page | `driver_receipt_ciphertext`, `get_driver_receipt` | 011, 019 | Yes | No record |
| Tamper alert acknowledgement | `acknowledge_tamper_alert` | 011 | Yes | No record |
| Device events and secrets | `ingest_device_event` (anon + HMAC), `rotate_device_secret` | 018 | Yes | No record |
| Assistance request acknowledgement | `acknowledge_assistance_request` | 018 | Yes | No record |
| Telegram delivery | Sent by the Next.js server after an accepted device event; on/off from `system_settings`; vehicle fields from the current deployment (format in `firmware/README.md`) | 013, 018, 021, 023 | Yes | No record |
| Simulated settlement | `settle_simulated_payment_dev_only` | 011 | Not used in Supabase mode (local demo only); blocked by 019 | n/a |
| Admin payer details / admin receipt URL | `payment_payer_details`, `admin_payment_receipt_ciphertext` | 006, 011 | Exist in the database; not called by the current app | n/a |

The device boundary never changes clamp status: a device `LOCK` only records a device confirmation, and the OFFICER must still record the physical LOCK with `confirm_physical_lock`. Payment moves a clamp from `LOCKED` to `PAID_AWAITING_REMOVAL` only; removal is always recorded by an OFFICER.

Future application RPCs must use SECURITY DEFINER only where needed, set a fixed search path, revoke default PUBLIC execution, grant only required roles, and have authorization and failure-case tests.

## Test status

- `supabase/tests/` holds pgTAP suites for Migrations 012–022 plus `database_security.test.sql`. They create fixtures and DDL, so run them only against a disposable local database: start Docker Desktop, then `npx supabase start` (or `npx supabase db reset` to rebuild) and `npx supabase test db`. Both default to the local stack; never pass `--linked`/`--remote`, and never run them against a shared or Production project. Last local run (2026-12-11, fresh database, Migrations 001–022): 9 files, 582/582 assertions passed.
- **Local bootstrap (`supabase/roles.sql`).** Hosted Supabase creates `public.rls_auto_enable()` and its `ensure_rls` event trigger itself, but no migration does, so Migration 010 fails on a fresh local database without them. The CLI runs `supabase/roles.sql` as `postgres` before the migrations on every `supabase start` (fresh volume) and `supabase db reset`, and the file creates only what is missing. It is a no-op where the platform object exists, and it is sent to a remote database only by an explicit `supabase db push --include-roles`. Keep application schema out of it, and do not overwrite it with `supabase db dump --role-only`.
- `supabase/tests/CONCURRENCY_PLAN.md` is a manual two-session plan written for Migration 011's `update_clamp_deployment` and simulated settlement. The app now uses `update_deployment_details` (016), and Migration 019 blocks simulated settlement, so the plan needs updating before use.
- `package.json` has no automated unit-test script.

## Known limitations

- Sign-in, sign-up and driver attempt counters in the app (`src/lib/rate-limit.ts`) are in-process: each server instance keeps its own counts, so on serverless or multi-instance hosting they are a weak second line. Driver attempts are also limited in the database (Migration 017); staff sign-in relies on Supabase Auth's own rate limits.

## Staff invitation and password setup

Invited and recovering users follow a server-side `token_hash` flow. Admin-initiated invitations cannot use PKCE, and the default invite link returns tokens in a URL fragment that a server-rendered app never receives.

1. The email links to `/auth/confirm?token_hash=…&type=invite|recovery`. Any other `type`, or a malformed token, redirects to `/admin/login?link=invalid`.
2. The GET only renders a confirmation page. It never calls `verifyOtp`, so mail scanners that prefetch links cannot consume the one-time token. The page sends no Referer and is marked `noindex`.
3. The user presses **Accept invitation** or **Continue to reset password**. This Server Action POST revalidates the type and token on the server, calls `verifyOtp` through the cookie-backed server client, and on success redirects only to the fixed `/auth/set-password` path. A failure shows an error and no retry button. Repeat submissions are blocked while the first is pending.
4. On success it also sets `ce_password_setup`. This HMAC-signed cookie (`AUTH_SECRET`) is bound to the verified user ID and the `password-setup` purpose, and expires after 10 minutes. It is HttpOnly, `SameSite=Strict`, `Secure` in production, and scoped to `Path=/auth/set-password`. If `AUTH_SECRET` is missing, the token is not redeemed.
5. Both the `/auth/set-password` page and its Server Action require an authenticated user, validated with `getUser()`, and a valid setup cookie for that same user. A staff claim is not required. An ordinary signed-in session without the cookie cannot change its password and is sent to `/admin/login?link=invalid`. The password must be 12 or more characters, at most 72 bytes, and entered twice. It is saved with `updateUser({ password })`.
6. After saving, the setup cookie is cleared, every session for the account is signed out, and the user is sent to `/admin/login?password=set`. Portal access still requires the normal staff login, the trusted `app_metadata.role` claim and the matching profile.

The middleware refreshes the session on `/auth/*` but applies no staff-role decision there. `/admin/*` authorization is unchanged. In local demo mode, `/auth/*` redirects to `/admin/login`.

Supabase session cookies are written with `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `NODE_ENV=production`. This is set through `supabaseSessionCookieOptions()` in both the middleware and server clients. HttpOnly is compatible because the app has no browser Supabase client; sessions are read and refreshed only on the server.

### Staff provisioning order

Grant a role only after the person has accepted the invitation and set a password:

1. Send the invitation (Dashboard → Authentication → Users → Invite user).
2. The invitee opens the link, presses **Accept invitation**, and sets a password. They are signed out afterwards. Sign-in is refused as not authorised until step 3.
3. Confirm that acceptance completed. In the Dashboard the user shows a confirmed or last-sign-in time, not "Waiting for verification".
4. Then grant the role from a trusted environment, with the staff member present: `node scripts/provision-staff.mjs grant <email> <ADMIN|OFFICER> ["Full name"]`. Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and the public `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for that shell only. The script requires a confirmed email and a recorded sign-in. It then prompts, without echo and from an interactive terminal only, for the account's password, which the staff member types. It performs a real password sign-in with the public key, checks that the user ID matches, and signs that verification session out. A role is granted with the service-role key only if every step succeeds. User-editable `user_metadata` is not trusted as proof, and `app_metadata.role` remains the only role source. If they saw the "could not confirm that every session … was signed out" notice, sign out the account's sessions before granting.
5. The user signs in at `/admin/login`.

Granting first is unsafe. The session created by the invite link would already carry the staff claim, so anyone holding the email link could enter `/admin` without ever setting a password.

### Supabase Dashboard configuration (per project)

Authentication → URL Configuration:

| Setting | Deployed project | Local testing only |
|---|---|---|
| Site URL | `https://<app-domain>` | `http://localhost:3000` |
| Redirect URLs | `https://<app-domain>/auth/confirm`<br>`https://<app-domain>/auth/set-password` | `http://localhost:3000/auth/confirm`<br>`http://localhost:3000/auth/set-password` |

Use `localhost` consistently, not `127.0.0.1`, because cookies are scoped to the exact host. Remove the localhost entries from a deployed project after testing.

Authentication → Emails → Templates:

- **Invite user**
  ```html
  <h2>You have been invited to ClampEase</h2>
  <p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite">Accept the invitation and set your password</a></p>
  ```
- **Reset password**
  ```html
  <h2>Reset your ClampEase password</h2>
  <p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery">Set a new password</a></p>
  ```

Notes:

- Links are single-use and expire according to the project's email OTP expiry. Opening a link does not consume it; only pressing the confirmation button does.
- An invitation only creates the Auth user. Staff access is granted afterwards with `provision-staff.mjs`, following the provisioning order above.
- A localhost link works only in a browser on the machine running the dev server. Anyone else needs a deployed HTTPS Site URL.

## Staff self sign-up

`/admin/signup` is linked from the staff login page only, in Supabase mode. It creates a Supabase Auth user and nothing else.

1. The form takes an email and a password. The password must be 12 or more characters, at most 72 bytes, and entered twice. Attempts are throttled to 3 per address per hour, per app instance. `signUp()` sends only the email, password and `emailRedirectTo = NEXT_PUBLIC_APP_URL + /auth/callback`, with no user metadata. New and existing addresses get the same "check your email" response.
2. Email confirmation stays enabled. The **default** "Confirm signup" template works unchanged: its `{{ .ConfirmationURL }}` confirms the address at Supabase, then redirects to `/auth/callback?code=…` (PKCE).
3. `/auth/callback` exchanges the code using the verifier cookie that `signUp()` set in the same browser, immediately signs that session out, and redirects to `/admin/login?signup=confirmed`. Every failure redirects to `/admin/login?signup=failed`.
4. The new account has no `app_metadata.role`. The Migration 005 trigger therefore creates no `profiles` row, RLS grants it nothing, and staff login refuses it as not authorised.
5. An administrator grants a role only with `scripts/provision-staff.mjs grant`, which requires a confirmed email and a live password sign-in. Self sign-up never grants ADMIN or OFFICER.

Driver pages (`/pay/*`, `/receipt/*`) have no sign-up or account creation.

Dashboard requirements (not changed by this code):

- Authentication → Sign In / Providers: **Allow new users to sign up** and **Confirm email** must both be on.
- Authentication → URL Configuration → Redirect URLs must include `<app origin>/auth/callback`, for example `http://localhost:3000/auth/callback`. Otherwise Supabase falls back to the Site URL root, which does not handle `?code=`. The address is still confirmed in that case, but the user sees the home page.
- With Supabase's built-in email service, confirmation emails are delivered only to members of the project's organization and are tightly rate limited. Any other address gets "A confirmation email cannot be sent to this address." Real staff sign-up needs custom SMTP.
