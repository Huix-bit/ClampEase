import "server-only";
import Stripe from "stripe";
import { commit, dataMode, read } from "@/lib/db/engine";
import { applyStripeEventLocal, checkoutContextLocal, checkoutStateLocal, recordCheckoutLocal, type CheckoutContext } from "@/lib/db/logic";
import { anonSupabaseClient } from "@/lib/supabase/anon";
import type { CheckoutState, StripeEventInput, StripeEventOutcome } from "@/lib/types";

/**
 * Stripe client (server only). STRIPE_API_BASE points the SDK at a local fake
 * Stripe API for tests; it is never set in Production.
 */
export function stripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) return null;
  const base = process.env.STRIPE_API_BASE?.trim();
  if (base) {
    const url = new URL(base);
    return new Stripe(key, { host: url.hostname, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)), protocol: url.protocol === "https:" ? "https" : "http", maxNetworkRetries: 0 });
  }
  return new Stripe(key, { maxNetworkRetries: 2 });
}

export function onlinePaymentsConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim() && (dataMode() === "local" || process.env.WEBHOOK_INGEST_SECRET?.trim()));
}

/** The server-held secret that authorises the Migration 019 payment RPCs. */
function ingestSecret() {
  const secret = process.env.WEBHOOK_INGEST_SECRET?.trim();
  if (!secret || secret.length < 32) throw new Error("WEBHOOK_INGEST_SECRET is not configured.");
  return secret;
}

export async function checkoutContext(sessionToken: string): Promise<CheckoutContext | null> {
  if (dataMode() !== "supabase") return read((db) => checkoutContextLocal(db, sessionToken));
  const { data, error } = await anonSupabaseClient().rpc("payment_checkout_context", { p_ingest_secret: ingestSecret(), p_session_token: sessionToken });
  if (error) throw new Error(`payment_checkout_context failed (${error.code || "unknown"})`);
  const row = (data as Record<string, unknown>[] | null)?.[0];
  if (!row) return null;
  return {
    paymentId: String(row.payment_id), paymentReference: String(row.payment_reference), amountMinor: Number(row.amount_minor), currency: "myr",
    clampCode: String(row.clamp_code), vehicleRegistration: String(row.vehicle_registration), fineDescription: String(row.fine_description),
    openSession: row.open_session_id ? { id: String(row.open_session_id), url: String(row.open_session_url), expiresAt: String(row.open_session_expires_at) } : null,
    checkoutStatus: row.checkout_status === "OPEN" || row.checkout_status === "PROCESSING" ? row.checkout_status : null,
  };
}

export async function recordCheckout(sessionToken: string, session: { id: string; url: string; expiresAt: string }) {
  if (dataMode() !== "supabase") return commit((db) => recordCheckoutLocal(db, sessionToken, session));
  const { error } = await anonSupabaseClient().rpc("record_checkout_session", {
    p_ingest_secret: ingestSecret(), p_session_token: sessionToken, p_checkout_session_id: session.id, p_checkout_url: session.url, p_expires_at: session.expiresAt,
  });
  if (error) throw new Error(`record_checkout_session failed (${error.code || "unknown"})`);
}

export async function applyStripeEvent(input: StripeEventInput): Promise<StripeEventOutcome> {
  if (dataMode() !== "supabase") return commit((db) => applyStripeEventLocal(db, input));
  const { data, error } = await anonSupabaseClient().rpc("apply_stripe_event", {
    p_ingest_secret: ingestSecret(), p_event_id: input.eventId, p_event_type: input.eventType, p_checkout_session_id: input.checkoutSessionId,
    p_payment_id: input.paymentId, p_session_payment_status: input.sessionPaymentStatus, p_amount_total: input.amountTotal, p_currency: input.currency,
    p_payment_intent: input.paymentIntent, p_payment_method: input.paymentMethod, p_receipt_token_hash: input.receiptTokenHash, p_receipt_token_ciphertext: input.receiptTokenCiphertext,
  });
  if (error) throw new Error(`apply_stripe_event failed (${error.code || "unknown"})`);
  return data as StripeEventOutcome;
}

/** Status only, for the driver's return page. Never trusts the Stripe redirect. */
export async function checkoutState(sessionToken: string): Promise<CheckoutState> {
  if (dataMode() !== "supabase") return read((db) => checkoutStateLocal(db, sessionToken));
  const { data, error } = await anonSupabaseClient().rpc("driver_checkout_state", { p_session_token: sessionToken });
  if (error) throw new Error(`driver_checkout_state failed (${error.code || "unknown"})`);
  return (data as CheckoutState) || "INVALID";
}

/**
 * Simulated payments exist for the local demo store only. Supabase mode (every
 * hosted deployment) never offers or accepts them, and Migration 019 blocks
 * simulated settlement in the database unless a superuser-only flag allows it.
 */
export function simulatedPaymentsAvailable() {
  return dataMode() === "local";
}

/**
 * The fictional demo bank used for presentations: local demo store only, and
 * never on a Vercel Production deployment whatever its data mode.
 */
export function demoBankAvailable() {
  return simulatedPaymentsAvailable() && process.env.VERCEL_ENV !== "production";
}

/** FPX bank names for the demo list (plain text). Every choice opens the same fictional demo bank. */
export const DEMO_FPX_BANKS = [
  "Affin Bank", "Alliance Bank", "AmBank", "Bank Islam", "Bank Muamalat", "Bank Rakyat", "BSN",
  "CIMB Bank", "Hong Leong Bank", "HSBC Bank", "Maybank", "Public Bank", "RHB Bank", "UOB Bank",
] as const;
