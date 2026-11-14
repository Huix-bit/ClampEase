"use server";

import { redirect } from "next/navigation";
import {
  authenticate,
  clearAdminSession,
  loginRateLimited,
  resetLoginRateLimit,
  setAdminSession,
} from "@/lib/auth";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { safeAdminNext } from "@/lib/supabase/staff-access";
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

export async function logoutAction() {
  await clearAdminSession();
  redirect("/admin/login");
}
