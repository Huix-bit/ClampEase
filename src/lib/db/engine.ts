import "server-only";
import { promises as fs } from "fs";
import path from "path";
import { appUrl } from "@/lib/format";
import type { DatabaseShape } from "@/lib/types";
import {
  alertFromRow,
  assistanceFromRow,
  clampFromRow,
  emptyDatabase,
  fineTypeFromRow,
  logFromRow,
  paymentFromRow,
  profileFromRow,
  settingsFromRow,
  vehicleFromRow,
} from "@/lib/db/mappers";
import { DEMO_PASSWORD, createSeed } from "@/lib/db/seed";
import { sampleFineTypes } from "@/lib/db/logic";
import { AUTH_MODE_SUPABASE, supabaseAuthMode } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type DataMode = "local" | "supabase";

const storePath = path.join(process.cwd(), "data", "store.json");

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>) {
  const run = queue.then(task, task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function dataMode(): DataMode {
  return supabaseAuthMode() === AUTH_MODE_SUPABASE ? "supabase" : "local";
}

async function loadLocal() {
  await fs.mkdir(path.dirname(storePath), { recursive: true });
  try {
    const raw = await fs.readFile(storePath, "utf8");
    let parsed: DatabaseShape;
    try {
      parsed = JSON.parse(raw) as DatabaseShape;
    } catch {
      throw new Error("data/store.json is damaged. Rename that file and refresh to create new local demo data.");
    }
    // Stores created before fine types get the same samples as Migration 016.
    parsed.fineTypes ??= sampleFineTypes();
    return parsed;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw error;
    if ((process.env.AUTH_SECRET || "").length < 16) {
      throw new Error("AUTH_SECRET is missing or too short. Copy .env.example to .env.local and set a long random value.");
    }
    const seeded = await createSeed();
    await fs.writeFile(storePath, JSON.stringify(seeded.db, null, 2), "utf8");
    if (process.env.NODE_ENV !== "production" && seeded.demoToken) {
      console.info(
        `[ClampEase] Local demo data created.\nAdmin: admin123@gmail.com\nOfficers: daniel.wong@clampease.test, nurul.izzati@clampease.test\nPassword (all three): ${DEMO_PASSWORD}\nDriver link: ${appUrl()}/pay/${seeded.demoToken}\nRegistration: ${seeded.demoPlate}`,
      );
    }
    return seeded.db;
  }
}

async function loadSupabase() {
  const client = await createSupabaseServerClient();
  if (!client) throw new Error("Supabase is not configured.");
  const select = async (table: string, columns: string) => {
    const rows: Record<string, unknown>[] = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await client.from(table)
        .select(columns)
        .order("id", { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) {
        throw new Error(`Could not read ${table} under the signed-in user's RLS permissions. ${error.message}`);
      }
      const page = (data ?? []) as unknown as Record<string, unknown>[];
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows;
  };
  // fine_types and vehicle_records.fine_type_id require Migration 016; RLS shows
  // OFFICER only active fine types and ADMIN all of them.
  // Device columns and assistance_requests require Migration 018.
  // vehicle_records parking_no / vehicle_brand / vehicle_model / vehicle_colour require Migration 021.
  const [profiles, clamps, vehicles, payments, alerts, logs, settingsResult, fineTypes, assistance] = await Promise.all([
    select("profiles", "id,full_name,email,role,notify_telegram,created_at,updated_at"),
    select("clamps", "id,clamp_code,status,device_id,released_by,released_at,created_at,updated_at,last_seen_at,device_booted_at,device_rssi,device_uptime_s,device_lock_state,device_lock_changed_at,device_secret_set_at"),
    select("vehicle_records", "id,clamp_id,vehicle_registration,vehicle_registration_normalized,vehicle_details,parking_no,vehicle_brand,vehicle_model,vehicle_colour,fine_description,fine_amount,deployment_date,officer_id,fine_type_id,device_locked_at,created_at,updated_at"),
    select("payments", "id,clamp_id,vehicle_record_id,payment_reference,amount,payment_status,payment_method,simulated,expires_at,paid_at,created_at,stripe_reference"),
    select("tamper_alerts", "id,clamp_id,alert_type,description,alert_status,source,telegram_notified,telegram_error,detected_at,acknowledged_by,acknowledged_at"),
    select("activity_logs", "id,user_id,clamp_id,action,description,created_at"),
    client.from("system_settings").select("id,telegram_notifications_enabled,created_at,updated_at").eq("id", 1).maybeSingle(),
    select("fine_types", "id,code,description,amount_rm,active,is_sample,created_at,updated_at"),
    select("assistance_requests", "id,clamp_id,vehicle_record_id,status,requested_at,acknowledged_by,acknowledged_at"),
  ]);
  if (settingsResult.error) throw new Error(`Could not read system settings. ${settingsResult.error.message}`);
  return {
    profiles: profiles.map((row) => profileFromRow(row)),
    clamps: clamps.map((row) => clampFromRow(row)),
    vehicleRecords: vehicles.map((row) => vehicleFromRow(row)),
    payments: payments.map((row) => paymentFromRow({
      ...row,
      session_token_hash: "",
      token_ciphertext: "",
      receipt_token_hash: null,
      receipt_token_ciphertext: null,
      payer_name: null,
      payer_phone: null,
      payer_email: null,
      failed_attempts: 0,
      locked_until: null,
      verification_lock_level: 0,
    })),
    tamperAlerts: alerts.map((row) => alertFromRow(row)),
    activityLogs: logs.map((row) => logFromRow(row)),
    settings: settingsFromRow(settingsResult.data as Record<string, unknown> | null),
    fineTypes: fineTypes.map((row) => fineTypeFromRow(row)),
    assistanceRequests: assistance.map((row) => assistanceFromRow(row)),
  } satisfies DatabaseShape;
}

async function load() {
  return dataMode() === "supabase" ? loadSupabase() : loadLocal();
}

export async function commit<T>(mutate: (db: DatabaseShape) => T) {
  if (dataMode() === "supabase") throw new Error("Supabase writes must use an authenticated RLS-protected RPC.");
  return enqueue(async () => {
    const previous = await load();
    const draft = structuredClone(previous);
    const result = mutate(draft);
    if (JSON.stringify(previous) !== JSON.stringify(draft)) {
      const temporary = `${storePath}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(draft, null, 2), "utf8");
      await fs.rename(temporary, storePath);
    }
    return result;
  });
}

export async function read<T>(project: (db: DatabaseShape) => T) {
  return enqueue(async () => project(structuredClone(await load())));
}

export { emptyDatabase };
