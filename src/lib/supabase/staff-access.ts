export const STAFF_ROLES = ["ADMIN", "OFFICER"] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * Pure, framework-free access decisions for the officer portal.
 *
 * Kept free of `server-only`, Supabase and Next imports so the exact rules that
 * guard `/admin/*` can be unit tested without a database or a network.
 */

export const ADMIN_LOGIN_PATH = "/admin/login";
/** Public staff self sign-up. Creates an Auth user only; never a role or portal access. */
export const ADMIN_SIGNUP_PATH = "/admin/signup";
export const SIGNUP_PARAM = "signup";
export const ADMIN_HOME_PATH = "/admin/dashboard";
export const STAFF_DENIED_PARAM = "denied";
/**
 * Local demo mode: `?session=ended` marks a signed cookie whose account was
 * revoked or whose password changed. The middleware cannot read the store, so it
 * clears the cookie on this URL instead of bouncing it back to the dashboard.
 */
export const LOCAL_SESSION_PARAM = "session";
export const LOCAL_SESSION_ENDED = "ended";

/**
 * Email-link flow (invitation acceptance and password recovery). These pages are
 * deliberately outside `/admin/*`: an invited user has a valid Auth session but no
 * trusted staff claim until provisioning, so the portal guard would bounce them.
 * They never grant portal access; they only let the session owner set a password.
 */
export const AUTH_CONFIRM_PATH = "/auth/confirm";
/** PKCE callback for the default "Confirm signup" email (`?code=`). */
export const AUTH_CALLBACK_PATH = "/auth/callback";
export const AUTH_SET_PASSWORD_PATH = "/auth/set-password";
export const AUTH_LINK_PARAM = "link";
export const PASSWORD_SET_PARAM = "password";

export function isAuthFlowPath(pathname: string): boolean {
  return pathname === "/auth" || pathname.startsWith("/auth/");
}

/** Only staff invitations and password recovery may be confirmed. */
export type EmailLinkType = "invite" | "recovery";
const EMAIL_LINK_TYPES: readonly EmailLinkType[] = ["invite", "recovery"];
const TOKEN_HASH_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;

export type EmailLink = { tokenHash: string; type: EmailLinkType };

/** Validates the emailed link parameters. Used by both the GET page and the POST action. */
export function parseEmailLink(tokenHash: unknown, type: unknown): EmailLink | null {
  if (typeof tokenHash !== "string" || !TOKEN_HASH_PATTERN.test(tokenHash)) return null;
  const linkType = EMAIL_LINK_TYPES.find((candidate) => candidate === type);
  return linkType ? { tokenHash, type: linkType } : null;
}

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
  if (value.startsWith(ADMIN_LOGIN_PATH) || value.startsWith(ADMIN_SIGNUP_PATH)) return DEFAULT_NEXT;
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
  // The two public portal pages: open to anyone without a staff claim; staff go home.
  if (pathname === ADMIN_LOGIN_PATH || pathname === ADMIN_SIGNUP_PATH) {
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
