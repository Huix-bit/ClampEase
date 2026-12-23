"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOfficer } from "@/lib/auth";
import { commit } from "@/lib/db/engine";
import { deployClamp, updateDeployment } from "@/lib/db/logic";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { todayInKualaLumpur } from "@/lib/format";
import { dataMode } from "@/lib/db/engine";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import type { ActionState } from "@/lib/types";
import { cleanVehicleInfo } from "@/lib/vehicle-info";

/**
 * Only the fine type id, vehicle and date are read from the form. The fine
 * description and amount come from fine_types and the responsible officer is the
 * signed-in OFFICER; any such fields a client adds are ignored. Vehicle fields are
 * validated here for both data modes (the RPCs re-check lengths); an empty
 * "Vehicle details" is filled with "Brand Model, colour".
 */
function deploymentFromForm(formData: FormData) {
  const field = (name: string) => String(formData.get(name) || "");
  const vehicle = cleanVehicleInfo({
    parkingNo: field("parkingNo"), vehicleBrand: field("vehicleBrand"), vehicleModel: field("vehicleModel"),
    vehicleColour: field("vehicleColour"), vehicleDetails: field("vehicleDetails"),
  });
  const deploymentDate = field("deploymentDate") || todayInKualaLumpur();
  // Both data modes; deploy_clamp / update_deployment_details re-check it from Migration 024.
  // A well-formed ISO date compares correctly as a string.
  if (/^\d{4}-\d{2}-\d{2}$/.test(deploymentDate) && deploymentDate > todayInKualaLumpur()) {
    throw new OpError("The deployment date cannot be in the future.");
  }
  return {
    fineTypeId: field("fineTypeId"),
    vehicleRegistration: field("vehicleRegistration"),
    vehicleDetails: vehicle.vehicleDetails,
    parkingNo: vehicle.parkingNo ?? "",
    vehicleBrand: vehicle.vehicleBrand,
    vehicleModel: vehicle.vehicleModel,
    vehicleColour: vehicle.vehicleColour,
    deploymentDate,
  };
}

/** Migration 021 RPC arguments; "" clears the parking no. on an edit. */
function vehicleRpcArgs(input: ReturnType<typeof deploymentFromForm>) {
  return {
    p_parking_no: input.parkingNo, p_vehicle_brand: input.vehicleBrand,
    p_vehicle_model: input.vehicleModel, p_vehicle_colour: input.vehicleColour,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireDeploymentOfficer(role: string) {
  if (role !== "OFFICER") throw new OpError("Only an Officer may deploy or edit a clamp deployment.");
}

/** OFFICER deploys an AVAILABLE inventory clamp. Supabase mode: `deploy_clamp` (Migrations 016/017).
 * No driver token is issued: drivers use the clamp's fixed QR and their plate. */
export async function createDeploymentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const officer = await requireOfficer();
  try {
    requireDeploymentOfficer(officer.role);
    const input = { ...deploymentFromForm(formData), clampId: String(formData.get("clampId") || "") };
    if (!UUID.test(input.clampId)) throw new OpError("Select an available clamp.");
    if (!UUID.test(input.fineTypeId)) throw new OpError("Select a fine type.");
    const clampId = dataMode() === "supabase"
      ? await callStaffRpc<string>("deploy_clamp", {
          p_clamp_id: input.clampId, p_fine_type_id: input.fineTypeId,
          p_registration: input.vehicleRegistration, p_vehicle_details: input.vehicleDetails,
          p_deployment_date: input.deploymentDate, ...vehicleRpcArgs(input),
        }, "write")
      : await commit((db) => deployClamp(db, input, officer.id));
    revalidatePath("/admin/clamps");
    revalidatePath("/admin/clamps");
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
      await callStaffRpc("update_deployment_details", {
        p_clamp_id: clampId, p_fine_type_id: input.fineTypeId,
        p_registration: input.vehicleRegistration, p_vehicle_details: input.vehicleDetails,
        p_deployment_date: input.deploymentDate, ...vehicleRpcArgs(input),
      }, "write");
    } else await commit((db) => updateDeployment(db, clampId, input, officer.id));
    revalidatePath("/admin/clamps");
    revalidatePath("/admin/clamps");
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
