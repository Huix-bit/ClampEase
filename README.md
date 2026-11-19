# ClampEase – Smart Wheel Clamp Management System

ClampEase is a university Integrated Design Project that aims to improve the management and monitoring of vehicle wheel clamps. The proposed system combines an ESP32-based monitoring unit, an online management portal, QR-code access for drivers, payment-status recording and Telegram notifications for tamper events.

> **Project status:** Under development. This repository is being prepared for the ClampEase prototype. Features described as planned or proposed are not yet confirmed as fully implemented.

## Project Overview

Traditional wheel-clamp processes can involve manual record keeping and limited ways to monitor a clamp after deployment. ClampEase is intended to provide officers with a centralised way to record clamp and vehicle details, monitor tampering and verify fine-payment status.

The project has two main user interfaces:

- **Officer/Admin Portal** – for authorised officers to register clamp deployments, enter vehicle and fine details, review payment status, view tamper alerts and confirm that a clamp can be manually removed.
- **Driver Payment Portal** – reached through the QR code associated with a clamp/payment session. It is intended to let a driver view the relevant fine information and complete the configured payment process.

## How the System Is Intended to Work

The latest proposed operation flow is:

1. An officer taps an NFC card to power on or initialise the system.
2. The ESP32 initialises and establishes an Internet connection through the LTE connectivity setup.
3. The officer attaches the wheel clamp to the vehicle.
4. The officer enters the vehicle information and fine details through the admin portal.
5. The officer presses the **LOCK** button in the switch box.
6. The system records the clamp status as **LOCKED**.
7. The ESP32 continuously monitors the connected sensors.
8. When vibration, suspected vandalism, or a cut in the tamper-detection wire is detected, the system activates the buzzer and sends a Telegram alert.
9. The driver presses the **Wake-Up** button and scans the QR code.
10. The driver enters the required information and proceeds with the configured payment process.
11. After successful payment verification, the backend updates the payment status to **PAID**.
12. A receipt is generated.
13. The officer checks the payment status through the admin portal.
14. The officer taps an NFC card to access the switch box.
15. The officer presses the **UNLOCK** button and manually removes the wheel clamp.
16. The system is switched off and stored for the next deployment.

**Important:** The latest design uses manual removal by the officer. Automatic mechanical unlocking by a motor or linear actuator is not part of the current proposed workflow.

## Main Features

### Planned hardware functions

- ESP32-based control and sensor monitoring.
- NFC-card access for the switch-box operation.
- LOCK, UNLOCK and Wake-Up push buttons.
- Vibration/tamper monitoring using a vibration sensor.
- Tamper-wire monitoring to detect a suspected cut or open circuit.
- Buzzer alert and status LEDs.
- LTE-based Internet connectivity, subject to the selected modem/hotspot implementation.
- QR code associated with the relevant clamp or payment session.

### Planned web and backend functions

- Admin portal for clamp deployment and vehicle/fine records.
- Driver-facing payment page accessed through a QR-code link.
- Payment-status tracking and receipt generation.
- Tamper-alert records and Telegram notifications.
- Role-protected admin access.
- Responsive pages for desktop, tablet, and mobile use.

## Proposed Technology Stack

The final implementation may change as the prototype is developed and tested.

| Area | Proposed technology |
|---|---|
| Microcontroller | ESP32 |
| Hardware programming | Arduino framework / ESP32-compatible tooling |
| Frontend | Next.js, React, TypeScript |
| Styling | Tailwind CSS |
| Database and backend services | Supabase |
| Database | PostgreSQL (through Supabase) |
| Notifications | Telegram Bot API |
| Source control | GitHub |
| Frontend deployment | Vercel |
| Internet connectivity | LTE modem or Wi-Fi hotspot, depending on the selected hardware |

## Hardware Components

The hardware list is still being finalised with the project supervisor. The current design direction includes:

| Component | Intended purpose | Status |
|---|---|---|
| ESP32 development board | Main controller for system logic and sensor monitoring | Proposed |
| Heavy-duty wheel clamp | Physical clamping mechanism | Selected for prototype consideration |
| LTE modem / Wi-Fi hotspot | Provides Internet connectivity for the ESP32 system | Model and connection method to be confirmed |
| NFC reader and NFC card | NFC-based access / system operation | Implementation to be confirmed |
| Momentary push buttons | LOCK, UNLOCK, and Wake-Up inputs | Proposed |
| Vibration sensor (e.g. SW-420) | Detects vibration or possible tampering | Proposed |
| Tamper-detection wire loop | Detects a suspected cut or open circuit | Proposed |
| Buzzer | Provides local tamper warning | Proposed |
| Red and green LEDs | Indicates system or clamp status | Proposed |
| 16×2 I2C LCD | Possible status display | Subject to supervisor confirmation |

