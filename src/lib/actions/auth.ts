"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  authenticate,
  clearAdminSession,
  loginRateLimited,
  resetLoginRateLimit,
  setAdminSession,
} from "@/lib/auth";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { newPasswordProblem } from "@/lib/password-policy";
import {
  issuePasswordSetupToken,
  PASSWORD_SETUP_COOKIE,
  PASSWORD_SETUP_MAX_AGE_SECONDS,
  passwordSetupTokenMatches,
} from "@/lib/session";
import { authSecret } from "@/lib/signed-token";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appUrl } from "@/lib/format";
import { tooManyAttempts } from "@/lib/rate-limit";
import {
  ADMIN_LOGIN_PATH,
  AUTH_CALLBACK_PATH,
  AUTH_SET_PASSWORD_PATH,
  PASSWORD_SET_PARAM,
  parseEmailLink,
  safeAdminNext,
  SIGNUP_PARAM,
} from "@/lib/supabase/staff-access";
import type { ActionState } from "@/lib/types";

const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 200;

export async function loginAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");

  if (!email || !password || email.length > MAX_EMAIL_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return { error: "Enter your email and password." };
  }

  if (loginRateLimited(email)) {
    return { error: "Too many sign-in attempts. Please wait a few minutes and try again." };
  }

  try {
    const officer = await authenticate(email, password);
    if (!officer) return { error: "The email or password is incorrect." };

    resetLoginRateLimit(email);
    await setAdminSession(officer);
    redirect(safeAdminNext(formData.get("next")));
  } catch (error) {
    rethrowIfRedirect(error);
    if (error instanceof OpError) return { error: error.message };
    return { error: "Sign-in is unavailable right now. Please try again." };
  }
}

const EXPIRED_LINK = "This setup link has expired. Ask an administrator for a new invitation or reset link.";
const UNUSABLE_LINK = "This link is invalid, has expired, or has already been used. Ask an administrator for a new invitation or reset link.";

/** Scoped to the setup page so the proof is sent nowhere else, and never readable by scripts. */
function passwordSetupCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict" as const,
    path: AUTH_SET_PASSWORD_PATH,
    maxAge,
  };
}

/**
 * Consumes the one-time email token. This runs only from an explicit form POST,
 * never from the GET that renders `/auth/confirm`, so mail scanners that prefetch
 * links cannot use up the token. The session is persisted through the cookie
 * client, and success always redirects to the fixed password-setup path.
 */
export async function confirmEmailLinkAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const link = parseEmailLink(formData.get("token_hash"), formData.get("type"));
  if (!link) return { error: UNUSABLE_LINK };

  try {
    if (!isSupabaseAuthConfigured()) return { error: "Email links require Supabase Auth." };
    // Check before redeeming, so a misconfigured server never burns the one-time token.
    if (!authSecret()) return { error: "Password setup is not configured on this server." };
    const supabase = await createSupabaseServerClient("write");
    if (!supabase) return { error: "Email links require Supabase Auth." };

    const { data, error } = await supabase.auth.verifyOtp({ type: link.type, token_hash: link.tokenHash });
    const userId = data.user?.id;
    if (error || !userId) return { error: UNUSABLE_LINK };

    const setupToken = await issuePasswordSetupToken(userId);
    if (!setupToken) {
      await supabase.auth.signOut();
      return { error: "Password setup is not configured on this server." };
    }
    (await cookies()).set(PASSWORD_SETUP_COOKIE, setupToken, passwordSetupCookieOptions(PASSWORD_SETUP_MAX_AGE_SECONDS));

    redirect(AUTH_SET_PASSWORD_PATH);
  } catch (error) {
    rethrowIfRedirect(error);
    return { error: "Confirmation is unavailable right now. Reload this page to try again." };
  }
}

function passwordUpdateMessage(code: string | undefined): string {
  if (code === "weak_password") return "Choose a stronger password.";
  if (code === "same_password") return "Choose a password different from your current one.";
  if (code === "reauthentication_needed" || code === "session_not_found") return EXPIRED_LINK;
  return "Your password could not be saved. Please try again.";
}

/**
 * Sets the password for the user whose session was created by `/auth/confirm`.
 *
 * Requires an authenticated Supabase user AND the short-lived signed setup cookie
 * bound to that same user, so an ordinary signed-in session cannot change its
 * password without redeeming an email link. No staff claim is needed and no portal
 * access is granted. On success the cookie is cleared and every session for the
 * account is signed out, so the person must sign in through the normal staff login.
 */
