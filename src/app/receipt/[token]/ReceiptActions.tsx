"use client";

import { Download, Printer } from "lucide-react";
import { jsPDF } from "jspdf";
import type { ReceiptView } from "@/lib/types";

/** PDF text colours: DESIGN.md ink (#171717) and body grey (#4d4d4d), as RGB for jsPDF. */
const INK = [23, 23, 23] as const;
const BODY = [77, 77, 77] as const;

export default function ReceiptActions({ receipt }: { receipt: ReceiptView }) {
  function downloadPdf() {
    const pdf = new jsPDF({ unit: "mm", format: "a4" });
    const left = 20;
    let top = 24;

    pdf.setTextColor(...INK);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(22);
    pdf.text("ClampEase payment receipt", left, top);
    top += 13;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(...BODY);
    pdf.text("Payment record", left, top);
    top += 14;

    const fields: Array<[string, string]> = [
      ["Receipt reference", receipt.receiptNumber],
      ["Clamp ID", receipt.clampCode],
      ["Vehicle registration", receipt.vehicleRegistration],
      ["Fine description", receipt.fineDescription],
      ["Amount", `RM ${receipt.fineAmount.toFixed(2)}`],
      ["Payment reference", receipt.paymentReference],
      ["Payment date", new Date(receipt.paidAt).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur" })],
      ["Status", receipt.paymentStatus],
      ["Payment type", receipt.simulated ? "SIMULATED" : receipt.paymentMethodLabel],
      ...(receipt.stripeReference ? [["Stripe reference", receipt.stripeReference] as [string, string]] : []),
    ];

    for (const [label, value] of fields) {
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(10);
      pdf.setTextColor(...BODY);
      pdf.text(label.toUpperCase(), left, top);
      top += 5;
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(12);
      pdf.setTextColor(...INK);
      const lines = pdf.splitTextToSize(value, 165);
      pdf.text(lines, left, top);
      top += lines.length * 5 + 7;
      if (top > 265) {
        pdf.addPage();
        top = 24;
      }
    }

    pdf.save(`${receipt.receiptNumber}-receipt.pdf`);
  }

  return (
    <div className="receipt-actions">
      <button className="action-link" type="button" onClick={downloadPdf}><Download size={16} aria-hidden="true" /> Download PDF</button>
      <button className="secondary-button" type="button" onClick={() => window.print()}><Printer size={16} aria-hidden="true" /> Print</button>
    </div>
  );
}