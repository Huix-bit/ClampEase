import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { MailCheck } from "lucide-react";
import BrandLogo from "@/app/BrandLogo";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { ADMIN_LOGIN_PATH, AUTH_LINK_PARAM, parseEmailLink } from "@/lib/supabase/staff-access";
import ConfirmLinkForm from "./ConfirmLinkForm";

export const dynamic = "force-dynamic";

// The one-time token is in this page's URL: never leak it via Referer or indexing.
export const metadata: Metadata = {
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * GET only renders a confirmation step. The token is consumed solely by the
 * explicit POST in `confirmEmailLinkAction`, so link-prefetching scanners
 * cannot use it up.
 */
export default async function ConfirmEmailLinkPage({
  searchParams,
}: {
  searchParams: Promise<{ token_hash?: string; type?: string }>;
}) {
  if (!isSupabaseAuthConfigured()) redirect(ADMIN_LOGIN_PATH);

  const params = await searchParams;
  const link = parseEmailLink(params.token_hash, params.type);
  if (!link) redirect(`${ADMIN_LOGIN_PATH}?${AUTH_LINK_PARAM}=invalid`);

  const isInvite = link.type === "invite";

  return (
    <main className="login-page">
      <header className="driver-header">
        <Link className="brand" href="/" aria-label="ClampEase home"><BrandLogo priority /></Link>
        <span>Officer access</span>
      </header>
      <section className="login-content">
        <span className="panel-icon"><MailCheck size={20} /></span>
        <p className="eyebrow">Officer portal</p>
        <h1>{isInvite ? "Accept your invitation" : "Reset your password"}</h1>
        <p className="login-copy">
          {isInvite
            ? "Confirm to accept your ClampEase staff invitation. You will then choose a password."
            : "Confirm to continue. You will then choose a new password."}{" "}
          This link works once.
        </p>
        <ConfirmLinkForm tokenHash={link.tokenHash} type={link.type} />
      </section>
    </main>
  );
}