The final component selection, wiring, voltage requirements, and enclosure arrangement will be documented after hardware testing.

## Software Architecture

The intended system is divided into three parts:

1. **ESP32 device:** Reads the hardware inputs and sensors, controls local indicators and the buzzer, and communicates with the backend through an Internet connection.
2. **Web application:** Provides the driver-facing payment flow and the protected officer/admin portal.
3. **Backend services:** Stores clamp, vehicle, payment and alert records; verifies payment status; and handles authorised notifications.

Sensitive credentials must be stored in the appropriate server-side environment or device configuration. Do not commit API keys, service-role keys, bot tokens, passwords or private payment credentials to this repository.

## Current Software Status

Implemented:

- **Staff portal (ADMIN / OFFICER):** dashboard with device health, clamp inventory, fine types, staff approval, activity logs, settings, active clamps, payments, alerts & assistance, and clamp release. ADMIN manages inventory, fine types, staff and QR labels; OFFICER deploys clamps, records the physical LOCK and records removal. Role-restricted pages return 404 for the other role.
- **Deployments:** an OFFICER deploys an inventory clamp with a fine type and vehicle registration; the amount comes from the fine type. Each clamp has a fixed driver QR that only opens a plate check.
- **Driver portal:** QR link or Clamp ID fallback, plate match, fine details, payment, receipt (PDF and print). Payment never releases a clamp; an officer removes it manually and records the removal.
- **Payments (Stripe):** Stripe Checkout (MYR, card or FPX) with a signed webhook. The database marks a payment paid only when Stripe reports `paid` and the amount and currency match. See [docs/STRIPE.md](docs/STRIPE.md).
- **Database (Supabase):** migrations 001–019 are deployed. Staff reads use the RLS-limited session; writes go through reviewed RPCs. Simulated settlement stays blocked in the database.
- **Device integration:** `/api/device/event` accepts HMAC-signed ESP32 events (boot, heartbeat, lock, unlock, vibration, assist) with replay and staleness checks, per-device secrets issued in the portal, and server-side Telegram alerts. `scripts/simulate-device.mjs` signs events like the firmware for testing.
- **Local demo mode** (`CLAMPEASE_AUTH_MODE=local`): seeded demo data in `data/store.json`, simulated payments and a fictional "ClampEase Demo Bank" for presentations. Neither is available in Supabase mode or on Vercel Production.

Still pending:

- **Firmware:** the ESP32 sketch in `firmware/` needs rework and hardware testing before field use.
- **Staff sign-up** needs Supabase Auth; the local demo cannot create pending staff accounts.
- pgTAP tests in `supabase/tests` have not been run on this machine (no Docker).

The dashboard and demo records are for development demonstrations, not real enforcement.

## Repository Structure

```text
ClampEase/
├── README.md
├── package.json
├── .env.example
└── src/
	├── app/                 # Next.js pages, route layouts, and styles
	├── middleware.ts        # Protects admin routes
	└── lib/
		├── actions/          # Server actions
		├── db/               # Local/Supabase data engine and business rules
		├── auth.ts
		├── driver.ts
		└── queries.ts
```

## Local Setup

Requirements: Node.js 18.18 or newer and npm.

From the project directory in PowerShell:

```powershell
npm install
Copy-Item .env.example .env.local
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Copy the generated value into `AUTH_SECRET` in `.env.local`. Keep `.env.local` private; it is ignored by Git. Leave both Supabase public settings empty and set `CLAMPEASE_AUTH_MODE=local` to use the local demo adapter. For Supabase mode, configure only the explicitly approved project URL and its publishable key, set `CLAMPEASE_AUTH_MODE=supabase`, and keep all secret keys server-side. Do not copy live Production settings into a development environment unless that connection is explicitly approved.

```powershell
npm run dev
```

Open `http://localhost:3000`. In Supabase mode, staff authentication and operational reads use the signed-in Supabase session; supported changes use RLS-checked RPCs. Workflows that require pending Migration 011 display an unavailable state instead of using local JSON. In local mode, the application uses the local JSON demo store. Supabase mode fails closed when its public URL or publishable key is missing, and production no longer silently defaults to local mode. On first local-store initialization, the development server logs demo credentials and a driver payment link. Demo credentials are for local testing only; the driver link is tied to the local database and `AUTH_SECRET`.

