import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ADMIN_LOGIN_PATH, SIGNUP_PARAM } from "@/lib/supabase/staff-access";

export const dynamic = "force-dynamic";

const CODE_PATTERN = /^[A-Za-z0-9_-]{16,512}$/;
const CONFIRMED = `${ADMIN_LOGIN_PATH}?${SIGNUP_PARAM}=confirmed`;
const FAILED = `${ADMIN_LOGIN_PATH}?${SIGNUP_PARAM}=failed`;

/**
 * Return point for Supabase's default "Confirm signup" email (PKCE flow).
 *
 * Supabase has already confirmed the address when it redirects here with
 * `?code=`. The code is exchanged using the verifier cookie that `signUp()` set in
 * the same browser, proving the round trip. The resulting session is signed out
 * immediately: a self-registered account has no staff claim and no portal access
 * until an administrator provisions it. Every outcome is a fixed redirect.
 */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  if (!isSupabaseAuthConfigured() || !code || !CODE_PATTERN.test(code)) redirect(FAILED);

  const supabase = await createSupabaseServerClient("write");
  if (!supabase) redirect(FAILED);

  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) redirect(FAILED);

  await supabase.auth.signOut({ scope: "local" });
  redirect(CONFIRMED);
}
