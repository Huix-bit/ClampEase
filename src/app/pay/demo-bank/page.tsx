import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { openVerifiedDriver } from "@/lib/driver";
import { formatRM } from "@/lib/format";
import { demoBankAvailable } from "@/lib/payments";
import DemoBankForm from "./DemoBankForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "ClampEase Demo Bank", robots: { index: false, follow: false } };

/** Presentation-only fictional bank. 404 outside the local demo. */
export default async function DemoBankPage() {
  if (!demoBankAvailable()) notFound();
  const result = await openVerifiedDriver();
  if (result.kind !== "verified") redirect("/pay/session");
  const { context } = result;
  if (context.paymentStatus === "PAID" || context.clampStatus !== "LOCKED" || !context.payerName || !context.payerPhone) redirect("/pay/session");

  return (
    <main className="demo-bank">
      <div className="demo-bank-banner" role="status">Simulation – no real money</div>
      <section className="demo-bank-card">
        <p className="demo-bank-name">ClampEase Demo Bank</p>
        <h1>Confirm payment</h1>
        <dl>
          <div><dt>Pay to</dt><dd>ClampEase</dd></div>
          <div><dt>Clamp ID</dt><dd>{context.clampCode}</dd></div>
          <div><dt>Amount</dt><dd className="demo-bank-amount">{formatRM(context.fineAmount)}</dd></div>
        </dl>
        <DemoBankForm />
        <Link className="demo-bank-cancel" href="/pay/session">Cancel and return to ClampEase</Link>
      </section>
    </main>
  );
}
