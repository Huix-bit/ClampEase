"use server";

import { redirect } from "next/navigation";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { commit } from "@/lib/db/engine";
import { completeSimulatedPayment, failSimulatedPayment, savePayer, verifyRegistration } from "@/lib/db/logic";
import { openVerifiedDriver } from "@/lib/driver";
import { setDriverVerification } from "@/lib/auth";
import { tooManyAttempts } from "@/lib/rate-limit";
import { dataMode } from "@/lib/db/engine";
import { encryptToken, hashToken, newToken } from "@/lib/crypto";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import { getDriverSessionStatus } from "@/lib/queries";
import { normalisePhone } from "@/lib/registration";
import type { ActionState } from "@/lib/types";

const VERIFY_WINDOW_MS = 10 * 60 * 1000;
const VERIFY_MAX_ATTEMPTS = 12;
const MAX_REGISTRATION_LENGTH = 20;

export async function verifyVehicleAction(sessionToken: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  // Application-level throttle keyed on the session token. The database also
  // enforces a rolling window with escalating lockouts, so a caller cannot bypass
  // the limit by hitting PostgREST directly.
  if (tooManyAttempts(`verify:${hashToken(sessionToken)}`, VERIFY_MAX_ATTEMPTS, VERIFY_WINDOW_MS)) {
    return { error: "Too many verification attempts. Please wait a few minutes and try again." };
  }

  const registration = String(formData.get("registration") || "");
  if (registration.length > MAX_REGISTRATION_LENGTH) {
    return { error: "Enter a valid vehicle registration number." };
  }

  try {
    const result = dataMode() === "supabase"
      ? await (async () => {
          const paymentId = await callStaffRpc<string | null>("verify_driver_session_for_app", {
            p_session_token: sessionToken, p_vehicle_registration: registration,
          }, "write");
          return { paymentId: paymentId || null, error: paymentId ? null : "Vehicle verification failed." };
        })()
      : await commit((db) => verifyRegistration(db, sessionToken, registration));
    if (!result.paymentId) {
      if (dataMode() === "supabase" && await getDriverSessionStatus(sessionToken) === "EXPIRED") {
        return { error: "This payment link has expired. Please contact the officer on site." };
      }
      return { error: result.error || "Vehicle verification failed. Please try again." };
    }
    await setDriverVerification(result.paymentId, sessionToken, registration);
    redirect(`/pay/${encodeURIComponent(sessionToken)}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "Vehicle verification is unavailable right now. Please try again." };
  }
}

export async function simulatedPaymentAction(sessionToken: string, _previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const verified = await openVerifiedDriver(sessionToken);
    if (verified.kind !== "verified") return { error: "Verify the vehicle registration before continuing." };

    const outcome = String(formData.get("outcome") || "");
    if (outcome !== "paid" && outcome !== "failed") return { error: "Choose a payment simulation result." };

    if (dataMode() === "supabase") {
      const receiptToken = newToken();
      await callStaffRpc("settle_simulated_payment_dev_only", {
        p_session_token: sessionToken,
        p_registration: verified.context.vehicleRegistration,
        p_outcome: outcome,
        p_payer_name: String(formData.get("fullName") || "").trim(),
        p_payer_phone: normalisePhone(String(formData.get("phone") || "")),
        p_payer_email: String(formData.get("email") || "").trim(),
        p_receipt_token_hash: hashToken(receiptToken),
        p_receipt_token_ciphertext: encryptToken(receiptToken),
      }, "write");
    } else await commit((db) => {
      savePayer(db, sessionToken, {
        fullName: String(formData.get("fullName") || ""),
        phone: String(formData.get("phone") || ""),
        email: String(formData.get("email") || ""),
      });
      if (outcome === "paid") completeSimulatedPayment(db, sessionToken);
      else failSimulatedPayment(db, sessionToken);
    });
    redirect(`/pay/${encodeURIComponent(sessionToken)}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "The payment simulation could not be completed. Please try again." };
  }
}
