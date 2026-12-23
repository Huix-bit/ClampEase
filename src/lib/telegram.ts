import "server-only";
import { formatDateTime, formatRM } from "@/lib/format";
import type { DeviceNotification } from "@/lib/types";

const TITLES: Record<DeviceNotification["kind"], string> = {
  VIBRATION_DETECTED: "🚨 WARNING! VANDALISM / VIBRATION DETECTED",
  UNAUTHORISED_UNLOCK: "ClampEase ALERT: unauthorised unlock",
  ASSIST: "ClampEase: driver requested assistance",
};

/** Rule under the title of every device notification. */
const SEPARATOR = "━".repeat(15);

type Deployment = NonNullable<DeviceNotification["deployment"]>;

const NOT_PROVIDED = "Not provided";
const shown = (value: string | null | undefined) => (typeof value === "string" && value.trim()) || NOT_PROVIDED;
const TELEGRAM_API = "https://api.telegram.org";

/**
 * All five vehicle lines, always, from the current deployment (or "Not provided"
 * when there is none). Deployments recorded before Migration 021 have no brand,
 * model or colour: their free-text vehicle_details is added as an extra line.
 */
function vehicleLines(deployment: Deployment | null) {
  const structured = [deployment?.vehicleBrand, deployment?.vehicleModel, deployment?.vehicleColour].some((value) => shown(value) !== NOT_PROVIDED);
  const legacyDetails = deployment && !structured ? shown(deployment.vehicleDetails) : NOT_PROVIDED;
  return [
    `🅿️ Parking No.: ${shown(deployment?.parkingNo)}`,
    `🔢 Vehicle Plate: ${shown(deployment?.plate)}`,
    `🚗 Car Brand: ${shown(deployment?.vehicleBrand)}`,
    `🚘 Car Model: ${shown(deployment?.vehicleModel)}`,
    `🎨 Vehicle Colour: ${shown(deployment?.vehicleColour)}`,
    ...(legacyDetails !== NOT_PROVIDED ? [`Vehicle details: ${legacyDetails}`] : []),
  ];
}

/**
 * Telegram Bot API base URL. TELEGRAM_API_BASE (a local fake server for tests) is
 * ignored on Vercel Production, so the bot token can only ever go to Telegram there.
 */
function telegramApiBase() {
  const override = process.env.TELEGRAM_API_BASE?.trim();
  if (!override || process.env.VERCEL_ENV === "production") return TELEGRAM_API;
  return override.replace(/\/+$/, "");
}

/**
 * One message per alert-worthy device event (VIBRATION_DETECTED, ASSIST and
 * UNAUTHORISED_UNLOCK share this layout), with the clamp's current deployment read
 * from the database. Nothing here comes from the device.
 */
export function deviceNotificationText(input: DeviceNotification) {
  const deployment = input.deployment;
  const sections = [
    [TITLES[input.kind], SEPARATOR],
    [
      `🆔 Clamp ID: ${shown(input.clampCode)}`,
      `Clamp status: ${shown(String(input.clampStatus ?? "").replaceAll("_", " "))}`,
      ...(deployment ? [] : ["Deployment: none active"]),
    ],
    vehicleLines(deployment),
    [
      ...(deployment ? [`Fine: ${deployment.fineDescription} · ${formatRM(deployment.fineAmount)}`] : []),
      `Time: ${formatDateTime(input.occurredAt)}`,
    ],
    [input.kind === "ASSIST" ? "Contact the driver at the clamp." : "Check the clamp on site. The device never releases a clamp."],
  ];
  return sections.map((lines) => lines.join("\n")).join("\n\n");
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

  try {
    const response = await fetch(`${telegramApiBase()}/bot${token}/sendMessage`, {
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
