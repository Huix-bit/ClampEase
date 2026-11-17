"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOfficer } from "@/lib/auth";
import { commit } from "@/lib/db/engine";
import { deployClamp, reissueSession, updateDeployment } from "@/lib/db/logic";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { todayInKualaLumpur } from "@/lib/format";
import { dataMode } from "@/lib/db/engine";
import { encryptToken, hashToken, newToken } from "@/lib/crypto";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import type { ActionState } from "@/lib/types";

/**
 * Only the fine type id, vehicle and date are read from the form. The fine
 * description and amount come from fine_types and the responsible officer is the
 * signed-in OFFICER; any such fields a client adds are ignored.
 */
function deploymentFromForm(formData: FormData) {
  return {
    fineTypeId: String(formData.get("fineTypeId") || ""),
    vehicleRegistration: String(formData.get("vehicleRegistration") || ""),
    vehicleDetails: String(formData.get("vehicleDetails") || ""),
    deploymentDate: String(formData.get("deploymentDate") || todayInKualaLumpur()),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireDeploymentOfficer(role: string) {
  if (role !== "OFFICER") throw new OpError("Only an Officer may deploy or edit a clamp deployment.");
}

/** OFFICER deploys an AVAILABLE inventory clamp. Supabase mode: `deploy_clamp` (Migration 016). */
export async function createDeploymentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    requireDeploymentOfficer(officer.role);
    const input = { ...deploymentFromForm(formData), clampId: String(formData.get("clampId") || "") };
    if (!UUID.test(input.clampId)) throw new OpError("Select an available clamp.");
    if (!UUID.test(input.fineTypeId)) throw new OpError("Select a fine type.");
    const clampId = dataMode() === "supabase"
      ? await (async () => {
          const token = newToken();
          return callStaffRpc<string>("deploy_clamp", {
            p_clamp_id: input.clampId, p_fine_type_id: input.fineTypeId,
            p_registration: input.vehicleRegistration, p_vehicle_details: input.vehicleDetails,
            p_deployment_date: input.deploymentDate,
            p_token_hash: hashToken(token), p_token_ciphertext: encryptToken(token),
            p_expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
          }, "write");
        })()
      : await commit((db) => deployClamp(db, input, officer.id));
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

/** OFFICER edits an unpaid deployment. Supabase mode: `update_deployment_details` (Migration 016). */
export async function updateDeploymentAction(clampId: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    requireDeploymentOfficer(officer.role);
    const input = deploymentFromForm(formData);
    if (!UUID.test(input.fineTypeId)) throw new OpError("Select a fine type.");
    if (dataMode() === "supabase") {
      const token = newToken();
      await callStaffRpc("update_deployment_details", {
        p_clamp_id: clampId, p_fine_type_id: input.fineTypeId,
        p_registration: input.vehicleRegistration, p_vehicle_details: input.vehicleDetails,
        p_deployment_date: input.deploymentDate,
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
