# ClampEase – Smart Wheel Clamp Management System

ClampEase is a university Integrated Design Project that aims to improve the management and monitoring of vehicle wheel clamps. The proposed system combines an ESP32-based monitoring unit, an online management portal, QR-code access for drivers, payment-status recording and Telegram notifications for tamper events.

> **Project status:** Prototype. The web portal, Stripe payments, Supabase database and device integration are implemented; the ESP32 firmware and hardware are still being reworked. See [Current Software Status](#current-software-status).

## Project Overview

Traditional wheel-clamp processes can involve manual record keeping and limited ways to monitor a clamp after deployment. ClampEase is intended to provide officers with a centralised way to record clamp and vehicle details, monitor tampering and verify fine-payment status.

The project has two main user interfaces:

- **Staff Portal** – for ADMIN and OFFICER accounts. ADMINs manage the clamp inventory, QR labels, fine types and staff; OFFICERs deploy clamps, record the physical lock and record removal. Both review payments, tamper alerts and driver assistance requests.
- **Driver Payment Portal** – reached through the clamp's fixed QR code (or by entering the Clamp ID at `/pay`). After the vehicle registration matches, the driver sees the fine, pays online and gets a receipt.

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

## Planned Hardware Functions

- ESP32-based control and sensor monitoring.
- NFC-card access for the switch-box operation.
- LOCK, UNLOCK and Wake-Up push buttons.
- Vibration/tamper monitoring using a vibration sensor.
- Tamper-wire monitoring to detect a suspected cut or open circuit.
- Buzzer alert and status LEDs.
- LTE-based Internet connectivity, subject to the selected modem/hotspot implementation.
- QR code fixed to each clamp.

The web and backend functions are implemented; see [Current Software Status](#current-software-status).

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

The current firmware targets an ADXL345 accelerometer, LOCK/UNLOCK/ASSIST buttons and Wi-Fi; its wiring is in [firmware/README.md](firmware/README.md). The final component selection, wiring, voltage requirements and enclosure will be documented after hardware testing.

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
- **Database (Supabase):** migrations 001–019 are deployed. Staff reads use the RLS-limited session; writes go through reviewed RPCs. Simulated settlement stays blocked in the database.
- **Device integration:** `/api/device/event` accepts HMAC-signed ESP32 events (boot, heartbeat, lock, unlock, vibration, assist) with replay and staleness checks, per-device secrets issued in the portal, and server-side Telegram alerts. `scripts/simulate-device.mjs` signs events like the firmware for testing.
- **Local demo mode** (`CLAMPEASE_AUTH_MODE=local`): seeded demo data in `data/store.json`. For presentations the pay page shows an FPX bank list that opens the fictional "ClampEase Demo Bank" (Approve or Decline, no real money). The demo bank and simulated payments are unavailable in Supabase mode, and `/pay/demo-bank` returns 404 on Vercel Production.

Still pending:

- **Firmware:** the ESP32 sketch in `firmware/` needs rework and hardware testing before field use.
- **Staff sign-up** needs Supabase Auth; the local demo cannot create pending staff accounts.
- pgTAP tests in `supabase/tests` have not been run on this machine (no Docker).

The dashboard and demo records are for development demonstrations, not real enforcement.

## Repository Structure

```text
ClampEase/
├── docs/                    # Stripe and Supabase runtime notes
├── firmware/                # ESP32 sketch (being reworked)
├── scripts/                 # Staff provisioning, ingest secret, device and Stripe simulators
├── supabase/                # Migrations 001–019 and pgTAP tests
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

The linked Supabase project `ClampEase` (`gmptdrztjgeirxaunnbl`, Production) has all migrations `001`–`019` (`20261112000100` to `20261118001900`) deployed; none are pending. Staff mutations require trusted staff claims and direct table writes are withheld; physical removal is OFFICER-only at the database boundary and sends no hardware command.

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
