export const STAFF_ROLES = ["ADMIN", "OFFICER"] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * Pure, framework-free access decisions for the officer portal.
 *
 * Kept free of `server-only`, Supabase and Next imports so the exact rules that
 * guard `/admin/*` can be unit tested without a database or a network.
 */

export const ADMIN_LOGIN_PATH = "/admin/login";
export const ADMIN_HOME_PATH = "/admin/dashboard";
export const STAFF_DENIED_PARAM = "denied";

export type AdminSessionState =
  | { kind: "anonymous" }
  | { kind: "unprovisioned"; userId: string }
  | { kind: "staff"; userId: string; role: StaffRole };

export type AdminRouteDecision =
  | { kind: "allow" }
  | { kind: "redirect"; destination: string };

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === "string" && (STAFF_ROLES as readonly string[]).includes(value);
}

/**
 * Reads the role from `app_metadata` only.
 *
 * Supabase Auth writes `app_metadata` exclusively through the service-role key or
 * the admin API. `user_metadata` is writable by the signed-in user through
 * `supabase.auth.updateUser()`, so it must never be consulted here.
 */
export function trustedRoleFromAppMetadata(appMetadata: unknown): StaffRole | null {
  if (!appMetadata || typeof appMetadata !== "object") return null;
  const role = (appMetadata as { role?: unknown }).role;
  return isStaffRole(role) ? role : null;
}

const DEFAULT_NEXT = ADMIN_HOME_PATH;

/** Restricts a post-login redirect to same-origin `/admin/*` destinations. */
export function safeAdminNext(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_NEXT;
  if (!value.startsWith(`${ADMIN_HOME_PATH}`) && !value.startsWith("/admin/")) return DEFAULT_NEXT;
  if (value.startsWith("//")) return DEFAULT_NEXT;
  if (value.includes("\\") || value.includes("://")) return DEFAULT_NEXT;
  if (value.startsWith(ADMIN_LOGIN_PATH)) return DEFAULT_NEXT;
  return value;
}

export function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

export function loginRedirectFor(pathname: string, reason?: "staff"): string {
  const url = new URLSearchParams();
  if (reason === "staff") url.set(STAFF_DENIED_PARAM, "staff");
  else url.set("next", pathname);
  const query = url.toString();
  return query ? `${ADMIN_LOGIN_PATH}?${query}` : ADMIN_LOGIN_PATH;
}

/**
 * Decides what the middleware should do for an `/admin/*` request.
 *
 * - staff: allowed through
 * - anonymous: sent to the sign-in page, remembering the intended destination
 * - authenticated but not staff: sent to the sign-in page with a neutral marker,
 *   never into the portal, because their JWT carries no trusted staff claim
 */
export function decideAdminRoute(pathname: string, session: AdminSessionState): AdminRouteDecision {
  if (pathname === ADMIN_LOGIN_PATH) {
    return session.kind === "staff" ? { kind: "redirect", destination: ADMIN_HOME_PATH } : { kind: "allow" };
  }

  if (!isAdminPath(pathname)) return { kind: "allow" };

  if (session.kind === "staff") return { kind: "allow" };
  if (session.kind === "unprovisioned") return { kind: "redirect", destination: loginRedirectFor(pathname, "staff") };
  return { kind: "redirect", destination: loginRedirectFor(pathname) };
}

/** True when the profile row and the trusted claim agree on the role. */
export function profileMatchesClaim(profileRole: unknown, claimRole: StaffRole | null): boolean {
  if (!claimRole) return false;
  return profileRole === claimRole;
}
