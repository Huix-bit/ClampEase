import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabasePublicConfig, supabaseSessionCookieOptions } from "@/lib/supabase/config";
import { trustedRoleFromAppMetadata, type AdminSessionState } from "@/lib/supabase/staff-access";

export type SessionRefreshResult = {
  response: NextResponse;
  session: AdminSessionState;
};

/**
 * Refreshes the Supabase session for an incoming request and resolves the caller
 * into an explicit access state.
 *
 * `auth.getUser()` is used rather than `getSession()` because it re-validates the
 * access token against the Auth server; `getSession()` only decodes the cookie and
 * would trust an attacker-supplied payload.
 */
export async function refreshSupabaseSession(request: NextRequest): Promise<SessionRefreshResult> {
  let response = NextResponse.next({ request });

  const config = getSupabasePublicConfig();
  if (!config) return { response, session: { kind: "anonymous" } };

  const supabase = createServerClient(config.url, config.publishableKey, {
    cookieOptions: supabaseSessionCookieOptions(),
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  const { data, error } = await supabase.auth.getUser();
  const user = error ? null : data.user;
  if (!user) return { response, session: { kind: "anonymous" } };

  const role = trustedRoleFromAppMetadata(user.app_metadata);
  return {
    response,
    session: role ? { kind: "staff", userId: user.id, role } : { kind: "unprovisioned", userId: user.id },
  };
}
