import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { KeyRound } from "lucide-react";
import BrandLogo from "@/app/BrandLogo";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { PASSWORD_SETUP_COOKIE, passwordSetupTokenMatches } from "@/lib/session";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ADMIN_LOGIN_PATH, AUTH_LINK_PARAM } from "@/lib/supabase/staff-access";
import SetPasswordForm from "./SetPasswordForm";

export const dynamic = "force-dynamic";

const INVALID_LINK_DESTINATION = `${ADMIN_LOGIN_PATH}?${AUTH_LINK_PARAM}=invalid`;

export default async function SetPasswordPage() {
  if (!isSupabaseAuthConfigured()) redirect(ADMIN_LOGIN_PATH);

  const supabase = await createSupabaseServerClient();
  if (!supabase) redirect(ADMIN_LOGIN_PATH);

  // getUser() re-validates the session with the Auth server; a role is not required.
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) redirect(INVALID_LINK_DESTINATION);

  // An ordinary signed-in session is not enough: require proof of a just-redeemed
  // email link for this same user (the action re-checks this on submit).
  const setupToken = (await cookies()).get(PASSWORD_SETUP_COOKIE)?.value;
  if (!(await passwordSetupTokenMatches(setupToken, data.user.id))) redirect(INVALID_LINK_DESTINATION);

  return (
    <main className="login-page">
      <header className="driver-header">
        <Link className="brand" href="/" aria-label="ClampEase home"><BrandLogo priority /></Link>
        <span>Officer access</span>
      </header>
      <section className="login-content">
        <span className="panel-icon"><KeyRound size={20} /></span>
        <p className="eyebrow">Officer portal</p>
        <h1>Set your password</h1>
        <p className="login-copy">
          {data.user.email ? <>Choose a password for <strong>{data.user.email}</strong>. </> : null}
          Use at least {MIN_PASSWORD_LENGTH} characters. This page expires 10 minutes after you open your link. You will sign in again afterwards.
        </p>
        <SetPasswordForm />
      </section>
    </main>
  );
}
