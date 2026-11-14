import "server-only";
import { read } from "@/lib/db/engine";
import { formatDateTime } from "@/lib/format";
import { alertTypeLabel } from "@/lib/labels";
import type { AlertType } from "@/lib/types";

export async function notifyTelegram(input: { clampCode: string; alertType: AlertType; detectedAt: string; description: string }) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) return { notified: false, error: "Telegram is not configured." };

  const enabled = await read((db) => db.settings.telegramNotificationsEnabled);
  if (!enabled) return { notified: false, error: "Telegram notifications are turned off in Settings." };

  const base = (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/$/, "");
  try {
    const response = await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: [
          "ClampEase tamper alert",
          `Clamp: ${input.clampCode}`,
          `Type: ${alertTypeLabel(input.alertType)}`,
          `Time: ${formatDateTime(input.detectedAt)}`,
          input.description,
          "Check the clamp on site. Payment does not unlock the clamp.",
        ].join("\n"),
      }),
    });
    if (!response.ok) return { notified: false, error: `Telegram request failed (${response.status}).` };
    return { notified: true, error: null as string | null };
  } catch {
    return { notified: false, error: "Telegram could not be reached." };
  }
}
