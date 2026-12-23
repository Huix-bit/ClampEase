import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { openVerifiedDriver } from "@/lib/driver";
import { formatRM } from "@/lib/format";
import { demoBankAvailable } from "@/lib/payments";
import { DEMO_FPX_BANKS, demoBankChoice, demoBankInitials } from "@/lib/demo-bank";
import DemoBankForm from "./DemoBankForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "ClampEase Demo Bank", robots: { index: false, follow: false } };

/**
 * Presentation-only simulated FPX bank. 404 outside the local demo (never on Vercel
 * Production or in Supabase mode). Shows the bank the driver picked as plain text,
 * never asks for bank logins, OTPs or card details, and settles only through the
 * server-side simulated payment path.
 */
export default async function DemoBankPage({ searchParams }: { searchParams: Promise<{ bank?: string }> }) {
  if (!demoBankAvailable()) notFound();
  const bank = demoBankChoice((await searchParams).bank);
  const result = await openVerifiedDriver();
  if (result.kind !== "verified") redirect("/pay/session");
  const { context } = result;
  if (context.paymentStatus === "PAID" || context.clampStatus !== "LOCKED" || !context.payerName || !context.payerPhone) redirect("/pay/session");
  if (bank === null) redirect("/pay/session");
  const bankName = DEMO_FPX_BANKS[bank];

  return (
    <main className="demo-bank">
      <div className="demo-bank-banner" role="status">SIMULATION – NO REAL MONEY</div>
      <section className="demo-bank-card" aria-labelledby="demo-bank-title">
        <div className="demo-bank-identity">
          <span className="demo-bank-badge" aria-hidden="true">{demoBankInitials(bankName)}</span>
          <div>
            <p className="demo-bank-name">{bankName}</p>
            <p className="demo-bank-sub">Simulated FPX online banking</p>
          </div>
        </div>
        <h1 id="demo-bank-title">Confirm payment</h1>
        <dl>
          <div><dt>Pay to</dt><dd>ClampEase</dd></div>
          <div><dt>Payment reference</dt><dd>{context.paymentReference}</dd></div>
          <div><dt>Clamp ID</dt><dd>{context.clampCode}</dd></div>
          <div><dt>Amount</dt><dd className="demo-bank-amount">{formatRM(context.fineAmount)}</dd></div>
        </dl>
        <h2 className="demo-bank-heading">Payer</h2>
        <dl>
          <div><dt>Name</dt><dd>{context.payerName}</dd></div>
          <div><dt>Phone</dt><dd>{context.payerPhone}</dd></div>
          {context.payerEmail && <div><dt>Email</dt><dd>{context.payerEmail}</dd></div>}
        </dl>
        <p className="demo-bank-note">This is a simulation for the ClampEase demo. No money moves and no real bank is contacted. It never asks for your bank username, password, OTP or card details.</p>
        <DemoBankForm bank={bank} />
        <Link className="demo-bank-cancel" href={`/pay/session?checkout=cancelled&bank=${bank}`}>Cancel and return to ClampEase</Link>
      </section>
    </main>
  );
}
