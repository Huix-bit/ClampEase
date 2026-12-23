import Link from "next/link";
import type { ReactNode } from "react";
import { Lock, ShieldCheck } from "lucide-react";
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
          <span className="brand-mark" aria-hidden="true"><ShieldCheck size={19} /></span>ClampEase<span className="visually-hidden">: find my fine</span>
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
