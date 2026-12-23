import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CircleCheck } from "lucide-react";
import { receiptByToken } from "@/lib/queries";
import { formatDateTime, formatRM } from "@/lib/format";
import DriverShell from "@/app/pay/DriverShell";
import ReceiptActions from "./ReceiptActions";

export const metadata: Metadata = { title: "Payment receipt | ClampEase", robots: { index: false, follow: false } };

export default async function ReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const receipt = await receiptByToken(token);
  if (!receipt) notFound();

  const method = receipt.simulated ? "Simulated payment" : receipt.paymentMethodLabel;
  const details: Array<[string, string]> = [
    ["Receipt reference", receipt.receiptNumber],
    ["Payment reference", receipt.paymentReference],
    ["Clamp ID", receipt.clampCode],
    ["Vehicle registration", receipt.vehicleRegistration],
    ["Fine description", receipt.fineDescription],
    ["Payment date", formatDateTime(receipt.paidAt)],
    ["Payment type", method],
    ...(receipt.stripeReference ? [["Stripe reference", receipt.stripeReference] as [string, string]] : []),
  ];
  const figure = formatRM(receipt.fineAmount).replace(/^RM\s*/, "");

  return (
    <DriverShell step="receipt" stepsComplete label="Payment receipt">
      <div className="receipt-hero">
        <span className="receipt-hero-icon" aria-hidden="true"><CircleCheck size={24} /></span>
        <div>
          <p className="eyebrow">Payment receipt</p>
          <h1>Payment confirmed</h1>
          <p className="receipt-hero-number">Receipt {receipt.receiptNumber}</p>
        </div>
      </div>
      {receipt.simulated && <p className="receipt-simulation">Simulated payment · not a real transaction</p>}
      <section className="fine-summary receipt-summary" aria-label="Amount paid">
        <div className="fine-summary-head">
          <div>
            <p className="fine-summary-label">Amount paid</p>
            <p className="fine-summary-amount"><span className="fine-summary-currency">RM</span> {figure}</p>
          </div>
          <span className="fine-badge" data-tone="success">Paid</span>
        </div>
        <dl className="receipt-details">
          {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </section>
      <ReceiptActions receipt={receipt} />
      <p className="receipt-release-note">Payment does not unlock or release the physical clamp. An officer must manually remove it and record the removal.</p>
      <Link className="back-link" href="/pay/session"><ArrowLeft size={15} aria-hidden="true" /> Back to my fine</Link>
    </DriverShell>
  );
}
