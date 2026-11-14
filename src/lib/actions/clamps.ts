"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOfficer } from "@/lib/auth";
import { commit } from "@/lib/db/engine";
import { registerNewDeployment, reissueSession, updateDeployment } from "@/lib/db/logic";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { todayInKualaLumpur } from "@/lib/format";
import { dataMode } from "@/lib/db/engine";
import { encryptToken, hashToken, newToken } from "@/lib/crypto";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import type { ActionState } from "@/lib/types";

function deploymentFromForm(formData: FormData, actorId: string) {
  const rawAmount = String(formData.get("fineAmount") ?? "").trim();
  return {
    clampCode: String(formData.get("clampCode") || ""),
    vehicleRegistration: String(formData.get("vehicleRegistration") || ""),
    vehicleDetails: String(formData.get("vehicleDetails") || ""),
    fineDescription: String(formData.get("fineDescription") || ""),
    fineAmount: rawAmount ? Number(rawAmount) : Number.NaN,
    deploymentDate: String(formData.get("deploymentDate") || todayInKualaLumpur()),
    officerId: String(formData.get("officerId") || actorId),
    deviceId: String(formData.get("deviceId") || ""),
  };
}

export async function createDeploymentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    const input = deploymentFromForm(formData, officer.id);
    const clampId = dataMode() === "supabase"
      ? await (async () => {
          const token = newToken();
          return callStaffRpc<string>("create_clamp_deployment", {
            p_clamp_code: input.clampCode.trim().toUpperCase(), p_device_id: input.deviceId || null,
            p_registration: input.vehicleRegistration, p_vehicle_details: input.vehicleDetails,
            p_fine_description: input.fineDescription, p_fine_amount: input.fineAmount,
            p_deployment_date: input.deploymentDate, p_officer_id: input.officerId,
            p_token_hash: hashToken(token), p_token_ciphertext: encryptToken(token),
            p_expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
          }, "write");
        })()
      : await commit((db) => registerNewDeployment(db, input, officer.id));
    revalidatePath("/admin/clamps");
    revalidatePath("/admin/vehicles");
    redirect(`/admin/clamps/${clampId}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "The clamp deployment could not be saved. Please try again." };
  }
}

export async function updateDeploymentAction(clampId: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    const input = deploymentFromForm(formData, officer.id);
    if (dataMode() === "supabase") {
      const token = newToken();
      await callStaffRpc("update_clamp_deployment", {
        p_clamp_id: clampId, p_registration: input.vehicleRegistration, p_vehicle_details: input.vehicleDetails,
        p_fine_description: input.fineDescription, p_fine_amount: input.fineAmount,
        p_deployment_date: input.deploymentDate, p_officer_id: input.officerId,
        p_token_hash: hashToken(token), p_token_ciphertext: encryptToken(token),
        p_expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
      }, "write");
    } else await commit((db) => updateDeployment(db, clampId, input, officer.id));
    revalidatePath("/admin/clamps");
    revalidatePath("/admin/vehicles");
    revalidatePath(`/admin/clamps/${clampId}`);
    redirect(`/admin/clamps/${clampId}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "The deployment could not be updated. Please try again." };
  }
}

export async function reissueDriverSessionAction(clampId: string, _formData: FormData) {
  void _formData;
  const officer = await requireOfficer();
  try {
    if (dataMode() === "supabase") {
      const token = newToken();
      await callStaffRpc("reissue_driver_session", {
        p_clamp_id: clampId, p_token_hash: hashToken(token), p_token_ciphertext: encryptToken(token),
        p_expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
      }, "write");
    } else await commit((db) => reissueSession(db, clampId, officer.id));
    revalidatePath(`/admin/clamps/${clampId}`);
    revalidatePath("/admin/clamps");
  } catch (error) {
    if (isMissingSupabaseRpc(error)) throw new Error(error.userMessage);
    if (isSupabaseDatabaseError(error)) throw new Error(error.userMessage);
    throw error;
  }
}
