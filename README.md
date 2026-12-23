# ClampEase – Smart Wheel Clamp Management System

ClampEase is a university Integrated Design Project (BERU 3803, UTeM) that digitises the wheel-clamp process. It combines a web portal for enforcement staff, a QR-based payment portal for drivers, a PostgreSQL database hosted on Supabase, and an ESP32 clamp unit that reports signed events over Wi-Fi.

> **Status: academic prototype.** The web application is deployed at <https://clamp-ease.vercel.app> on a Hosted Supabase project with migrations 001–024 applied. The ESP32 firmware compiles for the ESP32 Arduino core 4.0.0, but it has **not** been verified end-to-end on the physical clamp hardware. The **Demo Bank** is a simulation for presentations; it moves no real money and is not available on Production. The real online payment path uses Stripe Checkout, but this README makes no claim that Production is configured for live Stripe payments.

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Problem Statement](#2-problem-statement)
3. [Project Objectives](#3-project-objectives)
4. [Key Features](#4-key-features)
5. [System Architecture](#5-system-architecture)
6. [Technology Stack](#6-technology-stack)
7. [Project Directory Structure](#7-project-directory-structure)
8. [Installation and Setup](#8-installation-and-setup)
9. [Local Demo Mode](#9-local-demo-mode)
10. [Hosted Supabase Setup](#10-hosted-supabase-setup)
11. [User Roles and Permissions](#11-user-roles-and-permissions)
12. [QR Code and Driver Verification](#12-qr-code-and-driver-verification)
13. [Fine Management](#13-fine-management)
14. [Mock Bank Payment and Receipt Workflow](#14-mock-bank-payment-and-receipt-workflow)
15. [Clamp Deployment, Lock and Release](#15-clamp-deployment-lock-and-release)
16. [ESP32 Hardware and Firmware Architecture](#16-esp32-hardware-and-firmware-architecture)
17. [Device Authentication and HMAC Security](#17-device-authentication-and-hmac-security)
18. [Telegram Integration](#18-telegram-integration)
19. [Database Schema and Migrations](#19-database-schema-and-migrations)
20. [Testing Instructions](#20-testing-instructions)
21. [GitHub and Vercel Deployment](#21-github-and-vercel-deployment)
22. [Security Considerations](#22-security-considerations)
23. [Known Limitations](#23-known-limitations)
24. [Project Contributors](#24-project-contributors)

---

## 1. Project Overview

ClampEase has three parts:

- **Staff portal** (`/admin`): for ADMIN and OFFICER accounts. ADMINs manage the clamp inventory, device IDs and secrets, QR labels, fine types, staff accounts and settings. OFFICERs deploy clamps, confirm the physical lock, record the manual removal and return clamps to service. Both roles see the dashboard, payments, tamper alerts and driver assistance requests.
- **Driver portal** (`/pay`, `/receipt`): reached by scanning the QR code fixed to a clamp, or by entering the Clamp ID at `/pay`. The driver confirms the vehicle registration (plate), sees the fine, pays and downloads a receipt. A driver can also use **Seek for Help** to call an officer.
- **ESP32 clamp unit** (`firmware/ClampEase/`): LOCK, UNLOCK and ASSIST buttons, a vibration (tamper) sensor, LEDs, an LCD and an optional buzzer. It sends HMAC-signed events to `/api/device/event`.

**Removal is always manual.** There is no motor or actuator. Neither a payment nor any device event unlocks or releases a clamp. An officer removes it by hand and records the removal in the portal.

## 2. Problem Statement

Conventional wheel clamping relies on paper notices, manual record keeping and in-person payment. This causes several problems:

- Drivers must wait for an officer, or travel to an office, to settle a fine before the clamp is removed.
- Records of which clamp is on which vehicle, and whether the fine is paid, are scattered and hard to audit.
- A deployed clamp cannot be monitored, so tampering or forced removal is discovered late.
- Drivers have no simple way to ask for help at the clamp.

## 3. Project Objectives

1. Provide a central, role-based portal to record clamp deployments, vehicles, fines, payments and removals.
2. Let a driver open the fine for a specific clamp by scanning its QR code. Fine details appear only after the plate is matched.
3. Record payments that only a trusted server-side confirmation can mark as paid, and issue a verifiable receipt.
4. Monitor deployed clamps with an ESP32 unit that reports lock, unlock, vibration and assistance events securely.
5. Notify officers of tamper events and assistance requests through Telegram.
6. Keep every state change auditable, and keep physical removal an explicit officer action.

## 4. Key Features

Implemented in the current source:

| Area | Feature |
|---|---|
| Staff accounts | Email and password sign-in. In Supabase mode, roles come only from the trusted `app_metadata.role` claim. Invitation and password setup flow, self sign-up without any role, and ADMIN staff approval and revocation. |
| Dashboard | Clamp, payment and alert counts, device health (offline after 3 minutes without a heartbeat), recent activity and payments. |
| Inventory (ADMIN) | Register clamps, set Device IDs, issue or rotate device secrets, print or rotate the clamp QR label. |
| Fine types (ADMIN) | Create, edit and activate or deactivate fine types. The deployment amount always comes from the fine type. |
| Deployments (OFFICER) | Deploy a clamp with the fine type, registration, optional Parking No., brand, model and colour. The deployment date cannot be in the future. Deployments can be edited until payment. |
| Clamp lifecycle | Officer confirmation of the physical LOCK; payment moves the clamp to *Paid – awaiting removal*; officer records the removal (*Released*) and returns the clamp to service (*Available*). |
| Driver portal | Fixed QR per clamp or a Clamp ID fallback, plate verification with an escalating lockout, a fine page, payment, and a receipt page with PDF download and print. |
| Seek for Help | The driver requests an officer from the QR page or the verified fine page. Requests are rate limited and deduplicated, and appear under Alerts with a Telegram message. |
| Payments | Stripe Checkout (MYR, card or FPX) confirmed only by a signed webhook. In Local Demo Mode, a simulated **Demo Bank** is offered instead. |
| Device integration | HMAC-signed `BOOT`, `HEARTBEAT`, `LOCK`, `UNLOCK`, `TAMPER_VIBRATION` and `ASSIST` events, with timestamp and nonce replay protection. |
| Alerts | Tamper and unauthorised-unlock alerts, assistance requests, acknowledgement, and Telegram notifications that can be turned on or off in Settings. |
| Audit | Activity logs for staff, driver, payment and device actions. |

Planned but **not** implemented: NFC card access, LTE connectivity, tamper-wire (cut) detection, a separate Wake-Up button, and any motorised release.

## 5. System Architecture

```mermaid
flowchart LR
    subgraph Users
        D["Driver (phone browser)"]
        S["Admin / Officer (browser)"]
    end
    subgraph Device["ESP32 clamp unit"]
        E["ClampEase.ino<br/>buttons, ADXL345, LCD, LEDs"]
    end
    subgraph Vercel["Next.js 15 app on Vercel"]
        MW["middleware.ts<br/>protects /admin and /auth"]
        PAY["/pay and /receipt<br/>driver pages"]
        ADM["/admin<br/>staff portal"]
        API1["/api/device/event"]
        API2["/api/stripe/webhook"]
        API3["/api/pay/status"]
    end
    subgraph Data["Data layer (one mode per deployment)"]
        SB[("Hosted Supabase<br/>PostgreSQL + RLS + RPCs")]
        LS[("data/store.json<br/>Local Demo Mode only")]
    end
    ST["Stripe Checkout"]
    TG["Telegram Bot API"]

    D -->|"scan QR / enter Clamp ID"| PAY
    S --> MW --> ADM
    E -->|"HTTPS + HMAC-SHA256"| API1
    PAY -->|"Checkout Session"| ST
    ST -->|"signed webhook"| API2
    PAY --> API3
    PAY --> SB
    ADM --> SB
    API1 --> SB
    API2 --> SB
    PAY -.-> LS
    ADM -.-> LS
    API1 -->|"tamper, unlock, assist alerts"| TG
```

- `CLAMPEASE_AUTH_MODE` selects the data source: `local` (JSON file) or `supabase`. It is never guessed, and Supabase errors never fall back to local data.
- In Supabase mode, staff reads go through Row Level Security and every write goes through a reviewed RPC. The web app never uses the service-role key. The device and Stripe boundaries use the public anon key plus their own secret (device HMAC and `WEBHOOK_INGEST_SECRET`).
- Telegram messages are sent by the server, never by the device.

## 6. Technology Stack

| Area | Technology |
|---|---|
| Web framework | Next.js 15 (App Router, Server Actions), React 19, TypeScript 5 |
| Styling | CSS (`src/app/globals.css`, CSS modules) with Tailwind CSS 3 tooling |
| Validation | Zod |
| Database | PostgreSQL on Supabase (Auth, RLS, PL/pgSQL RPCs); pgTAP database tests |
| Supabase clients | `@supabase/ssr`, `@supabase/supabase-js` |
| Payments | Stripe Checkout (`stripe`), plus the local-only Demo Bank simulation |
| Documents and QR | `jspdf` (receipt PDF), `qrcode` (clamp QR labels) |
| Passwords (local mode) | `bcryptjs` |
| Notifications | Telegram Bot API, called from the server |
| Firmware | ESP32, Arduino framework (esp32 core 4.0.0), mbedTLS/PSA HMAC, FreeRTOS queue |
| Hosting | Vercel (Production `main`, Preview for other branches) |
| Source control | Git and GitHub |

## 7. Project Directory Structure

```text
ClampEase/
├── docs/
│   ├── STRIPE.md                        # Stripe Checkout and webhook setup
│   └── SUPABASE-RUNTIME-INTEGRATION.md  # Data modes, migrations, RPCs, staff provisioning
├── firmware/
│   ├── README.md                        # Wiring, flashing, event contract, Telegram format
│   └── ClampEase/
│       ├── ClampEase.ino                # ESP32 sketch
│       ├── root_ca.h                    # TLS trust anchors for clamp-ease.vercel.app
│       └── secrets.example.h            # Template; copy to secrets.h (gitignored)
├── public/
│   └── brand/                           # Official ClampEase logo (horizontal, stacked and emblem PNGs)
├── scripts/                             # Tests, simulators and admin tools (see below)
├── supabase/
│   ├── config.toml
│   ├── roles.sql                        # Local bootstrap for the hosted-only RLS trigger
│   ├── migrations/                      # Migrations 001–024
│   └── tests/                           # pgTAP suites and CONCURRENCY_PLAN.md
├── src/
│   ├── middleware.ts                    # Session refresh and protection for /admin and /auth
│   ├── app/
│   │   ├── page.tsx                     # Public homepage
│   │   ├── BrandLogo.tsx                # Logo component used in every page header
│   │   ├── icon.png, apple-icon.png     # Browser and Apple touch icons (with favicon.ico)
│   │   ├── opengraph-image.png          # Link-preview image
│   │   ├── admin/                       # Staff portal (login, dashboard, clamps, management, …)
│   │   ├── auth/                        # Invitation, password setup, sign-up callback
│   │   ├── pay/                         # Driver portal (QR, plate check, session, Demo Bank)
│   │   ├── receipt/                     # Receipt page and PDF
│   │   └── api/                         # device/event, stripe/webhook, pay/status
│   └── lib/
│       ├── actions/                     # Server Actions (auth, clamps, driver, operations, …)
│       ├── db/                          # Local Demo Mode store, seed data and business rules
│       ├── supabase/                    # Supabase clients, RPC wrapper, staff access checks
│       ├── payments.ts                  # Stripe, simulated payment and Demo Bank gates
│       ├── demo-bank.ts                 # Demo Bank list of the 14 FPX bank names
│       ├── device.ts                    # Device event verification
│       ├── telegram.ts                  # Telegram message builder and sender
│       └── queries.ts                   # Read model for the portal
├── .env.example                         # Environment variable template (no real values)
├── next.config.ts
└── package.json
```

`scripts/` contents:

| Script | Purpose |
|---|---|
| `test-uat-fixes.mjs`, `test-device-events.mjs`, `test-telegram-message.mjs`, `test-app-url.mjs` | Offline application tests (run through `npm run test:*`) |
| `simulate-device.mjs` | Sends HMAC-signed device events, like the firmware |
| `stripe-fake-events.mjs` | Sends signed fake Stripe webhook events for local testing |
| `fake-telegram.mjs` | Local fake Telegram Bot API that prints messages |
| `provision-staff.mjs` | Grants or revokes a staff role (trusted machine, service-role key in that shell only) |
| `set-payment-ingest-secret.mjs` | Stores the hash of `WEBHOOK_INGEST_SECRET` in the database |
| `firmware-root-ca.mjs` | Regenerates `firmware/ClampEase/root_ca.h` |
| `dev-lan.mjs` | Runs the dev server so a phone on the same Wi-Fi can open it (`npm run dev:lan`) |

## 8. Installation and Setup

Requirements: **Node.js 18.18 or newer** with npm, and Git. The GitHub repository is private, so cloning needs a GitHub account that has been given access. Docker Desktop is needed only for the pgTAP database tests, and the Arduino IDE only for the firmware.

```powershell
git clone https://github.com/Huix-bit/ClampEase.git
cd ClampEase
npm install
Copy-Item .env.example .env.local
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Put the generated value in `AUTH_SECRET` in `.env.local`. `.env.local` is ignored by Git; never commit it. The variables (all documented in `.env.example`) are:

| Variable | Required | Purpose |
|---|---|---|
| `AUTH_SECRET` | Always | Signs session cookies and encrypts QR, session and receipt tokens (16+ characters; 32 random bytes recommended) |
| `CLAMPEASE_AUTH_MODE` | Always | `local` or `supabase` |
| `NEXT_PUBLIC_APP_URL` | Recommended | Public base URL used in QR codes, Stripe redirects and auth emails |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase mode | Project URL and **publishable** key only (`NEXT_PUBLIC_SUPABASE_ANON_KEY` is a legacy fallback) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `WEBHOOK_INGEST_SECRET` | Optional | Online payments (see [docs/STRIPE.md](docs/STRIPE.md)) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional | Server-side Telegram alerts |
| `SUPABASE_SERVICE_ROLE_KEY` | Admin scripts only | Never on Vercel and never in a `NEXT_PUBLIC_` variable |

Run the app:

```powershell
npm run dev          # http://localhost:3000
npm run dev:lan      # same, reachable from a phone on the same Wi-Fi
npm run build        # production build
npm run start        # serve the production build
```

## 9. Local Demo Mode

Local Demo Mode needs no Supabase project, Stripe account or Telegram bot, and no data leaves the computer.

1. Complete [Installation and Setup](#8-installation-and-setup). Leave the Supabase, Stripe and Telegram values empty.
2. Start in local mode. In PowerShell: `$env:CLAMPEASE_AUTH_MODE="local"; npm run dev`. The process variable takes precedence over `.env.local`.
3. On first start the app creates `data/store.json` with seeded demo records and prints the demo staff emails, the demo password and a driver link in the terminal. The `data/` folder is ignored by Git.
4. **Settings** shows "Data connection: Local demo database".

Demo staff accounts (the password is printed at first start and defined in `src/lib/db/seed.ts`):

| Role | Email |
|---|---|
| Admin | `admin123@gmail.com` |
| Officer | `daniel.wong@clampease.test` |
| Officer | `nurul.izzati@clampease.test` |

To reset the demo data, stop the server and remove or rename `data/store.json`. This discards local changes. The JSON store is for single-instance demonstrations only, not for production or multiple server instances.

## 10. Hosted Supabase Setup

1. Create a Supabase project (or use the approved one) and link the CLI from the project folder: `npx supabase login`, then `npx supabase link --project-ref <ref>`.
2. Apply the migrations in order with the normal migration tracking: `npx supabase db push`. Check the result with `npx supabase migration list`. Never edit an applied migration; add a new one instead.
3. Configure **Authentication → URL Configuration** (Site URL and the `/auth/confirm`, `/auth/set-password` and `/auth/callback` redirect URLs) and the invite and reset email templates, as described in [docs/SUPABASE-RUNTIME-INTEGRATION.md](docs/SUPABASE-RUNTIME-INTEGRATION.md).
4. Provision staff in this order: invite the user, let them accept and set a password, then grant the role from a trusted machine with `node scripts/provision-staff.mjs grant <email> <ADMIN|OFFICER> ["Full name"]`. Self sign-up at `/admin/signup` creates an account with **no** role; only `provision-staff.mjs` grants one.
5. Set `CLAMPEASE_AUTH_MODE=supabase`, `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `.env.local` (or on Vercel).
6. For Stripe, store the ingest secret hash once with `scripts/set-payment-ingest-secret.mjs` ([docs/STRIPE.md](docs/STRIPE.md)).

The Production project currently has migrations **001–024 applied**. This was checked read-only with `supabase migration list` on 23 December 2026: all 24 local migrations matched the remote history. A workflow whose RPC is missing fails closed with a "Migration NNN has not been applied" message.

## 11. User Roles and Permissions

| Capability | ADMIN | OFFICER | Driver (no account) |
|---|:---:|:---:|:---:|
| Dashboard, clamp overview, clamp details | ✓ | ✓ | – |
| Payments list | ✓ | ✓ | – |
| Alerts and assistance requests (acknowledge) | ✓ | ✓ | – |
| Clamp inventory, Device ID, device secret, QR label and rotation | ✓ | – | – |
| Fine types | ✓ | – | – |
| Users / staff approval and revocation, activity logs | ✓ | – | – |
| System settings (Telegram switch) | ✓ | – | – |
| Own account (name, password) | ✓ | ✓ | – |
| Deploy clamp, edit deployment, confirm physical LOCK | – | ✓ | – |
| Record physical removal, return clamp to service | – | ✓ | – |
| Verify plate, view own fine, pay, receipt, Seek for Help | – | – | ✓ |

ADMIN-only pages return **404** for an OFFICER. A local check of the current build on 23 December 2026 confirmed that an Officer gets 404 for `/admin/clamps/inventory`, `/admin/management/staff`, `/admin/management/fine-types` and `/admin/management/activity`. The same rules are enforced again in the database: RLS policies and RPC role checks (`assert_staff`), with OFFICER-only deployment, lock and removal RPCs. `/admin/*` routes redirect to `/admin/login` without a valid staff session.

## 12. QR Code and Driver Verification

- Each clamp has **one fixed QR code** (Migration 017), printed from **Clamps → Inventory → QR**. It encodes `https://<app>/pay/<token>`. The token is random. The database stores only its SHA-256 hash and an AES-256-GCM ciphertext (key derived from `AUTH_SECRET`). An ADMIN can rotate the QR, which invalidates the old label.
- The QR only identifies the clamp. The driver must enter the vehicle registration, and fine details are shown only if it matches the clamp's **current deployment**. Drivers without a QR can enter the Clamp ID and plate at `/pay`.
- Failed plate attempts are limited per client, with an escalating lockout: 15 minutes doubling up to 24 hours locally, and a rolling window and lockout in the database (Migrations 007 and 017). A plate-verified driver session lasts 20 minutes.
- Public URLs are built by `appUrl()` in `src/lib/format.ts`: `NEXT_PUBLIC_APP_URL` if set, and on Vercel the deployment's own domain. A localhost or LAN value is ignored on Vercel.

## 13. Fine Management

- ADMINs maintain **fine types** (code, description, amount in RM, active flag). Inactive types are kept, so historical deployments stay linked. For example, Migration 020 deactivated the `NO-COUPON` sample type.
- When an OFFICER deploys a clamp, the fine description and amount are copied from the selected fine type; the officer cannot type an amount.
- Each deployment creates a payment with a reference such as `PAY-2026-0001` and a **14-day** payment deadline. An unpaid payment past its deadline becomes `EXPIRED`.
- Payment statuses are `PENDING`, `FAILED`, `PAID` and `EXPIRED`. A deployment can be edited only while its payment is `PENDING` or `FAILED`.

## 14. Mock Bank Payment and Receipt Workflow

There are two payment paths, and they must not be confused:

| | Demo Bank (simulation) | Stripe Checkout (real provider) |
|---|---|---|
| Where | Local Demo Mode only (`CLAMPEASE_AUTH_MODE=local`) and never on Vercel Production (`/pay/demo-bank` returns 404 there) | Supabase or local mode when `STRIPE_SECRET_KEY` (and in Supabase mode `WEBHOOK_INGEST_SECRET`) is set |
| Money | None. Marked **SIMULATION – NO REAL MONEY** | Real card or FPX payment through Stripe (test mode with `sk_test_` keys) |
| Marked paid by | Local business logic in `src/lib/db/logic.ts` | Only the signed Stripe webhook, after the amount (sen), currency (`myr`) and reference match (Migration 019) |
| Bank list | 14 Malaysian FPX bank **names** as plain text, with no logos and no bank credentials collected | Stripe's own hosted page |

Demo Bank flow (local demo):

1. After plate verification, the driver enters payer details (name, phone and optional email) and picks one of the 14 banks.
2. **Continue to bank** opens `/pay/demo-bank?bank=<n>`. The page shows the **SIMULATION – NO REAL MONEY** banner, the chosen bank's name with a text badge (no bank logo), the payee, the payment reference, the Clamp ID, the amount and the payer details. It never asks for a bank username, password, OTP or card details. An invalid or missing bank number returns the driver to the fine page.
3. **Approve payment** marks the payment `PAID`, issues a receipt and moves the clamp to *Paid – awaiting removal*. The clamp is never released by a payment.
4. **Decline payment** records a failed attempt and returns to the fine page with "Payment not charged". The payer details and chosen bank are kept so the driver can try again.
5. **Cancel and return to ClampEase** returns to the fine page with "Payment cancelled" and changes nothing.
6. Duplicate payments are prevented. The buttons lock while the server settles the payment, and a repeated click, a refresh or a resubmitted page shows the existing confirmation instead of paying again ("This fine has already been paid."). In Supabase mode, the database also refuses simulated settlement.

Receipt: after a successful payment the driver gets a receipt link (`/receipt/<token>`, token stored hashed and encrypted). The page shows the receipt number, reference, clamp, amount and payment time, and offers **Download PDF** (generated in the browser with jsPDF) and **Print**. The receipt states that payment does **not** release the clamp.

## 15. Clamp Deployment, Lock and Release

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE: ADMIN registers clamp
    AVAILABLE --> AVAILABLE: OFFICER deploys (fine + vehicle recorded)
    AVAILABLE --> LOCKED: OFFICER confirms physical LOCK
    LOCKED --> PAID_AWAITING_REMOVAL: payment confirmed
    PAID_AWAITING_REMOVAL --> RELEASED: OFFICER records manual removal
    RELEASED --> AVAILABLE: OFFICER returns clamp to service
```

- Deployment records the vehicle and fine but leaves the clamp `AVAILABLE` until the officer confirms the physical lock.
- A device `LOCK` event is stored only as a **device confirmation**; it never changes the clamp status.
- Payment moves a clamp from `LOCKED` to `PAID_AWAITING_REMOVAL` only.
- Removal (`RELEASED`) is OFFICER-only in the app and at the database boundary, and sends no hardware command. Returning to service revokes old driver sessions, so the previous vehicle is never shown again (Migrations 008 and 023).

## 16. ESP32 Hardware and Firmware Architecture

Hardware used by the current sketch (wiring in [firmware/README.md](firmware/README.md)):

| Part | Pin / bus |
|---|---|
| LOCK button | GPIO 27 |
| UNLOCK button | GPIO 13 |
| ASSIST button (hold 3 s) | GPIO 32 |
| Green / red LED | GPIO 25 / GPIO 26 |
| Active buzzer (disabled by default, `CLAMPEASE_ENABLE_BUZZER 0`) | GPIO 14 |
| 16×2 I2C LCD (PCF8574, 0x27) and ADXL345 accelerometer (0x53) | I2C SDA 21 / SCL 22 |

Firmware behaviour (`firmware/ClampEase/ClampEase.ino`):

- Starts **UNLOCKED** (green LED; the LCD shows the status). LOCK switches to the red LED and arms vibration monitoring after 2 seconds; UNLOCK switches back.
- While locked, the ADXL345 is sampled every 10 ms. A deviation above **2.0 m/s²** triggers a local alarm and a `TAMPER_VIBRATION` event.
- A separate FreeRTOS network task handles Wi-Fi with auto-reconnect and periodic retry, NTP time (`pool.ntp.org`, `time.google.com`), a **60-second heartbeat** and a `BOOT` event.
- Events go into a 16-entry queue (the oldest is dropped when full). They are sent over HTTPS with certificate validation (`setCACert` with the trust anchors in `root_ca.h`) and retried with back-off on network or 5xx errors. Rejected 4xx events are dropped and logged.
- HMAC uses the PSA API on ESP32 core 4.x (mbedTLS 4), with a `mbedtls_md_hmac` branch for 3.x cores.

Verification status:

- **Compilation:** verified with `arduino-cli compile --fqbn esp32:esp32:esp32` on esp32 core 4.0.0 (23 December 2026). The sketch uses about 86% of program storage.
- **Physical hardware:** **not verified** in this repository. Device behaviour has been tested with `scripts/simulate-device.mjs` and `npm run test:device`, which are simulations.

Setup: copy `secrets.example.h` to `secrets.h` and fill in `WIFI_SSID`, `WIFI_PASSWORD`, `DEVICE_ID`, `DEVICE_SECRET` and `API_URL`. `secrets.h` is gitignored and must never be committed. Select **ESP32 Dev Module** and upload from the Arduino IDE.

## 17. Device Authentication and HMAC Security

Endpoint: `POST /api/device/event` with a JSON body `{device_id, event, ts, nonce, data}` and header `X-Signature`.

- `X-Signature` is the lowercase hex **HMAC-SHA256** of the exact body bytes, keyed with the device's 64-character secret.
- Each clamp's secret is issued (shown once) or rotated by an ADMIN in the portal. The database stores it encrypted (`pgp_sym_encrypt` in a private schema) and verifies the HMAC inside `ingest_device_event` (Migration 018).
- `ts` must be within **300 seconds** of server time. `nonce` (8–64 characters) is remembered for 10 minutes, and a reused nonce returns `409 REPLAY`.
- An unknown device and a bad signature both return `401 UNAUTHORIZED`, so device IDs cannot be probed. Bodies over 4 KB are rejected.
- Device events can raise alerts, but they never mark a payment paid and never release or return a clamp.

The full event contract and response codes are in [firmware/README.md](firmware/README.md).

## 18. Telegram Integration

- After an accepted `TAMPER_VIBRATION`, unauthorised `UNLOCK` or `ASSIST` event (and after a driver's Seek for Help), the **server** sends a plain-text Telegram message.
- Messages include the Clamp ID and status, plus the Parking No., plate, brand, model, colour and fine from the clamp's **current** deployment. A missing value is shown as `Not provided`.
- Messages are sent at most once per 60 seconds per device for tamper and assist events.
- Sending requires `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` on the server and **Settings → Telegram notifications** turned on. The event is recorded either way. The bot token is never placed on the ESP32.
- For local testing, `node scripts/fake-telegram.mjs --port 8081` together with `TELEGRAM_API_BASE=http://127.0.0.1:8081` prints the messages instead of sending them. `TELEGRAM_API_BASE` is ignored on Vercel Production.

## 19. Database Schema and Migrations

Core tables (Migration 001 and later): `profiles`, `clamps`, `vehicle_records`, `payments`, `tamper_alerts`, `activity_logs`, `system_settings`, `fine_types` (016) and `assistance_requests` (018). Private data such as device credentials and attempt limits sits in the `clampease_private` schema.

| # | Migration | Summary |
|---|---|---|
| 001–002 | `initial_schema`, `enable_rls` | Tables, status-transition guards, Row Level Security |
| 003–004 | `driver_session_rpc`, `clamp_transition_rpcs` | Driver verification, receipts, lock and removal RPCs |
| 005–006 | `trusted_staff_provisioning`, `payment_column_hardening` | Roles from `app_metadata.role` only; column-level payment grants |
| 007–008 | `driver_verification_abuse`, `clamp_redeployment` | Attempt lockout; return to service revokes old sessions |
| 009–010 | `function_privilege_audit`, `default_privilege_hardening` | Revoke default EXECUTE and default privileges |
| 011–012 | `rls_application_workflows`, `fix_pg_catalog_coalesce` | Transactional staff and driver RPCs; function fix |
| 013–015 | `admin_system_settings_rpc`, `admin_staff_approval`, `staff_self_profile` | Settings, staff approval, own profile |
| 016–017 | `fine_types_and_officer_deployments`, `fixed_clamp_qr` | Fine types, inventory, OFFICER deployments, fixed QR |
| 018–019 | `device_integration`, `stripe_payments` | Device secrets and signed events; Stripe; simulated settlement blocked |
| 020–021 | `retire_no_coupon_fine_type`, `vehicle_context_for_telegram` | Fine type retired; Parking No., brand, model, colour |
| 022–023 | `revoke_client_sequence_defaults`, `current_deployment_excludes_released` | Sequence privileges; released clamps have no current deployment |
| 024 | `future_dates_parking_no_driver_assistance` | No future deployment dates; Parking No. for the verified driver; Seek for Help RPC |

Files are in `supabase/migrations/` (`20261112000100_…` to `20261223002400_…`). Per-migration and per-RPC details are in [docs/SUPABASE-RUNTIME-INTEGRATION.md](docs/SUPABASE-RUNTIME-INTEGRATION.md). Every new database function must revoke EXECUTE from `PUBLIC`, `anon` and `authenticated`, then grant only reviewed roles.

## 20. Testing Instructions

Static checks and build:

```powershell
npm run typecheck
npm run lint
npm run build
```

Application tests (offline, stubbed network, they never touch `data/store.json`):

```powershell
npm run test:uat       # deployment dates, receipts, Parking No., Seek for Help, Demo Bank and UAT fixes
npm run test:device    # signed device events through the local business logic
npm run test:telegram  # Telegram message format and send rules
npm run test:app-url   # public URL selection (no localhost or LAN on Vercel)
```

Results on 23 December 2026 for `main` (after pull requests #2 and #3 were merged): test:uat 42/42, test:device 14/14, test:telegram 11/11 and test:app-url 6/6. `npm run typecheck`, `npm run lint` and `npm run build` also pass.

Database tests (pgTAP, **disposable local database only**): start Docker Desktop, then run:

```powershell
npx supabase start       # or: npx supabase db reset
npx supabase test db
```

Never run them with `--linked` or against a shared or Production project; they create fixtures and DDL. The last recorded run (11 December 2026, migrations 001–022) passed 582/582 assertions.

Simulators: `scripts/simulate-device.mjs` (device events) and `scripts/stripe-fake-events.mjs` (Stripe webhooks). There is no automated browser end-to-end suite in the repository.

## 21. GitHub and Vercel Deployment

- Repository: <https://github.com/Huix-bit/ClampEase> (private; visible to collaborators only). `main` is the Production branch; feature and testing branches are merged through pull requests.
- Vercel builds every push. Pushes to `main` deploy to **Production** (<https://clamp-ease.vercel.app>), and other branches get **Preview** deployments. To see which commit Production is running, check the Vercel status on the latest `main` commit on GitHub.
- Set environment variables in the Vercel project, not in the repository. Production uses `CLAMPEASE_AUTH_MODE=supabase` with the publishable key; `SUPABASE_SERVICE_ROLE_KEY` must not be set on Vercel.
- Apply and verify database migrations **before** deploying app code that depends on them. Preview deployments share the same Supabase project as Production unless configured otherwise, so treat Preview data as live.

## 22. Security Considerations

- **Secrets:** `.env.local`, `firmware/**/secrets.h`, `data/` and database dumps are gitignored. Never commit keys, tokens, passwords, device secrets or connection strings. Rotate any secret that has been shared.
- **Least privilege:** the browser and Vercel use only the publishable key; the service-role key is used only by admin scripts on a trusted machine.
- **Authorisation in two layers:** server-side role checks in the app, plus RLS and role-checked SECURITY DEFINER RPCs with a fixed `search_path` in the database.
- **Payments:** a browser redirect never marks a payment paid. Only the signed Stripe webhook with matching amount and currency does. Simulated settlement is blocked by a database trigger in Supabase mode.
- **Tokens at rest:** QR, driver session and receipt tokens are stored as SHA-256 hashes with AES-256-GCM ciphertext.
- **Driver privacy:** fine and vehicle details are shown only after the plate matches the current deployment, and payer details are excluded from staff list queries.
- **Devices:** HMAC signatures, a timestamp window and nonce replay protection; certificate-validated HTTPS; no Telegram or database credentials on the device.
- **Cookies:** HttpOnly session cookies, `Secure` in production; one-time invitation links are consumed only by an explicit POST.

## 23. Known Limitations

- **Hardware:** the firmware is compile-verified only; it has not been verified end-to-end on the physical clamp. NFC, LTE, tamper-wire detection and a Wake-Up button are not implemented. There is no motorised release.
- **Payments:** the Demo Bank is a simulation for Local Demo Mode only. This repository does not document a verified live Stripe configuration on Production; live payments would need a Malaysian Stripe account, FPX enabled and a security review.
- **Rate limits:** the sign-in, sign-up and driver attempt counters in `src/lib/rate-limit.ts` are per server instance. The database lockout (Migration 017) is the main control for driver attempts.
- **Local Demo Mode** uses a single JSON file; it is not suitable for multiple instances or real data.
- **Staff email:** Supabase's built-in email service only delivers to project members; real staff sign-up needs custom SMTP.
- **Testing:** there is no automated browser end-to-end suite, and `supabase/tests/CONCURRENCY_PLAN.md` predates Migrations 016 and 019.
- **Scope:** ClampEase is an academic prototype, not a certified enforcement or payment system. Real-world use would need engineering validation, a security review, operational approval and compliance checks.

## 24. Project Contributors

**Course:** BERU 3803 – Integrated Design Project, Universiti Teknikal Malaysia Melaka (UTeM), Semester 1, 2026/2027, Group IDP32.

1. ADRIAN SUFIAN BIN AZZARUDDIN
2. MUHAMMAD UMAIR BIN MOHAMMAD SARDI
3. MUHAMMAD AFIQ BIN MOHD SHAH
4. MUHAMMAD HAZIM BIN ADENAN

---

*ClampEase is an academic prototype developed for educational and demonstration purposes. Update this README whenever the implementation, deployment or test results change.*
