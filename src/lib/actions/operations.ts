"use server";

import { revalidatePath } from "next/cache";
import { acknowledgeAlert, acknowledgeAssistance, confirmRemoval, markAvailable, recordLock, updateSystemSettings } from "@/lib/db/logic";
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
    // OFFICER only, matching `confirm_physical_lock` (Migration 016).
    if (officer.role !== "OFFICER") throw new OpError("Only an Officer may confirm physical LOCK.");
    if (formData.get("physicalLockConfirmed") !== "yes") {
      throw new OpError("Confirm that the clamp is physically attached and locked before recording LOCK.");
    }
    if (dataMode() === "supabase") await callStaffRpc("confirm_physical_lock", { p_clamp_id: clampId }, "write");
    else await commit((db) => recordLock(db, clampId, officer.id, "officer"));
    revalidatePath(`/admin/clamps/${clampId}`);
    revalidatePath("/admin/clamps");
    revalidatePath("/admin/dashboard");
    revalidatePath("/admin/clamps");
    redirect(`/admin/clamps/${clampId}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "The physical LOCK confirmation could not be recorded. Please try again." };
  }
}

/**
 * Returns a physically released clamp to service. `redeploy_clamp` (Migration 008)
 * accepts ADMIN or OFFICER, requires status RELEASED, expires stale unpaid driver
 * sessions and audits the change. `mark_clamp_available` only delegates to it.
 */
export async function redeployClampAction(clampId: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    if (officer.role !== "ADMIN" && officer.role !== "OFFICER") {
      throw new OpError("Only staff may return a clamp to service.");
    }
    if (formData.get("readyForRedeployment") !== "yes") {
      throw new OpError("Confirm that the released clamp has been inspected and is ready for its next deployment.");
    }
    if (dataMode() === "supabase") await callStaffRpc("redeploy_clamp", { p_clamp_id: clampId }, "write");
    else await commit((db) => markAvailable(db, clampId, officer.id));
    revalidatePath(`/admin/clamps/${clampId}`);
    revalidatePath("/admin/clamps");
    revalidatePath("/admin/clamps/release");
    revalidatePath("/admin/dashboard");
    redirect(`/admin/clamps/${clampId}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "The clamp could not be returned to service. Please try again." };
  }
}

/** ADMIN-only system settings. Supabase mode uses `update_system_settings` (Migration 013). */
export async function updateSystemSettingsAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    if (officer.role !== "ADMIN") throw new OpError("Only an administrator may change system settings.");
    const telegramNotificationsEnabled = formData.get("telegramNotificationsEnabled") === "on";
    if (dataMode() === "supabase") {
      await callStaffRpc("update_system_settings", { p_telegram_notifications_enabled: telegramNotificationsEnabled }, "write");
    } else {
      await commit((db) => updateSystemSettings(db, officer.id, telegramNotificationsEnabled));
    }
    revalidatePath("/admin/settings");
    return { notice: telegramNotificationsEnabled ? "Telegram notifications are enabled." : "Telegram notifications are disabled." };
  } catch (error) {
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "Settings could not be saved. Please try again." };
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
    revalidatePath("/admin/clamps/release");
    revalidatePath("/admin/payments");
    revalidatePath("/admin/dashboard");
  } catch (error) {
    if (isMissingSupabaseRpc(error)) throw new Error(error.userMessage);
    if (isSupabaseDatabaseError(error)) throw new Error(error.userMessage);
    throw error;
  }
}

/** ADMIN or OFFICER acknowledges a driver assistance request (Migration 018). */
export async function acknowledgeAssistanceAction(requestId: string, _formData: FormData) {
  void _formData;
  const officer = await requireOfficer();
  try {
    if (dataMode() === "supabase") await callStaffRpc("acknowledge_assistance_request", { p_request_id: requestId }, "write");
    else await commit((db) => acknowledgeAssistance(db, requestId, officer.id));
    revalidatePath("/admin/alerts");
    revalidatePath("/admin/dashboard");
  } catch (error) {
    if (isMissingSupabaseRpc(error)) throw new Error(error.userMessage);
    if (isSupabaseDatabaseError(error)) throw new Error(error.userMessage);
    throw error;
  }
}