Useful checks:

```powershell
npm run typecheck
npm run lint
npm run build
```

The local demo database is created under `data/store.json` and is ignored by Git. To reset demo records, stop the server and remove that file yourself; this deletes local demo changes. Do not use the local JSON store for production or multiple application instances.

Use `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for the application. Never place a service-role/secret key in a `NEXT_PUBLIC_*` variable or browser code. Sensitive token encryption requires server-only `AUTH_SECRET`. Supabase mode reads only granted columns and does not synchronize or migrate local JSON data. Future application functions must explicitly revoke `PUBLIC`, `anon`, and `authenticated` execution before granting only required roles. See [the Supabase runtime checklist](docs/SUPABASE-RUNTIME-INTEGRATION.md) for the per-feature table/RPC status and Migration 011 dependencies.

### Supabase Migration Review

The linked Supabase project `ClampEase` (`gmptdrztjgeirxaunnbl`, Production) has migrations `20261112000100` through `20261113001000` applied; Migration 011 is pending. This history was checked read-only. Migration 011 adds transactional deployment create/edit/session reissue, alert acknowledgement, driver session status, and driver context/receipt lookups. Driver context returns no payer PII and requires recent database verification; expired unpaid sessions remain blocked while paid sessions can be re-verified. Staff mutations require trusted staff claims; direct table writes remain withheld. The database currently permits ADMIN as well as OFFICER to execute the physical-removal RPC; Migration 011 is required to enforce the OFFICER-only rule at the database boundary. That RPC records a manual confirmation and sends no hardware unlock command. The `ensure_rls` event trigger is not changed.

Migration 011's `settle_simulated_payment_dev_only` RPC is an isolated development/test helper, not payment verification. Its database flag defaults to `false`; the pgTAP fixture enables it only inside its rollback transaction. Do not enable it as a Production payment path. Future real settlement must come from a Stripe webhook that validates the provider signature, amount, currency, payment reference, and idempotency before changing payment status.

PostgreSQL's built-in PUBLIC EXECUTE default is not revoked globally. Every future application function must explicitly revoke execution from `PUBLIC`, `anon`, and `authenticated`, then grant only reviewed roles. Migration 010 scopes table default changes to `postgres` and `public`; it leaves Supabase-managed `supabase_admin` defaults alone. No hosted migration or database write is performed by the application. Local demo JSON records are not migrated by SQL.

The pgTAP suite covers future postgres-owned public table/function defaults, RPC EXECUTE grants and fixed `search_path`, TRUNCATE prevention, the RLS event trigger, driver PII privacy, expired sessions, duplicate settlement rejection, payment amount consistency, deployment editing, QR regeneration, and clamp lifecycle. The concurrency plan is in `supabase/tests/CONCURRENCY_PLAN.md`. Migration 011 SQL tests have not been executed; run them only against a disposable database. Do not use Docker for this test suite.
## Safety and Security Notes

- The admin portal must require authentication.
- Public driver pages must only expose the information required for the relevant payment session.
- Database access should be protected using appropriate Supabase Row Level Security (RLS) policies.
- The Supabase service-role key and Telegram bot token must remain server-side.
- The ESP32 should not contain privileged backend credentials.
- Payment completion must be confirmed by the backend or payment provider; a browser-side success message alone must not mark a payment as paid.
- Test payment flows should be clearly identified as simulations until a payment provider is integrated.

## Project Information

- **Project:** ClampEase – Smart Wheel Clamp Management System
- **Course:** BERU 3803 – Integrated Design Project
- **Institution:** Universiti Teknikal Malaysia Melaka (UTeM)
- **Semester:** Semester 1, 2026/2027
- **Group:** IDP32

## Contributors

Add the project members and their responsibilities here.

## Disclaimer

ClampEase is an academic prototype developed for educational and demonstration purposes. It is not presented as a certified commercial enforcement or payment system. Any real-world deployment would require further engineering validation, security review, operational approval, and compliance checks.

---

*This README describes the current project direction. Update it whenever the confirmed design, implementation or testing results change.*
