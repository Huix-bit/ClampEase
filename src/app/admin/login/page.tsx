import Link from "next/link";
import { LockKeyhole } from "lucide-react";
import BrandLogo from "@/app/BrandLogo";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import {
  ADMIN_SIGNUP_PATH,
  AUTH_LINK_PARAM,
  LOCAL_SESSION_ENDED,
  LOCAL_SESSION_PARAM,
  PASSWORD_SET_PARAM,
  safeAdminNext,
  SIGNUP_PARAM,
  STAFF_DENIED_PARAM,
} from "@/lib/supabase/staff-access";
import LoginForm from "./LoginForm";

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string;
    [STAFF_DENIED_PARAM]?: string;
    [AUTH_LINK_PARAM]?: string;
    [PASSWORD_SET_PARAM]?: string;
    [SIGNUP_PARAM]?: string;
    [LOCAL_SESSION_PARAM]?: string;
  }>;
}) {
  const params = await searchParams;
  const nextPath = safeAdminNext(params.next);
  const showDeniedNotice = params[STAFF_DENIED_PARAM] === "staff";
  const showInvalidLinkNotice = params[AUTH_LINK_PARAM] === "invalid";
  const showSessionEndedNotice = params[LOCAL_SESSION_PARAM] === LOCAL_SESSION_ENDED;
  const showPasswordSetNotice = params[PASSWORD_SET_PARAM] === "set";
  const showSignOutFailedNotice = params[PASSWORD_SET_PARAM] === "signout-failed";
  const signUpState = params[SIGNUP_PARAM];
  const signUpAvailable = isSupabaseAuthConfigured();

  return (
    <main className="login-page">
      <header className="driver-header">
        <Link className="brand" href="/" aria-label="ClampEase home"><BrandLogo priority /></Link>
        <span>Officer access</span>
      </header>
      <section className="login-content">
        <span className="panel-icon"><LockKeyhole size={20} /></span>
        <p className="eyebrow">Officer portal</p>
        <h1>Sign in</h1>
        <p className="login-copy">Use your authorised ClampEase account to access operational records.</p>
        {showDeniedNotice && (
          <p className="form-error" role="status">
            That account is not authorised for the officer portal. Sign in with a provisioned staff account.
          </p>
        )}
        {showInvalidLinkNotice && (
          <p className="form-error" role="status">
            That invitation or password link is invalid or has expired. Ask an administrator for a new one.
          </p>
        )}
        {showSessionEndedNotice && (
          <p className="login-copy" role="status">Your session has ended. Please sign in again.</p>
        )}
        {showPasswordSetNotice && (
          <p className="login-copy" role="status">Your password has been saved. Sign in with your new password.</p>
        )}
        {showSignOutFailedNotice && (
          <p className="form-error" role="status">
            Your password was saved, but ClampEase could not confirm that every session for this account was signed out.
            Ask an administrator to sign out the account&apos;s sessions before staff access is granted.
          </p>
        )}
        {signUpState === "sent" && (
          <p className="login-copy" role="status">
            Check your email for a confirmation link. After you confirm, an administrator must approve your account before you can sign in.
          </p>
        )}
        {signUpState === "confirmed" && (
          <p className="login-copy" role="status">
            Your email is confirmed. An administrator must approve your account before you can sign in.
          </p>
        )}
        {signUpState === "failed" && (
          <p className="form-error" role="status">
            That confirmation link is invalid, has expired, or was opened in a different browser. Sign up again or contact an administrator.
          </p>
        )}
        <LoginForm nextPath={nextPath} />
        {signUpAvailable && <Link className="back-link" href={ADMIN_SIGNUP_PATH}>New staff member? Create an account</Link>}
        <Link className="back-link" href="/">Back to ClampEase</Link>
      </section>
    </main>
  );
}
