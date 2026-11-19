import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, ShieldCheck } from "lucide-react";
import { receiptByToken } from "@/lib/queries";
import { formatDateTime, formatRM } from "@/lib/format";
import ReceiptActions from "./ReceiptActions";

export default async function ReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const receipt = await receiptByToken(token);
  if (!receipt) notFound();

  const details = [
    ["Receipt reference", receipt.receiptNumber],
    ["Clamp ID", receipt.clampCode],
    ["Vehicle registration", receipt.vehicleRegistration],
    ["Fine description", receipt.fineDescription],
    ["Payment reference", receipt.paymentReference],
    ["Payment date", formatDateTime(receipt.paidAt)],
    ["Status", receipt.paymentStatus],
    ["Payment type", receipt.simulated ? "Simulated payment" : receipt.paymentMethodLabel],
    ...(receipt.stripeReference ? [["Stripe reference", receipt.stripeReference]] : []),
  ];

  return (
    <main className="driver-page">
      <header className="driver-header"><Link className="brand" href="/"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link><span>Payment receipt</span></header>
      <section className="receipt-content">
        <div className="receipt-title"><span><Check size={18} /></span><div><p className="eyebrow">Payment confirmed</p><h1>Receipt</h1></div></div>
        {receipt.simulated && <p className="receipt-simulation">SIMULATED PAYMENT · NOT A REAL TRANSACTION</p>}
        <dl className="receipt-details">
          {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          <div className="receipt-amount"><dt>Amount paid</dt><dd>{formatRM(receipt.fineAmount)}</dd></div>
        </dl>
        <ReceiptActions receipt={receipt} />
        <p className="receipt-release-note">Payment does not unlock or release the physical clamp. An officer must manually remove it and record the removal.</p>
        <Link className="back-link" href="/pay/session"><ArrowLeft size={15} /> Back to fine</Link>
      </section>
    </main>
  );
}