// Copy this file to secrets.h (same folder) and fill in real values.
// secrets.h is gitignored; never commit it.
#pragma once

// Wi-Fi network the clamp joins.
#define WIFI_SSID     "your-wifi-network-name"
#define WIFI_PASSWORD "your-wifi-password"

// From the admin portal: Clamps > Inventory > Device (shown once when issued).
#define DEVICE_ID     "CLAMP-001"
#define DEVICE_SECRET "paste-the-64-hex-character-secret-here"

// Event endpoint. Keep HTTPS; the firmware verifies the server certificate.
#define API_URL       "https://clamp-ease.vercel.app/api/device/event"

// Telegram is sent by the server (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID on Vercel).
// The bot token and chat id must NOT be stored on the device.
