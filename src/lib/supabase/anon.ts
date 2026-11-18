import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "@/lib/supabase/config";

/**
 * Cookie-less Supabase client with the public anon/publishable key, for server
 * boundaries that authenticate by other means (device HMAC, payment ingest
 * secret). Never uses a service-role key.
 */
export function anonSupabaseClient() {
  const config = getSupabasePublicConfig();
  if (!config) throw new Error("Supabase is not configured.");
  return createClient(config.url, config.publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
}
