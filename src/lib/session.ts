import { readPayload, signPayload } from "@/lib/signed-token";

export const ADMIN_COOKIE = "ce_admin";
/** Plate-matched driver session (Migration 017); replaces the per-deployment ce_verify cookie. */
export const DRIVER_SESSION_COOKIE = "ce_driver";
/** Random per-browser id used (hashed) for driver attempt limits. */
export const DRIVER_CLIENT_COOKIE = "ce_dc";

/**
 * Proof that this browser just redeemed an emailed invite/recovery token for a
 * specific user. Password setup requires it in addition to the Supabase session,
 * so an ordinary signed-in session cannot change its password without the email.
 */
export const PASSWORD_SETUP_COOKIE = "ce_password_setup";
export const PASSWORD_SETUP_MAX_AGE_SECONDS = 10 * 60;
const PASSWORD_SETUP_AUDIENCE = "password-setup";

export function issuePasswordSetupToken(userId: string) {
  return signPayload({
    aud: PASSWORD_SETUP_AUDIENCE,
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + PASSWORD_SETUP_MAX_AGE_SECONDS,
  });
}

/** True only for an unexpired, correctly signed token bound to `userId`. */
export async function passwordSetupTokenMatches(token: string | undefined | null, userId: string) {
  const payload = await readPayload<{ aud?: string; sub?: string; exp?: number }>(token);
  if (!payload || payload.aud !== PASSWORD_SETUP_AUDIENCE || typeof payload.exp !== "number") return false;
  if (payload.exp < Date.now() / 1000) return false;
  return typeof payload.sub === "string" && payload.sub === userId;
}

export async function readAdminToken(token?: string | null) {
  const payload = await readPayload<{ aud?: string; sub?: string; exp?: number }>(token);
  if (!payload || payload.aud !== "admin" || !payload.sub || !payload.exp) return null;
  if (payload.exp < Date.now() / 1000) return null;
  return { sub: payload.sub };
}
