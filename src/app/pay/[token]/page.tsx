import type { Metadata } from "next";
import Link from "next/link";
import { ScanLine, ShieldCheck } from "lucide-react";
import DriverLookupForm from "../DriverLookupForm";
import DriverShell from "../DriverShell";
import SeekHelpForm from "../SeekHelpForm";

export const metadata: Metadata = { title: "Confirm your vehicle | ClampEase" };

/**
 * Landing page of a clamp's fixed QR (Migration 017). It renders the same form for
 * every token, valid or not, and never reveals whether the clamp is deployed; only a
 * matching plate on a LOCKED or paid-awaiting-removal clamp opens a session.
 * The "QR scanned" note therefore says only that a QR was opened, nothing about the clamp.
 */
export default async function ClampQrPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  return (
    <DriverShell step="verify">
      <p className="clamp-detected"><ScanLine size={16} aria-hidden="true" /> Clamp QR code scanned</p>
      <h1>Confirm your vehicle</h1>
      <p className="driver-lede">Enter the registration number shown on your vehicle. Fine details appear only when it matches the vehicle this clamp is attached to.</p>
      <div className="verification-panel"><DriverLookupForm clampToken={token} /></div>
      <p className="privacy-note"><ShieldCheck size={15} aria-hidden="true" /> Your registration is checked securely and is never shown in a link.</p>
      <SeekHelpForm clampToken={token} />
      <Link className="back-link" href="/pay">Can&apos;t scan? Enter the Clamp ID instead</Link>
    </DriverShell>
  );
}
