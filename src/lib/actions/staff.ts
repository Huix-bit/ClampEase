"use server";

import { revalidatePath } from "next/cache";
import { requireOfficer } from "@/lib/auth";
import { approveStaff, revokeStaff } from "@/lib/db/logic";
import { commit, dataMode } from "@/lib/db/engine";
import { OpError } from "@/lib/errors";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import { isStaffRole } from "@/lib/supabase/staff-access";
import type { ActionState } from "@/lib/types";

function staffActionError(error: unknown, fallback: string): ActionState {
  if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
  if (error instanceof OpError) return { error: error.message };
  if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
  return { error: fallback };
}

/**
 * ADMIN approves a signed-up account as OFFICER/ADMIN, or changes a staff role.
 * Supabase mode calls `approve_staff_member` (Migration 014) with the ADMIN's own
 * session; the database re-checks the ADMIN claim, the confirmed email and
 * self-demotion. No service-role key is used.
 */
export async function approveStaffAction(userId: string, role: string, _previous: ActionState, _formData: FormData): Promise<ActionState> {
  void _formData;
  const officer = await requireOfficer();
  try {
    if (officer.role !== "ADMIN") throw new OpError("Only an administrator may approve staff.");
    if (!isStaffRole(role)) throw new OpError("Role must be ADMIN or OFFICER");
    if (dataMode() === "supabase") await callStaffRpc("approve_staff_member", { p_user_id: userId, p_role: role }, "write");
    else await commit((db) => approveStaff(db, officer.id, userId, role));
    revalidatePath("/admin/management/staff");
    return { notice: `Saved as ${role}.` };
  } catch (error) {
    return staffActionError(error, "The staff role could not be saved. Please try again.");
  }
}

/** ADMIN removes another account's staff role. Supabase mode: `admin_revoke_staff_member`. */
export async function revokeStaffAction(userId: string, _previous: ActionState, _formData: FormData): Promise<ActionState> {
  void _formData;
  const officer = await requireOfficer();
  try {
    if (officer.role !== "ADMIN") throw new OpError("Only an administrator may revoke staff.");
    if (dataMode() === "supabase") await callStaffRpc("admin_revoke_staff_member", { p_user_id: userId }, "write");
    else await commit((db) => revokeStaff(db, officer.id, userId));
    revalidatePath("/admin/management/staff");
    return { notice: "Staff access removed." };
  } catch (error) {
    return staffActionError(error, "Staff access could not be removed. Please try again.");
  }
}
