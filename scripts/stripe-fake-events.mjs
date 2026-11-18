#!/usr/bin/env node
// Sends correctly signed fake Stripe Checkout webhook events to /api/stripe/webhook,
// using the Stripe library's generateTestHeaderString. For local testing only:
// STRIPE_WEBHOOK_SECRET must match the server's (any whsec_... value in dev).
//
//   STRIPE_WEBHOOK_SECRET=whsec_test node scripts/stripe-fake-events.mjs \
//     --payment <payment uuid> --session <cs_...> --amount 5000 completed
//
// Events: completed | completed-unpaid | async-succeeded | async-failed | expired
// Options:
//   --url <url>          default http://localhost:3000/api/stripe/webhook
//   --payment <uuid>     metadata.payment_id (required)
//   --session <cs_id>    Checkout Session id (required)
//   --amount <sen>       amount_total in sen (required for paid events)
//   --currency <code>    default myr
//   --event-id <evt_id>  fixed event id (to test replay); default random
//   --intent <pi_id>     payment_intent; default random
//   --bad-signature      sign with a different secret
//   --json               one JSON line per request
import { randomBytes } from "node:crypto";
import Stripe from "stripe";

const KINDS = {
  "completed": { type: "checkout.session.completed", status: "paid" },
  "completed-unpaid": { type: "checkout.session.completed", status: "unpaid" },
  "async-succeeded": { type: "checkout.session.async_payment_succeeded", status: "paid" },
  "async-failed": { type: "checkout.session.async_payment_failed", status: "unpaid" },
  "expired": { type: "checkout.session.expired", status: "unpaid" },
};

export function buildEvent({ kind, paymentId, sessionId, amount, currency = "myr", eventId, intent }) {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`unknown event kind ${kind}`);
  return {
    id: eventId || `evt_test_${randomBytes(10).toString("hex")}`,
    object: "event",
    api_version: "2025-08-27.basil",
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    type: spec.type,
    data: {
      object: {
        id: sessionId,
        object: "checkout.session",
        mode: "payment",
        amount_total: amount ?? null,
        currency,
        client_reference_id: paymentId,
        metadata: { payment_id: paymentId },
        payment_status: spec.status,
        status: kind === "expired" ? "expired" : "complete",
        payment_intent: spec.status === "paid" ? intent || `pi_test_${randomBytes(10).toString("hex")}` : null,
      },
    },
  };
}

export async function sendEvent({ url, secret, event, badSignature }) {
  const payload = JSON.stringify(event);
  const header = new Stripe("sk_test_fake_events_only").webhooks.generateTestHeaderString({
    payload,
    secret: badSignature ? `whsec_${randomBytes(16).toString("hex")}` : secret,
  });
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": header }, body: payload });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { kind: event.type, eventId: event.id, http: response.status, body };
}

if (process.argv[1]?.endsWith("stripe-fake-events.mjs")) {
  const args = process.argv.slice(2);
  const options = { url: "http://localhost:3000/api/stripe/webhook", kinds: [] };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--url") options.url = args[++i];
    else if (arg === "--payment") options.paymentId = args[++i];
    else if (arg === "--session") options.sessionId = args[++i];
    else if (arg === "--amount") options.amount = Number(args[++i]);
    else if (arg === "--currency") options.currency = args[++i];
    else if (arg === "--event-id") options.eventId = args[++i];
    else if (arg === "--intent") options.intent = args[++i];
    else if (arg === "--bad-signature") options.badSignature = true;
    else if (arg === "--json") options.json = true;
    else if (KINDS[arg]) options.kinds.push(arg);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret || !options.paymentId || !options.sessionId || !options.kinds.length) {
    console.error("Usage: STRIPE_WEBHOOK_SECRET=whsec_... node scripts/stripe-fake-events.mjs --payment <uuid> --session <cs_...> [--amount <sen>] <event...>");
    process.exit(2);
  }
  let failed = false;
  for (const kind of options.kinds) {
    const event = buildEvent({ kind, ...options });
    const result = await sendEvent({ url: options.url, secret, event, badSignature: options.badSignature });
    if (result.http >= 400) failed = true;
    console.log(options.json ? JSON.stringify(result) : `${kind.padEnd(16)} ${event.id}  HTTP ${result.http}  ${JSON.stringify(result.body)}`);
  }
  process.exit(failed ? 1 : 0);
}
