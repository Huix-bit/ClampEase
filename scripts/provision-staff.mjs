#!/usr/bin/env node
/**
 * Trusted staff provisioning CLI.
 *
 * This is the only supported way to give an account the ADMIN or OFFICER role.
 * It talks to the `provision_staff_member` / `revoke_staff_member` database
 * functions, which are granted to `service_role` only, so the role claim can
 * never be written by a signed-in user.
 *
 * Usage:
 *   node scripts/provision-staff.mjs grant  officer@example.com OFFICER "Nur Aisyah"
 *   node scripts/provision-staff.mjs grant  admin@example.com   ADMIN
 *   node scripts/provision-staff.mjs revoke officer@example.com
 *
 * Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment.
 * The service-role key is never printed, logged, or written to disk.
 */

import { createClient } from "@supabase/supabase-js";

const STAFF_ROLES = new Set(["ADMIN", "OFFICER"]);
const MAX_EMAIL_LENGTH = 254;

function fail(message) {
  process.stderr.write(`provision-staff: ${message}\n`);
  process.exit(1);
}

function readConfig() {
  const url = process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";

  if (!url) fail("set SUPABASE_URL to your project URL.");
  if (!serviceRoleKey) fail("set SUPABASE_SERVICE_ROLE_KEY in the environment (never in a NEXT_PUBLIC_ variable).");
  if (serviceRoleKey.startsWith("sb_publishable_")) {
    fail("SUPABASE_SERVICE_ROLE_KEY looks like a publishable key. Provisioning needs the service-role key.");
  }

  return { url, serviceRoleKey };
}

function readArgs(argv) {
  const [command, email, roleOrName, fullName] = argv;

  if (command !== "grant" && command !== "revoke") {
    fail("first argument must be 'grant' or 'revoke'.");
  }
  if (!email || !email.includes("@") || email.length > MAX_EMAIL_LENGTH) {
    fail("provide a valid account email address.");
  }

  if (command === "revoke") {
    return { command, email, role: null, fullName: null };
  }

  const role = (roleOrName || "").toUpperCase();
  if (!STAFF_ROLES.has(role)) {
    fail("role must be ADMIN or OFFICER.");
  }

  return { command, email, role, fullName: fullName || null };
}

async function main() {
  const { url, serviceRoleKey } = readConfig();
  const { command, email, role, fullName } = readArgs(process.argv.slice(2));

  const supabase = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (command === "revoke") {
    const { error } = await supabase.rpc("revoke_staff_member", { p_email: email });
    if (error) fail(`revoke failed: ${error.message}`);
    process.stdout.write(`Revoked the staff role from ${email}.\n`);
    return;
  }

  const { data, error } = await supabase.rpc("provision_staff_member", {
    p_email: email,
    p_role: role,
    p_full_name: fullName,
  });
  if (error) fail(`provision failed: ${error.message}`);
  process.stdout.write(`Granted ${role} to ${email} (user id ${data}).\n`);
}

main().catch((error) => fail(error instanceof Error ? error.message : "unexpected failure"));
