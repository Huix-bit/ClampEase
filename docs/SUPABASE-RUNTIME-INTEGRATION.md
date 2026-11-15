# Supabase runtime integration checklist

## Data source boundary

`CLAMPEASE_AUTH_MODE=local` uses `src/lib/db/engine.ts` to read and write `data/store.json`, and seeds the local demo database only when that file is absent. `CLAMPEASE_AUTH_MODE=supabase` uses the cookie-backed server client and authenticated user's JWT. Reads go through RLS-protected tables; writes go through explicit RPCs. Supabase errors do not fall back to JSON. Production also fails closed if Supabase configuration is absent.

The Supabase read adapter selects approved payment columns only; it does not select payer PII or session/receipt ciphertext. RLS is applied to each table read. Reads are paginated in stable `id` order so the per-request PostgREST row limit does not silently truncate the in-memory view. The adapter still loads all visible rows for each query; server-side filtering and pagination remain a performance improvement.

## Feature checklist

| Feature | Current source | Supabase source | Available in migrations 001–010? | Migration 011 dependency / status |
|---|---|---|---|---|
| Staff sign-in and identity | Local profile only in explicit local mode | Supabase Auth session, `profiles`, `current_staff_identity()` | Yes | Available |
| Dashboard and clamp, vehicle, payment, alert, release, activity directories | `read()` adapter | RLS reads from `clamps`, `vehicle_records`, `payments`, `tamper_alerts`, `activity_logs`, `profiles` | Yes | Available; uses signed-in session |
| Settings snapshot | `read()` adapter | `profiles`, `system_settings` | Yes | Available; settings edit UI is not implemented |
| Manual LOCK record | Local business logic | `confirm_physical_lock(uuid)` | Yes | Available; sends no hardware command |
| Physical removal record | Local business logic | `confirm_physical_removal(uuid)` | Yes, but the baseline database also permits ADMIN | Application checks OFFICER; Migration 011 is required to enforce OFFICER-only permission in the database. Until then, direct authenticated RPC callers with ADMIN claims can invoke the baseline function; this Production security issue cannot be corrected without a migration. |
| Create/edit deployment | Local business logic | `create_clamp_deployment(...)`, `update_clamp_deployment(...)` | No | Blocked until Migration 011 |
| QR display, rotation, reissue | Local encrypted token in local mode | `clamp_driver_session_ciphertext(uuid)`, `reissue_driver_session(...)` | No | Blocked until Migration 011; UI does not read ciphertext directly |
| Tamper acknowledgement | Local business logic with activity log | `acknowledge_tamper_alert(uuid)` | No equivalent audited RPC | Blocked until Migration 011; application does not use direct table UPDATE |
| Driver status, verification, verified context | Local verification logic | `driver_session_status(text)`, `verify_driver_session_for_app(text,text)`, `driver_session_identity(text)`, `driver_session_context(text,text)` | Legacy `verify_driver_session(text,text)` exists, but not the approved app wrapper/status/context flow | Blocked until Migration 011; fail closed with no local fallback |
| Simulated settlement | Local simulation logic | `settle_simulated_payment_dev_only(...)` | No | Blocked until Migration 011; simulation-only and disabled by default |
| Driver receipt URL after payment | Local encrypted token in local mode | `driver_receipt_ciphertext(text)` | No | Blocked until Migration 011 |
| Receipt retrieval from an issued token | Local lookup in local mode | `get_driver_receipt(text)` | Yes | Available for already-issued independent receipt tokens |
| Admin payer detail | Local payment model in local mode | `payment_payer_details(uuid)` | Yes; ADMIN-authorized audited RPC | Available |
| Admin receipt URL | Local encrypted token in local mode | `admin_payment_receipt_ciphertext(uuid)` | No | Blocked until Migration 011; ciphertext must not be selected directly |
| Telegram notification setting | Local settings read plus external Telegram request | `system_settings` read | Partial | Notification delivery is not implemented as a Supabase workflow |

## Migration 011 gate

The linked Production project has migrations 001–010 applied and 011 pending. Do not enable the blocked workflows above until Migration 011 is reviewed and separately approved/deployed. Missing RPCs raise an explicit Supabase error; they never trigger a local-store fallback. Deployment creation/editing, audited alert acknowledgement, QR secret retrieval/reissue, and the secure Driver flow cannot be completed against the current schema.

Future application RPCs must use SECURITY DEFINER only where needed, set a fixed search path, revoke default PUBLIC execution, grant only required roles, and have authorization and failure-case tests. Normal runtime requests use the session-bound client and do not use a service-role key.

## Verification status

- Static code and catalog review only; no runtime application session was exercised.
- Production catalog reads were read-only. No migration or database test was executed.
- pgTAP creates fixtures and DDL, so it must run only against a disposable database, never the shared Production project.
- `package.json` does not define an automated unit-test script.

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
