# ClampEase – Smart Wheel Clamp Management System

ClampEase is a university Integrated Design Project that aims to improve the management and monitoring of vehicle wheel clamps. The proposed system combines an ESP32-based monitoring unit, an online management portal, QR-code access for drivers, payment-status recording, and Telegram notifications for tamper events.

> **Project status:** Under development. This repository is being prepared for the ClampEase prototype. Features described as planned or proposed are not yet confirmed as fully implemented.

## Project Overview

Traditional wheel-clamp processes can involve manual record keeping and limited ways to monitor a clamp after deployment. ClampEase is intended to provide officers with a centralised way to record clamp and vehicle details, monitor tampering, and verify fine-payment status.

The project has two main user interfaces:

- **Officer/Admin Portal** – for authorised officers to register clamp deployments, enter vehicle and fine details, review payment status, view tamper alerts, and confirm that a clamp can be manually removed.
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
- LOCK, UNLOCK, and Wake-Up push buttons.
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
3. **Backend services:** Stores clamp, vehicle, payment, and alert records; verifies payment status; and handles authorised notifications.

Sensitive credentials must be stored in the appropriate server-side environment or device configuration. Do not commit API keys, service-role keys, bot tokens, passwords, or private payment credentials to this repository.

## Development Status

This project is under active development. The following checklist is used to track implementation:

- [ ] Confirm the final hardware component list with the supervisor.
- [ ] Confirm the NFC reader and LTE connectivity arrangement.
- [ ] Test ESP32 power-up and basic GPIO operation.
- [ ] Test LOCK, UNLOCK, and Wake-Up button inputs.
- [ ] Test vibration-sensor detection.
- [ ] Test tamper-wire open-circuit detection.
- [ ] Test buzzer and LED outputs.
- [ ] Confirm whether a 16×2 I2C LCD is required.
- [ ] Design and implement the database schema and access policies.
- [ ] Build the admin portal.
- [ ] Build the driver QR/payment page.
- [ ] Implement payment verification and receipt generation.
- [ ] Implement Telegram tamper notifications.
- [ ] Integrate the ESP32 with the backend.
- [ ] Perform end-to-end testing of the complete workflow.

A checked item should only be marked complete after it has been implemented and tested.

## Repository Structure

The repository structure will be updated as the application and firmware are added. A possible organisation is:

```text
ClampEase/
├── README.md
├── web/                 # Web application
├── firmware/            # ESP32 firmware
├── supabase/            # Database migrations and backend functions
├── docs/                # Diagrams, technical notes, and project documents
└── .gitignore
```

## Setup

Setup instructions will be added once the initial application and firmware structure is committed.

When the web application is available, its setup section should document:

1. Required software and runtime versions.
2. Installation commands.
3. Required environment variables (using placeholder names only).
4. Supabase project configuration and database migrations.
5. Local development commands.
6. Deployment instructions.

Never place real secrets in the README. Provide an `.env.example` file containing variable names and non-sensitive example values instead.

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

*This README describes the current project direction. Update it whenever the confirmed design, implementation, or testing results change.*
