import type { Metadata } from "next";
import Link from "next/link";
import { randomBytes } from "node:crypto";
import { ArrowLeft, BadgeCheck, ReceiptText } from "lucide-react";
import { openVerifiedDriver, paidReceiptPath, RECEIPT_UNAVAILABLE, receiptMayStillArrive } from "@/lib/driver";
import { formatDateTime, formatRM } from "@/lib/format";
import { isMissingSupabaseRpc } from "@/lib/supabase/rpc";
import DriverShell from "../DriverShell";
import FineSummary from "../FineSummary";
import PaymentMethods from "../PaymentMethods";
import PaymentStatus from "../PaymentStatus";
import SimulatedPaymentForm from "../SimulatedPaymentForm";
import SeekHelpForm from "../SeekHelpForm";
import PayNowForm from "../PayNowForm";
import FpxBankList from "../FpxBankList";
import CheckoutStatusPoller from "./return/CheckoutStatusPoller";
import { checkoutState, DEMO_FPX_BANKS, demoBankAvailable, onlinePaymentsConfigured, simulatedPaymentsAvailable } from "@/lib/payments";
import { demoBankChoice } from "@/lib/demo-bank";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your fine | ClampEase" };

const findAgain = <Link className="action-link" href="/pay">Find my fine</Link>;

