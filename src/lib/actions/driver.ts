"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { OpError, rethrowIfRedirect } from "@/lib/errors";
import { commit, dataMode } from "@/lib/db/engine";
import { completeSimulatedPayment, failSimulatedPayment, openDriverSession, savePayer } from "@/lib/db/logic";
import { openVerifiedDriver } from "@/lib/driver";
import { driverClientId, readDriverSession, setDriverSession } from "@/lib/auth";
import { recordDriverAssistance } from "@/lib/device";
import { sendDeviceTelegram } from "@/lib/telegram";
import { tooManyAttempts } from "@/lib/rate-limit";
import { hashToken, newToken } from "@/lib/crypto";
import { appUrl } from "@/lib/format";
import { demoBankChoice } from "@/lib/demo-bank";
import { checkoutContext, demoBankAvailable, onlinePaymentsConfigured, recordCheckout, simulatedPaymentsAvailable, stripeClient } from "@/lib/payments";
import { callStaffRpc, isMissingSupabaseRpc, isSupabaseDatabaseError } from "@/lib/supabase/rpc";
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

const HELP_MESSAGES = {
  ACCEPTED: "Your request has been sent. An officer has been notified and will come to the clamp. Please stay near your vehicle.",
  DEDUPED: "Help has already been requested for this clamp. An officer has been notified. Please stay near your vehicle.",
  RATE_LIMITED: "Too many help requests from this device. Please wait a few minutes before trying again.",
  UNAVAILABLE: "Help cannot be requested for this clamp online. Please contact the officer on site.",
} as const;

/**
 * Driver "Seek for Help". The clamp comes only from what the driver already holds:
 * the fixed QR token on the clamp (`clampToken`), or, with `clampToken === null`, the
 * plate-verified session in this browser's HttpOnly cookie. A typed Clamp ID is never
 * accepted, so nobody can page officers about a clamp they are not standing at.
 * The officer is told through the assistance list and the existing ASSIST Telegram
 * message; the driver only ever sees one of the four HELP_MESSAGES.
 */
// Bound to the clamp token in the page; the form's previous state and fields are not read.
export async function requestHelpAction(clampToken: string | null): Promise<ActionState> {
  try {
    const keys = await clientKeys();
    if (tooManyAttempts(`assist:${keys.cookieKey}`, 3, 15 * 60 * 1000) || tooManyAttempts(`assist:${keys.ipKey}`, 10, 15 * 60 * 1000)) {
      return { error: HELP_MESSAGES.RATE_LIMITED };
    }
    let sessionToken: string | null = null;
    let registration: string | null = null;
    if (clampToken === null) {
      // An expired fine still counts: the vehicle is clamped and can no longer be paid online.
      const verified = await openVerifiedDriver();
      if (verified.kind === "none") return { error: "Your session has ended. Scan the clamp QR to request help." };
      const session = await readDriverSession();
      sessionToken = verified.sessionToken;
      registration = session?.registration ?? null;
    } else if (!QR_TOKEN.test(clampToken)) {
      return { error: HELP_MESSAGES.UNAVAILABLE };
    }

    const result = await recordDriverAssistance({
      clampToken, sessionToken, registration, clientKeys: [keys.cookieKey, keys.ipKey],
    });
    if (result.status === "ACCEPTED") {
      if (result.notify) {
        const sent = await sendDeviceTelegram(result.notify);
        if (!sent.notified) console.warn("[assist] telegram not sent:", sent.error);
      }
      return { notice: HELP_MESSAGES.ACCEPTED };
    }
    if (result.status === "DEDUPED") return { notice: HELP_MESSAGES.DEDUPED };
    if (result.status === "RATE_LIMITED") return { error: HELP_MESSAGES.RATE_LIMITED };
    return { error: HELP_MESSAGES.UNAVAILABLE };
  } catch (error) {
    console.error("[assist]", error instanceof Error ? error.message : error);
    return { error: "Help could not be requested right now. Please contact the officer on site." };
  }
}

/**
 * Stripe Checkout for the driver's plate-matched session. The amount always comes
 * from the payments row in the database; the form posts nothing else. An open
 * Checkout Session for the same payment is reused instead of creating another.
 */
