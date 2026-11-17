import Link from "next/link";
import { ArrowLeft, Check, CircleAlert } from "lucide-react";
import { openVerifiedDriver, paidReceiptPath } from "@/lib/driver";
import { formatDate, formatDateTime, formatRM } from "@/lib/format";
import { isMissingSupabaseRpc } from "@/lib/supabase/rpc";
import DriverShell from "../DriverShell";
import SimulatedPaymentForm from "../SimulatedPaymentForm";

/** The plate-matched session held in this browser's cookie, scoped to one deployment. */
export default async function DriverSessionPage() {
  let result: Awaited<ReturnType<typeof openVerifiedDriver>>;
  try {
    result = await openVerifiedDriver();
  } catch (error) {
    if (!isMissingSupabaseRpc(error)) throw error;
    return (
      <DriverShell>
        <p className="eyebrow">Driver payment</p>
        <h1>Payment service unavailable</h1>
        <div className="payment-result"><CircleAlert size={20} /><div><strong>The secure driver workflow is not enabled on this database yet.</strong><p>Please contact the officer at the location. No local data was used.</p></div></div>
      </DriverShell>
    );
  }

  if (result.kind === "none") {
    return (
      <DriverShell>
        <p className="eyebrow">Driver payment</p>
        <h1>Session ended</h1>
        <div className="payment-result"><CircleAlert size={20} /><div><strong>Your verified session has ended.</strong><p>Scan the QR code on the clamp again, or enter the Clamp ID, and confirm your registration number.</p></div></div>
        <Link className="back-link" href="/pay"><ArrowLeft size={15} /> Find my fine</Link>
      </DriverShell>
    );
  }

  if (result.kind === "expired") {
    return (
      <DriverShell>
        <p className="eyebrow">Payment session</p>
        <h1>Payment period ended</h1>
        <div className="payment-result"><CircleAlert size={20} /><div><strong>This unpaid fine can no longer be paid online.</strong><p>Please contact the officer at the location for assistance.</p></div></div>
      </DriverShell>
    );
  }

  const { context, sessionToken } = result;
  const receiptPath = context.paymentStatus === "PAID" ? await paidReceiptPath(sessionToken) : null;

  return (
    <DriverShell>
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
      ) : context.clampStatus !== "LOCKED" ? (
        <div className="payment-result"><CircleAlert size={20} /><div><strong>Payment is not available</strong><p>Please contact the officer at the location.</p></div></div>
      ) : (
        <section className="payment-section">
          <h2>{context.paymentStatus === "FAILED" ? "Try payment again" : "Payment"}</h2>
          <p>Complete the prototype payment form. This does not unlock or release the physical clamp.</p>
          <SimulatedPaymentForm payer={{ name: context.payerName || "", phone: context.payerPhone || "", email: context.payerEmail || "" }} />
        </section>
      )}
      {context.paidAt && <p className="paid-date">Paid {formatDateTime(context.paidAt)}</p>}
      <Link className="back-link" href="/"><ArrowLeft size={15} /> Back to ClampEase</Link>
    </DriverShell>
  );
}
