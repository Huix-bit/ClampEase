"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { loginRateLimited, requireOfficer, resetLoginRateLimit, setAdminSession } from "@/lib/auth";
import { cleanStaffName, setLocalPassword, updateMyProfile } from "@/lib/db/logic";
import { commit, dataMode, read } from "@/lib/db/engine";
import { OpError } from "@/lib/errors";
import { newPasswordProblem } from "@/lib/password-policy";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ActionState } from "@/lib/types";

const MAX_PASSWORD_LENGTH = 200;
const WRONG_PASSWORD = "The current password is incorrect.";
const RATE_LIMITED = "Too many password attempts. Please wait a few minutes and try again.";

/**
 * Any staff member renames their own profile. Supabase mode calls
 * `update_my_profile` (Migration 015), which resolves the row from auth.uid(),
 * changes only full_name and writes the audit entry.
 */
export async function updateMyProfileAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    const raw = String(formData.get("fullName") || "");
    const name = cleanStaffName(raw);
    if (name.length < 2 || name.length > 80) throw new OpError("Display name must be between 2 and 80 characters");
    if (dataMode() === "supabase") await callStaffRpc("update_my_profile", { p_full_name: raw }, "write");
    else await commit((db) => updateMyProfile(db, officer.id, raw));
    // The name appears in the header of every officer page.
    revalidatePath("/admin", "layout");
    return { notice: "Your name has been saved." };
  } catch (error) {
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "Your name could not be saved. Please try again." };
  }
}

function passwordChangeMessage(code: string | undefined): string {
  if (code === "weak_password") return "Choose a stronger password.";
  if (code === "same_password") return "Choose a password different from your current one.";
  if (code === "reauthentication_needed") return "Sign out and sign in again, then retry the password change.";
  return "Your password could not be changed. Please try again.";
}

/**
 * Signed-in staff change their own password. The current password is always
 * re-verified first, and attempts share the per-account sign-in rate limit, so
 * this form cannot be used to guess a password faster than the login form.
 * On success every other session for the account is signed out.
 */
export async function changePasswordAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  const current = String(formData.get("currentPassword") || "");
  const password = String(formData.get("newPassword") || "");
  const confirmation = String(formData.get("confirmPassword") || "");

  if (!current || current.length > MAX_PASSWORD_LENGTH) return { error: "Enter your current password." };
  const problem = newPasswordProblem(password, confirmation);
  if (problem) return { error: problem };
  if (password === current) return { error: "Choose a password different from your current one." };

  if (loginRateLimited(officer.email)) return { error: RATE_LIMITED };

  try {
    if (isSupabaseAuthConfigured()) {
      const supabase = await createSupabaseServerClient("write");
      if (!supabase) return { error: "Password change requires Supabase Auth." };

      // Re-verify the current password. This replaces this browser's session with
      // a fresh one for the same user; a different user is never accepted.
      const { data, error } = await supabase.auth.signInWithPassword({ email: officer.email, password: current });
      if (error || !data.user) return { error: WRONG_PASSWORD };
      if (data.user.id !== officer.id) {
        await supabase.auth.signOut({ scope: "local" });
        return { error: WRONG_PASSWORD };
      }
      resetLoginRateLimit(officer.email);

      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) return { error: passwordChangeMessage(updateError.code) };

      const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
      if (signOutError) {
        return { notice: "Your password has been changed, but other sessions could not be signed out. Sign out on your other devices." };
      }
      return { notice: "Your password has been changed. Other sessions have been signed out." };
    }

    const hash = await read((db) => db.profiles.find((item) => item.id === officer.id)?.passwordHash ?? null);
    if (!hash || !(await bcrypt.compare(current, hash))) return { error: WRONG_PASSWORD };
    resetLoginRateLimit(officer.email);

    const nextHash = await bcrypt.hash(password, 10);
    await commit((db) => setLocalPassword(db, officer.id, nextHash));
    // Sessions issued before the change are now rejected; keep this browser signed in.
    await setAdminSession(officer);
    return { notice: "Your password has been changed. Other sessions have been signed out." };
  } catch (error) {
    if (error instanceof OpError) return { error: error.message };
    return { error: "Your password could not be changed. Please try again." };
  }
}
