import { NextResponse, type NextRequest } from "next/server";
import { ingestSignedDeviceEvent } from "@/lib/device";
import { sendDeviceTelegram } from "@/lib/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4096;

/** HTTP status per ingest result. Unknown device and bad signature share 401. */
const HTTP: Record<string, number> = { ACCEPTED: 200, DEDUPED: 200, UNAUTHORIZED: 401, STALE: 401, REPLAY: 409, INVALID: 400 };

/**
 * POST /api/device/event — signed ESP32 events (see firmware/README.md).
 * Body: {"device_id","event","ts","nonce","data":{}}; header X-Signature =
 * hex HMAC-SHA256(device secret, raw body bytes). Verification happens in the
 * database (or local demo logic); this route never sees the device secret.
 */
export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get("content-length") || "0");
  if (declared > MAX_BODY_BYTES) return NextResponse.json({ status: "INVALID", error: "body too large" }, { status: 413 });
  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) return NextResponse.json({ status: "INVALID", error: "body too large" }, { status: 413 });
  const signature = (request.headers.get("x-signature") || "").trim();

  let result;
  try {
    result = await ingestSignedDeviceEvent(rawBody, signature);
  } catch (error) {
    console.error("[device] ingest failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ status: "ERROR" }, { status: 503 });
  }

  let telegram: string | undefined;
  if (result.status === "ACCEPTED" && result.notify) {
    const sent = await sendDeviceTelegram(result.notify);
    telegram = sent.notified ? "sent" : "skipped";
    if (!sent.notified) console.warn("[device] telegram not sent:", sent.error);
  }
  return NextResponse.json({ status: result.status, ...(telegram ? { telegram } : {}) }, { status: HTTP[result.status] ?? 400, headers: { "Cache-Control": "no-store" } });
}

export function GET() {
  return NextResponse.json({ status: "INVALID", error: "use POST" }, { status: 405 });
}
