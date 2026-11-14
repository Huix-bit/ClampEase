"use server";

import { revalidatePath } from "next/cache";
import { acknowledgeAlert, confirmRemoval, recordLock } from "@/lib/db/logic";
import { commit } from "@/lib/db/engine";
import { requireOfficer } from "@/lib/auth";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/types";
import { dataMode } from "@/lib/db/engine";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";

export async function confirmPhysicalLockAction(clampId: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    if (formData.get("physicalLockConfirmed") !== "yes") {
      throw new OpError("Confirm that the clamp is physically attached and locked before recording LOCK.");
    }
    if (dataMode() === "supabase") await callStaffRpc("confirm_physical_lock", { p_clamp_id: clampId }, "write");
    else await commit((db) => recordLock(db, clampId, officer.id, "officer"));
    revalidatePath(`/admin/clamps/${clampId}`);
    revalidatePath("/admin/clamps");
    revalidatePath("/admin/dashboard");
    revalidatePath("/admin/vehicles");
    redirect(`/admin/clamps/${clampId}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "The physical LOCK confirmation could not be recorded. Please try again." };
  }
}

export async function acknowledgeAlertAction(alertId: string, _formData: FormData) {
  void _formData;
  const officer = await requireOfficer();
  try {
    if (dataMode() === "supabase") await callStaffRpc("acknowledge_tamper_alert", { p_alert_id: alertId }, "write");
    else await commit((db) => acknowledgeAlert(db, alertId, officer.id));
    revalidatePath("/admin/alerts");
    revalidatePath("/admin/dashboard");
  } catch (error) {
    if (isMissingSupabaseRpc(error)) throw new Error(error.userMessage);
    if (isSupabaseDatabaseError(error)) throw new Error(error.userMessage);
    throw error;
  }
}

export async function confirmPhysicalRemovalAction(clampId: string, formData: FormData) {
  const officer = await requireOfficer();
  if (officer.role !== "OFFICER") {
    throw new OpError("Only an Officer may confirm physical clamp removal.");
  }
  if (formData.get("physicallyRemoved") !== "yes") {
    throw new OpError("Confirm that the clamp was physically removed before recording its release.");
  }
  try {
    if (dataMode() === "supabase") await callStaffRpc("confirm_physical_removal", { p_clamp_id: clampId }, "write");
    else await commit((db) => confirmRemoval(db, clampId, officer.id));
    revalidatePath("/admin/release");
    revalidatePath("/admin/dashboard");
  } catch (error) {
    if (isMissingSupabaseRpc(error)) throw new Error(error.userMessage);
    if (isSupabaseDatabaseError(error)) throw new Error(error.userMessage);
    throw error;
  }
}
