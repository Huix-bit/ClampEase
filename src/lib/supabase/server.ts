import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getSupabasePublicConfig, supabaseSessionCookieOptions } from "@/lib/supabase/config";

/**
 * `read-only`  – safe inside Server Components, which cannot write cookies.
 *                The middleware refreshes and persists the session instead.
 * `write`      – required inside Server Actions and Route Handlers, where the
 *                session cookie must actually be persisted.
 */
export type SupabaseCookieMode = "read-only" | "write";

export async function createSupabaseServerClient(mode: SupabaseCookieMode = "read-only") {
  const config = getSupabasePublicConfig();
  if (!config) return null;

  const cookieStore = await cookies();

  return createServerClient(config.url, config.publishableKey, {
    cookieOptions: supabaseSessionCookieOptions(),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        if (mode !== "write") return;
        // Deliberately not swallowed: if a Server Action cannot persist the
        // rotated session, continuing would send a stale JWT to Postgres and RLS
        // would evaluate the wrong principal. Fail loudly instead.
        for (const { name, value, options } of cookiesToSet) {
          cookieStore.set(name, value, options);
        }
      },
    },
  });
}