/** The plate-matched session held in this browser's cookie, scoped to one deployment. */
export default async function DriverSessionPage({ searchParams }: { searchParams: Promise<{ checkout?: string; bank?: string }> }) {
  const { checkout, bank } = await searchParams;
  let result: Awaited<ReturnType<typeof openVerifiedDriver>>;
  try {
    result = await openVerifiedDriver();
  } catch (error) {
    if (!isMissingSupabaseRpc(error)) throw error;
    return (
      <DriverShell>
        <p className="eyebrow">Driver payment</p>
        <h1>Payment service unavailable</h1>
        <PaymentStatus tone="error" title="The secure driver workflow is not enabled on this database yet">
          <p>Please contact the officer at the location. No local data was used.</p>
        </PaymentStatus>
      </DriverShell>
    );
  }

  if (result.kind === "none") {
    return (
      <DriverShell step="verify">
        <p className="eyebrow">Driver payment</p>
        <h1>Session ended</h1>
        <PaymentStatus tone="warning" title="Your verified session has ended" action={findAgain}>
          <p>Scan the QR code on the clamp again, or enter the Clamp ID, and confirm your registration number.</p>
        </PaymentStatus>
      </DriverShell>
    );
  }

  if (result.kind === "expired") {
    return (
      <DriverShell step="pay">
        <p className="eyebrow">Driver payment</p>
        <h1>Payment period ended</h1>
        <PaymentStatus tone="warning" title="This unpaid fine can no longer be paid online">
          <p>Please contact the officer at the location for assistance.</p>
        </PaymentStatus>
        <SeekHelpForm clampToken={null} />
        <Link className="back-link" href="/pay"><ArrowLeft size={15} aria-hidden="true" /> Check a different fine</Link>
      </DriverShell>
    );
  }

  const { context, sessionToken } = result;
  const paid = context.paymentStatus === "PAID";
  const receiptPath = paid ? await paidReceiptPath(sessionToken) : null;
  const state = paid ? "PAID" : await checkoutState(sessionToken);
  const online = onlinePaymentsConfigured();
  const simulated = simulatedPaymentsAvailable();
  const demoBank = demoBankAvailable();
  const payer = { name: context.payerName || "", phone: context.payerPhone || "", email: context.payerEmail || "" };
  const payable = context.clampStatus === "LOCKED";
  const declined = checkout === "declined" && state === "FAILED";
  const retry = state === "FAILED" || checkout === "cancelled";
  const summary = (
    <FineSummary amount={context.fineAmount} paymentReference={context.paymentReference} paid={paid} details={{
      clampCode: context.clampCode, vehicleRegistration: context.vehicleRegistration, vehicleDetails: context.vehicleDetails,
      fineDescription: context.fineDescription, deploymentDate: context.deploymentDate, parkingNo: context.parkingNo,
    }} />
  );

  if (paid) {
    return (
      <DriverShell step="receipt">
        <p className="eyebrow">Clamp {context.clampCode}</p>
        <h1>Payment confirmed</h1>
        <PaymentStatus tone="success" title={receiptPath ? "Your receipt is ready" : "Payment recorded"}
          action={receiptPath && <Link className="action-link pay-primary" href={receiptPath}><ReceiptText size={18} aria-hidden="true" /> View receipt</Link>}>
          <p>{context.simulated ? "This was a simulated payment (local demo)." : "Stripe has confirmed your payment."}{context.paidAt ? ` Paid ${formatDateTime(context.paidAt)}.` : ""}</p>
          <p><strong>What happens next:</strong> an officer will come to remove the clamp. Paying does not unlock it automatically.</p>
          {!receiptPath && <p>{receiptMayStillArrive() ? "Your receipt is being prepared. Refresh this page in a moment." : RECEIPT_UNAVAILABLE}</p>}
        </PaymentStatus>
        {summary}
        <SeekHelpForm clampToken={null} />
      </DriverShell>
    );
  }

  return (
    <DriverShell step="pay">
      <p className="eyebrow">Clamp {context.clampCode}</p>
      <h1>Your fine</h1>
      <p className="verified-banner"><BadgeCheck size={17} aria-hidden="true" /> Vehicle registration verified</p>

      {payable && checkout === "cancelled" && state !== "PROCESSING" && (
        <PaymentStatus tone="warning" title="Payment cancelled"><p>You have not been charged. You can try again when you are ready.</p></PaymentStatus>
      )}
      {payable && declined && (
        <PaymentStatus tone="error" title="Payment not charged"><p>The bank declined this simulated payment, so nothing was charged. Your details are kept; choose a bank to try again.</p></PaymentStatus>
      )}
      {payable && state === "FAILED" && checkout !== "cancelled" && !declined && (
        <PaymentStatus tone="error" title="Your last payment did not go through"><p>You have not been charged for that attempt. Please try again.</p></PaymentStatus>
      )}

      {summary}

      {!payable ? (
        <PaymentStatus tone="info" title="Online payment is not available for this fine">
          <p>Please contact the officer at the location.</p>
        </PaymentStatus>
      ) : state === "PROCESSING" ? (
        <CheckoutStatusPoller initial="PROCESSING" />
      ) : (
        <section className="payment-section" aria-labelledby="pay-heading">
          <h2 id="pay-heading">{retry ? "Try again" : "Pay your fine"}</h2>
          {online ? <>
            <PaymentMethods />
            <PayNowForm attempt={randomBytes(8).toString("hex")} label={`Pay ${formatRM(context.fineAmount)} securely`} />
          </> : !simulated && (
            <PaymentStatus tone="info" title="Online payment is not available right now" announce={false}>
              <p>Please contact the officer on site.</p>
            </PaymentStatus>
          )}
          {simulated && <div className="demo-payment">
            <p className="demo-pill">Local demo · no real money</p>
            {demoBank ? <>
              <p className="demo-payment-intro">Pick a bank to simulate FPX. This does not unlock or release the physical clamp.</p>
              <FpxBankList banks={DEMO_FPX_BANKS} payer={payer} initialBank={demoBankChoice(bank) ?? 0} />
            </> : <>
              <p className="demo-payment-intro">Complete the simulated payment form. This does not unlock or release the physical clamp.</p>
              <SimulatedPaymentForm payer={payer} />
            </>}
          </div>}
          <p className="release-note">Paying does not unlock the clamp. An officer removes it after the payment is confirmed.</p>
        </section>
      )}
      <SeekHelpForm clampToken={null} />
      <Link className="back-link" href="/pay"><ArrowLeft size={15} aria-hidden="true" /> Not your vehicle? Start again</Link>
    </DriverShell>
  );
}
