import "server-only";
import { commit, read } from "@/lib/db/engine";
import { driverReceiptToken, expirePaymentIfNeeded, paymentBySessionToken } from "@/lib/db/logic";
import { driverContext, getDriverSessionStatus } from "@/lib/queries";
import { verifiedPaymentId, verifiedVehicleRegistration } from "@/lib/auth";
import { dataMode } from "@/lib/db/engine";
import { decryptToken } from "@/lib/crypto";
import { callStaffRpc, isMissingSupabaseRpc } from "@/lib/supabase/rpc";

export async function prepareDriverLink(sessionToken: string) {
  if (dataMode() === "supabase") return driverContext(sessionToken);
  await commit((db) => {
    const payment = paymentBySessionToken(db, sessionToken);
    if (payment) expirePaymentIfNeeded(db, payment);
  });
  return driverContext(sessionToken);
}

export async function openVerifiedDriver(sessionToken: string) {
  if (dataMode() === "supabase") {
    const status = await getDriverSessionStatus(sessionToken);
    if (status === "INVALID") return { kind: "invalid" as const };
    if (status === "EXPIRED") return { kind: "expired" as const };
    const paymentId = await callStaffRpc<string | null>("driver_session_identity", { p_session_token: sessionToken });
    if (!paymentId) return { kind: "invalid" as const };
    const verifiedId = await verifiedPaymentId(sessionToken);
    const registration = await verifiedVehicleRegistration(sessionToken);
    if (!verifiedId || verifiedId !== paymentId || !registration) return { kind: "unverified" as const };
    const context = await driverContext(sessionToken, registration);
    if (!context || context.paymentId !== verifiedId) return { kind: "unverified" as const };
    return { kind: "verified" as const, context };
  }
  const context = await prepareDriverLink(sessionToken);
  if (!context) return { kind: "invalid" as const };
  if (context.paymentStatus === "EXPIRED") return { kind: "expired" as const };
  if (context.paymentStatus !== "PAID" && new Date(context.expiresAt).getTime() <= Date.now()) {
    return { kind: "expired" as const };
  }
  const paymentId = await verifiedPaymentId(sessionToken);
  if (!paymentId || paymentId !== context.paymentId) return { kind: "unverified" as const };
  return { kind: "verified" as const, context };
}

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
