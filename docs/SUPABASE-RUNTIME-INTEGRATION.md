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
