"use server";

import { revalidatePath } from "next/cache";
import { requireOfficer } from "@/lib/auth";
import { addClamp, createFineType, rotateClampQr, rotateDeviceSecret, setFineTypeActive, updateClampDevice, updateFineType } from "@/lib/db/logic";
import { encryptToken, hashToken, newToken } from "@/lib/crypto";
import { commit, dataMode } from "@/lib/db/engine";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import type { ActionState } from "@/lib/types";

/**
 * ADMIN-only fine type and clamp inventory management. Supabase mode calls the
 * Migration 016 RPCs, which re-check the trusted ADMIN claim and audit each change.
 */
function catalogError(error: unknown, fallback: string): ActionState {
  // requireOfficer() redirects a signed-out user; never swallow that.
  rethrowIfRedirect(error);
  if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
  if (error instanceof OpError) return { error: error.message };
  if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
  return { error: fallback };
}

async function requireAdmin() {
  const officer = await requireOfficer();
  if (officer.role !== "ADMIN") throw new OpError("Only an administrator may change fine types or the clamp inventory.");
  return officer;
}

function amountFrom(formData: FormData) {
  const raw = String(formData.get("amountRm") ?? "").trim();
  return /^\d{1,6}(\.\d{1,2})?$/.test(raw) ? Number(raw) : Number.NaN;
}

export async function createFineTypeAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const officer = await requireAdmin();
    const input = {
      code: String(formData.get("code") || ""),
      description: String(formData.get("description") || ""),
      amountRm: amountFrom(formData),
    };
    if (dataMode() === "supabase") {
      await callStaffRpc("create_fine_type", { p_code: input.code, p_description: input.description, p_amount_rm: input.amountRm }, "write");
    } else await commit((db) => createFineType(db, officer.id, input));
    revalidatePath("/admin/management/fine-types");
    return { notice: `Fine type ${input.code.trim().toUpperCase()} added.` };
  } catch (error) {
    return catalogError(error, "The fine type could not be added. Please try again.");
  }
}

export async function updateFineTypeAction(fineTypeId: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const officer = await requireAdmin();
    const input = { description: String(formData.get("description") || ""), amountRm: amountFrom(formData) };
    if (dataMode() === "supabase") {
      await callStaffRpc("update_fine_type", { p_fine_type_id: fineTypeId, p_description: input.description, p_amount_rm: input.amountRm }, "write");
    } else await commit((db) => updateFineType(db, officer.id, fineTypeId, input));
    revalidatePath("/admin/management/fine-types");
    return { notice: "Saved. Existing deployments keep their recorded amount." };
  } catch (error) {
    return catalogError(error, "The fine type could not be saved. Please try again.");
  }
}

export async function setFineTypeActiveAction(fineTypeId: string, active: boolean, _previous: ActionState, _formData: FormData): Promise<ActionState> {
  void _formData;
  try {
    const officer = await requireAdmin();
    if (dataMode() === "supabase") {
      await callStaffRpc("set_fine_type_active", { p_fine_type_id: fineTypeId, p_active: active }, "write");
    } else await commit((db) => setFineTypeActive(db, officer.id, fineTypeId, active));
    revalidatePath("/admin/management/fine-types");
    return { notice: active ? "Fine type reactivated." : "Fine type deactivated." };
  } catch (error) {
    return catalogError(error, "The fine type could not be updated. Please try again.");
  }
}

export async function addClampAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const officer = await requireAdmin();
    const code = String(formData.get("clampCode") || "");
    const deviceId = String(formData.get("deviceId") || "").trim() || null;
    if (dataMode() === "supabase") {
      // Each clamp gets one fixed driver QR token; only its hash and an encrypted copy are stored.
      const qrToken = newToken();
      await callStaffRpc("register_clamp", {
        p_clamp_code: code, p_device_id: deviceId, p_qr_token_hash: hashToken(qrToken), p_qr_token_ciphertext: encryptToken(qrToken),
      }, "write");
    } else await commit((db) => addClamp(db, officer.id, code, deviceId));
    revalidatePath("/admin/clamps/inventory");
    revalidatePath("/admin/clamps");
    return { notice: `${code.trim().toUpperCase()} added to the inventory.` };
  } catch (error) {
    return catalogError(error, "The clamp could not be added. Please try again.");
  }
}

export async function updateClampDeviceAction(clampId: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const officer = await requireAdmin();
    const deviceId = String(formData.get("deviceId") || "").trim() || null;
    if (dataMode() === "supabase") {
      await callStaffRpc("update_clamp_device", { p_clamp_id: clampId, p_device_id: deviceId }, "write");
    } else await commit((db) => updateClampDevice(db, officer.id, clampId, deviceId));
    revalidatePath("/admin/clamps/inventory");
    revalidatePath(`/admin/clamps/${clampId}`);
    return { notice: "Device ID saved." };
  } catch (error) {
    return catalogError(error, "The device ID could not be saved. Please try again.");
  }
}

/** ADMIN issues or rotates a clamp's fixed QR; the previous QR stops working immediately (audited). */
export async function rotateClampQrAction(clampId: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const officer = await requireAdmin();
    if (formData.get("confirmRotate") !== "yes") throw new OpError("Confirm that the old QR label will stop working.");
    if (dataMode() === "supabase") {
      const qrToken = newToken();
      await callStaffRpc("rotate_clamp_qr", { p_clamp_id: clampId, p_qr_token_hash: hashToken(qrToken), p_qr_token_ciphertext: encryptToken(qrToken) }, "write");
    } else await commit((db) => rotateClampQr(db, officer.id, clampId));
    revalidatePath(`/admin/clamps/${clampId}/qr`);
    revalidatePath("/admin/clamps/inventory");
    return { notice: "A new QR was issued. Print and attach it; the old label no longer works." };
  } catch (error) {
    return catalogError(error, "The QR could not be rotated. Please try again.");
  }
}

export type DeviceSecretState = ActionState & { secret?: string; deviceId?: string };

/**
 * ADMIN issues or rotates a clamp's device secret. The plaintext is returned in
 * this one response only (to copy into firmware secrets.h); it is stored
 * encrypted and can never be shown again. Audited.
 */
export async function rotateDeviceSecretAction(clampId: string, _previous: DeviceSecretState, formData: FormData): Promise<DeviceSecretState> {
  try {
    const officer = await requireAdmin();
    if (formData.get("confirmRotate") !== "yes") throw new OpError("Confirm that the device must be reflashed with the new secret.");
    const secret = dataMode() === "supabase"
      ? await callStaffRpc<string>("rotate_device_secret", { p_clamp_id: clampId }, "write")
      : await commit((db) => rotateDeviceSecret(db, officer.id, clampId));
    revalidatePath(`/admin/clamps/${clampId}/device`);
    revalidatePath("/admin/clamps/inventory");
    return { notice: "Copy this secret into firmware secrets.h now. It will not be shown again.", secret };
  } catch (error) {
    return catalogError(error, "The device secret could not be issued. Please try again.");
  }
}
