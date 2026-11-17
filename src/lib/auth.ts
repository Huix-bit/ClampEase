import "server-only";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { hashToken, sameValue } from "@/lib/crypto";
import { read } from "@/lib/db/engine";
import { publicProfile } from "@/lib/db/logic";
import { OpError } from "@/lib/errors";
import { clearAttempts, tooManyAttempts } from "@/lib/rate-limit";
import { signPayload, readPayload } from "@/lib/signed-token";
import { ADMIN_COOKIE, VERIFY_COOKIE } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { LOCAL_SESSION_ENDED, LOCAL_SESSION_PARAM, loginRedirectFor } from "@/lib/supabase/staff-access";
import { verifyStaffSession } from "@/lib/supabase/staff";
import { normaliseRegistration } from "@/lib/registration";
import type { PublicOfficer } from "@/lib/types";

let dummyHash: Promise<string> | null = null;

function placeholderHash() {
  dummyHash ??= bcrypt.hash("clampease-not-a-user", 10);
  return dummyHash;
}

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  };
}

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;

/**
 * Per-account throttling for the sign-in form.
 *
 * This is an in-process counter, so it protects a single long-running instance
 * only. A multi-instance deployment needs a shared store; that limitation is
 * documented in docs/SUPABASE-AUTH.md.
 */
function loginRateKey(email: string) {
  return `login:${email.trim().toLowerCase()}`;
}

export function loginRateLimited(email: string) {
  return tooManyAttempts(loginRateKey(email), LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW_MS);
}

export function resetLoginRateLimit(email: string) {
  clearAttempts(loginRateKey(email));
}

/** Single message for every non-staff outcome, so the form cannot enumerate accounts. */
const NOT_AUTHORISED = "This account is not authorised for ClampEase staff access.";

export async function authenticate(email: string, password: string): Promise<PublicOfficer | null> {
  if (isSupabaseAuthConfigured()) {
    const supabase = await createSupabaseServerClient("write");
    if (!supabase) throw new OpError("Supabase Auth is not configured.");

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.user) return null;

    // The session cookie now exists. Everything below re-validates it and tears it
    // down again if the account is not a provisioned staff member.
    const verification = await verifyStaffSession(supabase);
    if (!verification.ok) {
      await supabase.auth.signOut();
      throw new OpError(NOT_AUTHORISED);
    }

    return verification.officer;
  }

  const profile = await read((db) => db.profiles.find((item) => item.email.toLowerCase() === email.toLowerCase()) ?? null);
  const matches = await bcrypt.compare(password, profile?.passwordHash || (await placeholderHash()));
  if (!profile?.passwordHash || !matches) return null;
  // Local demo mode: an ADMIN-revoked account keeps its history but cannot sign in.
  if (profile.revokedAt) throw new OpError(NOT_AUTHORISED);
  return publicProfile(profile);
}

export async function setAdminSession(officer: PublicOfficer) {
  if (isSupabaseAuthConfigured()) return;
  const now = Math.floor(Date.now() / 1000);
  const token = await signPayload({
    aud: "admin",
    sub: officer.id,
    iat: now,
    exp: now + 60 * 60 * 12,
  });
  if (!token) throw new OpError("AUTH_SECRET is missing or too short.");
  const jar = await cookies();
  jar.set(ADMIN_COOKIE, token, cookieOptions(60 * 60 * 12));
}

export async function clearAdminSession() {
  if (isSupabaseAuthConfigured()) {
    const supabase = await createSupabaseServerClient("write");
    await supabase?.auth.signOut();
    return;
  }
  const jar = await cookies();
  jar.delete(ADMIN_COOKIE);
}

/**
 * Resolves the signed-in staff member for a Server Component.
 *
 * Supabase mode runs the full verification chain in `verifyStaffSession`:
 * a server-validated access token, the trusted `app_metadata.role` claim, the
 * RLS-protected profile row, and a round-trip through `current_staff_identity()`
 * so the application and Postgres agree on the principal that RLS will evaluate.
 */
export async function requireOfficer(): Promise<PublicOfficer> {
  if (isSupabaseAuthConfigured()) {
    const supabase = await createSupabaseServerClient();
    if (!supabase) redirect(loginRedirectFor("/admin/dashboard"));

    const verification = await verifyStaffSession(supabase);
    if (!verification.ok) {
      redirect(loginRedirectFor("/admin/dashboard", verification.reason === "unprovisioned" ? "staff" : undefined));
    }

    return verification.officer;
  }

  const jar = await cookies();
  const session = await readPayload<{ aud?: string; sub?: string; iat?: number; exp?: number }>(jar.get(ADMIN_COOKIE)?.value);
  if (!session || session.aud !== "admin" || !session.sub || !session.exp || session.exp < Date.now() / 1000) {
    redirect("/admin/login");
  }
  const profile = await read((db) => {
    const found = db.profiles.find((item) => item.id === session.sub);
    if (!found || found.revokedAt) return null;
    // A password change ends every session issued before it (seconds resolution).
    if (found.passwordChangedAt && (session.iat ?? 0) < Math.floor(Date.parse(found.passwordChangedAt) / 1000)) return null;
    return publicProfile(found);
  });
  if (!profile) redirect(`/admin/login?${LOCAL_SESSION_PARAM}=${LOCAL_SESSION_ENDED}`);
  return profile;
}

export async function setDriverVerification(paymentId: string, sessionToken: string, registration: string) {
  const token = await signPayload({
    aud: "verify",
    sub: paymentId,
    th: hashToken(sessionToken),
    vr: normaliseRegistration(registration),
    exp: Math.floor(Date.now() / 1000) + 20 * 60,
  });
  if (!token) throw new OpError("AUTH_SECRET is missing or too short.");
  const jar = await cookies();
  jar.set(VERIFY_COOKIE, token, cookieOptions(20 * 60));
}

export async function verifiedPaymentId(sessionToken: string) {
  const jar = await cookies();
  const payload = await readPayload<{ aud?: string; sub?: string; th?: string; exp?: number }>(jar.get(VERIFY_COOKIE)?.value);
  if (!payload || payload.aud !== "verify" || !payload.sub || !payload.th || !payload.exp) return null;
  if (payload.exp < Date.now() / 1000) return null;
  if (!sameValue(payload.th, hashToken(sessionToken))) return null;
  return payload.sub;
}

export async function verifiedVehicleRegistration(sessionToken: string) {
  const jar = await cookies();
  const payload = await readPayload<{ aud?: string; sub?: string; th?: string; vr?: string; exp?: number }>(jar.get(VERIFY_COOKIE)?.value);
  if (!payload || payload.aud !== "verify" || !payload.sub || !payload.th || !payload.vr || !payload.exp) return null;
  if (payload.exp < Date.now() / 1000 || !sameValue(payload.th, hashToken(sessionToken))) return null;
  return payload.vr;
}
