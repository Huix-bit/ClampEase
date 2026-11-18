#!/usr/bin/env node
/**
 * Stores the SHA-256 of WEBHOOK_INGEST_SECRET in the database (Migration 019),
 * which unlocks the secret-gated payment RPCs for the server that holds the
 * secret. Run once per environment, and again after rotating the secret, from
 * your own machine. The service-role key is used only here, never on Vercel.
 *
 * Requires in the environment (not NEXT_PUBLIC_):
 *   SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)
 *   SUPABASE_SERVICE_ROLE_KEY
 *   WEBHOOK_INGEST_SECRET   at least 32 characters; generate with
 *                           node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 *
 *   node scripts/set-payment-ingest-secret.mjs
 */
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

function fail(message) {
  console.error(`set-payment-ingest-secret: ${message}`);
  process.exit(1);
}

const url = process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";
const secret = process.env.WEBHOOK_INGEST_SECRET?.trim() || "";
if (!url) fail("set SUPABASE_URL.");
if (!serviceRoleKey) fail("set SUPABASE_SERVICE_ROLE_KEY in the environment (never in a NEXT_PUBLIC_ variable).");
if (secret.length < 32) fail("set WEBHOOK_INGEST_SECRET to at least 32 random characters.");

const hash = createHash("sha256").update(secret, "utf8").digest("hex");
const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
const { error } = await admin.rpc("set_payment_ingest_secret", { p_secret_hash: hash });
if (error) fail(`the database refused the update (${error.code || "unknown"}). Is Migration 019 applied?`);
console.log("Payment ingest secret hash stored. Set the same WEBHOOK_INGEST_SECRET on the server (Vercel).");
