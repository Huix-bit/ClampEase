import "server-only";
import { commit, dataMode, read } from "@/lib/db/engine";
import { driverReceiptToken, expirePaymentIfNeeded, paymentBySessionToken } from "@/lib/db/logic";
import { driverContext, getDriverSessionStatus } from "@/lib/queries";
import { readDriverSession } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";
import { callStaffRpc, isMissingSupabaseRpc } from "@/lib/supabase/rpc";

/**
 * Resolves the plate-matched driver session held in this browser's HttpOnly cookie
 * (Migration 017). The session is bound to one payment; a later redeployment of the
 * clamp, a corrected plate or a newer match elsewhere ends it.
 */
export async function openVerifiedDriver() {
  const session = await readDriverSession();
  if (!session) return { kind: "none" as const };
  const { sessionToken, paymentId, registration } = session;

  if (dataMode() === "supabase") {
    const status = await getDriverSessionStatus(sessionToken);
    if (status === "INVALID") return { kind: "none" as const };
    if (status === "EXPIRED") return { kind: "expired" as const, sessionToken };
    const identity = await callStaffRpc<string | null>("driver_session_identity", { p_session_token: sessionToken });
    if (!identity || identity !== paymentId) return { kind: "none" as const };
    const context = await driverContext(sessionToken, registration);
    if (!context || context.paymentId !== paymentId) return { kind: "none" as const };
    return { kind: "verified" as const, context, sessionToken };
  }

  await commit((db) => {
    const payment = paymentBySessionToken(db, sessionToken);
    if (payment) expirePaymentIfNeeded(db, payment);
  });
  const context = await driverContext(sessionToken);
  if (!context || context.paymentId !== paymentId) return { kind: "none" as const };
  if (context.paymentStatus === "EXPIRED") return { kind: "expired" as const, sessionToken };
  return { kind: "verified" as const, context, sessionToken };
}

export const RECEIPT_UNAVAILABLE = "Receipt unavailable. Please contact the officer.";

/**
 * Whether a PAID payment with no receipt link yet may still get one. Only in Supabase
 * mode, where the receipt can follow the payment shortly. A local demo payment gets
 * its receipt in the same step, so a missing link there (for example a receipt token
 * that no longer decrypts) is final and the driver must not be told to wait.
 */
export function receiptMayStillArrive() {
  return dataMode() === "supabase";
}

/** The per-payment receipt link; it stays valid after the clamp is redeployed. */
export async function paidReceiptPath(sessionToken: string) {
  if (dataMode() === "supabase") {
    try {
      const ciphertext = await callStaffRpc<string | null>("driver_receipt_ciphertext", { p_session_token: sessionToken });
      const token = ciphertext ? decryptToken(ciphertext) : null;
      return token ? `/receipt/${token}` : null;
    } catch (error) {
      if (isMissingSupabaseRpc(error)) return null;
      throw error;
    }
  }
  return read((db) => {
    const token = driverReceiptToken(db, sessionToken);
    return token ? `/receipt/${token}` : null;
  });
}
