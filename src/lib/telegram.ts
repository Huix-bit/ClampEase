import "server-only";
import { formatDateTime, formatRM } from "@/lib/format";
import type { DeviceNotification } from "@/lib/types";

const TITLES: Record<DeviceNotification["kind"], string> = {
  VIBRATION_DETECTED: "ClampEase TAMPER alert: vibration detected",
  UNAUTHORISED_UNLOCK: "ClampEase ALERT: unauthorised unlock",
  ASSIST: "ClampEase: driver requested assistance",
};

/** One message per alert-worthy device event, with the current deployment details. */
export function deviceNotificationText(input: DeviceNotification) {
  const deployment = input.deployment;
  return [
    TITLES[input.kind],
    `Clamp: ${input.clampCode} (${input.clampStatus.replaceAll("_", " ")})`,
    deployment ? `Vehicle: ${deployment.plate} · ${deployment.vehicleDetails || "no details"}` : "Vehicle: no active deployment",
    deployment ? `Fine: ${deployment.fineDescription} · ${formatRM(deployment.fineAmount)}` : null,
    `Time: ${formatDateTime(input.occurredAt)}`,
    input.kind === "ASSIST" ? "Contact the driver at the clamp." : "Check the clamp on site. The device never releases a clamp.",
  ].filter(Boolean).join("\n");
}

/**
 * Sends a device notification to Telegram from the server. Needs the server env
 * vars TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID; the on/off switch comes from the
 * database setting returned with the event (Settings > Telegram notifications).
 */
export async function sendDeviceTelegram(input: DeviceNotification) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!input.telegramEnabled) return { notified: false, error: "Telegram notifications are turned off in Settings." };
  if (!token || !chatId) return { notified: false, error: "Telegram is not configured on the server." };

  const base = (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/$/, "");
  try {
    const response = await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: deviceNotificationText(input) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { notified: false, error: `Telegram request failed (${response.status}).` };
    return { notified: true, error: null as string | null };
  } catch {
    return { notified: false, error: "Telegram could not be reached." };
  }
}
