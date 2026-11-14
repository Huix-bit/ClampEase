import { readPayload } from "@/lib/signed-token";

export const ADMIN_COOKIE = "ce_admin";
export const VERIFY_COOKIE = "ce_verify";

export async function readAdminToken(token?: string | null) {
  const payload = await readPayload<{ aud?: string; sub?: string; exp?: number }>(token);
  if (!payload || payload.aud !== "admin" || !payload.sub || !payload.exp) return null;
  if (payload.exp < Date.now() / 1000) return null;
  return { sub: payload.sub };
}
