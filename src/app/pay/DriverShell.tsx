import Link from "next/link";
import type { ReactNode } from "react";
import { ShieldCheck } from "lucide-react";

export default function DriverShell({ children }: { children: ReactNode }) {
  return (
    <main className="driver-page">
      <header className="driver-header"><Link className="brand" href="/"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link><span>Secure driver portal</span></header>
      <section className="driver-content">{children}</section>
    </main>
  );
}
