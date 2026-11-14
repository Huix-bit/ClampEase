import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, CircleAlert, ShieldCheck } from "lucide-react";
import { openVerifiedDriver, paidReceiptPath } from "@/lib/driver";
import { formatDate, formatDateTime, formatRM } from "@/lib/format";
import VerifyVehicleForm from "./VerifyVehicleForm";
import SimulatedPaymentForm from "./SimulatedPaymentForm";
import { isMissingSupabaseRpc } from "@/lib/supabase/rpc";

export default async function DriverPaymentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let result: Awaited<ReturnType<typeof openVerifiedDriver>>;
  try {
    result = await openVerifiedDriver(token);
  } catch (error) {
    if (!isMissingSupabaseRpc(error)) throw error;
    return (
      <main className="driver-page">
        <header className="driver-header"><Link className="brand" href="/"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link><span>Secure driver portal</span></header>
        <section className="driver-content">
          <p className="eyebrow">Driver payment</p>
          <h1>Payment service unavailable</h1>
          <div className="payment-result"><CircleAlert size={20} /><div><strong>The secure driver workflow is not enabled on this database yet.</strong><p>Migration 011 is required. Please contact the officer at the location. No local data was used.</p></div></div>
        </section>
      </main>
    );
  }
  if (result.kind === "invalid") notFound();

  if (result.kind === "expired") {
    return (
      <main className="driver-page">
        <header className="driver-header"><Link className="brand" href="/"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link><span>Secure driver portal</span></header>
        <section className="driver-content">
          <p className="eyebrow">Payment session</p>
          <h1>Payment link expired</h1>
          <div className="payment-result"><CircleAlert size={20} /><div><strong>This unpaid payment session has expired.</strong><p>Please contact the officer at the location for assistance. No payment can be made through this link.</p></div></div>
          <Link className="back-link" href="/"><ArrowLeft size={15} /> Back to ClampEase</Link>
        </section>
      </main>
    );
  }

  if (result.kind === "unverified") {
    return (
      <main className="driver-page">
        <header className="driver-header"><Link className="brand" href="/"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link><span>Secure driver portal</span></header>
        <section className="driver-content">
          <p className="eyebrow">Vehicle verification</p>
          <h1>Confirm your vehicle</h1>
          <p className="driver-lede">Enter the registration number shown on your vehicle. Fine details will appear only after it matches our records.</p>
          <div className="verification-panel">
            <VerifyVehicleForm token={token} />
          </div>
          <p className="privacy-note"><ShieldCheck size={15} /> Your registration is checked securely and is not shown in this link.</p>
        </section>
      </main>
    );
  }

  const { context } = result;
  const receiptPath = context.paymentStatus === "PAID" ? await paidReceiptPath(token) : null;

  return (
    <main className="driver-page">
      <header className="driver-header"><Link className="brand" href="/"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link><span>Secure driver portal</span></header>
      <section className="driver-content">
        <p className="eyebrow">Clamp {context.clampCode}</p>
        <h1>{context.paymentStatus === "PAID" ? "Payment recorded" : "Fine details"}</h1>
        <div className="verified-banner"><Check size={17} /> Vehicle registration verified</div>
        <dl className="fine-details">
          <div><dt>Vehicle</dt><dd>{context.vehicleRegistration} · {context.vehicleDetails}</dd></div>
          <div><dt>Fine description</dt><dd>{context.fineDescription}</dd></div>
          <div><dt>Deployment date</dt><dd>{formatDate(context.deploymentDate)}</dd></div>
          <div><dt>Payment reference</dt><dd>{context.paymentReference}</dd></div>
          <div className="fine-total"><dt>Amount due</dt><dd>{formatRM(context.fineAmount)}</dd></div>
        </dl>

        {context.paymentStatus === "PAID" ? (
          <div className="payment-result success-result">
            <Check size={20} />
            <div><strong>Payment verified</strong><p>{context.simulated ? "This was a simulated payment." : "Payment was verified by the payment provider."} The clamp remains awaiting manual officer removal.</p></div>
            {receiptPath && <Link className="action-link" href={receiptPath}>View receipt</Link>}
          </div>
        ) : context.paymentStatus === "EXPIRED" ? (
          <div className="payment-result"><CircleAlert size={20} /><div><strong>Payment link expired</strong><p>Please contact the officer at the location for assistance.</p></div></div>
        ) : context.clampStatus !== "LOCKED" ? (
          <div className="payment-result"><CircleAlert size={20} /><div><strong>Payment is not available</strong><p>The clamp is not recorded as locked. Please contact the officer at the location.</p></div></div>
        ) : (
          <section className="payment-section">
            <h2>{context.paymentStatus === "FAILED" ? "Try payment again" : "Payment"}</h2>
            <p>Complete the prototype payment form. This does not unlock or release the physical clamp.</p>
            <SimulatedPaymentForm token={token} payer={{ name: context.payerName || "", phone: context.payerPhone || "", email: context.payerEmail || "" }} />
          </section>
        )}
        {context.paidAt && <p className="paid-date">Paid {formatDateTime(context.paidAt)}</p>}
        <Link className="back-link" href="/"><ArrowLeft size={15} /> Back to ClampEase</Link>
      </section>
    </main>
  );
}
