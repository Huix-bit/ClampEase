import "server-only";
import { createClient } from "@supabase/supabase-js";
import { commit, dataMode } from "@/lib/db/engine";
import { ingestDeviceEvent } from "@/lib/db/logic";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import type { DeviceIngestResult, DeviceIngestStatus, DeviceNotification } from "@/lib/types";

type RpcResult = {
  status?: string;
  notify?: {
    kind?: string; clamp_code?: string; clamp_status?: string; occurred_at?: string; telegram_enabled?: boolean;
    deployment?: { plate?: string; vehicle_details?: string; fine_description?: string; fine_amount?: number | string } | null;
  } | null;
};

const STATUSES: DeviceIngestStatus[] = ["ACCEPTED", "DEDUPED", "UNAUTHORIZED", "STALE", "REPLAY", "INVALID"];
const KINDS: DeviceNotification["kind"][] = ["VIBRATION_DETECTED", "UNAUTHORISED_UNLOCK", "ASSIST"];

function fromRpc(raw: RpcResult | null): DeviceIngestResult {
  const status = STATUSES.find((value) => value === raw?.status) ?? "INVALID";
  const n = raw?.notify;
  const kind = KINDS.find((value) => value === n?.kind);
  if (!n || !kind) return { status, notify: null };
  return {
    status,
    notify: {
      kind,
      clampCode: String(n.clamp_code ?? ""),
      clampStatus: String(n.clamp_status ?? ""),
      deployment: n.deployment ? {
        plate: String(n.deployment.plate ?? ""),
        vehicleDetails: String(n.deployment.vehicle_details ?? ""),
        fineDescription: String(n.deployment.fine_description ?? ""),
        fineAmount: Number(n.deployment.fine_amount ?? 0),
      } : null,
      occurredAt: String(n.occurred_at ?? new Date().toISOString()),
      telegramEnabled: Boolean(n.telegram_enabled),
    },
  };
}

/**
 * Verifies and records one signed device event. Supabase mode calls
 * `ingest_device_event` (Migration 018) with the public anon key only: the
 * device's HMAC signature is the authentication, checked inside the database.
 */
export async function ingestSignedDeviceEvent(rawBody: string, signature: string): Promise<DeviceIngestResult> {
  if (dataMode() !== "supabase") return commit((db) => ingestDeviceEvent(db, rawBody, signature));
  const config = getSupabasePublicConfig();
  if (!config) throw new Error("Supabase is not configured.");
  const client = createClient(config.url, config.publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.rpc("ingest_device_event", { p_body: rawBody, p_signature: signature });
  if (error) throw new Error(`ingest_device_event failed (${error.code || "unknown"})`);
  return fromRpc(data as RpcResult);
}
