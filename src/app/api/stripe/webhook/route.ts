import { NextResponse, type NextRequest } from "next/server";
import Stripe from "stripe";
import { encryptToken, hashToken, newToken } from "@/lib/crypto";
import { applyStripeEvent, stripeClient } from "@/lib/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HANDLED = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Card or FPX, read from the PaymentIntent's charge; null if Stripe cannot be asked. */
async function paidWith(stripe: Stripe | null, paymentIntentId: string | null): Promise<"CARD" | "FPX" | null> {
  if (!stripe || !paymentIntentId) return null;
  try {
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
    const charge = intent.latest_charge;
    const type = charge && typeof charge === "object" ? charge.payment_method_details?.type : null;
    return type === "card" ? "CARD" : type === "fpx" ? "FPX" : null;
  } catch {
    return null;
  }
}

/**
 * POST /api/stripe/webhook. Verifies the Stripe-Signature with
 * STRIPE_WEBHOOK_SECRET, then applies the event through the secret-gated
 * apply_stripe_event RPC (idempotent on the event id; PAID only when Stripe says
 * paid and the amount and currency match the database).
 */
export async function POST(request: NextRequest) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) return NextResponse.json({ error: "webhook not configured" }, { status: 503 });

  const rawBody = await request.text();
  const signature = request.headers.get("stripe-signature") || "";
  const stripe = stripeClient();
  let event: Stripe.Event;
  try {
    event = (stripe ?? new Stripe("sk_test_signature_check_only")).webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch {
    return NextResponse.json({ error: "invalid signature" }, { status: 400 });
  }

  if (!HANDLED.has(event.type)) return NextResponse.json({ received: true, outcome: "IGNORED" });

  const session = event.data.object as Stripe.Checkout.Session;
  const metadataId = session.metadata?.payment_id || session.client_reference_id || "";
  const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  const receiptToken = newToken();
  try {
    const outcome = await applyStripeEvent({
      eventId: event.id,
      eventType: event.type,
      checkoutSessionId: session.id ?? null,
      paymentId: UUID.test(metadataId) ? metadataId : null,
      sessionPaymentStatus: session.payment_status ?? null,
      amountTotal: typeof session.amount_total === "number" ? session.amount_total : null,
      currency: session.currency ?? null,
      paymentIntent,
      paymentMethod: session.payment_status === "paid" ? await paidWith(stripe, paymentIntent) : null,
      receiptTokenHash: hashToken(receiptToken),
      receiptTokenCiphertext: encryptToken(receiptToken),
    });
    if (outcome === "MISMATCH" || outcome === "UNKNOWN_PAYMENT" || outcome === "DUPLICATE_PAYMENT") console.warn(`[stripe] ${event.id} ${event.type}: ${outcome}`);
    // 2xx for every applied outcome: retrying a mismatch would not change it (it is logged for review).
    return NextResponse.json({ received: true, outcome });
  } catch (error) {
    console.error("[stripe] apply failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "temporarily unavailable" }, { status: 500 });
  }
}
