# Stripe payments (Migration 019)

Drivers pay a plate-matched fine with Stripe Checkout (MYR, card or FPX). The server creates the Checkout
Session with the amount read from `payments`, Stripe calls the webhook, and the database marks the payment
paid only when Stripe says `paid` and the amount (sen) and currency (`myr`) match the database.

## Why a webhook ingest secret

The Vercel server uses only the public anon key, so the write RPCs are gated by a server-held
`WEBHOOK_INGEST_SECRET` whose SHA-256 is stored in the database: anyone with just the anon key can call
them but cannot pass the check, and no service-role key is needed on Vercel.

## Environment variables (server only, never `NEXT_PUBLIC_`)

| Name | Where | Value |
|---|---|---|
| `STRIPE_SECRET_KEY` | `.env.local` + Vercel | `sk_test_...` (test) / `sk_live_...` (live) |
| `STRIPE_WEBHOOK_SECRET` | `.env.local` + Vercel | `whsec_...` from the webhook endpoint (or `stripe listen` locally) |
| `WEBHOOK_INGEST_SECRET` | `.env.local` + Vercel | 64 random hex chars: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `NEXT_PUBLIC_APP_URL` | Vercel | `https://clamp-ease.vercel.app` (Stripe success/cancel URLs) |

After Migration 019 is applied, store the ingest secret's hash once (from your machine, never on Vercel):

```bash
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... WEBHOOK_INGEST_SECRET=... node scripts/set-payment-ingest-secret.mjs
```

## Stripe dashboard

1. Developers → Webhooks → **Add endpoint**: `https://clamp-ease.vercel.app/api/stripe/webhook`.
2. Select events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`.
3. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
4. Settings → Payment methods: enable **Cards** and **FPX** (FPX requires a Malaysian Stripe account).

## Local testing without Stripe

`scripts/stripe-fake-events.mjs` sends correctly signed events (Stripe's `generateTestHeaderString`):

```bash
STRIPE_WEBHOOK_SECRET=whsec_test node scripts/stripe-fake-events.mjs --payment <payment uuid> --session <cs_...> --amount 10000 completed
# also: completed-unpaid | async-succeeded | async-failed | expired ; --event-id evt_x to test replay ; --bad-signature
```

`STRIPE_API_BASE` (test only) points the SDK at a fake Stripe API; never set it in Production.

## Simulated payments

Only in local demo mode (`CLAMPEASE_AUTH_MODE=local`). In Supabase mode the app never offers them, and
the database blocks simulated settlement unless the superuser-only `clampease_private.environment_flags`
allows it, so flipping `system_settings.simulated_payments_enabled` in Production does nothing.