export async function setPasswordAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const password = String(formData.get("password") || "");
  const confirmation = String(formData.get("confirmPassword") || "");

  const problem = newPasswordProblem(password, confirmation);
  if (problem) return { error: problem };

  try {
    if (!isSupabaseAuthConfigured()) return { error: "Password setup requires Supabase Auth." };
    const supabase = await createSupabaseServerClient("write");
    if (!supabase) return { error: "Password setup requires Supabase Auth." };

    const { data, error: userError } = await supabase.auth.getUser();
    if (userError || !data.user) return { error: EXPIRED_LINK };

    const jar = await cookies();
    if (!(await passwordSetupTokenMatches(jar.get(PASSWORD_SETUP_COOKIE)?.value, data.user.id))) {
      return { error: EXPIRED_LINK };
    }

    const { error } = await supabase.auth.updateUser({ password });
    if (error) return { error: passwordUpdateMessage(error.code) };

    jar.set(PASSWORD_SETUP_COOKIE, "", passwordSetupCookieOptions(0));

    // On failure supabase-js keeps the session, so never report plain success:
    // clear this browser at least, and tell the user the other sessions may remain.
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) {
      await supabase.auth.signOut({ scope: "local" });
      redirect(`${ADMIN_LOGIN_PATH}?${PASSWORD_SET_PARAM}=signout-failed`);
    }
    redirect(`${ADMIN_LOGIN_PATH}?${PASSWORD_SET_PARAM}=set`);
  } catch (error) {
    rethrowIfRedirect(error);
    return { error: "Password setup is unavailable right now. Please try again." };
  }
}

const SIGNUP_WINDOW_MS = 60 * 60 * 1000;
const SIGNUP_MAX_ATTEMPTS = 3;

function signUpMessage(code: string | undefined): string {
  if (code === "weak_password") return "Choose a stronger password.";
  if (code === "over_email_send_rate_limit" || code === "over_request_rate_limit") {
    return "Too many sign-up emails have been sent. Please try again later.";
  }
  if (code === "email_address_not_authorized" || code === "email_address_invalid") {
    return "A confirmation email cannot be sent to this address. Contact a ClampEase administrator.";
  }
  if (code === "signup_disabled") return "Staff sign-up is currently disabled. Contact a ClampEase administrator.";
  return "Sign-up is unavailable right now. Please try again.";
}

/**
 * Staff self sign-up. Creates a Supabase Auth user only: no `app_metadata.role`,
 * no profile row (the Migration 005 trigger requires the trusted claim), and no
 * portal access. Email confirmation stays enabled; the default "Confirm signup"
 * email returns to `/auth/callback` through the PKCE flow. A role can be granted
 * only by `scripts/provision-staff.mjs` with the service-role key.
 *
 * Existing and new addresses get the same response, so the form cannot be used
 * to discover accounts.
 */
export async function signUpAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");
  const confirmation = String(formData.get("confirmPassword") || "");

  if (!email || !email.includes("@") || email.length > MAX_EMAIL_LENGTH) {
    return { error: "Enter a valid work email address." };
  }
  const problem = newPasswordProblem(password, confirmation);
  if (problem) return { error: problem };

  if (tooManyAttempts(`signup:${email}`, SIGNUP_MAX_ATTEMPTS, SIGNUP_WINDOW_MS)) {
    return { error: "Too many sign-up attempts for this address. Please wait and try again." };
  }

  try {
    if (!isSupabaseAuthConfigured()) return { error: "Staff sign-up requires Supabase Auth." };
    const supabase = await createSupabaseServerClient("write");
    if (!supabase) return { error: "Staff sign-up requires Supabase Auth." };

    // Only email and password are sent; no metadata, so nothing user-supplied
    // can ever look like a role.
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${appUrl()}${AUTH_CALLBACK_PATH}` },
    });
    if (error) return { error: signUpMessage(error.code) };

    redirect(`${ADMIN_LOGIN_PATH}?${SIGNUP_PARAM}=sent`);
  } catch (error) {
    rethrowIfRedirect(error);
    return { error: "Sign-up is unavailable right now. Please try again." };
  }
}

export async function logoutAction() {
  await clearAdminSession();
  redirect("/admin/login");
}
