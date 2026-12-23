import type { Metadata } from "next";
import { ShieldCheck } from "lucide-react";
import DriverLookupForm from "./DriverLookupForm";
import DriverShell from "./DriverShell";

export const metadata: Metadata = { title: "Find your fine | ClampEase" };

/** Fallback when the QR cannot be scanned: Clamp ID + plate, same matching rules. */
export default function DriverFallbackPage() {
  return (
    <DriverShell step="verify">
      <p className="eyebrow">Driver payment</p>
      <h1>Find your fine</h1>
      <p className="driver-lede">Enter the Clamp ID printed on the clamp and your vehicle registration number. Fine details appear only when both match.</p>
      <div className="verification-panel"><DriverLookupForm clampToken={null} /></div>
      <p className="privacy-note"><ShieldCheck size={15} aria-hidden="true" /> Your registration is checked securely and is never shown in a link.</p>
    </DriverShell>
  );
}
