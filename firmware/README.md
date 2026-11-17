# ClampEase ESP32 firmware

`ClampEase/ClampEase.ino` runs the clamp locally (buttons, vibration alarm, buzzer, LEDs, LCD) and reports
signed events to the ClampEase server. Everything local keeps working without Wi-Fi; events wait in a queue
and are sent when the connection returns.

## Wiring

| Part | ESP32 pin | Notes |
|---|---|---|
| LOCK button (blue) | GPIO 27 | to 3V3, internal pull-down |
| UNLOCK button (red) | GPIO 13 | to 3V3, internal pull-down |
| ASSIST button | GPIO 32 | to 3V3, internal pull-down; hold 3 s |
| Buzzer | GPIO 14 | active buzzer |
| Green LED | GPIO 25 | with series resistor |
| Red LED | GPIO 26 | with series resistor |
| I2C SDA / SCL | GPIO 21 / 22 | shared by LCD and ADXL345 |
| LCD 16x2 (PCF8574) | I2C 0x27 | |
| ADXL345 | I2C 0x53 | range ±16 g, threshold 2.0 m/s² deviation |

## Set up and flash

1. Arduino IDE: install the **esp32** board package (Espressif) and the libraries **LiquidCrystal I2C**,
   **Adafruit ADXL345**, **Adafruit Unified Sensor** and **Adafruit BusIO**. Wi-Fi, HTTPS, HMAC (mbedTLS)
   and NTP come with the ESP32 core.
2. In the admin portal: **Clamps → Inventory**, set the clamp's **Device ID**, then **Device → Issue secret**.
   The secret is shown once.
3. Copy `ClampEase/secrets.example.h` to `ClampEase/secrets.h` and fill in `WIFI_SSID`, `WIFI_PASSWORD`,
   `DEVICE_ID` and `DEVICE_SECRET`. `secrets.h` is gitignored; never commit it. If a secret leaks, rotate it
   in the portal and reflash.
4. Board **ESP32 Dev Module**, upload, open Serial Monitor at 9600 baud.

The Telegram bot token and chat ID are **not** on the device: the server sends Telegram messages
(`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` on Vercel).

`root_ca.h` holds the trust anchors (GTS Root R1, ISRG Root X1) used to verify
`clamp-ease.vercel.app`; regenerate it with `node scripts/firmware-root-ca.mjs`.

## Event contract

`POST https://clamp-ease.vercel.app/api/device/event`

```json
{"device_id":"ESP32-DEMO-01","event":"HEARTBEAT","ts":1763450000,"nonce":"9f2c1a0b7d3e4f5a6b7c8d9e","data":{"rssi":-61,"uptime":3600}}
```

Header `X-Signature`: lowercase hex **HMAC-SHA256(DEVICE_SECRET, raw body bytes)**. The key is the 64-character
secret string itself (ASCII). Sign the exact bytes you send; any change breaks the signature.

| Field | Rule |
|---|---|
| `device_id` | the clamp's Device ID in the portal |
| `ts` | Unix seconds (NTP). Rejected if more than 300 s from server time |
| `nonce` | 8–64 chars `[A-Za-z0-9_-]`, never reused (kept 10 min) |
| `data` | JSON object, ≤ 4 KB body overall |

| Event | Firmware sends it when | Server does |
|---|---|---|
| `BOOT` | after power-up, once connected | sets last seen and boot time, logs it |
| `HEARTBEAT` | every 60 s (`rssi`, `uptime`) | sets last seen; dashboard shows **Offline** after 3 min of silence |
| `LOCK` | LOCK button | records device-confirmed lock on the current deployment. Officer LOCK confirmation is still required |
| `UNLOCK` | UNLOCK button | if the clamp is not *Paid, awaiting removal*: **Unauthorised unlock** alert + Telegram. Never releases the clamp |
| `TAMPER_VIBRATION` | vibration alarm (`deviation`) | tamper alert + Telegram, at most one per 60 s per device |
| `ASSIST` | ASSIST held 3 s | assistance request under **Alerts** + Telegram, at most one per 60 s |

Responses: `200 {"status":"ACCEPTED"}` or `{"status":"DEDUPED"}`; `401 UNAUTHORIZED` (unknown device or bad
signature, deliberately the same), `401 STALE` (clock), `409 REPLAY`, `400 INVALID`, `413` (too large),
`503` (server/database unavailable; the firmware retries with back-off up to 60 s). On any 4xx the firmware
drops that event and logs why, because resending it would fail the same way.

## Simulating the device

With the secret in an environment variable (keeps it out of shell history):

```bash
# PowerShell: $env:DEVICE_SECRET = "<64 hex>"    bash: export DEVICE_SECRET=<64 hex>
node scripts/simulate-device.mjs --url https://clamp-ease.vercel.app/api/device/event --device ESP32-DEMO-01 BOOT
node scripts/simulate-device.mjs --device ESP32-DEMO-01 HEARTBEAT          # default URL: http://localhost:3000
node scripts/simulate-device.mjs --device ESP32-DEMO-01 LOCK
node scripts/simulate-device.mjs --device ESP32-DEMO-01 TAMPER_VIBRATION
node scripts/simulate-device.mjs --device ESP32-DEMO-01 UNLOCK
node scripts/simulate-device.mjs --device ESP32-DEMO-01 ASSIST
node scripts/simulate-device.mjs --device ESP32-DEMO-01 all                # every event in order

# Negative checks
node scripts/simulate-device.mjs --device ESP32-DEMO-01 --bad-signature HEARTBEAT   # 401
node scripts/simulate-device.mjs --device ESP32-DEMO-01 --ts-offset -400 HEARTBEAT  # 401 STALE
node scripts/simulate-device.mjs --device ESP32-DEMO-01 --nonce fixednonce1 HEARTBEAT HEARTBEAT  # 2nd is 409
```

The same request with curl (bash, OpenSSL):

```bash
BODY="{\"device_id\":\"ESP32-DEMO-01\",\"event\":\"HEARTBEAT\",\"ts\":$(date +%s),\"nonce\":\"$(openssl rand -hex 12)\",\"data\":{\"rssi\":-60,\"uptime\":120}}"
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$DEVICE_SECRET" | sed 's/^.* //')
curl -sS -X POST http://localhost:3000/api/device/event -H 'Content-Type: application/json' -H "X-Signature: $SIG" --data-binary "$BODY"
```
