import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

const MIGRATION_017_RPCS = new Set(["open_driver_session", "rotate_clamp_qr", "admin_clamp_qr_ciphertext"]);
const MIGRATION_018_RPCS = new Set(["rotate_device_secret", "ingest_device_event", "acknowledge_assistance_request"]);
const MIGRATION_011_RPCS = new Set([
  "create_clamp_deployment",
  "update_clamp_deployment",
  "settle_simulated_payment_dev_only",
  "driver_session_identity",
  "driver_session_status",
  "driver_session_context",
  "driver_receipt_ciphertext",
  "admin_payment_receipt_ciphertext",
  "acknowledge_tamper_alert",
]);

const MIGRATION_013_RPCS = new Set(["update_system_settings"]);
const MIGRATION_014_RPCS = new Set(["list_pending_staff", "list_staff_members", "approve_staff_member", "admin_revoke_staff_member"]);
const MIGRATION_015_RPCS = new Set(["update_my_profile"]);
const MIGRATION_016_RPCS = new Set([
  "create_fine_type", "update_fine_type", "set_fine_type_active", "register_clamp", "update_clamp_device",
  "deploy_clamp", "update_deployment_details",
]);

function requiredMigration(name: string): string | null {
  if (MIGRATION_011_RPCS.has(name)) return "011";
  if (MIGRATION_013_RPCS.has(name)) return "013";
  if (MIGRATION_014_RPCS.has(name)) return "014";
  if (MIGRATION_015_RPCS.has(name)) return "015";
  if (MIGRATION_016_RPCS.has(name)) return "016";
  if (MIGRATION_017_RPCS.has(name)) return "017";
  if (MIGRATION_018_RPCS.has(name)) return "018";
  return null;
}

export class SupabaseRpcUnavailableError extends Error {
  readonly userMessage: string;

  constructor(name: string, code?: string, detail?: string) {
    const migration = requiredMigration(name);
    const note = migration ? ` Migration ${migration} is required for this workflow.` : "";
    super(`Supabase RPC "${name}" is unavailable.${note}${detail ? ` ${detail}` : ""}`);
    this.name = "SupabaseRpcUnavailableError";
    this.userMessage = migration
      ? `This Supabase workflow is unavailable because Migration ${migration} has not been applied. No local data was used.`
      : `The required Supabase database function "${name}" is unavailable (database error ${code || "unknown"}). No local data was used.`;
  }
}

export function isMissingSupabaseRpc(error: unknown): error is SupabaseRpcUnavailableError {
  return error instanceof SupabaseRpcUnavailableError;
}

const KNOWN_SAFE_MESSAGES = new Set([
  "Physical LOCK can only be recorded for an AVAILABLE clamp",
  "An unpaid deployment is required before recording physical LOCK",
  "Physical removal can only be recorded for a paid clamp awaiting removal",
  "A verified paid deployment is required before removal confirmation",
  "This deployment can no longer be edited",
  "A deployment officer is required",
  "Only an administrator may assign another officer",
  "Officer profile is missing, inactive, or not provisioned",
  "Deployment details are invalid",
  "The deployment date cannot be in the future",
  "Replacement QR session details are invalid",
  "Session token input is invalid",
  "There is no unpaid session to reissue",
  "Payment session is invalid",
  "Payment session cannot be settled",
  "Payer details are invalid",
  "Vehicle verification required",
  "Development payment simulation is disabled for this database",
  "Open alert was not found",
  "Clamp record was not found",
  "Vehicle deployment record was not found",
  "Payment record was not found",
  "Officer authentication required",
  "Administrator authentication required",
  "Staff authentication required",
  "Only a physically released clamp can be marked AVAILABLE",
  "Only a physically released clamp can be redeployed",
  "Telegram notification setting is required",
  "System settings were not found",
  "Staff account was not found",
  "Role must be ADMIN or OFFICER",
  "The account email address has not been confirmed",
  "You cannot remove your own administrator role",
  "You cannot revoke your own staff access",
  "This account has no staff role to revoke",
  "A staff account requires a verified email address",
  "Display name must be between 2 and 80 characters",
  "Staff profile was not found",
  "Fine type details are invalid",
  "Fine type was not found",
  "Fine type is not available",
  "A fine type with this code already exists",
  "Clamp details are invalid",
  "A clamp with this Clamp ID already exists",
  "This device ID is already assigned to another clamp",
  "Device ID can only be changed while the clamp is not deployed",
  "Only an AVAILABLE clamp can be deployed",
  "This clamp already has an open deployment",
  "Driver request is invalid",
  "Set a device ID on this clamp before issuing a device secret",
  "Open assistance request was not found",
]);

function sanitizeDatabaseError(name: string, code?: string, rawMessage?: string): string {
  const trimmed = rawMessage?.trim() || "";
  if (KNOWN_SAFE_MESSAGES.has(trimmed)) {
    return trimmed;
  }
  if (code === "23505") {
    if (name.includes("clamp")) return "A clamp with this Clamp ID already exists.";
    return "A record with these details already exists.";
  }
  if (code === "42501") {
    return "You do not have permission to perform this database action.";
  }
  if (code === "23503") {
    return "The referenced officer profile or clamp record was not found.";
  }
  if (code === "23514") {
    return "The submitted details do not meet validation requirements.";
  }
  return "The database operation could not be completed. Please verify the input and try again.";
}

export class SupabaseDatabaseError extends Error {
  readonly code?: string;
  readonly userMessage: string;

  constructor(name: string, code?: string, rawMessage?: string) {
    super(`Supabase RPC "${name}" failed (${code || "unknown"}): ${rawMessage || "unknown"}`);
    this.name = "SupabaseDatabaseError";
    this.code = code;
    this.userMessage = sanitizeDatabaseError(name, code, rawMessage);
  }
}

export function isSupabaseDatabaseError(error: unknown): error is SupabaseDatabaseError {
  return error instanceof SupabaseDatabaseError;
}

export async function callStaffRpc<T = unknown>(
  name: string,
  args?: Record<string, unknown>,
  mode: "read-only" | "write" = "read-only",
) {
  const client = await createSupabaseServerClient(mode);
  if (!client) throw new Error("Supabase is not configured.");
  const { data, error } = await (args !== undefined ? client.rpc(name, args) : client.rpc(name));
  if (error) {
    if (
      error.code === "PGRST202" ||
      error.code === "42883" ||
      (typeof error.message === "string" && error.message.includes("Could not find the function"))
    ) {
      throw new SupabaseRpcUnavailableError(name, error.code, error.message);
    }
    throw new SupabaseDatabaseError(name, error.code, error.message);
  }
  return data as T;
}
