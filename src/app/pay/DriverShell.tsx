import Link from "next/link";
import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import BrandLogo from "@/app/BrandLogo";
import DriverSteps, { type DriverStep } from "./DriverSteps";

/** Layout for every driver-facing page. The brand link returns drivers to the fine lookup, not the staff site. */
export default function DriverShell({ children, step, stepsComplete = false, label = "Secure driver payment" }: {
  children: ReactNode;
  step?: DriverStep;
  stepsComplete?: boolean;
  label?: string;
}) {
  return (
    <main className="driver-page driver-portal">
      <header className="driver-header">
        <Link className="brand" href="/pay">
          <BrandLogo alt="ClampEase: find my fine" priority />
        </Link>
        <span className="driver-header-note"><Lock size={13} aria-hidden="true" /> {label}</span>
      </header>
      <div className="driver-content">
        {step && <DriverSteps current={step} complete={stepsComplete} />}
        {children}
      </div>
    </main>
  );
}
