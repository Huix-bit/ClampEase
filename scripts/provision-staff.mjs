#!/usr/bin/env node
/**
 * Trusted staff provisioning CLI.
 *
 * This is the only supported way to give an account the ADMIN or OFFICER role.
 * It talks to the `provision_staff_member` / `revoke_staff_member` database
 * functions, which are granted to `service_role` only, so the role claim
 * (`app_metadata.role`) can never be written by a signed-in user.
 *
 * Usage:
 *   node scripts/provision-staff.mjs grant  officer@example.com OFFICER "Nur Aisyah"
 *   node scripts/provision-staff.mjs grant  admin@example.com   ADMIN
 *   node scripts/provision-staff.mjs revoke officer@example.com
 *
 * Grant only AFTER the invitee has accepted the invitation and set a password
 * (see docs/SUPABASE-RUNTIME-INTEGRATION.md, "Staff provisioning order"). `grant`
 * enforces this itself: it prompts (without echo) for the account's password and
 * performs a real password sign-in with the PUBLIC key. It grants nothing unless
 * that sign-in succeeds for the same user and its session is signed out again.
 * The staff member should type their own password at this prompt.
 *
 * Requires in the environment:
 *   SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)
 *   SUPABASE_SERVICE_ROLE_KEY                       provisioning only
 *   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY            password verification (grant only;
 *     or SUPABASE_PUBLISHABLE_KEY / NEXT_PUBLIC_SUPABASE_ANON_KEY)
 * Keys and the password are never printed, logged, or written to disk.
 */

import { createClient } from "@supabase/supabase-js";

const STAFF_ROLES = new Set(["ADMIN", "OFFICER"]);
const MAX_EMAIL_LENGTH = 254;
const USERS_PAGE_SIZE = 1000;

function fail(message) {
  process.stderr.write(`provision-staff: ${message}\n`);
  process.exit(1);
}

function isServiceRoleJwt(key) {
  const segments = key.split(".");
  if (segments.length !== 3) return false;
  try {
    return JSON.parse(Buffer.from(segments[1], "base64url").toString("utf8"))?.role === "service_role";
  } catch {
    return false;
  }
}

function readConfig(command) {
  const url = process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    "";

  if (!url) fail("set SUPABASE_URL to your project URL.");
  if (!serviceRoleKey) fail("set SUPABASE_SERVICE_ROLE_KEY in the environment (never in a NEXT_PUBLIC_ variable).");
  if (serviceRoleKey.startsWith("sb_publishable_")) {
    fail("SUPABASE_SERVICE_ROLE_KEY looks like a publishable key. Provisioning needs the service-role key.");
  }

  if (command === "grant") {
    if (!publishableKey) fail("set NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY so the password sign-in can be verified.");
    // Verification must run as an ordinary client; a secret key would bypass the checks it proves.
    if (publishableKey.startsWith("sb_secret_") || isServiceRoleJwt(publishableKey) || publishableKey === serviceRoleKey) {
      fail("the publishable key variable contains a secret/service-role key. Use the public key for verification.");
    }
  }

  return { url, serviceRoleKey, publishableKey };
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

/**
 * Reads a line from the terminal without echoing it. Interactive terminals only,
 * so the password can never come from a pipe, argument, environment variable or file.
 */
function promptHidden(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    fail("password verification needs an interactive terminal.");
  }

  return new Promise((resolve) => {
    let value = "";
    const finish = (result) => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      resolve(result);
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") return finish(value);
        if (char === "\u0003" || char === "\u0004") {
          finish("");
          fail("cancelled; no role was granted.");
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };

    stdout.write(question);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

/** Looks the Auth user up by email through the admin API (read-only). */
async function findAuthUser(admin, email) {
  const wanted = email.trim().toLowerCase();
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: USERS_PAGE_SIZE });
    if (error) fail(`could not look up the account: ${error.message}`);
    const match = data.users.find((user) => user.email?.toLowerCase() === wanted);
    if (match) return match;
    if (data.users.length < USERS_PAGE_SIZE) return null;
  }
}

/**
 * Proves the account has completed password setup by signing in with its
 * password through the PUBLIC key, exactly as the staff login does. User-editable
 * data (user_metadata) is deliberately not trusted for this.
 *
 * Exits without granting on any failure, including failure to sign the
 * verification session out again.
 */
async function verifyPasswordSignIn(url, publishableKey, email, expectedUserId) {
  let password = await promptHidden(`Password for ${email} (typed by the staff member; not shown): `);
  if (!password) fail("no password entered; no role was granted.");

  const verifier = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { data, error } = await verifier.auth.signInWithPassword({ email, password });
  password = null;
  if (error || !data.session || !data.user) {
    fail("password sign-in failed, so password setup is not proven. No role was granted.");
  }
  if (data.user.id !== expectedUserId) {
    await verifier.auth.signOut({ scope: "local" });
    fail("password sign-in resolved to a different account. No role was granted.");
  }

  // Revoke the verification session before any role exists, so it can never
  // refresh into a staff session.
  const { error: signOutError } = await verifier.auth.signOut({ scope: "local" });
  if (signOutError) fail(`could not sign out the verification session (${signOutError.message}). No role was granted.`);
}

/**
 * Refuses to grant a role before the invitation has been accepted AND a password
 * set. Granting first would let the invite link's session carry the staff claim,
 * opening the portal to whoever holds the email link without a password.
 */
async function assertPasswordSetupComplete(admin, config, email) {
  const user = await findAuthUser(admin, email);
  if (!user) fail(`no Supabase Auth user exists for ${email}. Send the invitation first.`);
  // Invited users are confirmed when they accept; self-registered users when they
  // follow the "Confirm signup" email. The password sign-in below proves the rest.
  if (!user.email_confirmed_at) {
    fail(`${email} has not confirmed their email (invitation not accepted or sign-up not confirmed). No role was granted.`);
  }
  await verifyPasswordSignIn(config.url, config.publishableKey, email, user.id);
}

async function main() {
  const { command, email, role, fullName } = readArgs(process.argv.slice(2));
  const config = readConfig(command);

  const admin = createClient(config.url, config.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (command === "revoke") {
    const { error } = await admin.rpc("revoke_staff_member", { p_email: email });
    if (error) fail(`revoke failed: ${error.message}`);
    process.stdout.write(`Revoked the staff role from ${email}.\n`);
    return;
  }

  await assertPasswordSetupComplete(admin, config, email);

  const { data, error } = await admin.rpc("provision_staff_member", {
    p_email: email,
    p_role: role,
    p_full_name: fullName,
  });
  if (error) fail(`provision failed: ${error.message}`);
  process.stdout.write(`Password sign-in verified. Granted ${role} to ${email} (user id ${data}).\n`);
}

main().catch((error) => fail(error instanceof Error ? error.message : "unexpected failure"));
