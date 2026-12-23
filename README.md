# ClampEase – Smart Wheel Clamp Management System

ClampEase is a university Integrated Design Project that aims to improve the management and monitoring of vehicle wheel clamps. The proposed system combines an ESP32-based monitoring unit, an online management portal, QR-code access for drivers, payment-status recording and Telegram notifications for tamper events.

> **Project status:** Prototype. The web portal, Stripe payments, Supabase database and device integration are implemented; the ESP32 firmware and hardware are still being reworked. See [Current Software Status](#current-software-status).

## Project Overview

Traditional wheel-clamp processes can involve manual record keeping and limited ways to monitor a clamp after deployment. ClampEase is intended to provide officers with a centralised way to record clamp and vehicle details, monitor tampering and verify fine-payment status.

The project has two main user interfaces:

- **Staff Portal** – for ADMIN and OFFICER accounts. ADMINs manage the clamp inventory, QR labels, fine types and staff; OFFICERs deploy clamps, record the physical lock and record removal. Both review payments, tamper alerts and driver assistance requests.
- **Driver Payment Portal** – reached through the clamp's fixed QR code (or by entering the Clamp ID at `/pay`). After the vehicle registration matches, the driver sees the fine, pays online and gets a receipt.

## How the System Works

The flow below matches the current firmware (`firmware/ClampEase/ClampEase.ino`) and the web portal. Steps marked *planned* are part of the hardware design but are not implemented yet.

1. The clamp unit is powered on. The ESP32 starts in **UNLOCKED** (green LED, LCD "STATUS: UNLOCKED"), joins **Wi-Fi**, syncs the time over NTP and sends a signed `BOOT` event. *Planned: NFC card to power on; LTE instead of Wi-Fi.*
2. An OFFICER attaches the clamp and deploys it in the portal: clamp, fine type and vehicle registration. The amount comes from the fine type.
3. The officer presses the **LOCK** button on the unit. The unit turns the red LED on, shows "STATUS: LOCKED", starts vibration monitoring after 2 seconds and sends a `LOCK` event.
4. The server records the device `LOCK` as a **device confirmation only**. It does not change the clamp's status. The clamp becomes **LOCKED** only when the OFFICER confirms the physical lock in the portal ("Confirm physical LOCK").
5. While locked, the ADXL345 accelerometer is read every 10 ms. A deviation above 2.0 m/s² flashes the red LED (and sounds the buzzer when one is fitted; the firmware defaults to silent testing mode) and sends a `TAMPER_VIBRATION` event. The server records a tamper alert and sends a Telegram message (at most one per 60 seconds). The local alarm stops after 10 seconds or when UNLOCK is pressed, and re-arms once the clamp has been still for 2 seconds. *Planned: tamper-wire (cut) detection.*
6. The driver scans the clamp's fixed QR code (or enters the Clamp ID at `/pay`) and enters the vehicle registration. Fine details appear only if it matches. Holding the **ASSIST** button for 3 seconds sends an assistance request to the portal and Telegram. *Planned: a separate Wake-Up button.*
7. The driver pays with Stripe Checkout. The payment is marked **PAID** only by the signed Stripe webhook, and the clamp becomes **Paid – awaiting removal**. A receipt is issued.
8. The officer checks the payment in the portal, presses **UNLOCK** on the unit (green LED, `UNLOCK` event) and removes the clamp by hand. An `UNLOCK` on a clamp that is not paid raises an **Unauthorised unlock** alert. *Planned: NFC card to open the switch box.*
9. The officer records the physical removal in the portal (clamp **RELEASED**), then returns the inspected clamp to service (**AVAILABLE**).

**Important:** Removal is always manual. Neither payment nor any device event releases or unlocks the clamp; there is no motor or actuator.

## Hardware Functions

Implemented in the current firmware:

- ESP32 with a 16×2 I2C LCD, red and green LEDs and an active buzzer.
- LOCK, UNLOCK and ASSIST (hold 3 seconds) push buttons.
- Vibration monitoring with an ADXL345 accelerometer.
- Wi-Fi connectivity, with HTTPS certificate checking and HMAC-signed events. Events queue while offline and are retried.
- A 60-second heartbeat, so the dashboard can show a clamp as offline.
- QR code fixed to each clamp (printed from the portal).

Planned, not implemented:

- NFC-card access to power on and to open the switch box.
- LTE connectivity.
- Tamper-wire (cut or open-circuit) detection.
- A separate Wake-Up button.

The web and backend functions are described in [Current Software Status](#current-software-status).

## Technology Stack

| Area | Technology |
|---|---|
| Microcontroller | ESP32 |
| Hardware programming | Arduino framework / ESP32-compatible tooling |
| Frontend | Next.js, React, TypeScript |
| Styling | Tailwind CSS |
| Database and backend services | Supabase |
| Database | PostgreSQL (through Supabase) |
| Payments | Stripe Checkout (card and FPX, MYR) |
| Notifications | Telegram Bot API (sent by the server) |
| Source control | GitHub |
| Frontend deployment | Vercel |
| Internet connectivity | Wi-Fi in the current firmware; LTE is planned |

## Hardware Components

The hardware list is still being finalised with the project supervisor. The current design direction includes:

| Component | Intended purpose | Status |
|---|---|---|
| ESP32 development board | Main controller for system logic and sensor monitoring | Used by current firmware |
| ADXL345 accelerometer | Detects vibration or possible tampering | Used by current firmware |
| Momentary push buttons | LOCK, UNLOCK and ASSIST inputs | Used by current firmware |
| Buzzer | Local tamper warning | Used by current firmware |
| Red and green LEDs | System or clamp status | Used by current firmware |
| 16×2 I2C LCD (PCF8574) | Status display | Used by current firmware |
| Wi-Fi network | Internet connectivity | Used by current firmware |
| Heavy-duty wheel clamp | Physical clamping mechanism | Selected for prototype consideration |
| LTE modem | Internet connectivity without Wi-Fi | Planned; model to be confirmed |
| NFC reader and NFC card | Power-on and switch-box access | Planned; not in firmware |
| Tamper-detection wire loop | Detects a suspected cut or open circuit | Planned; not in firmware |
| Wake-Up button | Wakes the unit for the driver | Planned; not in firmware |

Firmware wiring is in [firmware/README.md](firmware/README.md). The firmware has not yet been tested on the final hardware. The final component selection, wiring, voltage requirements and enclosure will be documented after hardware testing.

## Software Architecture

The system is divided into three parts:

1. **ESP32 device:** Reads the hardware inputs and sensors, controls local indicators and the buzzer, and communicates with the backend through an Internet connection.
2. **Web application:** Provides the driver-facing payment flow and the protected officer/admin portal.
3. **Backend services:** Stores clamp, vehicle, payment and alert records; verifies payment status; and handles authorised notifications.

Sensitive credentials must be stored in the appropriate server-side environment or device configuration. Do not commit API keys, service-role keys, bot tokens, passwords or private payment credentials to this repository.

## Current Software Status

Implemented:

- **Staff portal (ADMIN / OFFICER):** tabs are Dashboard (metrics, device health, recent activity and payments), Clamps (Active, Release, and Inventory for ADMIN), Payments, Alerts (tamper alerts and driver assistance), Management (Staff, Fine types, Activity logs; ADMIN only) and Settings. ADMIN manages inventory, device secrets, QR labels, fine types and staff approval; OFFICER deploys clamps, records the physical LOCK, records removal and returns clamps to service. Pages for the other role return 404.
- **Deployments:** an OFFICER deploys an inventory clamp with a fine type and vehicle registration; the amount comes from the fine type. Each clamp has a fixed driver QR that only opens a plate check.
- **Driver portal:** QR link or Clamp ID fallback, plate match, fine details, payment, receipt (PDF and print). Payment never releases a clamp; an officer removes it manually and records the removal.
- **Payments (Stripe):** Stripe Checkout (MYR, card or FPX) with a signed webhook. The database marks a payment paid only when Stripe reports `paid` and the amount and currency match. See [docs/STRIPE.md](docs/STRIPE.md).
- **Driver Seek for Help:** from the clamp QR page or the plate-verified fine page, the driver can ask an officer to come. It is tied to the scanned clamp or the verified session (never a typed Clamp ID), limited per browser and IP, deduplicated while a request is open, and uses the existing assistance list and ASSIST Telegram message.
- **Database (Supabase):** migrations 001–024 are in `supabase/migrations/` (020–024 must be applied to a hosted project before its Supabase mode has the newest features; Local Demo Mode needs none). Staff reads use the RLS-limited session; writes go through reviewed RPCs. Simulated settlement is blocked in the database. Production migration status is not verified here; see [docs/SUPABASE-RUNTIME-INTEGRATION.md](docs/SUPABASE-RUNTIME-INTEGRATION.md).
- **Device integration:** `/api/device/event` accepts HMAC-signed ESP32 events (boot, heartbeat, lock, unlock, vibration, assist) with replay and staleness checks, per-device secrets issued in the portal, and server-side Telegram alerts. A device `LOCK` is recorded as a device confirmation only; the clamp becomes LOCKED when an OFFICER confirms the physical lock in the portal. Device events never change a clamp to paid, released or available. `scripts/simulate-device.mjs` signs events like the firmware for testing.
- **Local demo mode** (`CLAMPEASE_AUTH_MODE=local`): seeded demo data in `data/store.json`. For presentations the pay page shows an FPX bank list that opens the fictional "ClampEase Demo Bank" (Approve or Decline, no real money). The demo bank and simulated payments are unavailable in Supabase mode, and `/pay/demo-bank` returns 404 on Vercel Production.

Still pending:

- **Firmware:** the ESP32 sketch in `firmware/` has not been compiled or tested on the final hardware. NFC, LTE, tamper-wire detection and the Wake-Up button are not implemented.
- **Staff sign-up** needs Supabase Auth; the local demo cannot create pending staff accounts.
- **Database tests:** the pgTAP suites in `supabase/tests/` pass locally (582/582 on a fresh database, 2026-12-11). They need the Docker engine running and a disposable local Supabase stack: `npx supabase start` (or `npx supabase db reset`), then `npx supabase test db`. `supabase/roles.sql` bootstraps the hosted-only RLS event trigger that Migration 010 expects (see `docs/SUPABASE-RUNTIME-INTEGRATION.md`). Never run the tests against a shared or Production project.
- **Application tests:** `npm run test:uat` (deployment dates, receipts, Parking No., Seek for Help and the UAT fixes), `npm run test:telegram` (Telegram message format and send rules) and `npm run test:device` (signed device events through the local-mode logic: deploy, lock, pay, release, return to service, redeploy; duplicates, bad signatures, unknown devices; firmware contract). All three run offline with stubbed `fetch` and never touch `data/store.json`. There is no browser end-to-end suite.

The dashboard and demo records are for development demonstrations, not real enforcement.

## Repository Structure

```text
ClampEase/
├── docs/                    # Stripe and Supabase runtime notes
├── firmware/                # ESP32 sketch (being reworked)
├── scripts/                 # Staff provisioning, ingest secret, device and Stripe simulators
├── supabase/                # Migrations 001–024 and pgTAP tests
└── src/
	├── app/                 # Next.js pages (admin, pay, receipt, api) and styles
	├── middleware.ts        # Protects admin routes
	└── lib/
		├── actions/          # Server actions
		├── db/               # Local demo store and business rules
		├── supabase/         # Supabase clients and staff access
		├── payments.ts       # Stripe and demo payment helpers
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

### Team testing in Local Demo Mode

No Supabase project, Stripe account or Telegram bot is needed. Nothing leaves your computer.

1. `npm install`, then `Copy-Item .env.example .env.local` and set `AUTH_SECRET` (command above). Leave the Supabase, Stripe and Telegram values empty.
2. Start the server in local mode. In PowerShell: `$env:CLAMPEASE_AUTH_MODE="local"; npm run dev`. The process variable wins over `.env.local`.
3. On first start the app creates `data/store.json` with demo data and prints the demo password and a driver link in the terminal. The file is ignored by Git. To start over, stop the server and delete (or rename) `data/store.json`.
4. Check **Settings** shows "Data connection: Local demo database".

Demo staff accounts (all three use the demo password printed in step 3, set in `src/lib/db/seed.ts`):

| Role | Email |
| --- | --- |
| Admin | `admin123@gmail.com` |
| Officer | `daniel.wong@clampease.test` |
| Officer | `nurul.izzati@clampease.test` |

Drivers: open the printed driver link (or a QR from **Clamps > Inventory > QR**), or go to `/pay` and enter a Clamp ID and plate. The Demo Bank approves or declines without real money. **Seek for Help** on the QR page and the fine page notifies the officer (Alerts > Assistance requests).

Open `http://localhost:3000`. In local mode the app uses the JSON demo store; on first run the dev server logs the demo staff credentials and a driver payment link (local testing only). In Supabase mode, staff sign-in and reads use the Supabase session and changes go through RLS-checked RPCs; it fails closed if the public URL or publishable key is missing and never falls back to local data. Stripe needs the server-only variables in [docs/STRIPE.md](docs/STRIPE.md).

Useful checks:

```powershell
npm run typecheck
npm run lint
npm run build
```

The local demo database is created under `data/store.json` and is ignored by Git. To reset demo records, stop the server and remove that file yourself; this deletes local demo changes. Do not use the local JSON store for production or multiple application instances.

Use `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for the application. Never place a service-role/secret key in a `NEXT_PUBLIC_*` variable or browser code. Sensitive token encryption requires server-only `AUTH_SECRET`. Supabase mode does not synchronize or migrate local JSON data. See [the Supabase runtime checklist](docs/SUPABASE-RUNTIME-INTEGRATION.md) for per-feature table and RPC details.

### Supabase Migrations

The repository contains migrations `001`–`023` (`20261112000100` to `20261216002300`). Which of them are applied to the Production project has not been verified against its live migration history in this document; check Supabase Dashboard → Database → Migrations before relying on a workflow, and see [docs/SUPABASE-RUNTIME-INTEGRATION.md](docs/SUPABASE-RUNTIME-INTEGRATION.md) for what each migration enables. Staff mutations require trusted staff claims and direct table writes are withheld; physical removal is OFFICER-only at the database boundary and sends no hardware command.

Real settlement comes only from the signed Stripe webhook (Migration 019), which checks amount, currency, payment reference and idempotency. Migration 019 also adds a trigger that blocks simulated settlement, and the dev-only `settle_simulated_payment_dev_only` RPC (Migration 011) stays disabled by its database flag; never enable it in Production.

Every new database function must explicitly revoke execution from `PUBLIC`, `anon` and `authenticated`, then grant only reviewed roles. The pgTAP suite and concurrency plan are in `supabase/tests/`; run them only against a disposable database.

## Safety and Security Notes

- The admin portal must require authentication.
- Public driver pages must only expose the information required for the relevant payment session.
- Database access should be protected using appropriate Supabase Row Level Security (RLS) policies.
- The Supabase service-role key and Telegram bot token must remain server-side.
- The ESP32 should not contain privileged backend credentials.
- Payment completion must be confirmed by the backend or payment provider; a browser-side success message alone must not mark a payment as paid.
- Simulated payments and the Demo Bank are local-demo only and must stay clearly labelled as simulations.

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
