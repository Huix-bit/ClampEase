export type SupabasePublicConfig = {
  url: string;
  publishableKey: string;
};

export const AUTH_MODE_LOCAL = "local";
export const AUTH_MODE_SUPABASE = "supabase";

export type AuthMode = typeof AUTH_MODE_LOCAL | typeof AUTH_MODE_SUPABASE;

const SECRET_KEY_PREFIX = "sb_secret_";
const SERVICE_ROLE_CLAIM = "service_role";

/**
 * Rejects a secret/service-role key that has been pasted into a public variable.
 *
 * Anything in `NEXT_PUBLIC_*` is compiled into the browser bundle, so a key with
 * service-role privileges there would hand every visitor full RLS bypass.
 */
function decodeBase64UrlJson(value: string): { role?: unknown } | null {
  const padding = value.length % 4 === 0 ? "" : "=".repeat(4 - (value.length % 4));
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + padding);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return JSON.parse(new TextDecoder().decode(bytes)) as { role?: unknown };
  } catch {
    return null;
  }
}

function assertNotSecretKey(key: string, variableName: string) {
  if (key.startsWith(SECRET_KEY_PREFIX)) {
    throw new Error(
      `${variableName} contains a Supabase secret key. Public client configuration must use a publishable/anon key only.`,
    );
  }

  const segments = key.split(".");
  if (segments.length !== 3) return;

  const payload = decodeBase64UrlJson(segments[1]);
  if (payload?.role === SERVICE_ROLE_CLAIM) {
    throw new Error(
      `${variableName} contains a Supabase service-role JWT. Public client configuration must use a publishable/anon key only.`,
    );
  }
}

export function getSupabasePublicConfig(): SupabasePublicConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    "";

  if (!url && !publishableKey) return null;
  if (!url || !publishableKey) {
    throw new Error(
      "Supabase Auth configuration is incomplete. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, or leave both empty to use local demo authentication.",
    );
  }

  assertNotSecretKey(publishableKey, "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");

  return { url, publishableKey };
}

export function supabaseAuthMode(): AuthMode {
  const configured = getSupabasePublicConfig() !== null;
  const requested = process.env.CLAMPEASE_AUTH_MODE?.trim().toLowerCase();

  if (requested && requested !== AUTH_MODE_LOCAL && requested !== AUTH_MODE_SUPABASE) {
    throw new Error("CLAMPEASE_AUTH_MODE must be 'local' or 'supabase'.");
  }

  if (requested === AUTH_MODE_LOCAL) return AUTH_MODE_LOCAL;
  if (requested === AUTH_MODE_SUPABASE) {
    if (!configured) {
      throw new Error(
        "CLAMPEASE_AUTH_MODE=supabase requires NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
      );
    }
    return AUTH_MODE_SUPABASE;
  }

  if (!requested && !configured && process.env.NODE_ENV === "production") {
    throw new Error(
      "Supabase configuration is required in production. Set CLAMPEASE_AUTH_MODE=supabase with the intended project URL and publishable key, or explicitly select local mode for a controlled demo.",
    );
  }

  if (!requested && !configured) {
    throw new Error(
      "Select CLAMPEASE_AUTH_MODE=local for the local JSON demo, or configure Supabase and select CLAMPEASE_AUTH_MODE=supabase. Data mode is never inferred from missing credentials.",
    );
  }

  return configured ? AUTH_MODE_SUPABASE : AUTH_MODE_LOCAL;
}

/**
 * Flags for every Supabase session cookie written by the server clients.
 *
 * HttpOnly is safe because the app has no browser Supabase client: sessions are
 * read and refreshed only in middleware, Server Components and Server Actions.
 * Secure is production-only so `http://localhost` development keeps working.
 */
export function supabaseSessionCookieOptions() {
  return {
    path: "/",
    sameSite: "lax" as const,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
  };
}

export function isSupabaseAuthConfigured() {
  return supabaseAuthMode() === AUTH_MODE_SUPABASE;
}
