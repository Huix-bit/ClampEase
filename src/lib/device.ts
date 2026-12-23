import "server-only";
import { commit, dataMode } from "@/lib/db/engine";
import { ingestDeviceEvent, requestDriverAssistance } from "@/lib/db/logic";
import { anonSupabaseClient } from "@/lib/supabase/anon";
import type { DeviceIngestResult, DeviceIngestStatus, DeviceNotification, DriverAssistResult, DriverAssistStatus } from "@/lib/types";

type RpcResult = {
  status?: string;
  notify?: {
    kind?: string; clamp_code?: string; clamp_status?: string; occurred_at?: string; telegram_enabled?: boolean;
    deployment?: {
      plate?: string; vehicle_details?: string; fine_description?: string; fine_amount?: number | string;
      // Migration 021: from clampease_private.current_deployment_summary, read live per event.
      parking_no?: string | null; vehicle_brand?: string | null; vehicle_model?: string | null; vehicle_colour?: string | null;
    } | null;
  } | null;
};

/** A trimmed string, or null when the database sent null, a non-string or only spaces. */
function optionalText(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const STATUSES: DeviceIngestStatus[] = ["ACCEPTED", "DEDUPED", "UNAUTHORIZED", "STALE", "REPLAY", "INVALID"];
const KINDS: DeviceNotification["kind"][] = ["VIBRATION_DETECTED", "UNAUTHORISED_UNLOCK", "ASSIST"];

function fromRpc(raw: RpcResult | null): DeviceIngestResult {
  const status = STATUSES.find((value) => value === raw?.status) ?? "INVALID";
  return { status, notify: notificationFromRpc(raw?.notify) };
}

/** The `notify` object of ingest_device_event / request_driver_assistance, or null. */
export function notificationFromRpc(n: RpcResult["notify"] | undefined): DeviceNotification | null {
  const kind = KINDS.find((value) => value === n?.kind);
  if (!n || !kind) return null;
  return {
    kind,
    clampCode: String(n.clamp_code ?? ""),
    clampStatus: String(n.clamp_status ?? ""),
    deployment: n.deployment ? {
      plate: String(n.deployment.plate ?? ""),
      vehicleDetails: String(n.deployment.vehicle_details ?? ""),
      fineDescription: String(n.deployment.fine_description ?? ""),
      fineAmount: Number(n.deployment.fine_amount ?? 0),
      parkingNo: optionalText(n.deployment.parking_no),
      vehicleBrand: optionalText(n.deployment.vehicle_brand),
      vehicleModel: optionalText(n.deployment.vehicle_model),
      vehicleColour: optionalText(n.deployment.vehicle_colour),
    } : null,
    occurredAt: String(n.occurred_at ?? new Date().toISOString()),
    telegramEnabled: Boolean(n.telegram_enabled),
  };
}

const ASSIST_STATUSES: DriverAssistStatus[] = ["ACCEPTED", "DEDUPED", "RATE_LIMITED", "UNAVAILABLE", "INVALID"];

/**
 * Records a driver's "Seek for Help". Supabase mode: `request_driver_assistance`
 * (Migration 024, anon key), which checks the QR token or the verified session,
 * the per-client limit and the repeat window inside the database.
 */
export async function recordDriverAssistance(input: {
  clampToken: string | null; sessionToken: string | null; registration: string | null; clientKeys: string[];
}): Promise<DriverAssistResult> {
  if (dataMode() !== "supabase") {
    return commit((db) => requestDriverAssistance(db, { clampToken: input.clampToken, sessionToken: input.sessionToken, clientKeys: input.clientKeys }));
  }
  const { data, error } = await anonSupabaseClient().rpc("request_driver_assistance", {
    p_clamp_token: input.clampToken, p_session_token: input.sessionToken,
    p_vehicle_registration: input.registration, p_client_keys: input.clientKeys,
  });
  if (error) throw new Error(`request_driver_assistance failed (${error.code || "unknown"})`);
  const raw = data as RpcResult | null;
  const status = ASSIST_STATUSES.find((value) => value === raw?.status) ?? "INVALID";
  return { status, notify: status === "ACCEPTED" ? notificationFromRpc(raw?.notify) : null };
}

/**
 * Verifies and records one signed device event. Supabase mode calls
 * `ingest_device_event` (Migration 018) with the public anon key only: the
 * device's HMAC signature is the authentication, checked inside the database.
 */
export async function ingestSignedDeviceEvent(rawBody: string, signature: string): Promise<DeviceIngestResult> {
  if (dataMode() !== "supabase") return commit((db) => ingestDeviceEvent(db, rawBody, signature));
  const { data, error } = await anonSupabaseClient().rpc("ingest_device_event", { p_body: rawBody, p_signature: signature });
  if (error) throw new Error(`ingest_device_event failed (${error.code || "unknown"})`);
  return fromRpc(data as RpcResult);
}
