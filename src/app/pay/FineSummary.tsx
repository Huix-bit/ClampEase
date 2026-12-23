import { formatDate, formatRM } from "@/lib/format";
import CopyReference from "./CopyReference";

/** Amount and payment reference first; the other fine details underneath. Display only. */
export default function FineSummary({ amount, paymentReference, paid, details }: {
  amount: number;
  paymentReference: string;
  paid: boolean;
  /** Only for a plate-verified driver session: the page passes these after verification. */
  details?: { clampCode: string; vehicleRegistration: string; vehicleDetails: string; fineDescription: string; deploymentDate: string; parkingNo?: string | null };
}) {
  const figure = formatRM(amount).replace(/^RM\s*/, "");
  return (
    <section className="fine-summary" aria-label="Fine summary">
      <div className="fine-summary-head">
        <div>
          <p className="fine-summary-label">{paid ? "Amount paid" : "Amount due"}</p>
          <p className="fine-summary-amount"><span className="fine-summary-currency">RM</span> {figure}</p>
        </div>
        <span className="fine-badge" data-tone={paid ? "success" : "due"}>{paid ? "Paid" : "Unpaid"}</span>
      </div>
      <div className="fine-summary-ref">
        <div className="fine-ref-text">
          <p className="fine-ref-label">Payment reference</p>
          <p className="fine-ref-value">{paymentReference}</p>
          <p className="fine-ref-hint">Quote this reference if you contact an officer.</p>
        </div>
        <CopyReference value={paymentReference} />
      </div>
      {details && (
        <dl className="fine-summary-details">
          <div><dt>Vehicle</dt><dd>{details.vehicleRegistration}{details.vehicleDetails ? ` · ${details.vehicleDetails}` : ""}</dd></div>
          <div><dt>Offence</dt><dd>{details.fineDescription}</dd></div>
          <div><dt>Clamp ID</dt><dd>{details.clampCode}</dd></div>
          {details.parkingNo && <div><dt>Parking No.</dt><dd>{details.parkingNo}</dd></div>}
          <div><dt>Clamped on</dt><dd>{formatDate(details.deploymentDate)}</dd></div>
        </dl>
      )}
    </section>
  );
}
