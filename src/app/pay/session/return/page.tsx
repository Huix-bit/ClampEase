import type { Metadata } from "next";
import Link from "next/link";
import { ReceiptText } from "lucide-react";
import { openVerifiedDriver, paidReceiptPath, RECEIPT_UNAVAILABLE, receiptMayStillArrive } from "@/lib/driver";
import { checkoutState } from "@/lib/payments";
import DriverShell from "../../DriverShell";
import FineSummary from "../../FineSummary";
import PaymentStatus from "../../PaymentStatus";
import CheckoutStatusPoller from "./CheckoutStatusPoller";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Payment status | ClampEase" };

/**
 * Stripe success_url. The query string Stripe adds is ignored: everything shown
 * here comes from the database for the plate-matched session in this browser's
 * cookie. The receipt link is rendered only when the database says PAID.
 */
export default async function CheckoutReturnPage() {
  let result: Awaited<ReturnType<typeof openVerifiedDriver>> | null;
  try {
    result = await openVerifiedDriver();
  } catch (error) {
    // Fall back to status polling alone, as before; the poller reports UNAVAILABLE itself.
    console.error("[pay/return]", error instanceof Error ? error.message : error);
    result = null;
  }

  if (result?.kind === "none") {
    return (
      <DriverShell step="pay">
        <p className="eyebrow">Driver payment</p>
        <h1>Payment status</h1>
        <PaymentStatus tone="warning" title="Your session has ended" action={<Link className="action-link" href="/pay">Find my fine</Link>}>
          <p>Scan the QR on the clamp again (or enter the Clamp ID) and confirm your registration to check the payment.</p>
        </PaymentStatus>
      </DriverShell>
    );
  }

  if (result?.kind === "expired") {
    return (
      <DriverShell step="pay">
        <p className="eyebrow">Driver payment</p>
        <h1>Payment status</h1>
        <PaymentStatus tone="warning" title="Payment period ended">
          <p>This unpaid fine can no longer be paid online. Please contact the officer at the location for assistance.</p>
        </PaymentStatus>
      </DriverShell>
    );
  }

  if (!result) {
    return (
      <DriverShell step="pay">
        <p className="eyebrow">Driver payment</p>
        <h1>Payment status</h1>
        <CheckoutStatusPoller />
      </DriverShell>
    );
  }

  const { context, sessionToken } = result;
  const paid = context.paymentStatus === "PAID";
  let receiptPath: string | null = null;
  let state: Awaited<ReturnType<typeof checkoutState>> | null = null;
  try {
    receiptPath = paid ? await paidReceiptPath(sessionToken) : null;
    state = paid ? "PAID" : await checkoutState(sessionToken);
  } catch (error) {
    console.error("[pay/return]", error instanceof Error ? error.message : error);
  }
  const summary = <FineSummary amount={context.fineAmount} paymentReference={context.paymentReference} paid={paid} />;

  if (paid) {
    return (
      <DriverShell step="receipt">
        <p className="eyebrow">Clamp {context.clampCode}</p>
        <h1>Payment confirmed</h1>
        <PaymentStatus tone="success" title={receiptPath ? "Your receipt is ready" : "Payment recorded"}
          action={receiptPath && <Link className="action-link pay-primary" href={receiptPath}><ReceiptText size={18} aria-hidden="true" /> View receipt</Link>}>
          <p>{context.simulated ? "This was a simulated payment (local demo)." : "Stripe has confirmed your payment."} An officer will come to remove the clamp; paying does not unlock it automatically.</p>
          {!receiptPath && (receiptMayStillArrive()
            ? <p>Your receipt is being prepared. <Link className="inline-link" href="/pay/session">Open the payment summary</Link> in a moment.</p>
            : <p>{RECEIPT_UNAVAILABLE}</p>)}
        </PaymentStatus>
        {summary}
      </DriverShell>
    );
  }

  if (state === "FAILED") {
    return (
      <DriverShell step="pay">
        <p className="eyebrow">Clamp {context.clampCode}</p>
        <h1>Payment status</h1>
        <PaymentStatus tone="error" title="Payment did not go through" action={<Link className="action-link" href="/pay/session">Try again</Link>}>
          <p>You have not been charged for this attempt.</p>
        </PaymentStatus>
        {summary}
      </DriverShell>
    );
  }

  if (state === "EXPIRED" || state === "INVALID") {
    return (
      <DriverShell step="pay">
        <p className="eyebrow">Clamp {context.clampCode}</p>
        <h1>Payment status</h1>
        <PaymentStatus tone="warning" title="Your session has ended" action={<Link className="action-link" href="/pay">Find my fine</Link>}>
          <p>Scan the QR on the clamp again (or enter the Clamp ID) and confirm your registration to check the payment.</p>
        </PaymentStatus>
      </DriverShell>
    );
  }

  return (
    <DriverShell step="pay">
      <p className="eyebrow">Clamp {context.clampCode}</p>
      <h1>Payment status</h1>
      <CheckoutStatusPoller initial={state === "PROCESSING" ? "PROCESSING" : "PENDING"} />
      {summary}
    </DriverShell>
  );
}
