import { NextResponse } from "next/server";
import { readDriverSession } from "@/lib/auth";
import { checkoutState } from "@/lib/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Payment state for the driver's own plate-matched session (HttpOnly cookie). Status only. */
export async function GET() {
  const session = await readDriverSession();
  if (!session) return NextResponse.json({ state: "INVALID" }, { headers: { "Cache-Control": "no-store" } });
  try {
    return NextResponse.json({ state: await checkoutState(session.sessionToken) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ state: "UNAVAILABLE" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