export async function startCheckoutAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  // Per page-render attempt id: a double-click reuses one Stripe session, a retry gets a new one.
  const attempt = String(formData.get("attempt") || "");
  try {
    if (!/^[a-f0-9]{16}$/.test(attempt)) return { error: "Please reload the page and try again." };
    const verified = await openVerifiedDriver();
    if (verified.kind !== "verified") return { error: "Your session has ended. Scan the clamp QR and enter your registration again." };
    const stripe = stripeClient();
    if (!stripe || !onlinePaymentsConfigured()) return { error: "Online payment is not available right now. Please contact the officer on site." };
    const context = await checkoutContext(verified.sessionToken);
    if (!context) return { error: "This fine cannot be paid online right now. Please contact the officer on site." };
    if (context.openSession) redirect(context.openSession.url);

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      currency: "myr",
      payment_method_types: ["card", "fpx"],
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "myr",
          unit_amount: context.amountMinor,
          product_data: { name: `ClampEase fine ${context.paymentReference}`, description: `${context.clampCode} · ${context.vehicleRegistration} · ${context.fineDescription}`.slice(0, 500) },
        },
      }],
      client_reference_id: context.paymentId,
      metadata: { payment_id: context.paymentId, payment_reference: context.paymentReference, clamp_code: context.clampCode },
      payment_intent_data: { metadata: { payment_id: context.paymentId, payment_reference: context.paymentReference } },
      success_url: `${appUrl()}/pay/session/return?checkout={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl()}/pay/session?checkout=cancelled`,
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
    }, { idempotencyKey: `checkout:${context.paymentId}:${attempt}` });
    if (!session.url || !session.id) throw new Error("Stripe returned no checkout URL");
    await recordCheckout(verified.sessionToken, { id: session.id, url: session.url, expiresAt: new Date((session.expires_at || 0) * 1000).toISOString() });
    redirect(session.url);
  } catch (error) {
    rethrowIfRedirect(error);
    console.error("[checkout]", error instanceof Error ? error.message : error);
    return { error: "Online payment could not be started. Please try again in a moment." };
  }
}

/** Local demo only (see simulatedPaymentsAvailable). */
export async function simulatedPaymentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    if (!simulatedPaymentsAvailable()) return { error: "Simulated payments are not available on this server." };
    const verified = await openVerifiedDriver();
    if (verified.kind !== "verified") return { error: "Your session has ended. Scan the clamp QR and enter your registration again." };
    const { sessionToken } = verified;

    const outcome = String(formData.get("outcome") || "");
    if (outcome !== "paid" && outcome !== "failed") return { error: "Choose a payment simulation result." };

    await commit((db) => {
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
    if (error instanceof OpError) return { error: error.message };
    return { error: "The payment simulation could not be completed. Please try again." };
  }
}

/** Demo bank only: saves the payer's name and phone, then opens the fictional bank for the chosen bank name. */
export async function startDemoBankAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    if (!demoBankAvailable()) return { error: "The demo bank is not available on this server." };
    const verified = await openVerifiedDriver();
    if (verified.kind !== "verified") return { error: "Your session has ended. Scan the clamp QR and enter your registration again." };
    const bank = demoBankChoice(formData.get("bank"));
    if (bank === null) return { error: "Choose your bank." };
    const { sessionToken } = verified;
    await commit((db) => savePayer(db, sessionToken, {
      fullName: String(formData.get("fullName") || ""),
      phone: String(formData.get("phone") || ""),
      email: String(formData.get("email") || ""),
    }));
    redirect(`/pay/demo-bank?bank=${bank}`);
  } catch (error) {
    rethrowIfRedirect(error);
    if (error instanceof OpError) return { error: error.message };
    return { error: "The demo bank could not be opened. Please try again." };
  }
}

/**
 * Demo bank only (see demoBankAvailable): Approve or Decline settles through the simulated
 * path, which re-checks the session, clamp and payment state on the server. Approve leaves
 * the clamp PAID_AWAITING_REMOVAL; Decline records a failed attempt (nothing charged) and
 * returns to the fine page with the payer's saved details and bank choice.
 */
export async function demoBankAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    if (!demoBankAvailable()) return { error: "The demo bank is not available on this server." };
    const verified = await openVerifiedDriver();
    if (verified.kind !== "verified") return { error: "Your session has ended. Scan the clamp QR and enter your registration again." };
    const decision = String(formData.get("decision") || "");
    if (decision !== "approve" && decision !== "decline") return { error: "Choose Approve or Decline." };
    const bank = demoBankChoice(formData.get("bank"));
    const { sessionToken } = verified;
    await commit((db) => {
      if (decision === "approve") completeSimulatedPayment(db, sessionToken);
      else failSimulatedPayment(db, sessionToken);
    });
    redirect(decision === "approve" ? DRIVER_SESSION_PATH : `${DRIVER_SESSION_PATH}?checkout=declined${bank === null ? "" : `&bank=${bank}`}`);
  } catch (error) {
    rethrowIfRedirect(error);
    // A repeated click or a resubmitted page after success: show the confirmation, never a second payment.
    if (error instanceof OpError && error.code === "ALREADY_PAID") redirect(DRIVER_SESSION_PATH);
    if (error instanceof OpError) return { error: error.message };
    return { error: "The demo bank could not complete the payment. Please try again." };
  }
}
