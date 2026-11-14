import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_COOKIE, readAdminToken } from "@/lib/session";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { refreshSupabaseSession } from "@/lib/supabase/middleware";
import { decideAdminRoute, type AdminSessionState } from "@/lib/supabase/staff-access";

/**
 * Copies refreshed Supabase session cookies onto a redirect response.
 *
 * Without this the browser keeps the pre-refresh cookie, every subsequent request
 * repeats the same rotation, and the session is eventually lost.
 */
function redirectPreservingCookies(request: NextRequest, destination: string, source: NextResponse) {
  const redirect = NextResponse.redirect(new URL(destination, request.url));
  source.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isSupabaseAuthConfigured()) {
    const { response, session } = await refreshSupabaseSession(request);
    const decision = decideAdminRoute(pathname, session);
    if (decision.kind === "allow") return response;
    return redirectPreservingCookies(request, decision.destination, response);
  }

  // Local demo fallback: a signed officer cookie stands in for the Auth session.
  const localSession = await readAdminToken(request.cookies.get(ADMIN_COOKIE)?.value);
  const session: AdminSessionState = localSession
    ? { kind: "staff", userId: localSession.sub, role: "OFFICER" }
    : { kind: "anonymous" };

  const decision = decideAdminRoute(pathname, session);
  if (decision.kind === "allow") return NextResponse.next();
  return NextResponse.redirect(new URL(decision.destination, request.url));
}

export const config = {
  matcher: ["/admin/:path*"],
};
