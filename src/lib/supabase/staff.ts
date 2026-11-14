import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { profileMatchesClaim, trustedRoleFromAppMetadata, type StaffRole } from "@/lib/supabase/staff-access";
import type { PublicOfficer } from "@/lib/types";

export const STAFF_PROFILE_COLUMNS = "id, full_name, email, role, notify_telegram, created_at, updated_at";

type ProfileRow = {
  id: string;
  full_name: string;
  email: string;
  role: string;
  notify_telegram: boolean;
  created_at: string;
  updated_at: string;
};

export type StaffVerificationFailure =
  | "not-signed-in"
  | "auth-unavailable"
  | "unprovisioned"
  | "profile-missing"
  | "profile-mismatch"
  | "identity-mismatch";

export type StaffVerification =
  | { ok: true; officer: PublicOfficer; userId: string; role: StaffRole; rlsIdentityVerified: boolean }
  | { ok: false; reason: StaffVerificationFailure };

function toPublicOfficer(row: ProfileRow): PublicOfficer {
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    role: row.role === "ADMIN" ? "ADMIN" : "OFFICER",
    notifyTelegram: row.notify_telegram,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const MISSING_FUNCTION_CODES = new Set(["42883", "PGRST202"]);

/**
 * Asks Postgres which principal it resolved from the caller's JWT.
 *
 * This is the round-trip that proves RLS and the application agree on identity:
 * the access token in the request cookies is signed by Supabase and evaluated by
 * `auth.uid()` / `auth.jwt()` inside the database.
 *
 * Returns `null` when the probe function has not been deployed yet, so a project
 * that only has Auth configured keeps working; a deployed probe that disagrees is
 * treated as a hard failure by the caller.
 */
async function probeDatabaseIdentity(
  client: SupabaseClient,
  userId: string,
  role: StaffRole,
): Promise<{ matches: boolean } | null> {
  const { data, error } = await client.rpc("current_staff_identity");

  if (error) {
    if (error.code && MISSING_FUNCTION_CODES.has(error.code)) return null;
    return { matches: false };
  }

  const row = Array.isArray(data) ? (data[0] as { user_id?: unknown; role?: unknown; is_staff?: unknown } | undefined) : undefined;
  if (!row) return { matches: false };

  return { matches: row.user_id === userId && row.role === role && row.is_staff === true };
}

/**
 * Verifies a Supabase session end to end:
 *   1. `auth.getUser()` re-validates the access token with the Auth server,
 *   2. the role comes from the trusted `app_metadata` claim only,
 *   3. the RLS-protected profile row must exist and agree with that claim,
 *   4. Postgres must resolve the same user and role from the same JWT.
 */
export async function verifyStaffSession(client: SupabaseClient): Promise<StaffVerification> {
  const { data, error } = await client.auth.getUser();
  if (error) {
    return { ok: false, reason: error.name === "AuthSessionMissingError" ? "not-signed-in" : "auth-unavailable" };
  }
  if (!data.user) return { ok: false, reason: "not-signed-in" };

  const role = trustedRoleFromAppMetadata(data.user.app_metadata);
  if (!role) return { ok: false, reason: "unprovisioned" };

  const { data: profile, error: profileError } = await client
    .from("profiles")
    .select(STAFF_PROFILE_COLUMNS)
    .eq("id", data.user.id)
    .maybeSingle<ProfileRow>();

  if (profileError) return { ok: false, reason: "profile-missing" };
  if (!profile) return { ok: false, reason: "profile-missing" };
  if (profile.id !== data.user.id) return { ok: false, reason: "profile-mismatch" };
  if (!profileMatchesClaim(profile.role, role)) return { ok: false, reason: "profile-mismatch" };

  const probe = await probeDatabaseIdentity(client, data.user.id, role);
  if (probe && !probe.matches) return { ok: false, reason: "identity-mismatch" };

  return {
    ok: true,
    officer: toPublicOfficer(profile),
    userId: data.user.id,
    role,
    rlsIdentityVerified: probe !== null,
  };
}

const FAILURE_MESSAGES: Record<StaffVerificationFailure, string> = {
  "not-signed-in": "Your session has ended. Please sign in again.",
  "auth-unavailable": "Sign-in is unavailable right now. Please try again.",
  unprovisioned: "This account is not authorised for ClampEase staff access.",
  "profile-missing": "This account has no ClampEase staff profile. Ask an administrator to provision it.",
  "profile-mismatch": "This account's profile does not match its trusted role. Ask an administrator to review it.",
  "identity-mismatch": "The database rejected this session's identity. Please sign in again.",
};

/** Neutral, non-enumerating wording: never reveals whether an address exists. */
export function staffFailureMessage(reason: StaffVerificationFailure): string {
  return FAILURE_MESSAGES[reason];
}
