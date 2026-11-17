"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { commit, dataMode } from "@/lib/db/engine";
import { completeSimulatedPayment, failSimulatedPayment, openDriverSession, savePayer } from "@/lib/db/logic";
import { openVerifiedDriver } from "@/lib/driver";
import { driverClientId, setDriverSession } from "@/lib/auth";
import { tooManyAttempts } from "@/lib/rate-limit";
import { encryptToken, hashToken, newToken } from "@/lib/crypto";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
import { normalisePhone } from "@/lib/registration";
import type { ActionState, DriverOutcome } from "@/lib/types";

const DRIVER_SESSION_PATH = "/pay/session";
const MAX_REGISTRATION_LENGTH = 20;
const MAX_CLAMP_CODE_LENGTH = 40;
const QR_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** One message for every non-match, so the form never reveals whether a clamp is deployed or whose car it holds. */
const NO_MATCH = "No matching fine was found. Check the clamp and registration number, or contact the officer on site.";
const LOCKED = "Too many attempts from this device. Please wait before trying again, or contact the officer on site.";

/** Client keys for the per-client attempt limit: this browser (cookie) and its IP. Never the clamp. */
async function clientKeys() {
  const cookieId = await driverClientId();
  const headerList = await headers();
  const ip = (headerList.get("x-forwarded-for")?.split(",")[0] || headerList.get("x-real-ip") || "unknown").trim();
  return { cookieKey: `c:${hashToken(`driver-client:${cookieId}`)}`, ipKey: `i:${hashToken(`driver-ip:${ip}`)}` };
}

/**
 * Driver entry point for a scanned clamp QR (`clampToken`) or the typed Clamp ID
 * fallback (`clampToken === null`). On a plate match the database re-keys the
 * current deployment's session to a fresh token held only in this browser's
 * HttpOnly cookie, and the driver continues at /pay/session.
 */
export async function openDriverSessionAction(clampToken: string | null, _previous: ActionState, formData: FormData): Promise<ActionState> {
  const registration = String(formData.get("registration") || "");
  const clampCode = clampToken === null ? String(formData.get("clampCode") || "").trim() : null;
  if (!registration.trim() || registration.length > MAX_REGISTRATION_LENGTH) return { error: "Enter the vehicle registration number." };
  if (clampToken === null && (!clampCode || clampCode.length > MAX_CLAMP_CODE_LENGTH)) return { error: "Enter the Clamp ID printed on the clamp." };

  try {
    const keys = await clientKeys();
    // In-process first line of defence; the database enforces the same per-client limits.
    if (tooManyAttempts(`driver:${keys.cookieKey}`, 8, 15 * 60 * 1000) || tooManyAttempts(`driver:${keys.ipKey}`, 30, 15 * 60 * 1000)) {
      return { error: LOCKED };
    }
    const token = clampToken && QR_TOKEN.test(clampToken) ? clampToken : null;
    if (clampToken !== null && !token) return { error: NO_MATCH };

    const sessionToken = newToken();
    const input = {
      clampToken: token, clampCode, registration,
      clientKeys: [keys.cookieKey, keys.ipKey], sessionTokenHash: hashToken(sessionToken),
    };
    const result: { outcome: DriverOutcome; paymentId: string | null } = dataMode() === "supabase"
      ? await (async () => {
          const rows = await callStaffRpc<Array<{ outcome: DriverOutcome; payment_id: string | null }>>("open_driver_session", {
            p_clamp_token: input.clampToken, p_clamp_code: input.clampCode, p_registration: input.registration,
            p_client_keys: input.clientKeys, p_session_token_hash: input.sessionTokenHash,
          }, "write");
          return { outcome: rows?.[0]?.outcome ?? "NO_MATCH", paymentId: rows?.[0]?.payment_id ?? null };
        })()
      : await commit((db) => openDriverSession(db, input));

    if (result.outcome === "LOCKED") return { error: LOCKED };
    if (result.outcome !== "MATCH" || !result.paymentId) return { error: NO_MATCH };
    await setDriverSession(result.paymentId, sessionToken, registration);
    redirect(DRIVER_SESSION_PATH);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: "Vehicle verification is unavailable right now. Please try again." };
    return { error: "Vehicle verification is unavailable right now. Please try again." };
  }
}

export async function simulatedPaymentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const verified = await openVerifiedDriver();
    if (verified.kind !== "verified") return { error: "Your session has ended. Scan the clamp QR and enter your registration again." };
    const { sessionToken } = verified;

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
    redirect(DRIVER_SESSION_PATH);
  } catch (error) {
    rethrowIfRedirect(error);
    if (isMissingSupabaseRpc(error)) return { error: error.userMessage };
    if (error instanceof OpError) return { error: error.message };
    if (isSupabaseDatabaseError(error)) return { error: error.userMessage };
    return { error: "The payment simulation could not be completed. Please try again." };
  }
}
