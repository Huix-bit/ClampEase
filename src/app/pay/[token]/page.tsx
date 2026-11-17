import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import DriverLookupForm from "../DriverLookupForm";
import DriverShell from "../DriverShell";

/**
 * Landing page of a clamp's fixed QR (Migration 017). It renders the same form for
 * every token, valid or not, and never reveals whether the clamp is deployed; only a
 * matching plate on a LOCKED or paid-awaiting-removal clamp opens a session.
 */
export default async function ClampQrPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  return (
    <DriverShell>
      <p className="eyebrow">Vehicle verification</p>
      <h1>Confirm your vehicle</h1>
      <p className="driver-lede">Enter the registration number shown on your vehicle. Fine details appear only when it matches the vehicle this clamp is currently attached to.</p>
      <div className="verification-panel"><DriverLookupForm clampToken={token} /></div>
      <p className="privacy-note"><ShieldCheck size={15} /> Your registration is checked securely and is never shown in a link.</p>
      <Link className="back-link" href="/pay">Can&apos;t scan? Enter the Clamp ID instead</Link>
    </DriverShell>
  );
}
